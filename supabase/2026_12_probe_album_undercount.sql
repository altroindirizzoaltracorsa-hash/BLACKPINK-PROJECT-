-- READ-ONLY. Why does the Wrapped album chart read far below the per-song
-- figures on /badges?
--
-- Reported 2026-12-31: PRESS PLAY ~5.9k and Fallen Angel ~5k on the album
-- chart, while /badges shows SaWaDiKa alone over 10k, Tarantino ~4k, Fallen
-- Angel over 10k and Less Than a Lover over 5k.
--
-- THREE CANDIDATES, and they have different fixes, so they are separated here
-- rather than argued about:
--   (a) SOURCE COVERAGE. The album chart is built from wrapped_scrobble_charts
--       kind='album', which only exists for sources that REPORT an album --
--       Last.fm, Stats.fm, ListenBrainz. extension_scrobbles and
--       chartsfy_scrobbles store no album string at all, so a fan whose plays
--       come mostly through those contributes almost nothing to it.
--   (b) WINDOW. /badges shows ALL TIME per song; the Wrapped covers 30 June
--       onward. Part of any gap is simply the two measuring different spans.
--   (c) CAPTURE COMPLETENESS. The ListenBrainz reader had a one-page-per-account
--       bug until tonight and the capture has not been re-run since.
--
-- Aggregates and the owner's own accounts only.
set default_transaction_read_only = on;
set statement_timeout = '180s';

\echo '=== 1. the owner profiles ==='
with owner as (
  select distinct app_user_id from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(o.app_user_id::text, 8) as profile,
       string_agg(distinct la.source, ', ' order by la.source) as sources
  from owner o join public.linked_accounts la on la.app_user_id = o.app_user_id
 group by 1;

\echo
\echo '=== 2. CAPTURED ALBUM ROWS per source (what the album chart is built from) ==='
with owner as (
  select distinct app_user_id from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select w.source, w.kind, count(*) as rows, sum(w.plays) as plays
  from public.wrapped_scrobble_charts w join owner o on o.app_user_id = w.app_user_id
 group by 1,2 order by 1,2;

\echo
\echo '=== 3. the album rows the chart actually sees, biggest first ==='
with owner as (
  select distinct app_user_id from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select w.album, w.source, sum(w.plays) as plays
  from public.wrapped_scrobble_charts w join owner o on o.app_user_id = w.app_user_id
 where w.kind = 'album'
 group by 1,2 order by 3 desc limit 25;

\echo
\echo '=== 4. the PRESS PLAY and Fallen Angel songs: captured TRACK rows per source ==='
with owner as (
  select distinct app_user_id from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select lower(w.track) as track, w.source, sum(w.plays) as plays
  from public.wrapped_scrobble_charts w join owner o on o.app_user_id = w.app_user_id
 where w.kind = 'track'
   and (w.track ilike 'sawadika%' or w.track ilike 'tarantino%' or w.track ilike 'v12%'
     or w.track ilike 'cobra%' or w.track ilike 'cut u off%' or w.track ilike 'sweat%'
     or w.track ilike 'fallen angel%' or w.track ilike 'heaven%'
     or w.track ilike 'less than a lover%')
 group by 1,2 order by 3 desc limit 40;

\echo
\echo '=== 5. THE CONTROL: the same songs from user_daily_counts, IN THE WINDOW ==='
\echo '    (this is every source summed -- what /badges-style counting gives)'
with owner as (
  select distinct app_user_id::text as app_user_id from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select sum(d.sawadika) as sawadika, sum(d.tarantino) as tarantino, sum(d.v12) as v12,
       sum(d.cobra) as cobra, sum(d.cutuoff) as cutuoff, sum(d.sweat) as sweat,
       sum(d.sawadika + d.tarantino + d.v12 + d.cobra + d.cutuoff + d.sweat) as press_play_total
  from public.user_daily_counts d join owner o on o.app_user_id = d.app_user_id
 where d.day_key >= '2026-06-30';

with owner as (
  select distinct app_user_id::text as app_user_id from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select sum(d.fallenangel) as fallenangel, sum(d.heaven) as heaven, sum(d.ltal) as ltal,
       sum(d.fallenangel + d.heaven + d.ltal) as fallen_angel_ep_total
  from public.user_daily_counts d join owner o on o.app_user_id = d.app_user_id
 where d.day_key >= '2026-06-30';

\echo
\echo '=== 6. ALL TIME for the same songs, from the latest board snapshot ==='
\echo '    (what /badges shows -- a whole listening life, not the Wrapped window)'
select (u.value -> 'scores' ->> 'overall_sawadika')   as sawadika,
       (u.value -> 'scores' ->> 'overall_tarantino')  as tarantino,
       (u.value -> 'scores' ->> 'overall_v12')        as v12,
       (u.value -> 'scores' ->> 'overall_cobra')      as cobra,
       (u.value -> 'scores' ->> 'overall_cutuoff')    as cutuoff,
       (u.value -> 'scores' ->> 'overall_sweat')      as sweat,
       (u.value -> 'scores' ->> 'overall_fallenangel') as fallenangel,
       (u.value -> 'scores' ->> 'overall_heaven')     as heaven,
       (u.value -> 'scores' ->> 'overall_ltal')       as ltal
  from public.leaderboard_archive a
  cross join lateral jsonb_each(a.users) u
 where a.period = 'daily' and a.period_key = '2026-12-30'
   and (u.value ->> 'username') = 'alice9629';

\echo 'done.'
rollback;
