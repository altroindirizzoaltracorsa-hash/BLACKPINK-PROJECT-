-- RESTORE user_daily_counts FROM leaderboard_archive.
--
-- WHY. On 2026-12-31 the Stats.fm day-level backfill OVERWROTE combined
-- all-sources daily figures with single-source ones. lib/daily_merge.mjs
-- readExisting() batched 50 fans across a 184-day window with no .range(), and
-- PostgREST caps a select at 1000 rows -- so ~4,500 stored rows came back
-- INVISIBLE, `prev` was null, Math.max(0, n) returned the backfilling source's
-- own count, and the upsert replaced the stored total with it. One fan's Recap
-- went 159,906 -> 80,814; their 2026-11-22 reads jump=17 where it was 91.
--
-- WHY THIS IS A CLEAN RESTORE AND NOT A RECONSTRUCTION. leaderboard_archive is
-- a `users` jsonb blob frozen ONCE per day by archivePeriod(), and nothing in
-- the backfill touches it. Each entry carries `appUserId` AND a `scores` object
-- holding every daily_<track> -- i.e. an independent copy of exactly the
-- columns that were overwritten -- for 183 days covering 2026-06-30..12-30.
--
-- IT CAN ONLY RAISE. Every column is written greatest(stored, archived), so a
-- row the backfill did NOT damage cannot move, and a row whose live figure has
-- since grown past the snapshot keeps the larger live figure. Re-running is a
-- no-op.
--
-- THE ARCHIVE IS A FLOOR, NOT A CEILING: it freezes at ~23:53, so a day the
-- cron raised after the snapshot is restored to the snapshot and not to its
-- final value. That is a bounded shortfall on the last minutes of a day, and it
-- is the honest direction -- against losing the whole combined figure.
--
-- COLUMNS ARE READ FROM THE TABLE, never hand-listed. A hand-kept list of 25
-- track ids is what made the Chartsfy day-end repair a no-op for its whole life.
--
-- DRY BY DEFAULT: the last line is `rollback`. Change it to `commit` to apply.
set statement_timeout = '600s';
begin;

\echo '=== BEFORE: rows that are BELOW their own archived snapshot ==='
with cols as (
  select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer','bigint','smallint','numeric')
     and column_name not in ('id')
), arch as (
  select a.period_key as day_key,
         (u.value ->> 'appUserId') as app_user_id,
         u.value -> 'scores'       as scores
    from public.leaderboard_archive a
    cross join lateral jsonb_each(a.users) u
   where a.period = 'daily'
     and a.period_key between '2026-06-30' and '2026-12-30'
     and (u.value ->> 'appUserId') is not null
), cmp as (
  select d.app_user_id, d.day_key, c.column_name,
         coalesce((to_jsonb(d) ->> c.column_name)::numeric, 0)              as now_v,
         coalesce((arch.scores ->> ('daily_' || c.column_name))::numeric, 0) as arch_v
    from public.user_daily_counts d
    join arch on arch.app_user_id = d.app_user_id and arch.day_key = d.day_key
    cross join cols c
)
select count(*) filter (where arch_v > now_v)                as columns_below_archive,
       count(distinct (app_user_id, day_key))
         filter (where arch_v > now_v)                       as rows_to_raise,
       count(distinct app_user_id) filter (where arch_v > now_v) as fans_affected,
       sum(greatest(arch_v - now_v, 0))                      as plays_to_restore
  from cmp;

\echo
\echo '=== BEFORE: the owner profiles ==='
with arch as (
  select a.period_key as day_key, (u.value ->> 'appUserId') as app_user_id, u.value -> 'scores' as scores
    from public.leaderboard_archive a cross join lateral jsonb_each(a.users) u
   where a.period = 'daily' and a.period_key between '2026-06-30' and '2026-12-30'
     and (u.value ->> 'appUserId') is not null
), cols as (
  select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer','bigint','smallint','numeric') and column_name not in ('id')
), cmp as (
  select d.app_user_id, d.day_key,
         coalesce((to_jsonb(d) ->> c.column_name)::numeric, 0) as now_v,
         coalesce((arch.scores ->> ('daily_' || c.column_name))::numeric, 0) as arch_v
    from public.user_daily_counts d
    join arch on arch.app_user_id = d.app_user_id and arch.day_key = d.day_key
    cross join cols c
)
select left(app_user_id, 8) as profile,
       sum(now_v)  as plays_now,
       sum(greatest(now_v, arch_v)) as plays_after,
       sum(greatest(arch_v - now_v, 0)) as restored
  from cmp group by 1 having sum(greatest(arch_v - now_v, 0)) > 0
 order by 4 desc limit 15;

\echo
\echo '=== applying greatest(stored, archived) to every track column ==='
do $$
declare
  c record;
  sets text := '';
  conds text := '';
begin
  for c in
    select column_name from information_schema.columns
     where table_schema = 'public' and table_name = 'user_daily_counts'
       and data_type in ('integer','bigint','smallint','numeric')
       and column_name not in ('id')
     order by column_name
  loop
    sets := sets || format(
      '%I = greatest(d.%I, coalesce((arch.scores ->> %L)::int, 0)), ',
      c.column_name, c.column_name, 'daily_' || c.column_name);
    conds := conds || format(
      'd.%I < coalesce((arch.scores ->> %L)::int, 0) or ',
      c.column_name, 'daily_' || c.column_name);
  end loop;
  if sets = '' then raise exception 'no track columns found'; end if;
  execute format($f$
    update public.user_daily_counts d
       set %s updated_at = now()
      from (
        select a.period_key as day_key,
               (u.value ->> 'appUserId') as app_user_id,
               u.value -> 'scores'       as scores
          from public.leaderboard_archive a
          cross join lateral jsonb_each(a.users) u
         where a.period = 'daily'
           and a.period_key between '2026-06-30' and '2026-12-30'
           and (u.value ->> 'appUserId') is not null
      ) arch
     where arch.app_user_id = d.app_user_id
       and arch.day_key = d.day_key
       and (%s false)
  $f$, sets, conds);
  raise notice 'rows updated: %%', (select count(*) from public.user_daily_counts);
end $$;

\echo
\echo '=== AFTER: nothing should still be below its archive ==='
with cols as (
  select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer','bigint','smallint','numeric') and column_name not in ('id')
), arch as (
  select a.period_key as day_key, (u.value ->> 'appUserId') as app_user_id, u.value -> 'scores' as scores
    from public.leaderboard_archive a cross join lateral jsonb_each(a.users) u
   where a.period = 'daily' and a.period_key between '2026-06-30' and '2026-12-30'
     and (u.value ->> 'appUserId') is not null
), cmp as (
  select d.app_user_id, d.day_key,
         coalesce((to_jsonb(d) ->> c.column_name)::numeric, 0) as now_v,
         coalesce((arch.scores ->> ('daily_' || c.column_name))::numeric, 0) as arch_v
    from public.user_daily_counts d
    join arch on arch.app_user_id = d.app_user_id and arch.day_key = d.day_key
    cross join cols c
)
select count(*) filter (where arch_v > now_v) as still_below,
       sum(now_v) as window_total_after
  from cmp;

\echo
\echo '=== AFTER: the owner profiles, whole window ==='
with w as (
  select t.app_user_id,
    (select coalesce(sum(v::text::numeric), 0) from jsonb_each(to_jsonb(t)) as e(k, v)
      where jsonb_typeof(v) = 'number'
        and k not in ('app_user_id','day_key','updated_at','by_source','id')) as plays
  from public.user_daily_counts t where t.day_key >= '2026-06-30'
), owner as (
  select distinct app_user_id::text as app_user_id from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(w.app_user_id, 8) as profile, sum(w.plays) as window_total
  from w join owner o on o.app_user_id = w.app_user_id group by 1 order by 2 desc;

\echo 'DRY RUN -- change the last line to commit to apply.'
rollback;
