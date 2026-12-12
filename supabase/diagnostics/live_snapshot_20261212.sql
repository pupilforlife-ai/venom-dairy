select jsonb_build_object(
 'observed_at',now(),
 'database',current_database(),
 'max_connections',current_setting('max_connections'),
 'track_functions',current_setting('track_functions'),
 'database_stats',(select to_jsonb(d) from pg_stat_database d where datname=current_database()),
 'sessions',(select coalesce(jsonb_agg(to_jsonb(a)),'[]') from (
   select state,wait_event_type,wait_event,count(*) as sessions,
          max(now()-query_start) as oldest_query
   from pg_stat_activity where datname=current_database()
   group by state,wait_event_type,wait_event
 ) a),
 'active_requests',(select coalesce(jsonb_agg(to_jsonb(a)),'[]') from (
   select pid,usename,application_name,state,wait_event_type,wait_event,
          now()-query_start as query_age,pg_blocking_pids(pid) as blocking_pids,
          case when query ilike '%commit_paneer_traceability%' then 'commit_paneer_traceability'
            when query ilike '%commit_paneer_packing%' then 'commit_paneer_packing'
            when query ilike '%record_butter_output%' then 'record_butter_output'
            when query ilike '%app_state%' then 'app_state'
            when query ilike '%profiles%' then 'profiles'
            else left(query,35) end as query_family
   from pg_stat_activity where datname=current_database() and state is distinct from 'idle'
     and pid<>pg_backend_pid()
   order by query_start
 ) a),
 'tables',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from (
   select c.relname,pg_total_relation_size(c.oid) as total_bytes,
      pg_relation_size(c.oid) as heap_bytes,pg_indexes_size(c.oid) as index_bytes,
      case when c.reltoastrelid=0 then 0 else pg_total_relation_size(c.reltoastrelid) end as toast_bytes,
      s.n_live_tup,s.n_dead_tup,s.seq_scan,s.seq_tup_read,s.idx_scan,
      s.n_tup_ins,s.n_tup_upd,s.n_tup_del,s.last_autovacuum,s.last_autoanalyze,
      io.heap_blks_read,io.heap_blks_hit,io.toast_blks_read,io.toast_blks_hit
   from pg_class c join pg_namespace n on n.oid=c.relnamespace
   left join pg_stat_user_tables s on s.relid=c.oid
   left join pg_statio_user_tables io on io.relid=c.oid
   where n.nspname='public' and c.relname in ('app_state','app_state_history','paneer_traceability_commands','profiles')
   order by pg_total_relation_size(c.oid) desc
 ) t),
 'collections',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from (
   select key,version,pg_column_size(value) as stored_json_bytes,
     case when jsonb_typeof(value)='array' then jsonb_array_length(value) end as records,updated_at
   from public.app_state order by key
 ) t),
 'extensions',(select jsonb_agg(jsonb_build_object('name',e.extname,'schema',n.nspname))
    from pg_extension e join pg_namespace n on n.oid=e.extnamespace),
 'triggers',(select jsonb_agg(jsonb_build_object('name',t.tgname,'enabled',t.tgenabled,'function',p.proname))
    from pg_trigger t join pg_proc p on p.oid=t.tgfoid
    where t.tgrelid='public.app_state'::regclass and not t.tgisinternal)
) as diagnosis;
