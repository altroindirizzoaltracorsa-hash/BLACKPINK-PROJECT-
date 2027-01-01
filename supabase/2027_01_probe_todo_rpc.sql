-- READ-ONLY. Does todo_raw_artist_days() return anything on real data?
--
--   Apply SQL  ->  file: supabase/2027_01_probe_todo_rpc.sql
--
-- AGGREGATES ONLY, AND NO IDS. The function takes one fan's uuid and returns
-- their listening, so this runs it over the fans who have a raw-play source and
-- prints only counts and labels -- never an app_user_id, never a handle. The
-- Actions log is public.
--
-- WHAT A GOOD RESULT LOOKS LIKE: non-zero rows for the extension (12 fans) and
-- for Chartsfy (6 fans), with labels that are the five buckets on one side and
-- real artist credit strings on the other. Zero rows is NOT proof of a fault --
-- it is 1 January and these two sources cover 18 fans between them, so a quiet
-- few hours is ordinary. The window is widened to 7 days for that reason.
set default_transaction_read_only = on;

\echo '=== 1. THE FUNCTION EXISTS AND IS GRANTED ==='
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       p.provolatile = 's'                       as is_stable,
       p.prosecdef                               as security_definer,
       has_function_privilege('service_role', p.oid, 'execute') as service_role_can_run,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_can_run
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'todo_raw_artist_days';

\echo ''
\echo '=== 2. RUN IT FOR EVERY FAN WITH A RAW SOURCE, POOLED ==='
-- Pooled across fans so no single row is attributable. `label` is a bucket name
-- or an artist credit -- neither identifies a person.
with fans as (
  select distinct app_user_id from extension_scrobbles
  union
  select distinct app_user_id from chartsfy_scrobbles
), called as (
  select f.app_user_id, r.*
  from fans f,
       lateral todo_raw_artist_days(f.app_user_id,
                                    (now() - interval '7 days'),
                                    (now() + interval '1 day')) r
)
select source,
       count(distinct app_user_id) as fans,
       count(distinct day_key)     as days,
       count(*)                    as grouped_rows,
       sum(plays)                  as plays
from called group by source order by source;

\echo ''
\echo '=== 3. THE LABELS IT RETURNS (top 15, pooled) ==='
-- The extension side must be exactly the five buckets. The Chartsfy side is raw
-- credit strings, which is the point: JavaScript judges them with the one shared
-- rule rather than SQL guessing.
with fans as (
  select distinct app_user_id from extension_scrobbles
  union
  select distinct app_user_id from chartsfy_scrobbles
), called as (
  select r.* from fans f,
    lateral todo_raw_artist_days(f.app_user_id,
                                 (now() - interval '7 days'),
                                 (now() + interval '1 day')) r
)
select source, label, sum(plays) as plays
from called group by 1, 2 order by plays desc limit 15;

\echo ''
\echo '=== 4. NO CAMPAIGN PLAY LEAKED IN (the double-count guard) ==='
-- The extension side must return ONLY the five buckets. If a campaign track id
-- (jump, solo, flower ...) appears here it is also in user_daily_counts and the
-- list would count it twice. `solo` is the one to watch: it is JENNIE's
-- campaign track AND a prefix of four bucket names.
with fans as (select distinct app_user_id from extension_scrobbles), called as (
  select r.* from fans f,
    lateral todo_raw_artist_days(f.app_user_id,
                                 (now() - interval '30 days'),
                                 (now() + interval '1 day')) r
  where r.source = 'extension'
)
select count(*) filter (where label not in
         ('bp_group','solo_jisoo','solo_jennie','solo_rose','solo_lisa')) as LEAKED_NON_BUCKET_ROWS,
       count(*) filter (where label = 'solo')                              as leaked_campaign_solo,
       count(*)                                                            as total_rows
from called;
