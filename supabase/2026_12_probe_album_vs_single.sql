-- READ ONLY. "JUMP, new trick and click aren't albums" (owner, 2026-12-29,
-- from the Wrapped's album chart).
--
-- THE QUESTION. The album chart is built from Last.fm's own album strings,
-- and Last.fm calls a single an album because Spotify does: a single IS a
-- release. So the chart lists `JUMP` beside `DEADLINE` -- and JUMP is a TRACK
-- on DEADLINE in our catalogue, so those are the same song's plays split
-- across two rows, not two records.
--
-- `album_type` is stored NOWHERE in this project (checked: not in
-- fetch_artist_streams.py, not in any table), so Spotify's own
-- single/album/compilation flag cannot be read today. What we DO have is the
-- catalogue's own answer to "which release is this song on", which is the rule
-- the owner already chose for albums: "define albums like we have defined them
-- in the spotify catalogue".
--
-- So this asks one thing: for every album name on the live chart, is that name
-- also a SONG title in the catalogue, and if so which release does the
-- catalogue put that song on? A row that answers yes is a single named after
-- its own song, and the answer names where its plays belong.
--
-- NO FAN DATA. Album names are Spotify/Last.fm metadata; the play figures are
-- summed across the whole board. Nothing here is attributable to anybody.
set default_transaction_read_only = on;

\echo '== 1. the chart as it is built today (top 20 by plays, whole board) =='
with chart as (
  select album, sum(plays)::bigint as plays, count(distinct app_user_id) as fans, min(artist) as credited
  from wrapped_scrobble_charts
  where kind = 'album'
  group by 1
)
select album, credited, plays, fans
from chart
order by plays desc
limit 20;

\echo ''
\echo '== 2. WHICH OF THEM ARE SONGS. A chart row whose name matches a track'
\echo '   title in the catalogue is a single; `catalogue_album` is where that'
\echo '   song really lives, i.e. where its plays belong. =='
with chart as (
  select album, sum(plays)::bigint as plays
  from wrapped_scrobble_charts
  where kind = 'album'
  group by 1
),
-- One normaliser, deliberately plain: lower-case, strip everything that is not
-- a letter or a digit. The shipped rule has to use THIS rule, or the figure
-- below is about a rule nobody deployed.
norm as (
  select album, plays, regexp_replace(lower(album), '[^a-z0-9]', '', 'g') as k
  from chart
),
cat as (
  -- The catalogue's artist name travels with it so a title-only match that
  -- landed on the wrong artist is visible rather than inferred. There are
  -- five artists and 231 tracks, so a collision is unlikely -- which is a
  -- reason to print it, not a reason to skip it.
  select distinct
         regexp_replace(lower(t.name), '[^a-z0-9]', '', 'g') as k,
         t.album as catalogue_album,
         a.name  as catalogue_artist
  from artist_tracks t
  join tracked_artists a on a.spotify_artist_id = t.artist_id
  where t.album is not null and t.album <> ''
)
select n.album,
       n.plays,
       c.catalogue_artist,
       c.catalogue_album,
       case
         when c.catalogue_album is null                                  then 'not a song -- a real release'
         when regexp_replace(lower(c.catalogue_album), '[^a-z0-9]', '', 'g') = n.k
                                                                         then 'song and release share a name -- merging is a no-op'
         else                                                                 'SINGLE -- its plays belong to ' || c.catalogue_album
       end as verdict
from norm n
left join cat c on c.k = n.k
order by n.plays desc
limit 30;

\echo ''
\echo '== 3. HOW MUCH WOULD MOVE. The three figures a decision needs: how many'
\echo '   chart rows are singles, what share of all album plays they carry,'
\echo '   and how many of them have a parent release to merge into. =='
with chart as (
  select album, sum(plays)::bigint as plays
  from wrapped_scrobble_charts
  where kind = 'album'
  group by 1
),
norm as (
  select album, plays, regexp_replace(lower(album), '[^a-z0-9]', '', 'g') as k
  from chart
),
cat as (
  select distinct
         regexp_replace(lower(name), '[^a-z0-9]', '', 'g') as k,
         album as catalogue_album
  from artist_tracks
  where album is not null and album <> ''
),
j as (
  select n.*, c.catalogue_album,
         c.catalogue_album is not null
           and regexp_replace(lower(c.catalogue_album), '[^a-z0-9]', '', 'g') <> n.k as is_single
  from norm n left join cat c on c.k = n.k
)
select count(*)                                             as chart_rows,
       count(*) filter (where is_single)                     as singles,
       sum(plays)::bigint                                    as all_plays,
       sum(plays) filter (where is_single)::bigint           as plays_on_singles,
       round(100.0 * coalesce(sum(plays) filter (where is_single), 0) / nullif(sum(plays), 0), 1)
                                                             as pct_on_singles
from j;

\echo ''
\echo '== 4. THE RESIDUAL THIS CANNOT REACH: a single whose song the catalogue'
\echo '   does not carry at all answers NULL above and stays on the chart'
\echo '   looking like an album. These are the chart rows with no catalogue'
\echo '   match of any kind -- real albums and unreachable singles together,'
\echo '   and nothing here tells them apart. =='
with chart as (
  select album, sum(plays)::bigint as plays
  from wrapped_scrobble_charts
  where kind = 'album'
  group by 1
),
norm as (
  select album, plays, regexp_replace(lower(album), '[^a-z0-9]', '', 'g') as k
  from chart
),
cat_album as (
  select distinct regexp_replace(lower(album), '[^a-z0-9]', '', 'g') as k from artist_tracks
  where album is not null and album <> ''
),
cat_track as (
  select distinct regexp_replace(lower(name), '[^a-z0-9]', '', 'g') as k from artist_tracks
)
select n.album, n.plays
from norm n
where n.k not in (select k from cat_album)
  and n.k not in (select k from cat_track)
order by n.plays desc
limit 20;

\echo ''
\echo '== 5. HOW MANY TRACKS EACH RELEASE HOLDS. `album_type` is stored nowhere,'
\echo '   but a release the catalogue carries SEVERAL tracks for is an album or'
\echo '   an EP, and one it carries a single track for is a single. That is the'
\echo '   question sections 2-4 could not answer: `Fallen Angel` is both an EP'
\echo '   and a song, and a name shared by the two is exactly what a standalone'
\echo '   single looks like too. Track count tells them apart with data we'
\echo '   already have.'
\echo '   READ THE LOW COUNTS SCEPTICALLY: artist_tracks is unique on'
\echo '   (artist_id, name) and discovery folds a re-release into the row it'
\echo '   already has, so a song first seen as a single keeps the single name'
\echo '   and never joins its album -- which DEFLATES the album and INFLATES'
\echo '   the single. A 1 here is "the catalogue knows one track", not proof. =='
with cat as (
  select t.album, a.name as artist, count(distinct t.name) as tracks
  from artist_tracks t
  join tracked_artists a on a.spotify_artist_id = t.artist_id
  where t.album is not null and t.album <> ''
  group by 1, 2
),
chart as (
  select album, sum(plays)::bigint as plays
  from wrapped_scrobble_charts where kind = 'album' group by 1
)
select c.album, c.artist, c.tracks, ch.plays,
       case when c.tracks = 1 then 'SINGLE (one track)' else 'album / EP' end as verdict
from cat c
join chart ch
  on regexp_replace(lower(ch.album), '[^a-z0-9]', '', 'g')
   = regexp_replace(lower(c.album),  '[^a-z0-9]', '', 'g')
order by ch.plays desc
limit 30;
