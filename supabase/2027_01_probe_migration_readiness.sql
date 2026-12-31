-- READ-ONLY. On 1 January the direct Last.fm read stops. Who is left countable?
--
--   Apply SQL  ->  file: supabase/2027_01_probe_migration_readiness.sql
--
-- This is not about any one feature. From 1 January the owner stops reading
-- Last.fm directly, and fans are expected to migrate to Chartsfy (which reads
-- their Last.fm for us). If that migration has not happened, then on 1 January
-- most of the board stops being counted AT ALL -- the daily goal, the
-- leaderboard, the badges and any new daily checklist alike.
--
-- Aggregates only: counts of fans per source, never a handle.
set default_transaction_read_only = on;

\echo '=== 1. FANS PER SOURCE (a fan can hold several) ==='
select source,
       count(distinct app_user_id) as fans,
       count(*)                    as handles
from linked_accounts
group by source
order by fans desc;

\echo ''
\echo '=== 2. THE QUESTION THAT MATTERS: who still has a source we will read? ==='
-- SURVIVING = anything that is not lastfm or librefm. librefm is counted as
-- lost because Cloudflare refuses our datacenter IPs outright, so the cron has
-- never once read one -- that is measured in CLAUDE.md, not assumed.
with f as (
  select app_user_id,
         bool_or(source in ('chartsfy','statsfm','listenbrainz','musicat')) as has_surviving,
         bool_or(source in ('lastfm','librefm'))                            as has_lastfm
  from linked_accounts group by app_user_id
)
select count(*)                                                   as fans_with_any_link,
       count(*) filter (where has_surviving)                       as countable_after_jan1,
       count(*) filter (where has_lastfm and not has_surviving)    as LOSE_EVERYTHING,
       round(100.0 * count(*) filter (where has_lastfm and not has_surviving)
             / nullif(count(*), 0), 1)                             as pct_lost
from f;

\echo ''
\echo '=== 3. NARROWED TO FANS WHO ACTUALLY STREAMED IN DECEMBER ==='
-- A fan who linked an account in August and has not streamed since is not a
-- loss anyone will notice. The figure that matters is ACTIVE fans going dark.
with active as (
  select distinct app_user_id::uuid as uid
  from user_daily_counts
  where day_key >= '2026-12-01'
    and coalesce(jump,0)+coalesce(shutdown,0)+coalesce(ddududu,0)+coalesce(go,0)
      + coalesce(click,0)+coalesce(addicted,0)+coalesce(newtrick,0) > 0
), f as (
  select l.app_user_id,
         bool_or(l.source in ('chartsfy','statsfm','listenbrainz','musicat')) as has_surviving
  from linked_accounts l
  join active a on a.uid = l.app_user_id
  group by l.app_user_id
)
select count(*)                                      as active_fans_with_links,
       count(*) filter (where has_surviving)          as still_countable,
       count(*) filter (where not has_surviving)      as GO_DARK_ON_JAN_1,
       round(100.0 * count(*) filter (where not has_surviving)
             / nullif(count(*), 0), 1)                as pct_dark
from f;

\echo ''
\echo '=== 4. CHARTSFY ADOPTION OVER TIME -- is the migration actually moving? ==='
-- The site started pushing Chartsfy on 2026-12-20 (the scrobbler help sheet and
-- the outage banner). A flat line here means the push is not landing, and no
-- amount of feature work fixes that.
select to_char(created_at, 'YYYY-MM-DD') as day,
       count(*)                          as chartsfy_links
from linked_accounts
where source = 'chartsfy'
group by 1 order by 1;
