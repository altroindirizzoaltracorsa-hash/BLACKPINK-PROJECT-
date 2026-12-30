-- FOLLOW-UP TO 2026_12_probe_wrapped_undercount.sql, which established that
-- nine tracked songs carry almost no history in user_daily_counts (every one
-- of them first_day 2026-12-30, the day the writer was fixed) while the same
-- fan's badges page reports tens of thousands of all-time plays for them.
--
-- Two things left to settle, and only one of them is a number:
--
--   A. HOW BIG is the hole, measured over the SAME WINDOW rather than against
--      an all-time figure that covers years the project did not exist for.
--      wrapped_scrobble_charts is windowed per fan and per song, from four
--      sources, so it can answer that where the all-time integers cannot.
--
--   B. WHICH ALBUM NAMES the chart is carrying, because the owner reports
--      "DEADLINE" and "DEADLINE - EP" as two rows and two singles charted as
--      albums. The filter works on these exact strings, so guessing them is
--      how a fix gets written against names nobody has.
--
-- READ-ONLY, AGGREGATES ONLY. No handle, no app_user_id, no username. Album
-- and track names are release metadata, and the community album chart already
-- publishes them.
set default_transaction_read_only = on;

\echo ''
\echo '=== A1. the nine songs, this fan, over the SAME window the Wrapped uses ==='
\echo '    (user_daily_counts holds ~108 plays of these in total for this fan;'
\echo '     whatever the captured charts say is what the window figure is short by)'

with rows as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.app_user_id, (e.value)::bigint as n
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
select c.source,
       lower(c.track) as track,
       sum(c.plays)   as window_plays
from public.wrapped_scrobble_charts c
join target t on t.app_user_id = c.app_user_id::text
where c.kind = 'track'
  and (lower(c.track) like 'flower%'
    or lower(c.track) like 'solo%'
    or lower(c.track) like 'toxic till the end%'
    or lower(c.track) like 'rockstar%'
    or lower(c.track) like 'v12%'
    or lower(c.track) like 'cobra%'
    or lower(c.track) like 'tarantino%'
    or lower(c.track) like 'cut u off%'
    or lower(c.track) like 'sweat%')
group by 1,2
order by 3 desc;

\echo ''
\echo '=== A2. same fan: every captured track row, per source, totalled ==='
\echo '    (the denominator for A1, and it shows which sources carry this fan)'

with rows as (
  select app_user_id, day_key, to_jsonb(u) as j
  from public.user_daily_counts u
  where day_key >= '2026-06-30'
),
plays as (
  select r.app_user_id, (e.value)::bigint as n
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
select c.source, c.kind, count(*) as rows, sum(c.plays) as plays,
       min(c.window_from) as window_from, max(c.window_to) as window_to
from public.wrapped_scrobble_charts c
join target t on t.app_user_id = c.app_user_id::text
group by 1,2 order by 1,2;

\echo ''
\echo '=== B1. the album names the community chart is built from (top 40 pooled) ==='
\echo '    (this is what wrAlbumsOnly sees; the " - EP" / " - Single" store suffix'
\echo '     and a bracketed single are both invisible to an exact-name lookup)'

select album, sum(plays) as plays, count(distinct source) as sources
from public.wrapped_scrobble_charts
where kind = 'album'
group by 1
order by 2 desc
limit 40;

\echo ''
\echo '=== B2. how many distinct album strings carry a store suffix at all? ==='

select case
         when album ~* '\s-\s(ep|single)\s*$' then 'has - EP / - Single suffix'
         when album ~ '[([]'                  then 'has a bracket'
         else 'plain'
       end as shape,
       count(distinct album) as names,
       sum(plays)            as plays
from public.wrapped_scrobble_charts
where kind = 'album'
group by 1 order by 3 desc;

\echo ''
\echo '=== B3. the catalogue side: does artist_tracks know these as songs? ==='
\echo '    (wrAlbumsOnly only drops a chart row it can recognise as a song)'

select name, album
from public.artist_tracks
where lower(name) like 'leave with me%'
   or lower(name) like 'goals%'
   or lower(name) like 'jump%'
   or lower(name) like 'flower%'
order by name
limit 30;

\echo ''
\echo 'done.'
