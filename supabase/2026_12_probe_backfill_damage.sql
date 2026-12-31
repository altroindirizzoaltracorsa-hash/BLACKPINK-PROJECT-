-- READ-ONLY. Did the ListenBrainz/Stats.fm backfill LOWER stored figures?
--
-- SUSPECTED MECHANISM, from reading the code: lib/daily_merge.mjs readExisting()
-- batches 50 uids with .gte(day_key)/.lt(day_key) and NO .range(). PostgREST
-- caps a select at 1000 rows. 30 fans x 184 days is ~5,500 rows, so most stored
-- rows came back INVISIBLE, `prev` was null, `Math.max(0, n)` returned the
-- source's own count, and the upsert OVERWROTE a combined figure with a
-- single-source one.
--
-- That is the same 1000-row cap this repo fixed in api/wrapped.js this morning.
set default_transaction_read_only = on;
set statement_timeout = '120s';

\echo '=== 1. rows written by the two backfill runs, by minute ==='
select date_trunc('minute', updated_at) as written_at, count(*) as rows
  from public.user_daily_counts
 where updated_at >= timestamptz '2026-12-31 03:00:00+00'
 group by 1 order by 1;

\echo
\echo '=== 2. window total now, and how it splits by when the row was last written ==='
with w as (
  select t.app_user_id, t.day_key, t.updated_at,
    (select coalesce(sum(v::text::numeric), 0) from jsonb_each(to_jsonb(t)) as e(k, v)
      where jsonb_typeof(v) = 'number'
        and k not in ('app_user_id','day_key','updated_at','by_source','id')) as plays
  from public.user_daily_counts t where t.day_key >= '2026-06-30'
)
select case when updated_at >= timestamptz '2026-12-31 03:00:00+00'
            then 'touched by tonight''s backfills' else 'untouched' end as bucket,
       count(*) as rows, sum(plays) as plays
  from w group by 1 order by 1;

\echo
\echo '=== 3. the three profiles the owner named: window total now ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
), w as (
  select t.app_user_id, t.day_key, t.updated_at,
    (select coalesce(sum(v::text::numeric), 0) from jsonb_each(to_jsonb(t)) as e(k, v)
      where jsonb_typeof(v) = 'number'
        and k not in ('app_user_id','day_key','updated_at','by_source','id')) as plays
  from public.user_daily_counts t where t.day_key >= '2026-06-30'
)
select left(w.app_user_id, 8) as profile,
       sum(w.plays) as plays_now,
       count(*) as rows,
       count(*) filter (where w.updated_at >= timestamptz '2026-12-31 03:00:00+00') as rows_touched_tonight,
       sum(w.plays) filter (where w.updated_at >= timestamptz '2026-12-31 03:00:00+00') as plays_in_touched_rows
  from w join owner o on o.app_user_id = w.app_user_id
 group by 1 order by 2 desc;

\echo
\echo '=== 4. the owner profile, a few touched days, against what jump alone reads ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16')
)
select t.day_key, t.jump, t.shutdown, t.go, t.ddududu,
       to_char(t.updated_at, 'MM-DD HH24:MI:SS') as written
  from public.user_daily_counts t
  join owner o on o.app_user_id = t.app_user_id
 where t.day_key between '2026-11-20' and '2026-11-30'
 order by t.day_key;

\echo 'done.'
rollback;
