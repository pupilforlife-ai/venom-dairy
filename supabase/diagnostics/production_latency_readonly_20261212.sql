-- Read-only triage for production latency. Run against the intended project
-- using a read-only role or a transaction that is explicitly READ ONLY.
begin transaction read only;

select now() as observed_at, current_database() as database_name,
       (select setting::int from pg_settings where name = 'max_connections') as max_connections;

select datname, numbackends, xact_commit, xact_rollback, blks_read, blks_hit,
       tup_returned, tup_fetched, tup_inserted, tup_updated, deadlocks,
       temp_bytes, stats_reset
from pg_stat_database where datname = current_database();

select state, wait_event_type, wait_event, count(*) as sessions,
       max(now() - query_start) as longest_query_age
from pg_stat_activity
where datname = current_database()
group by state, wait_event_type, wait_event
order by sessions desc, state;

select locktype, mode, granted, count(*) as locks
from pg_locks
where pid in (select pid from pg_stat_activity where datname = current_database())
group by locktype, mode, granted
order by locks desc;

select relname, pg_size_pretty(pg_total_relation_size(c.oid)) as total_size,
       pg_total_relation_size(c.oid) as total_bytes,
       s.n_live_tup, s.n_dead_tup, s.seq_scan, s.idx_scan,
       s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze
from pg_class c
left join pg_stat_user_tables s on s.relid = c.oid
where c.relnamespace = 'public'::regnamespace
  and c.relname in ('app_state', 'app_state_history', 'paneer_traceability_commands', 'profiles')
order by total_bytes desc;

select key, version, pg_column_size(value) as stored_json_bytes,
       case when jsonb_typeof(value) = 'array' then jsonb_array_length(value) end as record_count,
       updated_at
from public.app_state
order by stored_json_bytes desc;

select t.tgname, t.tgenabled, c.relname as table_name,
       p.proname as function_name
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_proc p on p.oid = t.tgfoid
where c.relnamespace = 'public'::regnamespace
  and c.relname in ('app_state', 'app_state_history')
  and not t.tgisinternal
order by c.relname, t.tgname;

rollback;
