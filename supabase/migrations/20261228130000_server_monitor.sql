-- Server Monitor: DB stats for admin page. Called only by the
-- server-monitor edge function with the service role; never exposed
-- to anon/authenticated clients directly.
-- Admin authorization is checked in the edge function against
-- public.user_roles (Al-Islaam has no public.profiles table).
create or replace function public.server_monitor_db_stats()
returns jsonb
language sql
security definer
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'database_size_bytes', pg_database_size(current_database()),
    'connections_total', (select count(*) from pg_stat_activity),
    'connections_active', (select count(*) from pg_stat_activity where state = 'active'),
    'connections_idle', (select count(*) from pg_stat_activity where state = 'idle'),
    'max_connections', current_setting('max_connections')::int,
    'cache_hit_ratio', (
      select case when sum(blks_hit + blks_read) = 0 then null
        else round((sum(blks_hit)::numeric / sum(blks_hit + blks_read)) * 100, 2) end
      from pg_stat_database where datname = current_database()
    ),
    'transactions_committed', (select xact_commit from pg_stat_database where datname = current_database()),
    'transactions_rolled_back', (select xact_rollback from pg_stat_database where datname = current_database()),
    'db_started_at', pg_postmaster_start_time(),
    'top_tables', coalesce((
      select jsonb_agg(t order by t.size_bytes desc) from (
        select c.relname as name,
               pg_total_relation_size(c.oid) as size_bytes,
               coalesce(s.n_live_tup, 0) as rows_estimate
        from pg_class c
        left join pg_stat_user_tables s on s.relid = c.oid
        where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
        order by pg_total_relation_size(c.oid) desc
        limit 10
      ) t
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.server_monitor_db_stats() from public, anon, authenticated;
grant execute on function public.server_monitor_db_stats() to service_role;
