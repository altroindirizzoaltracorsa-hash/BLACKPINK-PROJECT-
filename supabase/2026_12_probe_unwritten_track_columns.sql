-- 2026-12-30 — WHICH TRACKED SONGS ACTUALLY REACH user_daily_counts.
--
-- Read-only. Aggregates only: counts and sums over per-track integer columns,
-- never a handle, a display name or one fan's listening. The Actions log is
-- public.
--
-- WHY: the Chartsfy day-end repair crashed on `column user_daily_counts.v12
-- does not exist`, which exposed that TRACKS (25 ids) and this table's columns
-- (20) disagree. Reading the code then turned up a SECOND, different gap: the
-- four 1 Billion Project targets (flower, solo, ttte, rockstar) DO have
-- columns -- 2026_12_targets_stream_columns.sql was applied -- and yet neither
-- writer puts anything in them. Both api/cron-scrobbles.js and
-- api/leaderboard.js stop their chain of guarded per-track upserts at `ccety`.
--
-- So there are two failures that look identical from the badges grid (an empty
-- row) and have completely different causes:
--   no column  -> v12, cobra, tarantino, cutuoff, sweat
--   no writer  -> flower, solo, ttte, rockstar   <- the original claim, CONFIRMED
--
-- BOTH WERE FIXED ON 2026-12-30, so this is now a regression instrument
-- rather than a diagnosis: every tracked song should report a non-zero
-- total, and a song sitting at 0/0 while its neighbours climb is this bug
-- returning. Keep the controls in mind -- a brand-new release legitimately
-- reads 0 until somebody streams it, so judge a song against the days since
-- its column landed, never against the table as a whole.
--
-- A COLUMN OF ZEROES IS NOT PROOF OF EITHER ONE on its own: a song nobody
-- streams also sums to zero. What makes this readable is the COMPARISON --
-- every other tracked song in the same rows, over the same days, written by
-- the same cron. `sunshowers` and `ccety` are the controls: same vintage, same
-- guarded-upsert shape, and they are written. If the four targets read 0 while
-- the controls read real figures across the same window, the difference is the
-- writer, not the listening.
--
-- Apply via the "Apply SQL" workflow with
--   file: supabase/2026_12_probe_unwritten_track_columns.sql
set default_transaction_read_only = on;

-- 1. Every per-track column this table HAS, against what TRACKS expects.
--    The expected list is written out because information_schema cannot read a
--    JS array; keep it in step with TRACKS in api/cron-scrobbles.js.
with expected(id, ord) as (
  values ('jump',1),('shutdown',2),('ddududu',3),('ltal',4),('go',5),
         ('sawadika',6),('click',7),('fallenangel',8),('heaven',9),
         ('newtrick',10),('v12',11),('cobra',12),('tarantino',13),
         ('cutuoff',14),('sweat',15),('addicted',16),('sth',17),('lwm',18),
         ('powertrip',19),('sunshowers',20),('ccety',21),('flower',22),
         ('solo',23),('ttte',24),('rockstar',25)
)
select
  e.ord,
  e.id                                        as track_id,
  (c.column_name is not null)                 as column_exists
from expected e
left join information_schema.columns c
  on c.table_schema = 'public'
 and c.table_name   = 'user_daily_counts'
 and c.column_name  = e.id
order by e.ord;

-- 2. THE COMPARISON. Sum and non-zero row count per existing per-track column,
--    over the whole table. A column that exists and is never written reads
--    0 / 0 while its neighbours read real figures.
--    Built as one union so every figure comes from the same scan of the same
--    rows -- separate queries could be read as separate windows.
select 'jump'        as track_id, sum(jump)        as total, count(*) filter (where jump        > 0) as rows_nonzero from public.user_daily_counts
union all select 'shutdown',    sum(shutdown),    count(*) filter (where shutdown    > 0) from public.user_daily_counts
union all select 'ddududu',     sum(ddududu),     count(*) filter (where ddududu     > 0) from public.user_daily_counts
union all select 'go',          sum(go),          count(*) filter (where go          > 0) from public.user_daily_counts
union all select 'sawadika',    sum(sawadika),    count(*) filter (where sawadika    > 0) from public.user_daily_counts
union all select 'newtrick',    sum(newtrick),    count(*) filter (where newtrick    > 0) from public.user_daily_counts
union all select 'addicted',    sum(addicted),    count(*) filter (where addicted    > 0) from public.user_daily_counts
union all select 'lwm',         sum(lwm),         count(*) filter (where lwm         > 0) from public.user_daily_counts
union all select 'powertrip',   sum(powertrip),   count(*) filter (where powertrip   > 0) from public.user_daily_counts
-- the two controls: newest songs that ARE written
union all select 'sunshowers',  sum(sunshowers),  count(*) filter (where sunshowers  > 0) from public.user_daily_counts
union all select 'ccety',       sum(ccety),       count(*) filter (where ccety       > 0) from public.user_daily_counts
-- the four that had a column and no writer until 2026-12-30
union all select 'flower',      sum(flower),      count(*) filter (where flower      > 0) from public.user_daily_counts
union all select 'solo',        sum(solo),        count(*) filter (where solo        > 0) from public.user_daily_counts
union all select 'ttte',        sum(ttte),        count(*) filter (where ttte        > 0) from public.user_daily_counts
union all select 'rockstar',    sum(rockstar),    count(*) filter (where rockstar    > 0) from public.user_daily_counts
-- the five PRESS PLAY tracks, columns added 2026-12-30. ADDED TO THIS QUERY
-- ONLY AFTER THE MIGRATION LANDED: naming them earlier would have made the
-- whole union fail with "column does not exist", which is the very fault the
-- probe was written to measure -- and a probe that cannot run says nothing
-- about anything.
union all select 'v12',         sum(v12),         count(*) filter (where v12         > 0) from public.user_daily_counts
union all select 'cobra',       sum(cobra),       count(*) filter (where cobra       > 0) from public.user_daily_counts
union all select 'tarantino',   sum(tarantino),   count(*) filter (where tarantino   > 0) from public.user_daily_counts
union all select 'cutuoff',     sum(cutuoff),     count(*) filter (where cutuoff     > 0) from public.user_daily_counts
union all select 'sweat',       sum(sweat),       count(*) filter (where sweat       > 0) from public.user_daily_counts
order by total desc nulls last;

-- 3. The window the comparison covers, so "0 rows" can be told from "no rows
--    at all". If the table held nothing since 2026-12-16 the four targets
--    would read 0 for an honest reason.
select
  count(*)                                              as rows_total,
  min(day_key)                                          as oldest_day,
  max(day_key)                                          as newest_day,
  count(*) filter (where day_key >= '2026-12-16')       as rows_since_targets_migration,
  count(distinct day_key) filter (where day_key >= '2026-12-16') as days_since_targets_migration
from public.user_daily_counts;
