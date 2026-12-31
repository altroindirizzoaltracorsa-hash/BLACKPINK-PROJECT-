-- READ-ONLY. Fallen Angel reads 8,898 on the owner's Wrapped album chart while
-- the per-song figures imply ~14k. Which source contributes what, and does the
-- EP's third track reach it at all?
--
-- The catalogue holds the Fallen Angel EP with TWO of its three tracks -- the
-- lead single `Less than a Lover` keeps the single's name and never joins it
-- (artist_tracks is unique on (artist_id, name) and discovery folds a
-- re-release into the row it already has). So LTAL can only reach the EP
-- through the iTunes tier, and if that tier did not place it, its plays sit on
-- a record of their own and the EP is short by exactly them.
set default_transaction_read_only = on;
set statement_timeout = '120s';

\echo '=== 1. what the catalogue thinks the Fallen Angel EP holds ==='
select album, name from public.artist_tracks
 where album ilike 'Fallen Angel%' or name ilike 'Less than a Lover%'
    or name ilike 'Fallen Angel%' or name ilike 'Heaven%'
 order by album, name;

\echo
\echo '=== 2. captured ALBUM rows naming it, per source ==='
select source, album, sum(plays) as plays
  from public.wrapped_scrobble_charts
 where app_user_id = 'be1c2f49-be30-4444-88d5-e95425cba01e'
   and kind = 'album'
   and (album ilike 'Fallen Angel%' or album ilike 'Less than a Lover%')
 group by 1,2 order by 3 desc;

\echo
\echo '=== 3. TRACK rows for its three songs, per source ==='
select source, lower(track) as track, sum(plays) as plays
  from public.wrapped_scrobble_charts
 where app_user_id = 'be1c2f49-be30-4444-88d5-e95425cba01e'
   and kind = 'track'
   and (track ilike 'Fallen Angel%' or track ilike 'Heaven%'
     or track ilike 'Less than a Lover%')
 group by 1,2 order by 3 desc;

\echo
\echo '=== 4. the per-source maximum the chart should be taking ==='
\echo '    (captured naming the EP  vs  derived = its catalogue-known songs)'
with cap as (
  select source, sum(plays) as cap_plays
    from public.wrapped_scrobble_charts
   where app_user_id = 'be1c2f49-be30-4444-88d5-e95425cba01e'
     and kind = 'album' and album ilike 'Fallen Angel%'
   group by 1
), der as (
  select source, sum(plays) as der_plays
    from public.wrapped_scrobble_charts
   where app_user_id = 'be1c2f49-be30-4444-88d5-e95425cba01e'
     and kind = 'track'
     and (track ilike 'Fallen Angel%' or track ilike 'Heaven%')
   group by 1
)
select coalesce(cap.source, der.source) as source,
       coalesce(cap_plays, 0) as captured,
       coalesce(der_plays, 0) as derived,
       greatest(coalesce(cap_plays,0), coalesce(der_plays,0)) as taken
  from cap full join der on der.source = cap.source
 order by 4 desc;

\echo 'done.'
rollback;
