-- READ-ONLY. How much of the Supabase plan is used, and by what.
--
--   Apply SQL  ->  file: supabase/probe_db_size.sql
--
-- Permanent, not dated, because this is now a thing to check BEFORE any bulk
-- write rather than after one. On 2026-12-31 a raw-play backfill took the
-- project from ~336 MB to 1081 MB against the FREE plan's 500 MB and Supabase
-- emailed about it; an over-limit project can be restricted to read-only, which
-- would freeze the cron, the leaderboard and the site's writes. The scope had
-- been projected from a row count, and the plan INFERRED from the project
-- already being over its limit -- which is evidence of being over a limit, not
-- of being on a bigger one.
--
-- bytes_per_row is printed so a projection from a part-finished load is a
-- reading rather than arithmetic somebody has to redo.
set default_transaction_read_only = on;

\echo '=== HEADROOM (Free plan = 500 MB) ==='
select pg_size_pretty(pg_database_size(current_database()))        as whole_database,
       500 - (pg_database_size(current_database()) / 1024 / 1024)  as mb_under_free_limit;

\echo ''
\echo '=== LARGEST TABLES ==='
select relname                                       as table_name,
       pg_size_pretty(pg_total_relation_size(c.oid)) as total,
       pg_size_pretty(pg_indexes_size(c.oid))        as indexes,
       c.reltuples::bigint                           as approx_rows,
       (pg_total_relation_size(c.oid)
        / nullif(c.reltuples, 0))::bigint            as bytes_per_row
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc
limit 12;
