-- Expansion only: existing sources, guards and v1 RPC remain intact.
-- No data rewrite. Activate new writers only after protocol/concurrency verification.
begin;
set local lock_timeout='3s';

create or replace function public.halloumi_source_projection(collection_key text, document jsonb)
returns jsonb language sql immutable set search_path=public as $$
 select coalesce(jsonb_agg(case when collection_key='vejoy_productionRounds' then
   jsonb_build_array(x->'id',x->'milkLotId',x->'milkLotCode',coalesce(x->>'status','') in ('cancelled','spoiled'),x->'outputWeight',x->'vacuumPackedWeight')
  else jsonb_build_array(x->'id',x->'sourceBatchId',x->'sourceBatchCode',x->'sourceWeightKg',x->'clubbedInto',x->'productionCompletedAt',x->'hcpBalanceDisposition',x->'balanceWeightKg',x->'hcpCompletedBy',x->'crumbingTeam') end order by x->>'id'),'[]')
 from jsonb_array_elements(case when jsonb_typeof(document)='array' then document else '[]'::jsonb end) x
 where (collection_key='vejoy_productionRounds' and x->>'type'='Halloumi') or (collection_key='vejoy_crumbingBatches' and x->>'type'='HCP');
$$;
revoke all on function public.halloumi_source_projection(text,jsonb) from public,anon,authenticated;

create or replace function public.guard_halloumi_source_lock_order()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 if new.key in ('vejoy_productionRounds','vejoy_crumbingBatches') and auth.uid() is not null
  and coalesce(current_setting('app.halloumi_ordered',true),'off')<>'on'
  and public.halloumi_source_projection(new.key,new.value) is distinct from public.halloumi_source_projection(new.key,case when tg_op='UPDATE' then old.value else '[]'::jsonb end)
 then raise exception 'This Halloumi/HCP source change needs the current shared save action. Refresh the app; keep your form values.'; end if;
 return new;
end;$$;
revoke all on function public.guard_halloumi_source_lock_order() from public,anon,authenticated;
create trigger halloumi_ordered_source_before_write before insert or update on public.app_state for each row execute function public.guard_halloumi_source_lock_order();

create or replace function public.refresh_halloumi_pool_from_sources()
returns trigger language plpgsql security definer set search_path=public as $$
declare rounds jsonb; batches jsonb;
begin
 if new.key not in ('vejoy_productionRounds','vejoy_crumbingBatches') then return null; end if;
 if public.halloumi_source_projection(new.key,new.value) is not distinct from public.halloumi_source_projection(new.key,case when tg_op='UPDATE' then old.value else '[]'::jsonb end) then return null;end if;
 select value into rounds from public.app_state where key='vejoy_productionRounds';
 select value into batches from public.app_state where key='vejoy_crumbingBatches';
 update public.app_state set value=public.reconcile_halloumi_state(value,coalesce(rounds,'[]'::jsonb),coalesce(batches,'[]'::jsonb)) where key='vejoy_milkLots';
 return null;
end;$$;

-- Ordered locks are acquired BEFORE source rows. Only genuine Halloumi/HCP
-- changes expand to the three coupled collections; paneer edits do not.
create or replace function public.lock_app_state_sources(keys text[], halloumi_change boolean default false)
returns void language plpgsql security definer set search_path=public as $$
begin
 if halloumi_change then keys:=keys||array['vejoy_crumbingBatches','vejoy_milkLots','vejoy_productionRounds'];end if;
 perform 1 from public.app_state where key=any(keys) order by key for update;
 if halloumi_change then perform set_config('app.halloumi_ordered','on',true);end if;
end;$$;
revoke all on function public.lock_app_state_sources(text[],boolean) from public,anon,authenticated;

-- Compare changed fields at their actual JSON path. Independent pool metadata
-- must not overwrite a newer derived counter; competing counter edits fail.
create or replace function public.merge_app_state_fields(before_value jsonb,after_value jsonb,current_value jsonb)
returns jsonb language plpgsql immutable set search_path=public as $$
declare field text; result jsonb:=current_value; merged jsonb;
begin
 if jsonb_typeof(before_value)='object' and jsonb_typeof(after_value)='object' and jsonb_typeof(current_value)='object' then
  for field in select key from jsonb_object_keys(before_value||after_value) key loop
   if before_value->field is not distinct from after_value->field then continue;end if;
   if before_value ? field and after_value ? field then
    merged:=public.merge_app_state_fields(before_value->field,after_value->field,current_value->field);
    result:=jsonb_set(result,array[field],merged,true);
   else
    if current_value->field is distinct from before_value->field and current_value->field is distinct from after_value->field then raise exception using errcode='40001',message='This field changed on another device. Review the current record';end if;
    if after_value ? field then result:=jsonb_set(result,array[field],after_value->field,true);else result:=result-field;end if;
   end if;
  end loop;
  return result;
 end if;
 if current_value is distinct from before_value and current_value is distinct from after_value then raise exception using errcode='40001',message='This field changed on another device. Review the current record';end if;
 return after_value;
end;$$;
revoke all on function public.merge_app_state_fields(jsonb,jsonb,jsonb) from public,anon,authenticated;

-- Applies record deltas to the latest locked array. Never replaces a collection
-- supplied by a browser. Existing safety/audit triggers still validate the result.
create or replace function public.apply_app_state_records(document jsonb, records jsonb, merge_fields boolean default false)
returns jsonb language plpgsql immutable set search_path=public as $$
declare edit jsonb; item jsonb; next_item jsonb; merged jsonb; name text; result jsonb:=document; pos integer;
begin
 if jsonb_typeof(document)<>'array' or jsonb_typeof(records)<>'array' then raise exception 'Record changes require arrays';end if;
 if exists(select 1 from jsonb_array_elements(records) e group by e->>'id' having count(*)>1) then raise exception 'Duplicate record changes';end if;
 for edit in select value from jsonb_array_elements(records) loop
  if nullif(edit->>'id','') is null or not(edit ? 'before' and edit ? 'after') then raise exception 'Invalid record change';end if;
  select x,ord::integer-1 into item,pos from jsonb_array_elements(result) with ordinality t(x,ord) where x->>'id'=edit->>'id';
  if edit->'before'='null'::jsonb then
   if item is not null then raise exception using errcode='40001',message='This record was already created. Refresh before retrying';end if;
   next_item:=edit->'after';
  elsif merge_fields and jsonb_typeof(edit->'before')='object' and jsonb_typeof(edit->'after')='object' and item is not null then
   next_item:=public.merge_app_state_fields(edit->'before',edit->'after',item);
  else
   if item is distinct from edit->'before' then raise exception using errcode='40001',message='This record changed. Reopen the action using the current record';end if;
   next_item:=edit->'after';
  end if;
  if next_item='null'::jsonb then raise exception 'Record deletion requires reviewed maintenance';end if;
  if jsonb_typeof(next_item)<>'object' or next_item->>'id' is distinct from edit->>'id' then raise exception 'Record identity cannot change';end if;
  if item is null then result:=result||jsonb_build_array(next_item);else result:=jsonb_set(result,array[pos::text],next_item);end if;
 end loop;
 return result;
end;$$;
revoke all on function public.apply_app_state_records(jsonb,jsonb,boolean) from public,anon,authenticated;

create or replace function public.commit_paneer_traceability_v2(actor_id uuid,command jsonb,expected jsonb,changes jsonb,command_result jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare profile record; receipt public.paneer_traceability_commands; e jsonb; row_data public.app_state; actual jsonb;
 command_id text:=command->>'id'; response jsonb; patches jsonb:='[]'; versions jsonb:='[]'; before_version bigint; saved_value jsonb; changed_ids text[];
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server command access required';end if;
 select username,role into strict profile from public.profiles where id=actor_id and status='approved' and role in ('owner','admin','staff');
 if command->>'_role' is distinct from profile.role then raise exception 'Account permissions changed; sign in again before retrying';end if;
 if nullif(command_id,'') is null or length(command_id)>120 then raise exception 'A save reference is required';end if;
 perform set_config('lock_timeout','3s',true);
 perform pg_advisory_xact_lock(hashtextextended('paneer-save:'||command_id,0));
 select * into receipt from public.paneer_traceability_commands where id=command_id;
 if found then
  if receipt.actor_id<>actor_id or receipt.request<>command then raise exception 'Save reference belongs to a different request';end if;
  -- Pre-v2 receipts cannot contain a v2 patch; invalidate versions without returning full documents.
  if receipt.result->>'protocol'='record_patch_v2' then return receipt.result||'{"replayed":true}'::jsonb;end if;
  select jsonb_agg(jsonb_build_object('key',key,'version',version)) into versions from public.app_state where key in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability');
  return jsonb_build_object('protocol','record_patch_v2','ok',true,'result',receipt.result,'patches','[]'::jsonb,'versions',versions,'replayed',true);
 end if;
 if jsonb_typeof(expected)<>'array' or jsonb_array_length(expected)=0 or jsonb_typeof(changes)<>'object' then raise exception 'Invalid prepared transition';end if;
 if exists(select 1 from jsonb_array_elements(expected) x where coalesce(x->>'key','') not in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability','vejoy_productionShifts')) then raise exception 'Unexpected comparison dependency';end if;
 if exists(select 1 from jsonb_each(changes) x where x.key='vejoy_productionShifts' or not exists(select 1 from jsonb_array_elements(expected) dependency where dependency->>'key'=x.key)) then raise exception 'Unverified changed collection';end if;
 perform public.lock_app_state_sources(array(select x->>'key' from jsonb_array_elements(expected) x));
 for e in select value from jsonb_array_elements(expected) loop
  select * into row_data from public.app_state where key=e->>'key';
  if e->>'mode'='record' then
   select x into actual from jsonb_array_elements(row_data.value) x where x->>'id'=e->>'id';
   if coalesce(actual,'null'::jsonb) is distinct from e->'value' then raise exception using errcode='40001',message='The round changed; retry against its current record';end if;
  elsif e->>'mode'='cut_sequence' then
   select coalesce(max((h->>'sequence')::bigint),0) into before_version from jsonb_array_elements(row_data.value) r cross join lateral jsonb_array_elements(coalesce(r->'paneerCuttingHistory','[]'::jsonb)) h;
   if to_jsonb(before_version) is distinct from e->'value' then raise exception using errcode='40001',message='Cutting order changed; retry against the current sequence';end if;
  elsif e->>'mode'='version' then
   if coalesce(to_jsonb(row_data.version),'null'::jsonb) is distinct from e->'version' then raise exception using errcode='40001',message='A shared production dependency changed; retry against current records';end if;
  else raise exception 'Invalid comparison mode';end if;
 end loop;
 perform set_config('request.jwt.claim.sub',actor_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor_id,'role','authenticated')::text,true);
 perform set_config('app.paneer_traceability','on',true);
 if command->>'kind' in ('handover','intermediate_packing') then perform set_config('app.atomic_paneer_packing','on',true);end if;
 for e in select jsonb_build_object('key',key,'change',value) from jsonb_each(changes) order by key loop
  select * into row_data from public.app_state where key=e->>'key';before_version:=row_data.version;
  if e->>'key'='vejoy_traceability' then
   if not exists(select 1 from jsonb_array_elements(expected) x where x->>'key'=e->>'key' and x->>'mode'='version') or e->'change'->'value'->>'schema'<>'1' then raise exception 'Traceability requires its verified version';end if;
   saved_value:=e->'change'->'value';
  else
   saved_value:=public.apply_app_state_records(coalesce(row_data.value,'[]'),e->'change'->'records');
  end if;
  if row_data.key is null then insert into public.app_state(key,value) values(e->>'key',saved_value);
  else update public.app_state set value=saved_value where key=e->>'key' and value is distinct from saved_value;end if;
  select * into row_data from public.app_state where key=e->>'key';
  if e->>'key'='vejoy_traceability' then
   patches:=patches||jsonb_build_array(jsonb_build_object('key',row_data.key,'baseVersion',before_version,'version',row_data.version,'value',row_data.value));
  else
   select array_agg(x->>'id') into changed_ids from jsonb_array_elements(e->'change'->'records') x;
   patches:=patches||jsonb_build_array(jsonb_build_object('key',row_data.key,'baseVersion',before_version,'version',row_data.version,'records',(select coalesce(jsonb_agg(x),'[]') from jsonb_array_elements(row_data.value) x where x->>'id'=any(changed_ids))));
  end if;
 end loop;
 response:=jsonb_build_object('protocol','record_patch_v2','ok',true,'result',command_result,'patches',patches,'replayed',false);
 insert into public.paneer_traceability_commands(id,actor_id,request,result) values(command_id,actor_id,command,response);
 return response;
end;$$;
revoke all on function public.commit_paneer_traceability_v2(uuid,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.commit_paneer_traceability_v2(uuid,jsonb,jsonb,jsonb,jsonb) to service_role;

-- Generic existing forms use the same record merge, ordered source locks,
-- receipt table and existing guards. No permission or audit bypass flags are set.
create or replace function public.commit_app_state_records(request jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare actor uuid:=auth.uid(); receipt public.paneer_traceability_commands; row_data public.app_state;
 collection_key text; op text:='state:'||(request->>'id'); changed jsonb; response jsonb; ids text[];
 source_change boolean:=false; groups jsonb; part jsonb; patches jsonb:='[]'; base_versions jsonb:='{}';
begin
 if actor is null or not public.is_approved_user() then raise exception 'Approved production access required';end if;
 groups:=case when request ? 'groups' then request->'groups' else jsonb_build_array(request) end;
 if nullif(request->>'id','') is null or length(op)>120 or jsonb_typeof(groups)<>'array' or jsonb_array_length(groups)=0 then raise exception 'A valid save reference and record changes are required';end if;
 if exists(select 1 from jsonb_array_elements(groups) g where coalesce(g->>'key','') not in ('vejoy_milkLots','vejoy_creamLots','vejoy_productionShifts','vejoy_productionRounds','vejoy_intermediateLots','vejoy_finishedStock','vejoy_temperatureReadings','vejoy_wasteEvents','vejoy_utilityLogs','vejoy_cipRecords','vejoy_crumbingBatches','vejoy_distributionHandovers','vejoy_butterLotClosures','vejoy_breadDoughBatches','vejoy_coldChainStorageEvents') or jsonb_typeof(g->'records') is distinct from 'array') then raise exception 'Use the dedicated shared save action for this collection';end if;
 if exists(select 1 from jsonb_array_elements(groups) g group by g->>'key' having count(*)>1) then raise exception 'Each collection must appear once in a save';end if;
 perform set_config('lock_timeout','3s',true);
 perform pg_advisory_xact_lock(hashtextextended('state-save:'||op,0));
 select * into receipt from public.paneer_traceability_commands where id=op;
 if found then
  if receipt.actor_id<>actor or receipt.request<>request then raise exception 'Save reference belongs to a different request';end if;
  return receipt.result||'{"replayed":true}'::jsonb;
 end if;
 select coalesce(bool_or(public.halloumi_source_projection(g->>'key',jsonb_build_array(e->'before')) is distinct from public.halloumi_source_projection(g->>'key',jsonb_build_array(e->'after'))),false) into source_change
  from jsonb_array_elements(groups) g cross join lateral jsonb_array_elements(g->'records') e;
 perform public.lock_app_state_sources(array(select g->>'key' from jsonb_array_elements(groups) g),source_change);
 for part in select value from jsonb_array_elements(groups) loop
  select * into row_data from public.app_state where key=part->>'key';
  base_versions:=base_versions||jsonb_build_object(part->>'key',row_data.version);
 end loop;
 -- Locks stay canonical; source writes precede their derived counters.
 for part in select value from jsonb_array_elements(groups) order by case value->>'key' when 'vejoy_productionRounds' then 0 when 'vejoy_crumbingBatches' then 1 else 2 end,value->>'key' loop
  collection_key:=part->>'key';
  select * into row_data from public.app_state where key=collection_key;
  changed:=public.apply_app_state_records(coalesce(row_data.value,'[]'),part->'records',true);
  if row_data.key is null then insert into public.app_state(key,value) values(collection_key,changed);
  else update public.app_state set value=changed where key=collection_key and value is distinct from changed;end if;
 end loop;
 -- Read confirmations only after all source/derived triggers have finished.
 for part in select value from jsonb_array_elements(groups) loop
  select * into row_data from public.app_state where key=part->>'key';
  select array_agg(x->>'id') into ids from jsonb_array_elements(part->'records') x;
  patches:=patches||jsonb_build_array(jsonb_build_object('key',row_data.key,'baseVersion',base_versions->row_data.key,'version',row_data.version,'records',(select coalesce(jsonb_agg(x),'[]') from jsonb_array_elements(row_data.value) x where x->>'id'=any(ids))));
 end loop;
 response:=jsonb_build_object('ok',true,'protocol','record_patch_v2','replayed',false,'patches',patches);
 if source_change then response:=response||jsonb_build_object('versions',(select jsonb_agg(jsonb_build_object('key',key,'version',version)) from public.app_state where key in ('vejoy_milkLots','vejoy_productionRounds','vejoy_crumbingBatches')));end if;
 insert into public.paneer_traceability_commands(id,actor_id,request,result) values(op,actor,request,response);
 return response;
end;$$;
revoke all on function public.commit_app_state_records(jsonb) from public,anon;
grant execute on function public.commit_app_state_records(jsonb) to authenticated;

-- Existing source RPC bodies are appended below with the same ordered lock
-- acquisition. Business validation and arithmetic remain exactly as captured.

CREATE OR REPLACE FUNCTION public.create_production_round(round_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  current_rounds jsonb;
  new_round jsonb;
  next_number integer;
  shift_id text;
  shift_item jsonb;
  planned_input numeric;
begin
  if not public.is_approved_user() then
    raise exception 'Approved access required';
  end if;
  perform public.lock_app_state_sources(array['vejoy_productionRounds','vejoy_productionShifts'],round_input->>'type'='Halloumi');

  shift_id := round_input->>'shiftId';
  if shift_id is null or shift_id = '' then
    raise exception 'Shift is required';
  end if;

  planned_input := coalesce(nullif(round_input->>'plannedInput', '')::numeric, 0);
  if planned_input <= 0 then
    raise exception 'Planned milk input must be greater than zero';
  end if;

  select item into shift_item
  from public.app_state state
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(state.value) = 'array' then state.value else '[]'::jsonb end
  ) as rows(item)
  where state.key = 'vejoy_productionShifts'
    and item->>'id' = shift_id
  limit 1;

  if shift_item is null then
    raise exception 'Shift not found';
  end if;

  if coalesce(shift_item->>'status', '') <> 'active' then
    raise exception 'Cannot create a round on a closed or scheduled shift';
  end if;

  if exists (
    select 1
    from public.app_state state
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(state.value) = 'array' then state.value else '[]'::jsonb end
    ) as rows(item)
    where state.key = 'vejoy_cipRecords'
      and item->>'frequency' = 'daily'
      and item->>'status' = 'handed_over'
      and item->>'milkLotId' = shift_item->>'milkLotId'
      and (
        item->>'handoverToShiftId' = shift_id
        or item->>'handoverToShiftNumber' = shift_item->>'shiftNumber'
      )
  ) then
    raise exception 'Complete the handed-over CIP before creating rounds on this shift';
  end if;

  insert into public.app_state (key, value)
  values ('vejoy_productionRounds', '[]'::jsonb)
  on conflict (key) do nothing;

  select value into current_rounds
  from public.app_state
  where key = 'vejoy_productionRounds'
  for update;

  if current_rounds is null or jsonb_typeof(current_rounds) <> 'array' then
    raise exception 'Production rounds state is unavailable';
  end if;

  select coalesce(max((item->>'roundNumber')::integer), 0) + 1 into next_number
  from jsonb_array_elements(current_rounds) item
  where item->>'shiftId' = shift_id;

  new_round := round_input || jsonb_build_object(
    'id', 'pr-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
    'roundNumber', next_number
  );

  update public.app_state
  set value = current_rounds || jsonb_build_array(new_round)
  where key = 'vejoy_productionRounds';

  return new_round;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.force_production_round_next_stage(round_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  current_rounds jsonb;
  next_rounds jsonb := '[]'::jsonb;
  round_item jsonb;
  current_status text;
  next_status text;
  statuses text[] := array[
    'scheduled', 'in_production', 'coagulation', 'pressing', 'cooling',
    'resting', 'ready_cutting', 'cut', 'clingwrapped', 'frozen', 'packed',
    'handed_over'
  ];
  halloumi_statuses text[] := array[
    'scheduled', 'cacl2_added', 'heating_34c', 'rennet_added',
    'curd_setting', 'curd_cut', 'heating_42c', 'presses', 'whey_heating',
    'boiling', 'salted', 'chiller_storage', 'weighed', 'vacuum_packed',
    'sent_to_hcp', 'handed_over'
  ];
  status_index integer;
  updated_round jsonb := null;
begin
  if not public.is_approved_owner() and not exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
      and status = 'approved'
  ) then
    raise exception 'Only approved admins and owners can force a round to the next stage';
  end if;
  perform public.lock_app_state_sources(array['vejoy_productionRounds'],exists(select 1 from public.app_state s cross join lateral jsonb_array_elements(s.value) r where s.key='vejoy_productionRounds' and r->>'id'=round_id and r->>'type'='Halloumi'));

  select value into current_rounds
  from public.app_state
  where key = 'vejoy_productionRounds'
  for update;

  if current_rounds is null or jsonb_typeof(current_rounds) <> 'array' then
    raise exception 'Production rounds state is unavailable';
  end if;

  for round_item in select value from jsonb_array_elements(current_rounds)
  loop
    if round_item->>'id' = round_id then
      current_status := round_item->>'status';

      if round_item->>'type' = 'Halloumi' then
        status_index := array_position(halloumi_statuses, current_status);
        if status_index is null or status_index >= cardinality(halloumi_statuses) then
          raise exception 'Round is already at its final stage or has an unknown status';
        end if;
        next_status := halloumi_statuses[status_index + 1];
      else
        status_index := array_position(statuses, current_status);
        if status_index is null or status_index >= cardinality(statuses) then
          raise exception 'Round is already at its final stage or has an unknown status';
        end if;
        next_status := statuses[status_index + 1];
      end if;

      round_item := jsonb_set(round_item, '{status}', to_jsonb(next_status), true);

      if next_status = 'pressing' then
        round_item := jsonb_set(round_item, '{pressingStartedAt}', to_jsonb(now()), true);
      elsif next_status = 'cooling' then
        round_item := jsonb_set(round_item, '{coolingStartedAt}', to_jsonb(now()), true);
      elsif next_status = 'resting' then
        round_item := jsonb_set(round_item, '{restingStartedAt}', to_jsonb(now()), true);
      elsif next_status = 'curd_setting' then
        round_item := jsonb_set(round_item, '{curdSettingStartedAt}', to_jsonb(now()), true);
      elsif next_status = 'heating_42c' then
        round_item := jsonb_set(round_item, '{curdCuttingStartedAt}', to_jsonb(now()), true);
      end if;

      if next_status = 'handed_over' then
        round_item := jsonb_set(round_item, '{locked}', 'true'::jsonb, true);
      end if;

      updated_round := round_item;
    end if;

    next_rounds := next_rounds || jsonb_build_array(round_item);
  end loop;

  if updated_round is null then
    raise exception 'Production round not found';
  end if;

  update public.app_state
  set value = next_rounds
  where key = 'vejoy_productionRounds';

  return updated_round;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.guard_butter_loss_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb; previous jsonb; field text; pool_id text; before_remaining numeric; after_remaining numeric;
  before_packed numeric; after_packed numeric; prior_document jsonb; next_document jsonb; prior_ids text[];
begin
  if new.key<>'vejoy_productionRounds' or coalesce(current_setting('app.record_butter_loss',true),'off')='on' then return new; end if;
  if jsonb_typeof(new.value) is distinct from 'array' then return new; end if;
  -- Restrict repeated scans to possible butter/loss pool members. Retain a
  -- formerly relevant ID even if an incoming snapshot strips its metadata.
  select coalesce(jsonb_agg(item),'[]'::jsonb),array_agg(item->>'id') into prior_document,prior_ids
    from jsonb_array_elements(case when tg_op='UPDATE' then old.value else '[]'::jsonb end) item
    where item->>'type'='Butter' or item ? 'butterLossHistory' or item ? 'blendedPoolId';
  select coalesce(jsonb_agg(item),'[]'::jsonb) into next_document from jsonb_array_elements(new.value) item
    where item->>'type'='Butter' or item ? 'butterLossHistory' or item ? 'blendedPoolId' or item->>'id'=any(prior_ids);
  -- Only compare audit-bearing rounds; do not add an all-rounds quadratic
  -- scan to every ordinary production save during the shift.
  for r in select value from jsonb_array_elements(next_document) where value ? 'butterLossHistory' loop
    previous:=null;
    if tg_op='UPDATE' then select value into previous from jsonb_array_elements(prior_document) where value->>'id'=r->>'id'; end if;
    if coalesce(r->'butterLossHistory','{}'::jsonb) is distinct from coalesce(previous->'butterLossHistory','{}'::jsonb) then
      raise exception 'Butter loss history is protected. Use the owner/admin loss action'; end if;
  end loop;
  if tg_op<>'UPDATE' then return new; end if;
  for previous in select value from jsonb_array_elements(prior_document) where coalesce(value->'butterLossHistory','{}'::jsonb)<>'{}'::jsonb loop
      select value into r from jsonb_array_elements(next_document) where value->>'id'=previous->>'id';
      if r is null then raise exception 'A butter loss source and its audit history cannot be removed'; end if;
      if r->'butterLossHistory' is distinct from previous->'butterLossHistory' then raise exception 'Butter loss history is protected. Use the owner/admin loss action'; end if;
      foreach field in array array['type','blendedPoolId','batchCode','pool','butterOutput','outputWeight','blendingInput','sourceBatchCode','milkLotId','creamLotId'] loop
        if r->field is distinct from previous->field then raise exception 'Audited butter loss source cannot be changed by a snapshot'; end if;
      end loop;
  end loop;
  for pool_id in select distinct coalesce(nullif(value->>'blendedPoolId',''),'blended:'||(value->>'id')) from jsonb_array_elements(prior_document)
    where coalesce(value->'butterLossHistory','{}'::jsonb)<>'{}'::jsonb loop
    for r in select value from jsonb_array_elements(next_document) where coalesce(nullif(value->>'blendedPoolId',''),'blended:'||(value->>'id'))=pool_id loop
      if not exists(select 1 from jsonb_array_elements(prior_document) x where x->>'id'=r->>'id'
        and coalesce(nullif(x->>'blendedPoolId',''),'blended:'||(x->>'id'))=pool_id) then raise exception 'A loss-audited butter pool cannot gain unrelated source rounds'; end if;
      if not public.valid_ghee_quantity(r->'remainingBalance') or (r ? 'packedButterWeight' and not public.valid_ghee_quantity(r->'packedButterWeight')) then
        raise exception 'Invalid audited butter balance or packed weight'; end if;
    end loop;
    select sum((value->>'remainingBalance')::numeric),sum(coalesce((value->>'packedButterWeight')::numeric,0)) into before_remaining,before_packed
      from jsonb_array_elements(prior_document) where coalesce(nullif(value->>'blendedPoolId',''),'blended:'||(value->>'id'))=pool_id;
    select sum((value->>'remainingBalance')::numeric),sum(coalesce((value->>'packedButterWeight')::numeric,0)) into after_remaining,after_packed
      from jsonb_array_elements(next_document) where coalesce(nullif(value->>'blendedPoolId',''),'blended:'||(value->>'id'))=pool_id;
    if after_packed<before_packed or abs(after_remaining-(before_remaining-(after_packed-before_packed)))>0.000001 then
      raise exception 'Butter balance changed after a recorded loss. Refresh before packing; the loss and packing were not changed'; end if;
  end loop;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.guard_ghee_numeric_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb; previous jsonb; previous_by_id jsonb; field text; fields text[]; old_pool jsonb; pool jsonb;
begin

  -- Unchanged relevant records cannot change any decision below. Keep the
  -- original guard intact for every new/changed relevant source or audit field.
  if tg_op='UPDATE' and new.key='vejoy_productionRounds' and jsonb_typeof(new.value)='array' and jsonb_typeof(old.value)='array' then
    if (select coalesce(jsonb_agg(item order by item->>'id'),'[]'::jsonb) from jsonb_array_elements(new.value) item where item->>'type' in ('Butter','Ghee') or item ? 'gheeInputVersion')
      is not distinct from
        (select coalesce(jsonb_agg(item order by item->>'id'),'[]'::jsonb) from jsonb_array_elements(old.value) item where item->>'type' in ('Butter','Ghee') or item ? 'gheeInputVersion')
  then return new;end if;
  end if;
  if auth.uid() is null or jsonb_typeof(new.value)<>'array' then return new; end if;
  if new.key='vejoy_productionRounds' then
    -- Constant-time old-row lookup; numeric/source protection is unchanged.
    select coalesce(jsonb_object_agg(value->>'id',value),'{}'::jsonb) into previous_by_id from jsonb_array_elements(case when tg_op='UPDATE' then old.value else '[]'::jsonb end);
    for r in select value from jsonb_array_elements(new.value) loop
      previous:=previous_by_id->(r->>'id');
      if previous->>'gheeInputVersion'='1' and r->>'type' is distinct from 'Ghee' then raise exception 'An audited ghee round cannot be converted into another product'; end if;
      if r->>'type' not in ('Butter','Ghee') then continue; end if;
      fields:=case when r->>'type'='Ghee' then array['butterInput','actualInput','plannedInput','afOilInput','expectedYield','butterOverdrawKg']
        else array['butterOutput','remainingBalance','usedInGhee'] end;
      foreach field in array fields loop
        if (previous is null and r ? field) or (previous is not null and r->field is distinct from previous->field) then
          if not public.valid_ghee_quantity(r->field) then
            raise exception 'Invalid % for % round %. Enter a finite non-negative number; no source balances were changed.',field,r->>'type',r->>'id';
          end if;
        end if;
      end loop;
      if r->>'type'='Ghee' and previous is null and (not public.valid_ghee_quantity(r->'butterInput') or (r->>'butterInput')::numeric<=0) then
        raise exception 'A ghee round requires a finite positive butter input';
      end if;
      if previous->>'gheeInputVersion'='1' and coalesce(current_setting('app.atomic_ghee_round',true),'off')<>'on'
        and (r->'butterInput' is distinct from previous->'butterInput' or r->'afOilInput' is distinct from previous->'afOilInput'
          or r->'butterSourceAllocations' is distinct from previous->'butterSourceAllocations' or r->'gheeInputVersion' is distinct from previous->'gheeInputVersion') then
        raise exception 'Audited ghee inputs and source allocations require a reviewed correction; refresh before saving';
      end if;
      if r->>'type'='Butter' and public.valid_ghee_quantity(previous->'usedInGhee')
        and (previous->>'usedInGhee')::numeric>coalesce((r->>'usedInGhee')::numeric,0) then
        raise exception 'Recorded butter use in ghee cannot be reset by a stale snapshot';
      end if;
    end loop;
  elsif new.key='vejoy_milkLots' then
    for r in select value from jsonb_array_elements(new.value) loop
      previous:=null;
      if tg_op='UPDATE' then select value into previous from jsonb_array_elements(old.value) where value->>'id'=r->>'id'; end if;
      pool:=r->'butterPool'; old_pool:=previous->'butterPool';
      if public.valid_ghee_quantity(old_pool->'usedInGhee') and (old_pool->>'usedInGhee')::numeric>0
        and jsonb_typeof(pool) is distinct from 'object' then raise exception 'Audited butter pool cannot be erased by a stale snapshot'; end if;
      if jsonb_typeof(pool) is distinct from 'object' then continue; end if;
      foreach field in array array['totalButterProduced','usedInGhee','usedInBlending','packedAsPubb','availableBalance'] loop
        if pool->field is distinct from old_pool->field and not public.valid_ghee_quantity(pool->field) then
          raise exception 'Invalid butter pool %; no source balances were changed',field;
        end if;
      end loop;
      if public.valid_ghee_quantity(old_pool->'usedInGhee') and (old_pool->>'usedInGhee')::numeric>coalesce((pool->>'usedInGhee')::numeric,0) then
        raise exception 'Recorded lot butter use in ghee cannot be reset by a stale snapshot';
      end if;
    end loop;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.guard_ghee_af_oil_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb; previous jsonb; previous_by_id jsonb; field text;
begin

  -- Unchanged relevant records cannot change any decision below. Keep the
  -- original guard intact for every new/changed relevant source or audit field.
  if tg_op='UPDATE' and new.key='vejoy_productionRounds' and jsonb_typeof(new.value)='array' and jsonb_typeof(old.value)='array' then
    if (select coalesce(jsonb_agg(item order by item->>'id'),'[]'::jsonb) from jsonb_array_elements(new.value) item where item->>'type'='Ghee' or item ? 'afOilRecord' or item ? 'afOilAuditHistory' or item ? 'afOilConfirmationRequired' or item ? 'gheeInputVersion')
      is not distinct from
        (select coalesce(jsonb_agg(item order by item->>'id'),'[]'::jsonb) from jsonb_array_elements(old.value) item where item->>'type'='Ghee' or item ? 'afOilRecord' or item ? 'afOilAuditHistory' or item ? 'afOilConfirmationRequired' or item ? 'gheeInputVersion')
  then
    if exists(select 1 from jsonb_array_elements(new.value) item where item->>'afOilConfirmationRequired'='true' and item->'afOilRecord' is null and item->>'status' not in ('scheduled','butter_selected','discarded','cancelled','spoiled')) then
      raise exception 'Confirm the actual AF oil quantity before proceeding';
    end if;
    return new;
  end if;
  end if;
  if new.key<>'vejoy_productionRounds' or jsonb_typeof(new.value)<>'array' then return new;end if;
  if current_setting('app.atomic_ghee_af_oil',true)='on' then return new;end if;
  -- Index the previous collection once; preserve every existing validation.
  select coalesce(jsonb_object_agg(value->>'id',value),'{}'::jsonb) into previous_by_id from jsonb_array_elements(case when tg_op='UPDATE' then old.value else '[]'::jsonb end);
  for r in select value from jsonb_array_elements(new.value) loop
    previous:=previous_by_id->(r->>'id');
    if previous is null and r->>'type'='Ghee' and auth.uid() is not null and coalesce(current_setting('app.atomic_ghee_round',true),'off')<>'on' then raise exception 'Create Ghee rounds through the production form';end if;
    if (r->'afOilRecord' is distinct from previous->'afOilRecord') or (r->'afOilAuditHistory' is distinct from previous->'afOilAuditHistory') then
      raise exception 'AF oil confirmations and approvals require the audited AF oil form';end if;
    if previous->'afOilRecord' is not null and (r->'afOilInput' is distinct from previous->'afOilInput' or r->'expectedYield' is distinct from previous->'expectedYield') then
      raise exception 'Confirmed AF oil input cannot be overwritten by a stale save';end if;
    if previous->'afOilRecord' is not null then
      foreach field in array array['type','butterInput','actualInput','plannedInput','milkLotId','sourceCreamLotId','sourceButterLotKey'] loop
        if r->field is distinct from previous->field then raise exception 'Confirmed AF oil source and butter input are protected';end if;
      end loop;
    end if;
    if previous->>'afOilConfirmationRequired'='true' and r->'afOilConfirmationRequired' is distinct from previous->'afOilConfirmationRequired' then raise exception 'AF oil confirmation requirement cannot be removed';end if;
    if r->>'afOilConfirmationRequired'='true' and r->'afOilRecord' is null and r->>'status' not in ('scheduled','butter_selected','discarded','cancelled','spoiled') then
      raise exception 'Confirm the actual AF oil quantity before proceeding';end if;
  end loop;
  if tg_op='UPDATE' and exists(select 1 from jsonb_array_elements(old.value) o where o->'afOilRecord' is not null
    and not exists(select 1 from jsonb_array_elements(new.value) n where n->>'id'=o->>'id')) then raise exception 'Audited AF oil records cannot be removed';end if;
  return new;
end;$function$
;

-- A coordinated rollback may retain v1 readers without nesting v2 receipts.
CREATE OR REPLACE FUNCTION public.commit_paneer_traceability(actor_id uuid, command jsonb, expected jsonb, changes jsonb, command_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare profile record; receipt public.paneer_traceability_commands; e jsonb; row_data public.app_state; returned jsonb; command_id text; was_replayed boolean;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server command access required';end if;
 select username,role into strict profile from public.profiles where id=actor_id and status='approved' and role in ('owner','admin','staff');
 if command->>'_role' is distinct from profile.role then raise exception 'Account permissions changed; sign in again before retrying';end if;
 command_id:=command->>'id';if nullif(command_id,'') is null or length(command_id)>120 then raise exception 'A save reference is required';end if;
 perform set_config('lock_timeout','3s',true);
 perform pg_advisory_xact_lock(hashtext('paneer-traceability-commands'));
 select * into receipt from public.paneer_traceability_commands where id=command_id;
 was_replayed:=found;
 if was_replayed then
  if receipt.actor_id<>actor_id or receipt.request<>command then raise exception 'Save reference belongs to a different request';end if;
  if receipt.result->>'protocol'='record_patch_v2' then receipt.result:=receipt.result->'result';end if;
 else
  if jsonb_typeof(expected)<>'array' or jsonb_array_length(expected) not in (6,7) or jsonb_typeof(changes)<>'object' then raise exception 'Invalid prepared transition';end if;
  if exists(select 1 from jsonb_object_keys(changes) k where k not in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability')) then raise exception 'Unexpected collection';end if;
  if (select count(distinct x->>'key') from jsonb_array_elements(expected) x where x->>'key' in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability'))<>6 then raise exception 'Incomplete comparison snapshot';end if;
  if (select count(distinct x->>'key') from jsonb_array_elements(expected) x)<>jsonb_array_length(expected)
     or exists(select 1 from jsonb_array_elements(expected) x where coalesce(x->>'key','') not in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability','vejoy_productionShifts')) then raise exception 'Unexpected comparison dependency';end if;
  -- The shift row participates in the same ordered locks and version checks.
  -- It is read-only: the changes whitelist above still permits only six rows.
  perform 1 from public.app_state where key in (select x->>'key' from jsonb_array_elements(expected) x) order by key for update;
  for e in select value from jsonb_array_elements(expected) loop
   select * into row_data from public.app_state where key=e->>'key';
   if (case when found then to_jsonb(row_data.version) else 'null'::jsonb end) is distinct from e->'version' then raise exception using errcode='40001',message='Production changed; retry against the latest committed records';end if;
  end loop;
  -- Preserve profile-backed permissions and the existing safety/audit triggers.
  perform set_config('request.jwt.claim.sub',actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor_id,'role','authenticated')::text,true);
  perform set_config('app.paneer_traceability','on',true);
  if command->>'kind' in ('handover','intermediate_packing') then perform set_config('app.atomic_paneer_packing','on',true);end if;
  for e in select jsonb_build_object('key',key,'value',value) from jsonb_each(changes) order by key loop
   if e->>'key'<>'vejoy_traceability' and jsonb_typeof(e->'value')<>'array' then raise exception 'Operational collections must remain arrays';end if;
   if e->>'key'='vejoy_traceability' and (jsonb_typeof(e->'value')<>'object' or e->'value'->>'schema'<>'1') then raise exception 'Invalid traceability schema';end if;
   -- Existing collection saves must enter UPDATE guards with OLD available.
   -- INSERT ... ON CONFLICT fires BEFORE INSERT first, which makes unchanged
   -- historical butter allocations look like newly invented audit history.
   -- The version-checked dependency rows are locked above; a missing collection is
   -- the only legitimate INSERT path. Do not bypass any audit/source guard.
   if exists(select 1 from public.app_state where key=e->>'key') then
    update public.app_state set value=e->'value' where key=e->>'key' and value is distinct from e->'value';
   else
    insert into public.app_state(key,value) values(e->>'key',e->'value');
   end if;
  end loop;
  insert into public.paneer_traceability_commands(id,actor_id,request,result) values(command_id,actor_id,command,command_result);
  receipt.result:=command_result;
 end if;
 select jsonb_agg(jsonb_build_object('key',key,'value',value,'version',version) order by key) into returned from public.app_state where key in ('vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability');
 return jsonb_build_object('ok',true,'rows',returned,'result',receipt.result,'replayed',was_replayed);
end;$function$
;
commit;
