-- WHICH TRACKED SONGS HAVE A user_daily_counts COLUMN, AND WHICH DO NOT.
--
-- READ-ONLY. Column names and Spotify track ids only -- no fan, no listening.
--
-- Why: the 05:23 UTC run on 2026-12-30 reported
--   "chartsfyRepair":{"error":"column user_daily_counts.v12 does not exist"}
-- repairYesterdayChartsfy() selects `TRACKS.map(t => t.id)` as a column list,
-- so one missing column throws the whole SELECT and the day-end repair -- the
-- pass that recovers the last hour of every UTC day for a Chartsfy fan --
-- does nothing. It is caught and reported in the payload, so the run still
-- goes green.
--
-- Earlier runs read `considered: 0` and no error only because no Chartsfy fan
-- had a figure for yesterday: the function returns before it queries. So an
-- absent error here is NOT evidence the repair works.
set default_transaction_read_only = on;

\echo ''
\echo '== every integer column on user_daily_counts =='
select column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'user_daily_counts'
 order by ordinal_position;

\echo ''
\echo 'done.'
