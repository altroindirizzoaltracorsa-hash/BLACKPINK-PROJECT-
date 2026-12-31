-- READ-ONLY. Can leaderboard_archive restore the rows tonight's Stats.fm
-- backfill overwrote?
--
-- The archive is a `users` jsonb blob frozen ONCE per day at ~23:53 by
-- archivePeriod(). Nothing tonight touched it, so it is an independent copy of
-- the same daily figures. If it carries app_user_id (or can be joined to one)
-- and its daily_* values exceed what is stored now, a greatest() restore puts
-- the damaged rows back WITHOUT lowering anything.
set default_transaction_read_only = on;
set statement_timeout = '180s';

\echo '=== 1. does a user blob carry app_user_id? (keys of one entry) ==='
select a.period_key,
       (select string_agg(k, ', ' order by k)
          from jsonb_object_keys(u.value) k
         where k like '%user%' or k like '%id%' or k = 'username') as id_like_keys,
       (select count(*) from jsonb_object_keys(u.value)) as n_fields
  from public.leaderboard_archive a
  cross join lateral (select value from jsonb_each(a.users) limit 1) u
 where a.period = 'daily' and a.period_key = '2026-11-22';

\echo
\echo '=== 2. archive coverage across the damaged window ==='
select count(*) as daily_snapshots,
       min(period_key) as first_day, max(period_key) as last_day,
       sum((select count(*) from jsonb_object_keys(users))) as total_user_entries
  from public.leaderboard_archive
 where period = 'daily' and period_key between '2026-06-30' and '2026-12-30';

\echo
\echo '=== 3. THE TEST: for rows tonight lowered, what does the archive hold? ==='
\echo '    (jump only, as a representative column; app_user_id joined via the blob)'
with dmg as (
  select app_user_id, day_key, jump as jump_now
    from public.user_daily_counts
   where updated_at >= timestamptz '2026-12-31 04:25:00+00'
     and day_key >= '2026-06-30'
), arch as (
  select a.period_key as day_key,
         u.value ->> 'app_user_id' as app_user_id,
         (u.value ->> 'daily_jump')::numeric as jump_arch
    from public.leaderboard_archive a
    cross join lateral jsonb_each(a.users) u
   where a.period = 'daily'
     and a.period_key between '2026-06-30' and '2026-12-30'
)
select count(*)                                            as damaged_rows,
       count(arch.jump_arch)                               as matched_in_archive,
       sum(case when arch.jump_arch > dmg.jump_now then 1 else 0 end) as archive_is_higher,
       sum(greatest(coalesce(arch.jump_arch, 0) - dmg.jump_now, 0))   as jump_recoverable
  from dmg left join arch
    on arch.app_user_id = dmg.app_user_id and arch.day_key = dmg.day_key;

\echo
\echo '=== 4. the owner profile, the same days as the damage probe ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select d.day_key,
       d.jump as jump_now,
       (a.users -> (select k from jsonb_object_keys(a.users) k
                     where (a.users -> k ->> 'app_user_id') = d.app_user_id limit 1)
          ->> 'daily_jump') as jump_archived
  from public.user_daily_counts d
  join owner o on o.app_user_id = d.app_user_id
  left join public.leaderboard_archive a
    on a.period = 'daily' and a.period_key = d.day_key
 where d.day_key between '2026-11-20' and '2026-11-26'
 order by d.day_key;

\echo 'done.'
rollback;
