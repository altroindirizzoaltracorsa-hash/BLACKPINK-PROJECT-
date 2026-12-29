-- READ-ONLY. Why the JUMP card sits at 115 while the browser adds to 81.
--
-- PRIVACY: this repo is public, so Actions logs are public. It prints COUNTS
-- and FIGURES only -- never a handle, an email, a user id or a display name.
-- Rows are identified by their value, which is what the question is about.
--
-- day_key is TEXT ('YYYY-MM-DD'), not a date -- comparing it to ::date raises
-- "operator does not exist: text = date".
set default_transaction_read_only = on;

\set today '''2026-12-29'''

\echo '=== user_daily_counts: todays JUMP values, biggest first ==='
-- A row reading 115 means the card is showing a STORED figure, and the
-- question becomes who wrote it and when. A biggest of ~81 means the card is
-- not reading this table at all and the floor lives somewhere else.
select jump, shutdown, ddududu, go,
       updated_at at time zone 'utc' as updated_utc
  from user_daily_counts
 where day_key = :today
   and coalesce(jump,0) > 0
 order by jump desc
 limit 8;

\echo ''
\echo '=== shape of todays rows ==='
select count(*)                                      as rows_today,
       count(*) filter (where coalesce(jump,0) > 0)  as rows_with_jump,
       max(jump)                                     as max_jump,
       sum(jump)                                     as sum_jump,
       min(updated_at at time zone 'utc')            as oldest_write_utc,
       max(updated_at at time zone 'utc')            as newest_write_utc
  from user_daily_counts
 where day_key = :today;

\echo ''
\echo '=== written before or after the 08:45 UTC clear? ==='
-- A row still carrying a pre-clear timestamp was never cleared. One written
-- after it was recomputed, so its value is what the sources really add up to.
select count(*) filter (where updated_at < timestamptz '2026-12-29 08:45+00') as before_clear,
       count(*) filter (where updated_at >= timestamptz '2026-12-29 08:45+00') as after_clear
  from user_daily_counts
 where day_key = :today;
