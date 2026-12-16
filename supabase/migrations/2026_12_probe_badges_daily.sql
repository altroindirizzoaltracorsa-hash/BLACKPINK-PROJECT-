-- READ-ONLY probe: does the per-day archive the BADGES PAGE reads carry today's
-- Chartsfy-derived counts?
--
-- Why this exists. `daily_addicted` on the Redis leaderboard rose by exactly the
-- 17 plays Chartsfy reported, so the cron's arithmetic is right. But the badges
-- grid is NOT served from the board: it calls /api/user-week, which reads the
-- Supabase table `user_daily_counts`, keyed on `app_user_id`. Those are two
-- different stores and only one of them has been measured. A figure that is
-- right in one store and absent from the other looks, from the phone, exactly
-- like "it is not counting".
--
-- Two specific failure modes this can tell apart, which no amount of reading the
-- code settles:
--   1. the row is written under the RECOVERY key `user_<display name>` because
--      the fan's owner id did not resolve. cron-scrobbles.js says in its own
--      comment that those rows "are never read back into the live leaderboard or
--      the badges history (both key off the owner id / UUID)". So the count
--      exists, is correct, and is unreachable from the page.
--   2. the row is keyed on a UUID that is not the one the phone is signed in as.
--      Then 0 is the honest answer for that account and nothing is broken.
--
-- Read-only by Postgres, not by good intentions.
set default_transaction_read_only = on;

\timing off
\pset pager off

\echo '=== today (UTC) ==='
select to_char(now() at time zone 'utc', 'YYYY-MM-DD') as utc_day,
       to_char(now() at time zone 'utc', 'HH24:MI')    as utc_time;

\echo ''
\echo '=== user_daily_counts: today, aggregates ==='
select
  count(*)                                              as rows_today,
  count(*) filter (where app_user_id like 'user\_%')     as recovery_keyed,
  count(*) filter (where app_user_id not like 'user\_%') as uuid_keyed,
  count(*) filter (where coalesce(addicted,0) > 0)       as addicted_nonzero,
  coalesce(max(addicted),0)                              as addicted_max,
  coalesce(sum(addicted),0)                              as addicted_sum
from user_daily_counts
where day_key = to_char(now() at time zone 'utc', 'YYYY-MM-DD');

\echo ''
\echo '=== the same aggregates for YESTERDAY, for scale ==='
select
  count(*)                                        as rows_yday,
  count(*) filter (where coalesce(addicted,0) > 0) as addicted_nonzero,
  coalesce(sum(addicted),0)                        as addicted_sum
from user_daily_counts
where day_key = to_char((now() - interval '1 day') at time zone 'utc', 'YYYY-MM-DD');

\echo ''
\echo '=== every fan holding a chartsfy link, and their row today ==='
-- Ids are masked to 8 characters: enough to correlate two rows in this output,
-- not enough to be an identifier in a public Actions log.
select
  left(la.app_user_id::text, 8) || '…'              as app_user_masked,
  la.source_username                                as chartsfy_account,
  to_char(la.created_at at time zone 'utc',
          'YYYY-MM-DD HH24:MI')                     as linked_at_utc,
  (udc.app_user_id is not null)                     as has_row_today,
  coalesce(udc.addicted, -1)                        as addicted_today,
  coalesce(udc.flower,   -1)                        as flower_today,
  coalesce(udc.jump,     -1)                        as jump_today
from linked_accounts la
left join user_daily_counts udc
  on udc.app_user_id = la.app_user_id::text
 and udc.day_key = to_char(now() at time zone 'utc', 'YYYY-MM-DD')
where la.source = 'chartsfy'
order by la.created_at;

\echo ''
\echo '=== is there a RECOVERY-keyed row today carrying addicted? ==='
-- If the count landed here instead, it is correct and unreachable from /badges.
select app_user_id, addicted, jump
from user_daily_counts
where day_key = to_char(now() at time zone 'utc', 'YYYY-MM-DD')
  and app_user_id like 'user\_%'
  and coalesce(addicted,0) > 0
order by addicted desc
limit 10;

\echo ''
\echo '=== top addicted rows today (ids masked) ==='
select left(app_user_id, 8) || '…' as app_user_masked, addicted, jump, flower
from user_daily_counts
where day_key = to_char(now() at time zone 'utc', 'YYYY-MM-DD')
order by addicted desc nulls last
limit 8;
