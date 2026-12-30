-- THE PAGE AND THE TABLE ARE TWO DIFFERENT STORES, AND I HAVE BEEN READING THE
-- WRONG ONE ALL DAY.
--
-- The owner reports blinksunited showing 0 for 29/12 and blackpinkshazam only a
-- few hundred, after at least 4 hours of streaming on each. Every probe I ran
-- read user_daily_counts, which says blinksunited's 29th holds 2,238 -- so I
-- kept reporting the day as repaired.
--
-- But a PAST day on the leaderboard is served by /api/leaderboard-archive from
-- `leaderboard_archive`, a `users` JSON blob FROZEN ONCE at the rollover by
-- archivePeriod() in api/cron-scrobbles.js. Nothing recomputes it from
-- user_daily_counts, so this morning's raw-play restore (11:50) and the Last.fm
-- backfill (13:34) could not reach it. The 29th froze at 00:00 UTC on the 30th,
-- which is hours before either ran -- and the night Pro came back, when fans
-- late in the refresh rotation had not been read yet.
--
-- This compares the two stores for the three accounts the owner named, so the
-- claim is read rather than reasoned about.
--
-- READ-ONLY. Figures only, for accounts the owner named in their own report.
set default_transaction_read_only = on;

with names(u) as (values ('blinksunited'), ('blackpinkshazam'), ('alice9629')),
arch as (
  select a.period_key,
         a.archived_at,
         jsonb_object_keys_count.n_users,
         n.u,
         a.users -> n.u as blob
  from leaderboard_archive a
  cross join names n
  cross join lateral (select count(*) as n_users from jsonb_object_keys(a.users)) jsonb_object_keys_count
  where a.period = 'daily'
    and a.period_key in ('2026-12-28','2026-12-29','2026-12-30')
),
daily as (
  select la.source_username, d.day_key,
         (to_jsonb(d) ->> 'jump')     as st_jump,
         (to_jsonb(d) ->> 'shutdown') as st_shutdown,
         (to_jsonb(d) ->> 'go')       as st_go
  from linked_accounts la
  join user_daily_counts d on d.app_user_id = la.app_user_id::text
  where lower(la.source_username) in (select u from names)
    and d.day_key in ('2026-12-28','2026-12-29','2026-12-30')
)
select a.period_key                                   as day,
       a.u                                            as account,
       a.n_users                                      as users_in_snapshot,
       (a.blob is not null)                           as in_snapshot,
       coalesce(a.blob -> 'scores' ->> 'daily_jump',
                a.blob ->> 'daily_jump', '-')         as archive_jump,
       coalesce(a.blob -> 'scores' ->> 'daily_shutdown',
                a.blob ->> 'daily_shutdown', '-')     as archive_shutdown,
       coalesce(max(d.st_jump),     '(no row)')       as table_jump,
       coalesce(max(d.st_shutdown), '(no row)')       as table_shutdown,
       a.archived_at::text                            as frozen_at
from arch a
left join daily d
  on lower(d.source_username) = a.u and d.day_key = a.period_key
group by 1,2,3,4,5,6,9
order by 1, 2;

rollback;
