-- READ-ONLY. Why the JUMP card sits at 115 while the browser adds to 81.
--
-- PRIVACY: this repo is public, so Actions logs are public. It prints COUNTS
-- and FIGURES only -- never a handle, an email, a user id or a display name.
-- Rows are identified by their value, which is what the question is about.
set default_transaction_read_only = on;

\echo '=== today (UTC) ==='
select (now() at time zone 'utc')::date as utc_today;

\echo ''
\echo '=== user_daily_counts: todays JUMP values, biggest first ==='
-- If a row here reads 115 then the card is reading a stored figure, and the
-- question becomes who wrote it. If the biggest is ~81 then the card is NOT
-- reading this table and the floor lives somewhere else.
select jump, shutdown, ddududu, go,
       chartsfy_counts,
       updated_at at time zone 'utc' as updated_utc
  from user_daily_counts
 where day_key = (now() at time zone 'utc')::date
   and coalesce(jump,0) > 0
 order by jump desc
 limit 8;

\echo ''
\echo '=== how many rows, and when were they last written ==='
select count(*)                             as rows_today,
       count(*) filter (where coalesce(jump,0) > 0) as rows_with_jump,
       max(jump)                            as max_jump,
       sum(jump)                            as sum_jump,
       min(updated_at at time zone 'utc')   as oldest_write_utc,
       max(updated_at at time zone 'utc')   as newest_write_utc
  from user_daily_counts
 where day_key = (now() at time zone 'utc')::date;

\echo ''
\echo '=== was anything written BEFORE the clear (08:45 UTC)? ==='
-- A row still carrying a pre-clear timestamp was never cleared; a row written
-- after it was recomputed, and its value is what the sources really add to.
select count(*) filter (where updated_at < (current_date + time '08:45') at time zone 'utc') as written_before_clear,
       count(*) filter (where updated_at >= (current_date + time '08:45') at time zone 'utc') as written_after_clear
  from user_daily_counts
 where day_key = (now() at time zone 'utc')::date;
