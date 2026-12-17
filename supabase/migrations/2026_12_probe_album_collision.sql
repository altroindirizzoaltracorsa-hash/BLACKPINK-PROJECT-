-- READ-ONLY. Decided 2026-12-17: define albums as the Spotify catalogue
-- already defines them -- `artist_tracks.album`, Spotify's own metadata, with
-- no exclusion list of ours. This replaces the studio/live/deluxe marker list
-- written an hour earlier, which deleted JENNIE's Ruby outright.
--
-- Before dropping that list there is exactly ONE way Spotify's own labelling
-- could mislead a play-driven chart, and it is worth measuring rather than
-- reasoning about:
--
--   DOES A LIVE OR JP TRACK SHARE A STUDIO TRACK'S TITLE? artist_tracks is
--   unique (artist_id, name) and discovery dedupes on NORMALISED title, so if
--   the live cut of DDU-DU DDU-DU were titled identically to the studio cut,
--   one row would win and carry ONE album -- and every studio play of that song
--   would resolve to whichever release happened to survive. That is the only
--   mechanism by which a 15-track live record could absorb plays nobody gave
--   it. If the titles differ (Spotify usually suffixes them), each resolves to
--   its own release and the chart simply reports what people played.
--
-- The earlier worry -- "five live albums hold more tracks than BORN PINK, so
-- they will outrank it" -- was read off a TRACK COUNT, which is not what drives
-- the chart. Plays drive it. A 15-track live album nobody listens to scores
-- zero. That concern was an artefact of reading the wrong quantity.
--
-- Catalogue metadata only. No fan, user id or play count.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. does any normalised title appear on more than one release? ==='
\echo '--- 0 rows = every played title resolves to exactly one album ---'
with norm as (
  select artist_id,
         lower(regexp_replace(name, '[^a-zA-Z0-9]', '', 'g')) as key,
         min(name) as any_name,
         count(distinct album) as albums,
         string_agg(distinct album, ' | ') as releases
    from artist_tracks
   where album is not null
   group by 1, 2
)
select any_name as title, albums, releases
  from norm where albums > 1
 order by albums desc, title;

\echo ''
\echo '=== 2. how are the live/JP cuts actually titled? ==='
\echo '--- if they carry their own suffix they cannot collide with studio ---'
select at.name as track, at.album
  from artist_tracks at
 where at.album ~* 'live|tour|jp ver|japanese version'
 order by at.album, at.name
 limit 30;

\echo ''
\echo '=== 3. do the famous songs sit on one release each? ==='
select at.name as track,
       count(distinct at.album) as releases,
       string_agg(distinct at.album, ' | ') as which
  from artist_tracks at
 where at.album is not null
   and lower(regexp_replace(at.name, '[^a-zA-Z0-9]', '', 'g')) in (
     'ddududdudu','killthislove','howyoulikethat','lovesickgirls',
     'prettysavage','boombayah','asifitsyourlast','jump','shutdown'
   )
 group by 1 order by 2 desc, 1;

\echo ''
\echo 'done.'
