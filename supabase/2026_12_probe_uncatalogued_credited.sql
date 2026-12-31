-- READ-ONLY. Board-wide aggregates and catalogue metadata only.
--
-- 2026_12_probe_title_tracks.sql §4 put 337,534 plays across 20,675 distinct
-- songs in "NOT IN THE CATALOGUE". That figure is NOT what it reads as: it
-- counted every track row in wrapped_scrobble_charts, and the capture stores a
-- fan's WHOLE chart, so most of those 20,675 are other artists the album chart
-- never considers. scrobbleCharts filters on wrCreditedTo first.
--
-- A percentage over the wrong denominator is exactly the "quoted figure whose
-- population nobody checked" this repo keeps paying for, so the credited split
-- is measured here instead of inferred.
--
-- The artist filter is an APPROXIMATION of wrCreditedTo: whole-segment match on
-- the five names. It cannot drop a row the real rule would keep (every string
-- wrCreditedTo matches contains one of these names), so the credited figure
-- below is an upper bound, and `LiSA` -- the Japanese singer, a different
-- person -- is excluded case-sensitively exactly as WR_NOT_OURS does.
set default_transaction_read_only = on;
set statement_timeout = '180s';

\echo '=== credited track rows only: where they land in the fold ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,'')) ), '[^a-z0-9]+','','g')  as sk,
         regexp_replace(lower(trim(coalesce(album,''))), '[^a-z0-9]+','','g')  as ak
    from public.artist_tracks
   where coalesce(album,'') <> '' and coalesce(name,'') <> ''
), per_album as (select ak, count(distinct sk) as songs from cat group by ak),
rel as (select ak from per_album where songs >= 2),
song_home as (
  select c.sk,
         bool_or(c.sk <> c.ak and r.ak is not null) as on_a_release,
         bool_or(c.sk =  c.ak and r.ak is not null) as is_title_track
    from cat c left join rel r on r.ak = c.ak group by c.sk
), credited as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         sum(plays) as plays
    from public.wrapped_scrobble_charts
   where kind = 'track'
     and artist !~ '(^|[,&/|])\s*LiSA\s*($|[,&/|])'
     and artist ~* '(^|[,&/|•·+]|\s)(blackpink|jisoo|jennie|ros[eé]|lisa)($|[,&/|•·+]|\s)'
   group by 1
)
select case when sh.sk is null       then 'd. NOT IN THE CATALOGUE -- dropped'
            when sh.on_a_release     then 'a. placed by songAlbum'
            when sh.is_title_track   then 'b. placed by the TITLE-TRACK fallback'
            else                          'c. own single only -- needs iTunes' end as outcome,
       count(*) as distinct_songs,
       sum(c.plays) as credited_plays,
       round(100.0 * sum(c.plays) / sum(sum(c.plays)) over (), 1) as pct
  from credited c left join song_home sh on sh.sk = c.sk
 group by 1 order by 1;

\echo
\echo '=== the heaviest CREDITED songs the catalogue does not know at all ==='
with cat as (
  select regexp_replace(lower(trim(coalesce(name,''))), '[^a-z0-9]+','','g') as sk
    from public.artist_tracks where coalesce(name,'') <> ''
), credited as (
  select regexp_replace(lower(trim(coalesce(track,''))), '[^a-z0-9]+','','g') as sk,
         min(track) as spelled, min(artist) as credit, sum(plays) as plays
    from public.wrapped_scrobble_charts
   where kind = 'track'
     and artist !~ '(^|[,&/|])\s*LiSA\s*($|[,&/|])'
     and artist ~* '(^|[,&/|•·+]|\s)(blackpink|jisoo|jennie|ros[eé]|lisa)($|[,&/|•·+]|\s)'
   group by 1
)
select c.spelled as scrobbled_as, c.credit, c.plays
  from credited c where not exists (select 1 from cat where cat.sk = c.sk)
 order by c.plays desc limit 25;
