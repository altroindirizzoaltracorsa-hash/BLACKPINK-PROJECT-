-- READ-ONLY. What the Wrapped capture could read BESIDES Last.fm.
--
-- The capture (capture_wrapped_charts.mjs) reads Last.fm and nothing else, so
-- a fan on Stats.fm, Chartsfy or the extension has no personal charts at all.
-- The owner, 2026-12-30: "Then try to do it so we can detect issues. Also
-- remember to pull the extension numbers!"
--
-- This answers the three questions a second source has to answer before it is
-- worth writing code against: WHICH COLUMNS it stores (an artist and a title
-- string, or only a resolved track id), HOW MANY fans it would reach that
-- Last.fm does not, and HOW FAR BACK it goes.
--
-- Aggregates, column names and counts only. No handle, no title, no fan.
set default_transaction_read_only = on;

\echo '=== 1. COLUMNS: does each raw-play table carry an artist AND a title string?'
\echo '    A table holding only a resolved track_id cannot feed an artist or album'
\echo '    chart at all -- that is the whole question here, not a formality.'
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('extension_scrobbles', 'chartsfy_scrobbles')
 order by table_name, ordinal_position;

\echo ''
\echo '=== 2. REACH: fans per source, and how many have NO Last.fm'
\echo '    The Last.fm-only capture reaches the first column; the second is the'
\echo '    population that currently gets nothing.'
with la as (
  select app_user_id, source from linked_accounts where app_user_id is not null
), lfm as (
  select distinct app_user_id from la where source = 'lastfm'
)
select la.source,
       count(distinct la.app_user_id)                                as fans,
       count(distinct la.app_user_id) filter (
         where la.app_user_id not in (select app_user_id from lfm))   as fans_without_lastfm
  from la
 group by la.source
 order by fans desc;

\echo ''
\echo '=== 3. EXTENSION DEPTH: rows and span, and how many fans have no Last.fm'
\echo '    extension_scrobbles is the only raw-play table we have owned for long'
\echo '    enough to cover the Wrapped window.'
with lfm as (
  select distinct app_user_id from linked_accounts where source = 'lastfm'
)
select count(*)                                   as rows,
       count(distinct app_user_id)                as fans,
       count(distinct app_user_id) filter (
         where app_user_id not in (select app_user_id from lfm)) as fans_without_lastfm,
       min(created_at)::date                      as oldest,
       max(created_at)::date                      as newest,
       count(*) filter (where created_at >= '2026-06-01'
                          and created_at <  '2027-01-01')        as rows_in_window
  from extension_scrobbles;

\echo ''
\echo '=== 4. CHARTSFY DEPTH: same question. Expected shallow -- the store only'
\echo '    started 2026-12-28, and Chartsfy itself holds ~5 days.'
select count(*) as rows, count(distinct app_user_id) as fans,
       min(played_at)::date as oldest, max(played_at)::date as newest
  from chartsfy_scrobbles;

\echo ''
\echo '=== 5. WHO ALREADY HAS WRAPPED CHARTS, so the gap is a number and not a guess'
with capt as (
  select distinct app_user_id from wrapped_scrobble_charts
), act as (
  select distinct app_user_id from user_daily_counts where day_key >= '2026-12-01'
)
select (select count(*) from capt)                                as fans_captured,
       (select count(*) from act)                                 as fans_active_this_month,
       (select count(*) from act
         where app_user_id not in (select app_user_id from capt)) as active_but_uncaptured;
