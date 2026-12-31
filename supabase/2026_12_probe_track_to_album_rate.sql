-- READ-ONLY. If the album chart were derived from TRACK rows via the catalogue
-- instead of from captured album strings, how much would the catalogue place?
--
-- WHY THIS DECIDES THE DESIGN. Captured album rows exist only for sources that
-- report an album: the extension and Chartsfy report none at all, and Stats.fm
-- reports only its top 50 (10,222 plays of 31,972). Track rows exist for every
-- source and match the per-song figures. Deriving album <- track through
-- artist_tracks is uniform and complete -- but only if the catalogue can
-- actually place the songs, and a song it cannot place would be DROPPED, which
-- is an undercount of a different shape. So the placement rate is measured
-- before anything is built, weighted by PLAYS and not by distinct titles: a
-- chart is read from the top, and one unplaced heavy song matters more than
-- twenty unplaced rare ones.
set default_transaction_read_only = on;
set statement_timeout = '180s';

-- NO HELPER FUNCTION: `default_transaction_read_only = on` forbids CREATE
-- FUNCTION even for a temporary one -- a temp object is still a write, the
-- same trap the temp-view probe hit. The key is inlined instead, mirroring
-- wrAlbumKey in api/wrapped.js: lowercase, strip all but letters and digits.

\echo '=== 1. board-wide: track-row plays the catalogue can place on an album ==='
with cat as (
  select distinct regexp_replace(lower(trim(coalesce(name,''))), '[^a-z0-9]+', '', 'g') as song_key, album
    from public.artist_tracks
   where album is not null and album <> ''
), t as (
  select w.app_user_id, w.source, w.track, w.plays,
         regexp_replace(lower(trim(coalesce(w.track,''))), '[^a-z0-9]+', '', 'g') as k
    from public.wrapped_scrobble_charts w
   where w.kind = 'track'
)
select count(*)                                              as track_rows,
       sum(t.plays)                                          as track_plays,
       count(*) filter (where cat.album is not null)         as rows_placed,
       sum(t.plays) filter (where cat.album is not null)     as plays_placed,
       round(100.0 * sum(t.plays) filter (where cat.album is not null)
             / nullif(sum(t.plays), 0), 1)                   as pct_plays_placed
  from t left join cat on cat.song_key = t.k;

\echo
\echo '=== 2. the same, per source ==='
with cat as (
  select distinct regexp_replace(lower(trim(coalesce(name,''))), '[^a-z0-9]+', '', 'g') as song_key, album
    from public.artist_tracks where album is not null and album <> ''
), t as (
  select w.source, w.plays, regexp_replace(lower(trim(coalesce(w.track,''))), '[^a-z0-9]+', '', 'g') as k
    from public.wrapped_scrobble_charts w where w.kind = 'track'
)
select t.source,
       sum(t.plays) as track_plays,
       sum(t.plays) filter (where cat.album is not null) as plays_placed,
       round(100.0 * sum(t.plays) filter (where cat.album is not null)
             / nullif(sum(t.plays), 0), 1) as pct
  from t left join cat on cat.song_key = t.k
 group by 1 order by 2 desc;

\echo
\echo '=== 3. the heaviest UNPLACED titles board-wide (what a derive would drop) ==='
with cat as (
  select distinct regexp_replace(lower(trim(coalesce(name,''))), '[^a-z0-9]+', '', 'g') as song_key, album
    from public.artist_tracks where album is not null and album <> ''
), t as (
  select w.track, w.plays, regexp_replace(lower(trim(coalesce(w.track,''))), '[^a-z0-9]+', '', 'g') as k
    from public.wrapped_scrobble_charts w where w.kind = 'track'
)
select t.track, sum(t.plays) as plays
  from t left join cat on cat.song_key = t.k
 where cat.album is null
 group by 1 order by 2 desc limit 20;

\echo
\echo '=== 4. the owner profile: PRESS PLAY and Fallen Angel, derived from tracks ==='
with owner as (
  select distinct app_user_id from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
), cat as (
  select distinct regexp_replace(lower(trim(coalesce(name,''))), '[^a-z0-9]+', '', 'g') as song_key, album
    from public.artist_tracks where album is not null and album <> ''
)
select cat.album, sum(w.plays) as plays_derived
  from public.wrapped_scrobble_charts w
  join owner o on o.app_user_id = w.app_user_id
  join cat on cat.song_key = regexp_replace(lower(trim(coalesce(w.track,''))), '[^a-z0-9]+', '', 'g')
 where w.kind = 'track'
 group by 1 order by 2 desc limit 20;

\echo 'done.'
rollback;
