-- WHAT HAPPENED TO 29 DECEMBER?
--
-- Reported by the owner, 2026-12-30: "yesterday streams. Blinksunited misses
-- entirely from 29/12, blackpinkshazam has VERY LOW streams, and i think my
-- account is under counted as well. I'm sure i streamed with all 3 yesterday.
-- So I'm sure our works on scrobblers and dedupes and duplicates messed
-- everything up."
--
-- THREE CANDIDATES, AND THEY HAVE OPPOSITE FIXES, so the point of this file is
-- to tell them apart rather than to pick the most recent change:
--
--  1. OVER-DEDUP. LFM_DEDUP has defaulted ON since 2026-12-28, and Last.fm Pro
--     came back on 2026-12-29 -- so 29/12 is THE FIRST DAY the Last.fm<->
--     extension dedup could fire at all. A 15s tolerance against an extension
--     side that pools every Spotify account a fan runs is exactly the shape
--     CLAUDE.md warns drops real plays. Partly checked already: the 12:01 run
--     fired it for ONE fan and dropped 100 plays, so it is not obviously
--     eating the board -- but one run is not five days.
--  2. THE MIDNIGHT CACHE FAULT AND ITS CLEANUP. The Stats.fm 'today' cache key
--     bug was reported at 00:10 UTC on 2026-12-29, bu_today_floor_v1 -> v2
--     landed, and ?action=clear-today was applied THAT DAY (2 rows, 254 plays).
--     A clear zeroes a row and lets the recompute refill it -- if a source was
--     unreachable during the recompute, the row stays low.
--  3. NOTHING NEW AT ALL: a row is simply missing because the fan was never
--     reached (115 refreshed of ~216 on the last run, 78 accounts skipped).
--
-- READ-ONLY. The three accounts named below are named because the OWNER named
-- them in their own report and asked about them specifically; everything else
-- is aggregate. No other handle is printed.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. board-wide, per day: is 29/12 short against its neighbours? ==='

with r as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-12-20'
),
plays as (
  select r.app_user_id, r.day_key, (e.value)::bigint as n
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
)
select day_key,
       sum(n)                                        as plays,
       count(distinct app_user_id)                   as rows_total,
       count(distinct app_user_id) filter (where n > 0) as rows_nonzero
from plays group by 1 order by 1;

\echo ''
\echo '=== 2. the extension saw these plays. did the daily store? ==='
\echo '    (extension_scrobbles is OUR table and is the only per-play ground'
\echo '     truth we hold. After the 2026-12-30 backfill the store should be'
\echo '     >= the extension everywhere, so a deficit here means the backfill'
\echo '     did not cover that day.)'

with ext as (
  select to_char((listened_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day_key,
         count(*) as ext_plays,
         count(distinct app_user_id) as ext_fans
  from public.extension_scrobbles
  where track_id is not null and listened_at >= timestamptz '2026-12-20 00:00:00+00'
  group by 1
),
r as (
  select day_key, to_jsonb(u) as j
  from public.user_daily_counts u where day_key >= '2026-12-20'
),
store as (
  select r.day_key, sum((e.value)::bigint) as store_plays
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
  group by 1
)
select coalesce(ext.day_key, store.day_key) as day_key,
       ext.ext_plays, ext.ext_fans, store.store_plays
from ext full join store on store.day_key = ext.day_key
order by 1;

\echo ''
\echo '=== 3. the three accounts the owner named, 26/12 -> 30/12 ==='
\echo '    (a missing line for a day means NO ROW AT ALL for that fan that day,'
\echo '     which is a different fault from a row reading low)'

with target as (
  select id, username from public.profiles
  where lower(username) in ('blinksunited', 'blackpinkshazam', '_demibandwout', 'demibandwout')
),
r as (
  select u.app_user_id, u.day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where u.day_key >= '2026-12-26'
),
plays as (
  select r.app_user_id, r.day_key, sum((e.value)::bigint) as n
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
  group by 1, 2
)
select t.username, p.day_key, p.n as store_plays
from target t left join plays p on p.app_user_id = t.id
order by 1, 2;

\echo ''
\echo '=== 3b. ... and whether those three even have a profile row ==='
\echo '    (an account the owner names that is not here is named something else'
\echo '     in profiles, so section 3 says nothing about it)'

select username, id is not null as has_id
from public.profiles
where lower(username) in ('blinksunited', 'blackpinkshazam', '_demibandwout', 'demibandwout')
order by 1;

\echo ''
\echo '=== 4. their own raw plays, from the tables we own ==='

with target as (
  select id, username from public.profiles
  where lower(username) in ('blinksunited', 'blackpinkshazam', '_demibandwout', 'demibandwout')
)
select t.username,
       to_char((e.listened_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day_key,
       count(*) as extension_plays
from target t join public.extension_scrobbles e on e.app_user_id::text = t.id
where e.listened_at >= timestamptz '2026-12-26 00:00:00+00'
group by 1, 2 order by 1, 2;

\echo ''
\echo '=== 5. which sources each of the three has linked ==='

with target as (
  select id, username from public.profiles
  where lower(username) in ('blinksunited', 'blackpinkshazam', '_demibandwout', 'demibandwout')
)
select t.username, la.source, count(*) as handles
from target t left join public.linked_accounts la on la.app_user_id::text = t.id
group by 1, 2 order by 1, 2;

\echo ''
\echo '=== 6. the biggest 29/12 drops board-wide, anonymised ==='
\echo '    (a row far below BOTH its 28/12 and its 30/12 is the shape a one-day'
\echo '     fault makes; a row low on every day is just a quiet fan)'

with r as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u where day_key between '2026-12-27' and '2026-12-30'
),
plays as (
  select r.app_user_id, r.day_key, sum((e.value)::bigint) as n
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
  group by 1, 2
),
piv as (
  select app_user_id,
         max(n) filter (where day_key = '2026-12-28') as d28,
         max(n) filter (where day_key = '2026-12-29') as d29,
         max(n) filter (where day_key = '2026-12-30') as d30
  from plays group by 1
)
select coalesce(d28, -1) as dec28, coalesce(d29, -1) as dec29, coalesce(d30, -1) as dec30
from piv
where coalesce(d28,0) + coalesce(d30,0) > 200
  and coalesce(d29, 0) * 4 < (coalesce(d28,0) + coalesce(d30,0))
order by (coalesce(d28,0) + coalesce(d30,0)) desc
limit 25;

\echo ''
\echo '=== 7. how many rows exist per day, and how many fans are in none ==='

select day_key, count(*) as rows
from public.user_daily_counts
where day_key >= '2026-12-24'
group by 1 order by 1;

\echo ''
\echo 'done.'
