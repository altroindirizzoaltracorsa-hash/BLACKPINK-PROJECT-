-- READ-ONLY. The coverage probe came back perfect -- 231 tracks, 100% with an
-- album, 0% of titles mapping to more than one album -- and a perfect result is
-- the moment to ask WHY rather than to proceed.
--
-- The answer is that artist_tracks is `unique (artist_id, name)` with a
-- `source_track_ids[]` array: fetch_artist_streams.py already collapses the
-- single, the album cut, the deluxe and the JP version into ONE canonical row
-- by normalised title. So the ambiguity this repo warned about did not turn out
-- to be absent -- it was resolved upstream, by a rule chosen for counting
-- STREAMS, which is not the same question as "which album is this play from".
--
-- That leaves one thing that decides whether an album chart is worth drawing,
-- and it is not coverage:
--
--   IS A "69 ALBUMS" LIST ACTUALLY ALBUMS? If the canonical row for a famous
--   song points at its SINGLE release rather than the record it lives on, then
--   a most-played-album chart ranks single releases against albums -- JUMP's
--   own single beating BORN PINK -- which is a chart nobody wants and which
--   looks like a bug rather than a definition.
--
-- Catalogue metadata only. No fan, user id or play count.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. how big is each album, in tracks we actually hold? ==='
\echo '--- a pile of 1-track "albums" means singles are competing with LPs ---'
with per_album as (
  select at.album,
         count(*)                     as tracks,
         min(at.album_release_date)   as released,
         count(distinct at.artist_id) as artists
    from artist_tracks at
   where at.album is not null
   group by 1
)
select
  count(*)                                         as albums,
  count(*) filter (where tracks = 1)               as one_track,
  count(*) filter (where tracks between 2 and 4)   as two_to_four,
  count(*) filter (where tracks >= 5)              as five_plus,
  round(100.0 * count(*) filter (where tracks = 1)
        / nullif(count(*), 0), 1)                  as pct_one_track
from per_album;

\echo ''
\echo '=== 2. every album, largest first — read the names ==='
select at.album                               as album,
       coalesce(ta.name, at.artist_id)        as artist,
       count(*)                               as tracks,
       min(at.album_release_date)             as released
  from artist_tracks at
  left join tracked_artists ta on ta.spotify_artist_id = at.artist_id
 where at.album is not null
 group by 1, 2
 order by count(*) desc, min(at.album_release_date);

\echo ''
\echo '=== 3. where do the CAMPAIGN songs say they live? ==='
\echo '--- these eight are the ones a fan would recognise on a chart ---'
select at.name                      as track,
       coalesce(ta.name, at.artist_id) as artist,
       at.album                     as album,
       at.album_release_date        as released,
       array_length(at.source_track_ids, 1) as ids_folded
  from artist_tracks at
  left join tracked_artists ta on ta.spotify_artist_id = at.artist_id
 where lower(regexp_replace(at.name, '[^a-zA-Z0-9]', '', 'g')) in (
   'jump','shutdown','dddudddu','ddududdudu','go','flower','solo',
   'toxictilltheend','rockstar'
 )
 order by 2, 1;

\echo ''
\echo 'done.'
