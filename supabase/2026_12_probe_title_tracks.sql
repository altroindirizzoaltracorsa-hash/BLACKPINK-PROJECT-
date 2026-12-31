-- READ-ONLY. "Check the other albums for the same title-track issue."
--
-- Board-wide aggregates and Spotify catalogue metadata only -- no handle, no
-- individual's listening. The Actions log is public.
--
-- WHAT THE FIX DOES AND WHERE IT STOPS. A derived (track-named) chart row is
-- placed on a record by, in order: songAlbum (the catalogue says this song is
-- on that release), then the TITLE-TRACK fallback added 2026-12-31 (the song's
-- own name IS a release), then iTunes, else DROPPED. catalogShape counts an
-- album as a "release" only when the catalogue holds >= 2 DISTINCT track names
-- for it -- so the title-track fallback reaches a record only if the catalogue
-- knows at least one OTHER song on it.
--
-- So the question "is any other album still missing its title track" is
-- exactly: which albums does the catalogue hold only ONE track for? Those fall
-- through to iTunes, which is capped at 30 asks per request and can refuse.
set default_transaction_read_only = on;
set statement_timeout = '180s';

\echo '=== 1. catalogue shape: how many albums are REAL releases ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, min(album) as album,
         count(distinct sk) as songs,
         bool_or(sk = ak)   as has_title_track
    from cat group by ak
)
select case when songs >= 2 then 'release (>=2 tracks)' else 'ONE track only' end as kind,
       count(*) as albums,
       count(*) filter (where has_title_track) as with_a_title_track
  from per_album group by 1 order by 1;

\echo
\echo '=== 2. every REAL release and its title track (the fix covers all of these) ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, min(album) as album, count(distinct sk) as songs,
         bool_or(sk = ak) as has_title_track
    from cat group by ak
)
select album, songs,
       case when has_title_track then 'yes -- placed by the fallback' else 'no title track' end as title_track
  from per_album where songs >= 2 order by songs desc, album;

\echo
\echo '=== 3. THE AT-RISK CLASS: albums the catalogue holds ONE track for ==='
\echo '    (not a "release", so their own song can only reach them via iTunes)'
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, min(album) as album, count(distinct sk) as songs from cat group by ak
), plays as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         sum(plays) as plays
    from public.wrapped_scrobble_charts where kind = 'track' group by 1
)
select pa.album, c.song, coalesce(p.plays, 0) as board_wide_plays,
       case when c.sk = pa.ak then 'its own title track' else 'a track under another name' end as note
  from per_album pa
  join cat c on c.ak = pa.ak
  left join plays p on p.sk = c.sk
 where pa.songs = 1
 order by coalesce(p.plays, 0) desc
 limit 40;

\echo
\echo '=== 4. BOARD-WIDE: where every played song lands in the fold ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, count(distinct sk) as songs from cat group by ak
), rel as (
  select ak from per_album where songs >= 2
), song_home as (
  -- one row per song key: does it reach a release, and how
  select c.sk,
         bool_or(c.sk = c.ak and r.ak is not null)                         as is_title_track,
         bool_or(c.sk <> c.ak and r.ak is not null)                        as on_a_release,
         bool_or(r.ak is null)                                             as only_single_rows
    from cat c left join rel r on r.ak = c.ak
   group by c.sk
), plays as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         sum(plays) as plays, count(*) as rows_
    from public.wrapped_scrobble_charts where kind = 'track' group by 1
)
select case
         when sh.sk is null                     then 'd. NOT IN THE CATALOGUE -- dropped'
         when sh.on_a_release                   then 'a. placed by songAlbum'
         when sh.is_title_track                 then 'b. placed by the TITLE-TRACK fallback'
         else                                        'c. own single only -- needs iTunes'
       end as outcome,
       count(*) as distinct_songs,
       sum(p.plays) as board_wide_plays,
       round(100.0 * sum(p.plays) / sum(sum(p.plays)) over (), 1) as pct
  from plays p left join song_home sh on sh.sk = p.sk
 group by 1 order by 1;

\echo
\echo '=== 5. the heaviest songs that need iTunes, or that nothing can place ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, count(distinct sk) as songs from cat group by ak
), rel as (select ak from per_album where songs >= 2),
song_home as (
  select c.sk, min(c.song) as song, min(c.album) as album,
         bool_or(r.ak is not null) as reaches_release
    from cat c left join rel r on r.ak = c.ak group by c.sk
), plays as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         min(track) as spelled, sum(plays) as plays
    from public.wrapped_scrobble_charts where kind = 'track' group by 1
)
select p.spelled as scrobbled_as,
       coalesce(sh.album, '(not in the catalogue)') as catalogue_album,
       p.plays
  from plays p left join song_home sh on sh.sk = p.sk
 where sh.sk is null or sh.reaches_release = false
 order by p.plays desc limit 30;

\echo
\echo '=== 6. how much of each release IS its title track (what the fix restored) ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak,
         name as song, album
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (
  select ak, min(album) as album, count(distinct sk) as songs from cat group by ak
), plays as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         sum(plays) as plays
    from public.wrapped_scrobble_charts where kind = 'track' group by 1
), joined as (
  select pa.album, pa.ak,
         sum(coalesce(p.plays,0))                                        as release_plays,
         sum(coalesce(p.plays,0)) filter (where c.sk = pa.ak)            as title_track_plays
    from per_album pa join cat c on c.ak = pa.ak
    left join plays p on p.sk = c.sk
   where pa.songs >= 2
   group by pa.album, pa.ak
)
select album, release_plays, title_track_plays,
       case when release_plays > 0
            then round(100.0 * title_track_plays / release_plays, 1) else null end as pct_of_record
  from joined where release_plays > 0
 order by title_track_plays desc limit 25;
