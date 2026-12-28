-- READ-ONLY. Can a "most played album" be assembled from scrobbles by joining
-- a played TITLE onto artist_tracks.album?
--
-- The owner's question, 2026-12-17: "since we know what album a song belongs
-- to, can't we just put the pieces of the puzzle together?" The pieces are
-- real -- fetch_artist_streams.py fills `album` and `album_release_date` from
-- Spotify's own metadata every day -- so this probe asks the two things that
-- decide whether the join can be trusted, BEFORE anything is built on it.
--
--   1. HOW FULL IS THE COLUMN? It was added by a later ALTER, so rows written
--      before it could still be null. A null album does not read as "unknown"
--      at a consumer, it reads as the song not counting -- the same confident
--      zero this repo keeps recording.
--
--   2. HOW AMBIGUOUS IS THE MAPPING? One song sits on a single, an album, a
--      deluxe and a Japanese version, each its own Spotify id with its own
--      album string. "Which album does this scrobble belong to" therefore has
--      several right answers and we pick one by rule. That rule only matters
--      in proportion to how many titles are ambiguous, and nobody has counted.
--
-- Aggregates only: track and album names are this catalogue's own public
-- metadata, not anyone's listening, but no fan, user id or play count appears.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. is `album` actually filled? (per tracked artist) ==='
select
  coalesce(ta.name, at.artist_id)                                as artist,
  count(*)                                                       as tracks,
  count(at.album)                                                as with_album,
  round(100.0 * count(at.album) / nullif(count(*), 0), 1)        as pct_album,
  count(at.album_release_date)                                   as with_date,
  count(distinct at.album)                                       as albums
from artist_tracks at
left join tracked_artists ta on ta.spotify_artist_id = at.artist_id
group by 1
order by tracks desc;

\echo ''
\echo '=== 2. the same figures for the whole catalogue ==='
select
  count(*)                                                 as tracks,
  count(album)                                             as with_album,
  round(100.0 * count(album) / nullif(count(*), 0), 1)     as pct_album,
  count(distinct album)                                    as distinct_albums,
  count(*) filter (where album is null)                    as album_null
from artist_tracks;

\echo ''
\echo '=== 3. HOW AMBIGUOUS IS THE JOIN? one normalised title -> N albums ==='
\echo '--- (the join is on a TITLE STRING, so this is the size of the rule) ---'
with norm as (
  select at.artist_id,
         lower(regexp_replace(at.name, '[^a-zA-Z0-9]', '', 'g')) as key,
         at.album
    from artist_tracks at
   where at.album is not null
), per_title as (
  select artist_id, key, count(distinct album) as albums
    from norm group by 1, 2
)
select
  count(*)                                                      as titles,
  count(*) filter (where albums = 1)                            as one_album,
  count(*) filter (where albums > 1)                            as several,
  round(100.0 * count(*) filter (where albums > 1)
        / nullif(count(*), 0), 1)                               as pct_ambiguous,
  max(albums)                                                   as worst
from per_title;

\echo ''
\echo '=== 4. the ambiguous ones, so the rule is chosen against real cases ==='
with norm as (
  select at.artist_id,
         lower(regexp_replace(at.name, '[^a-zA-Z0-9]', '', 'g')) as key,
         min(at.name) as any_name,
         at.album,
         min(at.album_release_date) as rel
    from artist_tracks at
   where at.album is not null
   group by 1, 2, 4
)
select any_name                       as title,
       count(*)                       as albums,
       count(rel)                     as albums_with_a_date,
       string_agg(album, ' | ' order by rel nulls last) as releases
  from norm
 group by artist_id, key, any_name
having count(*) > 1
 order by count(*) desc, title
 limit 25;

\echo ''
\echo '=== 5. can the tie-break rule even run? (needs a release date) ==='
select
  count(*)                                                  as tracks_with_album,
  count(album_release_date)                                 as also_with_date,
  round(100.0 * count(album_release_date)
        / nullif(count(*), 0), 1)                           as pct_datable
from artist_tracks
where album is not null;

\echo ''
\echo 'done.'
