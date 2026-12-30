-- MY OWN EARLIER PROBE USED THE WRONG COLUMN.
-- 2026_12_backfill_daily_from_raw.sql buckets extension plays by `listened_at`
-- (the instant the play STARTED, which is what the extension stamps), while my
-- reconciliation probe bucketed by `created_at` (the instant we received the
-- row). They are different columns and they put a play in different UTC days,
-- so "279 rows on the 27th" was a statement about arrival, not about listening,
-- and it is NOT what a restore sees.
--
-- The owner's report is that they streamed with the extension on 29 December on
-- all three accounts, and the stored figure for that day collapsed ~94% against
-- the 27th-28th while the (wrongly bucketed) raw counts did not. This asks the
-- right column.
--
-- Section A: this fan, per listening day, raw rows vs what the store holds.
-- Section B: board-wide rows per listening day, to see whether
--            extension_scrobbles has a retention cliff at all -- because if it
--            does, a day that fell off it cannot be restored by anything, and
--            if it does not, then a short day is a short day.
--
-- READ-ONLY. Counts only, for the one account the owner named themselves.
set default_transaction_read_only = on;

with fan as (
  select distinct la.app_user_id as uid_uuid, la.app_user_id::text as uid
  from linked_accounts la
  where lower(la.source_username) = 'blackpinkshazam'
),
by_listened as (
  select to_char((e.listened_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day_key,
         count(*)                                          as rows_all,
         count(*) filter (where e.track_id is not null)     as rows_tracked,
         count(*) filter (where e.track_id = 'jump')        as raw_jump,
         count(*) filter (where e.track_id = 'shutdown')    as raw_shutdown,
         count(*) filter (where e.track_id = 'flower')      as raw_flower,
         count(distinct e.spotify_account)                  as accounts
  from extension_scrobbles e
  where e.app_user_id in (select uid_uuid from fan)
    and e.listened_at >= timestamptz '2026-12-24 00:00:00+00'
  group by 1
),
stored as (
  select d.day_key,
         (to_jsonb(d) ->> 'jump')     as st_jump,
         (to_jsonb(d) ->> 'shutdown') as st_shutdown,
         (to_jsonb(d) ->> 'flower')   as st_flower
  from user_daily_counts d
  where d.app_user_id in (select uid from fan)
    and d.day_key >= '2026-12-24'
)
select 'A: THIS FAN, BY listened_at' as section,
       coalesce(b.day_key, s.day_key)        as day,
       coalesce(b.rows_all::text, '-')       as raw_rows,
       coalesce(b.rows_tracked::text, '-')   as raw_tracked,
       coalesce(b.raw_jump::text, '-')       as raw_jump,
       coalesce(s.st_jump, '-')              as stored_jump,
       coalesce(b.raw_shutdown::text, '-')   as raw_shutdown,
       coalesce(s.st_shutdown, '-')          as stored_shutdown,
       coalesce(b.raw_flower::text, '-')     as raw_flower,
       coalesce(s.st_flower, '-')            as stored_flower,
       coalesce(b.accounts::text, '-')       as accounts
from by_listened b
full outer join stored s on s.day_key = b.day_key
order by 2;

rollback;
