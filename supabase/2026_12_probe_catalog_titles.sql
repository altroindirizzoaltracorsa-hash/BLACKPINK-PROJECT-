-- READ ONLY. Dumps the canonical catalogue so a Chartsfy/Last.fm title can be
-- joined against it OUTSIDE the database.
--
-- WHY THIS EXISTS. CLAUDE.md records the album chart's one open question as
-- "the resolution rate": `artist_tracks.album` is 100% populated (231 tracks,
-- 69 releases, zero collisions), but that measures the CATALOGUE. What
-- fraction of the titles a fan actually PLAYS resolves to one of these rows is
-- untested -- and Chartsfy hands us Last.fm's spelling while this column holds
-- Spotify's. That join is the worst axis in this project: Power Trip was 46%
-- short, eight LISA tracks read zero on one capital letter, and the `also:`
-- lists exist for nothing else.
--
-- So this prints the catalogue side only. The played side comes from
-- `/api/chartsfy-auth?overlap=1&titles=1` (admin), and the two are joined in
-- the session, with the repo's own `trackKey()` doing the normalising rather
-- than a fresh rule invented for the occasion.
--
-- NO FAN DATA. This table is the artist catalogue -- song titles and album
-- names off Spotify's own metadata. It holds nothing about anybody's
-- listening, so there is nothing here to redact.
set default_transaction_read_only = on;

\echo '== catalogue size, and album coverage =='
select count(*)                                               as tracks,
       count(*) filter (where album is null or album = '')     as no_album,
       count(distinct album)                                   as releases,
       count(distinct artist_id)                               as artists
from artist_tracks;

\echo ''
\echo '== every canonical track, with its release =='
-- Ordered by artist then title so the output is diffable between runs.
select artist_id, name, album
from artist_tracks
order by artist_id, name;
