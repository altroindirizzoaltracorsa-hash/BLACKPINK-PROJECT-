-- DROP lastfm_scrobbles, 2026-12-31, on the owner's decision.
--
--   Apply SQL  ->  file: supabase/2026_12_drop_lastfm_scrobbles.sql
--
-- WHY. The raw Last.fm backfill took this project from ~336 MB to 1081 MB,
-- against Supabase's Free Plan limit of 500 MB, and they emailed about it. An
-- over-limit project can be restricted to read-only -- which tonight, on the
-- Recap's launch night with the final Wrapped capture due at 00:02 UTC, would
-- freeze the hourly cron, the leaderboard and the capture itself.
--
-- MEASURED, so that the next person does not try to shrink their way out of it:
--
--     everything EXCEPT lastfm_scrobbles   336 MB   (comfortably under 500)
--     lastfm_scrobbles                     745 MB   at 1,983,388 rows
--                                          = 378 MB heap + 367 MB indexes
--
-- The two optional indexes were already dropped (2026_12_shrink_...sql) and it
-- only bought 108 MB. THE FREE PLAN CANNOT HOLD RAW PLAY-LEVEL DATA AT THIS
-- SCALE at any index configuration: ~190 bytes of raw text per play is ~378 MB
-- of heap for 2M rows on its own, and that is only ~28% of the six-month
-- window. There is no arrangement that fits 6.3M plays in 164 MB of headroom.
--
-- WHAT IS *NOT* LOST, which is the whole reason this was the cheap decision:
--   * The plays are still on Last.fm. The subscription runs to ~29 January, and
--     user.getRecentTracks takes from/to, so the capture can be redone in full
--     any time before then.
--   * The backfill is idempotent (ON CONFLICT DO NOTHING on the natural key),
--     so a redo costs only the reads -- nothing has to be unwound first.
--   * Everything the site and the Recap actually read is untouched:
--     user_daily_counts, wrapped_scrobble_charts, leaderboard_archive,
--     extension_scrobbles, chartsfy_scrobbles. No published figure moves.
--   * The table definition, the backfill, its 36 checks and the chunked sweep
--     all stay in the repo. supabase/lastfm_scrobbles.sql recreates it as it
--     was; this file is the undo for one night, not a retraction of the design.
--
-- BEFORE RE-RUNNING THIS CAPTURE, CHECK THE PLAN AND THE HEADROOM FIRST. That
-- is the mistake this file exists because of: the scope was projected from a
-- row count and the plan was INFERRED from the project already being over its
-- limit -- which is evidence of being over a limit, not of being on a bigger
-- one.
drop table if exists lastfm_scrobbles;

\echo ''
\echo '=== AFTER ==='
select pg_size_pretty(pg_database_size(current_database())) as whole_database,
       500 - (pg_database_size(current_database()) / 1024 / 1024) as mb_under_free_limit;

\echo ''
\echo '=== LARGEST TABLES NOW ==='
select relname                                        as table_name,
       pg_size_pretty(pg_total_relation_size(c.oid))  as total
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc
limit 8;
