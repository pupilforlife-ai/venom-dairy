-- One consistent, read-only statement. No auth sessions/passwords or history payloads.
select jsonb_build_object(
 'capturedAt', now(),
 'source', current_database(),
 'state', (select jsonb_agg(to_jsonb(s) order by key) from public.app_state s),
 'profiles', (select jsonb_agg(jsonb_build_object('id',id,'username',username,'role',role,'status',status)) from public.profiles),
 'enums', (select coalesce(jsonb_agg(x),'[]') from (select n.nspname schema,t.typname name,jsonb_agg(e.enumlabel order by e.enumsortorder) labels from pg_type t join pg_namespace n on n.oid=t.typnamespace join pg_enum e on e.enumtypid=t.oid where n.nspname='public' group by n.nspname,t.typname) x),
 'sequences', (select coalesce(jsonb_agg(format('create sequence if not exists %I.%I;',schemaname,sequencename)),'[]') from pg_sequences where schemaname='public'),
 'tables', (select jsonb_agg(x order by x.name) from (
   select c.relname name,c.relrowsecurity rls,
    format('create table public.%I (%s);',c.relname,string_agg(format('%I %s%s%s',a.attname,format_type(a.atttypid,a.atttypmod),case when d.adbin is not null then ' default '||pg_get_expr(d.adbin,d.adrelid) else '' end,case when a.attnotnull then ' not null' else '' end),',' order by a.attnum)) ddl
   from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum where n.nspname='public' and c.relkind='r' group by c.relname,c.relrowsecurity
 ) x),
 'constraints', (select jsonb_agg(format('alter table %s add constraint %I %s;',c.conrelid::regclass,c.conname,pg_get_constraintdef(c.oid))) from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public'),
 'functions', (select jsonb_agg(jsonb_build_object('name',p.proname,'definition',pg_get_functiondef(p.oid))) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and not exists(select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')),
 'triggers', (select jsonb_agg(pg_get_triggerdef(t.oid)) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal),
 'indexes', (select jsonb_agg(indexdef) from pg_indexes i where schemaname='public' and not exists(select 1 from pg_constraint c where c.conindid=(quote_ident(i.schemaname)||'.'||quote_ident(i.indexname))::regclass)),
 'policies', (select jsonb_agg(jsonb_build_object('table',tablename,'name',policyname,'cmd',cmd,'roles',roles,'qual',qual,'check',with_check)) from pg_policies where schemaname='public'),
 'grants', (select jsonb_agg(jsonb_build_object('table',table_name,'grantee',grantee,'privilege',privilege_type)) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated','service_role')),
 'functionGrants', (select jsonb_agg(format('grant execute on function %s to %I;',p.oid::regprocedure,r.rolname)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join pg_roles r where n.nspname='public' and p.prokind='f' and r.rolname in ('anon','authenticated','service_role') and has_function_privilege(r.oid,p.oid,'execute'))
) as recovery;
