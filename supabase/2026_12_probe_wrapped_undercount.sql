-- WHY IS THE WRAPPED'S "YOU STREAMED" FIGURE SO FAR UNDER THE BADGES PAGE?
--
-- Reported 2026-12-30 against a story slide reading 158,068 while the same
-- fan's badges page lists per-track all-time scrobbles summing to ~390,412:
-- "you're definitely under counting streams ... you need to sum scrobbles from
-- lastfm+musicat+listenbrainz+chartsfy+extension".
--
-- The two figures are NOT the same measurement and that alone does not settle
-- it, which is why this exists rather than an explanation:
--
--   badges  = all-time, as the scrobblers report it, one integer per song with
--             no dates inside it, covering a fan's whole listening life.
--   Wrapped = the sum of user_daily_counts over 2026-06-30 -> today.
--
-- So part of the gap is the window and is correct. What this probe is for is
-- the part that is NOT: a song whose column nothing ever wrote, a month where
-- a source went dark, a column that only started mid-window.
--
-- READ-ONLY AND AGGREGATES ONLY. No handle, no app_user_id, no username is
-- printed anywhere: the Actions log is public. One anonymous fan's per-song
-- figures are printed because that is the question being asked, exactly as
-- 2026_12_probe_today_floor.sql prints figures and not handles. The fan is
-- selected BY THE FIGURE on their own screenshot, so nothing here identifies
-- anyone who did not just publish the number themselves.
--
-- THE TRACK LIST IS DERIVED FROM THE TABLE, never written out. A hand-kept
-- list of 25 ids is the exact fault this probe is measuring -- naming them
-- would make the probe agree with whichever writer was broken.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. which rows are in the band (the reported figure is 158,068) ==='

with rows as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.app_user_id, r.day_key, e.key as track, (e.value)::bigint as n
  from rows r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
),
per_fan as (
  select app_user_id, sum(n) as total, count(distinct day_key) as days
  from plays group by 1
)
select total, days
from per_fan
where total between 120000 and 200000
order by total desc;

\echo ''
\echo '=== 2. that fan, per song: window sum vs the days the column carried anything ==='
\echo '    (first_day far after 2026-06-30 means the column, or its writer, started late)'

with rows as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.app_user_id, r.day_key, e.key as track, (e.value)::bigint as n
  from rows r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
),
per_fan as (select app_user_id, sum(n) as total from plays group by 1),
target as (
  select app_user_id from per_fan
  where total between 150000 and 170000
  order by total desc limit 1
)
select p.track,
       sum(p.n)                                        as window_plays,
       min(p.day_key) filter (where p.n > 0)           as first_day,
       max(p.day_key) filter (where p.n > 0)           as last_day,
       count(*)       filter (where p.n > 0)           as days_with_plays
from plays p join target t on t.app_user_id = p.app_user_id
group by 1
order by 2 desc;

\echo ''
\echo '=== 3. that fan, per month: is any month short? ==='
\echo '    (Last.fm answered error 33 from 2026-12-01 to 2026-12-29 -- a fan who'
\echo '     depends on it should show a December collapse that nothing can repair)'

with rows as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.app_user_id, r.day_key, e.key as track, (e.value)::bigint as n
  from rows r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
),
per_fan as (select app_user_id, sum(n) as total from plays group by 1),
target as (
  select app_user_id from per_fan
  where total between 150000 and 170000
  order by total desc limit 1
)
select left(p.day_key, 7) as month,
       sum(p.n)           as plays,
       count(distinct p.day_key) as days
from plays p join target t on t.app_user_id = p.app_user_id
group by 1 order by 1;

\echo ''
\echo '=== 4. the whole board, per month: is the December dip everyone, or one fan? ==='

with rows as (
  select day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.day_key, (e.value)::bigint as n
  from rows r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
)
select left(day_key, 7) as month, sum(n) as plays, count(distinct day_key) as days
from plays group by 1 order by 1;

\echo ''
\echo '=== 5. board-wide: which track columns are still effectively unwritten? ==='
\echo '    (a column whose window sum is 0 across every fan has no writer, or no'
\echo '     listener; compare against ccety, which is newer than four of them)'

with rows as (
  select day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.day_key, e.key as track, (e.value)::bigint as n
  from rows r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
)
select track,
       sum(n) as window_plays,
       min(day_key) filter (where n > 0) as first_day
from plays group by 1 order by 2 desc;

\echo ''
\echo '=== 6. which sources exist on the board at all, and which the capture reads ==='
\echo '    (capture READERS = lastfm, statsfm, extension, chartsfy. musicat and'
\echo '     listenbrainz are linkable and are NOT read.)'

select source, count(*) as handles, count(distinct app_user_id) as fans
from public.linked_accounts
group by 1 order by 3 desc;

\echo ''
\echo '=== 7. captured wrapped chart rows per source (what the artist/album charts see) ==='

select source, kind, count(*) as rows, sum(plays) as plays,
       count(distinct app_user_id) as fans
from public.wrapped_scrobble_charts
group by 1,2 order by 1,2;

\echo ''
\echo 'done.'
