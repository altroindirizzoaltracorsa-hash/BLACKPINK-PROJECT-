-- "WAY TOO LOW NUMBERS ON THE LEADERBOARD" — reported 2027-01-02 ~10:20 UTC.
--
-- Today is ten hours old and most of the audience (Mexico, UTC-6) is asleep, so
-- TODAY's figure cannot answer this on its own: a low reading at 10:20 UTC and a
-- broken pipeline look identical from one day. 1 JANUARY IS THE DAY THAT CAN
-- ANSWER IT — a complete UTC day, the first after the year rolled over, and the
-- first one where any year-boundary fault in the scrobble path would show.
--
-- So this asks for rows AND plays per day across the rollover, and which source
-- they came from. Three readings fit and they are not the same problem:
--
--   A. 1 Jan is in line with late December and today is simply early — nothing
--      is wrong and the board will fill as the Americas wake.
--   B. 1 Jan is far down on late December — something broke at the rollover,
--      and since daily figures are high-water marks the day keeps its floor.
--   C. rows are present but thin per row — the refresh is reaching fans (it is;
--      the 05:12 run read 119 with 0 failures) while a SOURCE has stopped
--      contributing, which by_source names.
--
-- THE PLAYS ARE SUMMED FROM THE TABLE'S OWN COLUMNS, never a hand-written list
-- of the 25 track ids: a list is the fault this repo has already paid for twice
-- (the Chartsfy day-end repair, which did nothing for its whole life over one
-- unmigrated column, and ?action=repair-daily-archive, which LOWERED 28 rows by
-- summing five songs where the board sums twenty-five).
--
-- READ-ONLY, aggregates only — never an id, never a handle, never one fan's
-- figures. The Actions log is public.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. rows and PLAYS per day across the year boundary ==='
\echo '    nonzero_rows = fans with at least one play that day. A row of all'
\echo '    zeros is a fan who was refreshed and had not streamed, which is a'
\echo '    different fact from a fan with no row at all.'

select day_key,
       count(*)                                  as rows,
       count(*) filter (where plays > 0)          as nonzero_rows,
       sum(plays)                                 as total_plays,
       round(avg(plays) filter (where plays > 0)) as avg_per_active
from (
  select u.day_key,
         (select coalesce(sum(e.v::numeric), 0)
            from jsonb_each_text(
                   to_jsonb(u) - 'id' - 'app_user_id' - 'day_key'
                   - 'updated_at' - 'created_at' - 'by_source' - 'chartsfy_counts'
                 ) as e(k, v)
           where e.v ~ '^[0-9]+$') as plays
  from public.user_daily_counts u
  where u.day_key >= '2026-12-18'
) s
group by 1 order by 1;

\echo ''
\echo '=== 2. WHICH SOURCE FED EACH DAY (by_source) ==='
\echo '    A source that stops contributing is the shape of failure the refresh'
\echo '    summary cannot show: it reports fans reached, not plays gathered.'

select day_key,
       src,
       count(*)   as rows_with_src,
       sum(plays) as plays
from (
  select u.day_key,
         e.key as src,
         (select coalesce(sum(v2::numeric), 0)
            from jsonb_each_text(e.value) as e2(k2, v2)
           where v2 ~ '^[0-9]+$') as plays
  from public.user_daily_counts u,
       lateral jsonb_each(coalesce(u.by_source, '{}'::jsonb)) as e(key, value)
  where u.day_key >= '2026-12-26'
    and jsonb_typeof(coalesce(u.by_source, '{}'::jsonb)) = 'object'
) s
group by 1, 2 order by 1, 4 desc;

\echo ''
\echo '=== 3. when was each day last written? ==='
\echo '    A day whose newest write is hours old while the hourly cron should be'
\echo '    running is a stalled pipeline; one written minutes ago is live.'

select day_key,
       count(*)                                as rows,
       max(updated_at) at time zone 'UTC'      as newest_write_utc,
       min(updated_at) at time zone 'UTC'      as oldest_write_utc
from public.user_daily_counts
where day_key >= '2026-12-28'
group by 1 order by 1;

\echo ''
\echo '=== 4. the raw-play tables, per UTC day ==='
\echo '    extension_scrobbles and chartsfy_scrobbles are OURS and hold one row'
\echo '    per play, so they say whether plays are still ARRIVING independently'
\echo '    of whether anything counted them.'

select (listened_at at time zone 'UTC')::date as utc_day,
       count(*)                               as plays,
       count(distinct app_user_id)            as fans
from public.extension_scrobbles
where listened_at >= timestamptz '2026-12-26'
group by 1 order by 1;

select (played_at at time zone 'UTC')::date as utc_day,
       count(*)                             as plays,
       count(distinct app_user_id)          as fans
from public.chartsfy_scrobbles
where played_at >= timestamptz '2026-12-26'
group by 1 order by 1;

\echo ''
\echo '=== done ==='
