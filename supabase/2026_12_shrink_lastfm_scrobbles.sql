-- EMERGENCY SHRINK of lastfm_scrobbles, 2026-12-31.
--
--   Apply SQL  ->  file: supabase/2026_12_shrink_lastfm_scrobbles.sql
--
-- WHY. The raw Last.fm backfill pushed the project past the Free Plan's 500MB
-- and Supabase emailed about it. Measured at the time of writing:
--
--     lastfm_scrobbles   853 MB total  =  333 MB heap + 520 MB INDEXES
--     whole database    1189 MB        (so ~336 MB was everything else)
--
-- The indexes are LARGER THAN THE DATA, and two of the three are for reads
-- that do not exist yet -- nothing in the site, the API or any script queries
-- this table; it was created hours ago as a store for a 2027 recap. So they are
-- the cheapest space in the project to give back, and the only thing lost is
-- that a future artist-chart query will seqscan until the index is recreated.
--
-- WHAT IS DELIBERATELY KEPT:
--   * every ROW. The 513,293 non-campaign plays in here reached no dated store
--     before tonight and cannot be fetched again once the Last.fm subscription
--     lapses. Dropping an index is reversible with one statement; dropping the
--     plays is not.
--   * the UNIQUE CONSTRAINT. It is what makes the backfill's ON CONFLICT DO
--     NOTHING work, i.e. what makes an interrupted run resumable and a re-run
--     free. Without it the writer is rejected outright (42P10) and a resume
--     would duplicate every row it re-read.
begin;

-- (artist, played_at) -- built for a dated artist/album chart that is not
-- written yet. Recreate it the day something actually reads this table.
drop index if exists lastfm_scrobbles_artist_idx;

-- (app_user_id, played_at) -- built so one fan's whole history across all their
-- handles could be walked in a time range. Same story: no reader yet. The
-- unique constraint's own index still serves lookups prefixed by
-- (app_user_id, handle, played_at), so a per-handle walk is unaffected.
drop index if exists lastfm_scrobbles_user_played_idx;

commit;

-- Dropping an index frees its space immediately; the heap is untouched because
-- no rows were deleted, so no VACUUM FULL is needed (and VACUUM FULL takes an
-- ACCESS EXCLUSIVE lock, which would stall the live site's own tables' autovac
-- worker for the duration -- not something to run casually at a deadline).
\echo ''
\echo '=== AFTER ==='
select pg_size_pretty(pg_total_relation_size('lastfm_scrobbles')) as lastfm_total,
       pg_size_pretty(pg_relation_size('lastfm_scrobbles'))       as heap,
       pg_size_pretty(pg_indexes_size('lastfm_scrobbles'))        as indexes,
       (select count(*) from lastfm_scrobbles)                     as rows_kept,
       pg_size_pretty(pg_database_size(current_database()))        as whole_database;

\echo ''
\echo '=== THE REST OF THE PROJECT, largest first -- what else is on the bill ==='
select relname                                        as table_name,
       pg_size_pretty(pg_total_relation_size(c.oid))  as total,
       pg_size_pretty(pg_indexes_size(c.oid))         as indexes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc
limit 15;
