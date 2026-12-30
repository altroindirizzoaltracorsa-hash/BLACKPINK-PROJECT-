-- WHO HAS A PERSONAL WRAPPED NOW, after the four-source capture.
--
-- READ-ONLY. Aggregates only: counts and dates, never a handle, never one
-- fan's listening. The Actions log is public.
--
-- The question this answers is the one the capture was built for. Measured
-- 2026-12-30, BEFORE: 122 fans had captured charts and 176 were active this
-- month, so 58 active fans had no personal Wrapped at all -- 32 of them on
-- Stats.fm with no Last.fm handle, and the extension's 411,229 plays across
-- 12 fans had never been read.
--
-- COUNT FANS, NOT ROWS. A row count is dominated by Last.fm (146,934 of
-- ~154,000) and says nothing about reach; what matters is how many people can
-- open the page and see a chart.
set default_transaction_read_only = on;

\echo ''
\echo '== 1. fans with captured charts, by source (a fan can be in several) =='
select source,
       count(distinct app_user_id) as fans,
       count(*)                    as rows,
       count(distinct handle)      as handles
  from wrapped_scrobble_charts
 group by source
 order by fans desc;

\echo ''
\echo '== 2. reach: how many fans have ANY chart, and from how many sources =='
with per_fan as (
  select app_user_id, count(distinct source) as sources
    from wrapped_scrobble_charts
   group by app_user_id
)
select count(*)                                   as fans_with_any_chart,
       count(*) filter (where sources = 1)        as one_source,
       count(*) filter (where sources >= 2)       as several_sources,
       max(sources)                               as most_sources_on_one_fan
  from per_fan;

\echo ''
\echo '== 3. the gap that remains: active this month, still no chart =='
-- Active = wrote a daily count this month. That is the population a personal
-- Wrapped is for; a fan who has not listened since August is not a gap.
with active as (
  select distinct app_user_id::text as uid
    from user_daily_counts
   where day_key >= '2026-12-01'
), captured as (
  select distinct app_user_id::text as uid
    from wrapped_scrobble_charts
)
select (select count(*) from active)                               as active_this_month,
       (select count(*) from active a join captured c using (uid)) as of_those_captured,
       (select count(*) from active a
          where not exists (select 1 from captured c where c.uid = a.uid)) as still_nothing;

\echo ''
\echo '== 4. what the Stats.fm rows look like, since they were the point =='
-- The 17 accounts that stored nothing on the first write run were all
-- Stats.fm. If this reports album rows, top/albums really did land -- the one
-- endpoint that gives a non-Last.fm fan a real album chart.
select kind, count(*) as rows, count(distinct app_user_id) as fans
  from wrapped_scrobble_charts
 where source = 'statsfm'
 group by kind
 order by rows desc;

\echo ''
\echo '== 5. no key collides, which is what the collapse was for =='
-- Zero is the only acceptable answer. A nonzero here means two stored rows
-- share a chart key, which the primary key makes impossible -- so it would
-- mean this query is wrong, not the data.
select count(*) as colliding_keys
  from (
    select app_user_id, source, handle, kind, artist, album, track
      from wrapped_scrobble_charts
     group by 1,2,3,4,5,6,7
    having count(*) > 1
  ) d;

\echo ''
\echo 'done.'
