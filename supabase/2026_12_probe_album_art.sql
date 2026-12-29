-- Can the Wrapped's album cards carry covers? -- READ ONLY, 2026-12-29
--
-- `.wr-album img` is already styled and `wrAlbumCards` already renders
-- `a.art` when the payload carries one. Nothing sets it. So the only open
-- question is whether a cover can be RESOLVED for the albums the chart
-- actually shows, and that is a join between two different naming worlds:
--
--   the chart's album names come from LAST.FM   (what fans scrobbled)
--   `artist_tracks.album_art_url` comes from SPOTIFY (what the catalogue holds)
--
-- `fetch_artist_streams.py` has been writing the largest Spotify album image
-- into `artist_tracks.album_art_url` every day, so if the names line up this
-- costs no external call, no key and no rate limit -- strictly better than
-- asking Last.fm or iTunes per album. If they do NOT line up, the covers have
-- to come from somewhere else, and this is the measurement that decides it.
--
-- A RATE IS NOT THE ANSWER ON ITS OWN. A chart is read from the top, so an
-- unmatched album at rank 1 matters and twenty unmatched at the tail do not.
-- Hence section 3 reports coverage WEIGHTED BY PLAYS and section 4 names the
-- biggest misses rather than counting them.
--
-- Album and artist names are published on the page already, and every play
-- figure here is pooled across the whole board. No handle, id or per-fan
-- figure is selected: this log is public.

set local default_transaction_read_only = on;

\echo
\echo '=== 1. what the catalogue holds ==='
select
  count(*)                                         as track_rows,
  count(distinct album)                            as distinct_albums,
  count(distinct album) filter (where album_art_url is not null) as albums_with_art,
  count(*) filter (where album_art_url is null)     as track_rows_without_art
from artist_tracks;

\echo
\echo '=== 2. a sample of the catalogue album names + whether art is present ==='
select
  album,
  count(*)                                   as tracks,
  (max(album_art_url) is not null)           as has_art
from artist_tracks
where album is not null
group by album
order by tracks desc, album
limit 25;

\echo
\echo '=== 3. coverage of the pooled album chart, by rows AND by plays ==='
-- Exact match first, then a looser one that drops a trailing parenthetical
-- or bracketed suffix, because `Sun Showers (From "The Angry Birds Movie 3")`
-- and `Ruby (The Complete Collection)` are the shapes most likely to differ
-- between the two sources. The two columns are reported SEPARATELY: if the
-- loose rule buys nothing, it should not be built.
with chart as (
  select album, artist, sum(plays)::bigint as plays
    from wrapped_scrobble_charts
   where kind = 'album' and coalesce(album, '') <> ''
   group by album, artist
),
cat as (
  select
    lower(btrim(regexp_replace(album, '\s+', ' ', 'g')))                       as k_exact,
    lower(btrim(regexp_replace(regexp_replace(album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) as k_loose,
    max(album_art_url)                                                         as art
  from artist_tracks
  where album is not null and album_art_url is not null
  group by 1, 2
),
j as (
  select
    c.album, c.artist, c.plays,
    (select art from cat where cat.k_exact = lower(btrim(regexp_replace(c.album, '\s+', ' ', 'g'))) limit 1) as art_exact,
    (select art from cat where cat.k_loose = lower(btrim(regexp_replace(regexp_replace(c.album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) limit 1) as art_loose
  from chart c
)
select
  count(*)                                                        as chart_albums,
  count(*) filter (where art_exact is not null)                   as matched_exact,
  count(*) filter (where art_exact is null and art_loose is not null) as matched_only_loose,
  count(*) filter (where coalesce(art_exact, art_loose) is null)  as unmatched,
  sum(plays)                                                      as plays_total,
  sum(plays) filter (where art_exact is not null)                 as plays_matched_exact,
  sum(plays) filter (where coalesce(art_exact, art_loose) is not null) as plays_matched_either,
  round(100.0 * sum(plays) filter (where coalesce(art_exact, art_loose) is not null)
        / nullif(sum(plays), 0), 1)                               as pct_plays_covered
from j;

\echo
\echo '=== 4. the top 30 of the pooled chart, with the verdict per row ==='
-- This is the list the page actually draws from, so a miss here is a card
-- with a blank sleeve. The names are what Last.fm handed us, verbatim.
with chart as (
  select album, artist, sum(plays)::bigint as plays
    from wrapped_scrobble_charts
   where kind = 'album' and coalesce(album, '') <> ''
   group by album, artist
),
cat as (
  select
    lower(btrim(regexp_replace(album, '\s+', ' ', 'g')))                       as k_exact,
    lower(btrim(regexp_replace(regexp_replace(album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) as k_loose,
    max(album_art_url)                                                         as art
  from artist_tracks
  where album is not null and album_art_url is not null
  group by 1, 2
)
select
  c.album,
  c.artist,
  c.plays,
  case
    when (select 1 from cat where cat.k_exact = lower(btrim(regexp_replace(c.album, '\s+', ' ', 'g'))) limit 1) is not null then 'exact'
    when (select 1 from cat where cat.k_loose = lower(btrim(regexp_replace(regexp_replace(c.album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) limit 1) is not null then 'loose'
    else 'NO COVER'
  end as cover
from chart c
order by c.plays desc
limit 30;

\echo
\echo '=== 5. the biggest misses, which is where a second source would be needed ==='
with chart as (
  select album, sum(plays)::bigint as plays
    from wrapped_scrobble_charts
   where kind = 'album' and coalesce(album, '') <> ''
   group by album
),
cat as (
  select
    lower(btrim(regexp_replace(album, '\s+', ' ', 'g')))                       as k_exact,
    lower(btrim(regexp_replace(regexp_replace(album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) as k_loose
  from artist_tracks
  where album is not null and album_art_url is not null
  group by 1, 2
)
select c.album, c.plays
from chart c
where (select 1 from cat where cat.k_exact = lower(btrim(regexp_replace(c.album, '\s+', ' ', 'g'))) limit 1) is null
  and (select 1 from cat where cat.k_loose = lower(btrim(regexp_replace(regexp_replace(c.album, '\s*[\(\[].*$', ''), '\s+', ' ', 'g'))) limit 1) is null
order by c.plays desc
limit 20;
