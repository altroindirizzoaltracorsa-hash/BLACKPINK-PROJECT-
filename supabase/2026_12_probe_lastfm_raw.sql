-- READ-ONLY. Did the raw Last.fm store actually capture the window?
--
--   Apply SQL  ->  file: supabase/2026_12_probe_lastfm_raw.sql
--
-- AGGREGATES ONLY. This table is every fan's listening history, play by play,
-- and the Actions log is public -- so this prints counts, percentages, dates and
-- an hour histogram, and never a handle, a fan id, a song title or one person's
-- figures. Same rule as every other probe in this directory.
set default_transaction_read_only = on;

\echo '=== 0. DISK -- this is the largest table in the project by an order of magnitude ==='
-- Worth reading BEFORE the row counts: Supabase bills and caps database size,
-- and nothing else here comes close. For scale, the whole of extension_scrobbles
-- is 246k rows. A projection from a part-finished sweep is the useful figure,
-- so bytes-per-row is printed rather than left to be divided out.
select pg_size_pretty(pg_total_relation_size('lastfm_scrobbles'))      as total,
       pg_size_pretty(pg_relation_size('lastfm_scrobbles'))            as heap,
       pg_size_pretty(pg_indexes_size('lastfm_scrobbles'))             as indexes,
       (pg_total_relation_size('lastfm_scrobbles')
        / nullif((select count(*) from lastfm_scrobbles), 0))          as bytes_per_row,
       pg_size_pretty(pg_database_size(current_database()))            as whole_database;

\echo ''
\echo '=== 1. SIZE AND REACH ==='
select count(*)                                   as plays,
       count(distinct app_user_id)                as fans,
       count(distinct handle)                     as handles,
       min(played_at)::date                       as earliest,
       max(played_at)::date                       as latest
from lastfm_scrobbles;

\echo ''
\echo '=== 2. PER MONTH -- a month that is short is a month the read missed ==='
-- The window opens 2026-06-30, so June is ONE DAY by construction and reading
-- it as a collapse is the mistake to avoid here.
select to_char(played_at, 'YYYY-MM')              as month,
       count(*)                                   as plays,
       count(distinct app_user_id)                as fans,
       round(100.0 * count(*) filter (where album is not null) / nullif(count(*), 0), 1)
                                                  as album_pct
from lastfm_scrobbles
group by 1 order by 1;

\echo ''
\echo '=== 3. WHAT THE AGGREGATES THREW AWAY ==='
-- track_id NULL = not one of the 25 campaign songs. Those plays reached NO dated
-- store before this table: backfill_lastfm_daily.mjs drops them at `if (!id)
-- continue`. This figure is the whole reason the table exists, so if it is near
-- zero something is resolving at ingest that should not be.
select count(*) filter (where track_id is not null) as campaign_plays,
       count(*) filter (where track_id is null)     as other_plays,
       round(100.0 * count(*) filter (where track_id is null) / nullif(count(*), 0), 1)
                                                    as other_pct,
       count(*) filter (where album is not null)    as with_album,
       round(100.0 * count(*) filter (where album is not null) / nullif(count(*), 0), 1)
                                                    as album_pct,
       count(*) filter (where track_mbid is not null) as with_track_mbid,
       count(*) filter (where artist_mbid is not null) as with_artist_mbid
from lastfm_scrobbles;

\echo ''
\echo '=== 4. TIME OF DAY -- unanswerable from user_daily_counts, which is the point ==='
-- The day-level store reduced every play to a UTC date. If this comes back flat
-- across 24 hours, the timestamps are not real; a real fandom has a shape.
select extract(hour from played_at)::int           as utc_hour,
       count(*)                                    as plays,
       round(100.0 * count(*) / nullif(sum(count(*)) over (), 0), 1) as pct
from lastfm_scrobbles
group by 1 order by 1;

\echo ''
\echo '=== 5. SAME SECOND, SAME SONG -- the reason occurrence is in the key ==='
-- Every row here is a play a key without `occurrence` would have silently
-- dropped. Zero is a legitimate answer; a crash on insert would have been the
-- alternative, so this is the column earning or not earning its place.
select count(*)                                    as rows_beyond_the_first,
       count(distinct (app_user_id, handle, played_at)) as colliding_instants,
       max(occurrence)                             as deepest
from lastfm_scrobbles
where occurrence > 0;

\echo ''
\echo '=== 6. PER-HANDLE DEPTH, as a distribution and never as a list ==='
-- A handle at exactly 200 x N plays is a page boundary, i.e. a read that stopped
-- rather than finished. The max is what to compare against MAX_PAGES.
select count(*)                                    as handles,
       min(plays)                                  as fewest,
       round(avg(plays))                           as mean,
       percentile_cont(0.5) within group (order by plays)::int as median,
       max(plays)                                  as most
from (select handle, count(*) as plays from lastfm_scrobbles group by 1) t;

\echo ''
\echo '=== 7. CROSS-CHECK AGAINST THE AGGREGATE STORE ==='
-- user_daily_counts holds the campaign songs only, summed across a fan's
-- handles, as a HIGH-WATER MARK merged from every source -- so it should sit AT
-- OR ABOVE the campaign plays here, never below. Below means this read saw
-- something the daily backfill did not, which is worth knowing; far above is
-- normal (the extension and Stats.fm feed it too).
with raw as (
  select played_at::date as day, count(*) as campaign_plays
  from lastfm_scrobbles where track_id is not null group by 1
)
select r.day, r.campaign_plays
from raw r
order by r.day desc
limit 10;
