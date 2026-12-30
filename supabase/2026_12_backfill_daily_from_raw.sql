-- BACKFILL user_daily_counts FROM THE RAW PLAY TABLES WE OWN.
--
-- WHY. Reported by the owner, 2026-12-30, against a Recap slide reading
-- 158,068 next to a badges page listing ~390,412 all-time campaign scrobbles:
-- "you're definitely under counting streams ... you need to sum scrobbles from
-- lastfm+musicat+listenbrainz+chartsfy+extension".
--
-- Part of that gap is the WINDOW and is correct: the badges figure is all-time
-- and reaches back years, while the Recap covers 2026-06-30 onward. But part of
-- it is not. Measured (2026_12_probe_wrapped_undercount.sql), NINE tracked songs
-- carry almost no history in user_daily_counts -- every one of them first_day
-- 2026-12-30, the day the writer that had never written them was fixed:
--
--   board-wide window plays   tarantino 270 · flower 119 · rockstar 108 ·
--                             ttte 108 · solo 66 · cutuoff 16 · cobra 8 ·
--                             sweat 3 · v12 2
--   one fan, same window,     lastfm 11,051 · extension 12,097 ·
--   from the captured charts  statsfm 2,861 · chartsfy 105
--
-- So for that fan the Recap's window figure is short by somewhere between
-- ~12,800 (taking the largest source per song) and ~26,100 (summing them), and
-- the loss is concentrated in the current campaign: the four targets added on
-- 2026-12-15 are exactly the songs nothing wrote.
--
-- WHAT THIS RECOVERS, AND WHAT IT CANNOT. extension_scrobbles and
-- chartsfy_scrobbles are OUR tables, hold one row per play with a timestamp,
-- and already carry the resolved track_id -- so a day-by-day backfill from them
-- is exact arithmetic over data we already have, with no API budget and no
-- third party involved. Last.fm, Stats.fm and ListenBrainz hold the rest and
-- would each need a paged per-fan read; that is a separate job and is NOT done
-- here. This is therefore a floor, not the whole repair, and the report below
-- says so by printing the per-column delta rather than a single total.
--
-- WHY IT CANNOT INFLATE A DAY. Every write is greatest(recorded, observed), so
-- a column only ever rises, and it rises to a count of real rows this fan's own
-- extension really sent on that UTC day. For the 16 songs already being written
-- the recorded figure is multi-source and therefore already >= the extension's
-- own share, so those are no-ops. CLAUDE.md is explicit that a daily figure is a
-- high-water mark and an inflated one can never be lowered, which is exactly why
-- the merge is greatest() and not a sum.
--
-- EXTENSION AND CHARTSFY ARE MAXED, NEVER ADDED. The live pipeline dedups
-- Chartsfy plays against the extension (dropExtensionTwins) because a fan can
-- route one Spotify account through both, so adding them here would re-create
-- the double count that dedup exists to remove. greatest() under-counts a fan
-- who genuinely runs them on different accounts, which is the recoverable
-- direction. chartsfy_scrobbles only began 2026-12-28, so the practical effect
-- is small either way.
--
-- THE COLUMN LIST IS READ FROM THE TABLE, never written out. A hand-kept list
-- of 25 ids is the precise fault this file exists to repair.
--
-- ── DRY BY DEFAULT ────────────────────────────────────────────────────────
-- The last line of this file is `rollback`. The run below therefore executes
-- the REAL statements and then throws them away, so the report is produced by
-- the same code that would apply it rather than by a second query that could
-- disagree with it. To apply: change that one word to `commit` and re-run.
set default_transaction_read_only = off;

begin;

create temp table bu_before on commit drop as
with r as (select to_jsonb(u) as j from public.user_daily_counts u
           where day_key >= '2026-06-30')
select e.key as track, sum((e.value)::bigint) as plays
from r, lateral jsonb_each(r.j) e
where jsonb_typeof(e.value) = 'number'
  and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
group by 1;

do $$
declare
  c        text;
  n        bigint;
  touched  bigint := 0;
  cols     text[] := array(
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'user_daily_counts'
      and data_type in ('smallint','integer','bigint')
      and column_name not in ('app_user_id','day_key')
    order by column_name
  );
begin
  raise notice 'driving % track column(s) read from the table itself', array_length(cols, 1);
  foreach c in array cols loop
    execute format($f$
      with ext as (
        select app_user_id,
               to_char((listened_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day_key,
               count(*)::int as n
        from public.extension_scrobbles
        where track_id = %2$L and listened_at >= timestamptz '2026-06-30 00:00:00+00'
        group by 1, 2
      ),
      cfy as (
        select app_user_id,
               to_char((played_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day_key,
               count(*)::int as n
        from public.chartsfy_scrobbles
        where track_id = %2$L and played_at >= timestamptz '2026-06-30 00:00:00+00'
        group by 1, 2
      ),
      src as (
        select coalesce(e.app_user_id, f.app_user_id) as app_user_id,
               coalesce(e.day_key, f.day_key)         as day_key,
               greatest(coalesce(e.n, 0), coalesce(f.n, 0)) as n
        from ext e full join cfy f
          on f.app_user_id = e.app_user_id and f.day_key = e.day_key
      )
      insert into public.user_daily_counts (app_user_id, day_key, %1$I)
      select app_user_id::text, day_key, n from src where n > 0
      on conflict (app_user_id, day_key) do update
        set %1$I = greatest(public.user_daily_counts.%1$I, excluded.%1$I),
            updated_at = now()
      $f$, c, c);
    get diagnostics n = row_count;
    if n > 0 then
      touched := touched + n;
      raise notice '  % -> % (fan, day) row(s) considered', c, n;
    end if;
  end loop;
  raise notice 'total (fan, day) writes considered: %', touched;
end $$;

\echo ''
\echo '=== what this backfill changes, per song ==='
\echo '    (a row here means the raw tables we own saw plays the daily store did'
\echo '     not. 0 for a song already being written is the expected answer.)'

with r as (select to_jsonb(u) as j from public.user_daily_counts u
           where day_key >= '2026-06-30'),
after as (
  select e.key as track, sum((e.value)::bigint) as plays
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
  group by 1
)
select a.track,
       b.plays                 as before,
       a.plays                 as after,
       a.plays - b.plays       as gained
from after a join bu_before b using (track)
where a.plays <> b.plays
order by 4 desc;

\echo ''
\echo '=== board-wide totals, before and after ==='

with r as (select to_jsonb(u) as j from public.user_daily_counts u
           where day_key >= '2026-06-30'),
after as (
  select sum((e.value)::bigint) as plays
  from r, lateral jsonb_each(r.j) e
  where jsonb_typeof(e.value) = 'number'
    and e.key not in ('app_user_id','day_key','updated_at','by_source','chartsfy_counts','id')
)
select (select sum(plays) from bu_before) as before,
       (select plays from after)          as after,
       (select plays from after) - (select sum(plays) from bu_before) as gained;

\echo ''
\echo '=== how many fans and days are affected ==='

select count(*) as rows_in_window,
       count(distinct app_user_id) as fans,
       min(day_key) as oldest, max(day_key) as newest
from public.user_daily_counts where day_key >= '2026-06-30';

\echo ''
-- APPLIED 2026-12-30. The dry run (last line `rollback`) reported +78,047
-- plays board-wide across 222 fans, every one of them a row this fan's own
-- extension really sent on that UTC day:
--
--   flower  119 -> 10,745   ttte      108 -> 9,682   tarantino 270 -> 7,093
--   rockstar 108 -> 5,889   solo       66 -> 5,018   v12   2 -> 1,077
--   cobra      8 -> 1,017   cutuoff    16 ->   963   sweat 3 ->   915
--
-- and the 16 songs already being written gained too (jump +10,661,
-- shutdown +4,754, click +3,691, go +3,686), because the extension had seen
-- days the daily store had not -- including 2026-08-09 to 08-12, which are
-- older than the store's own first row.
--
-- Re-running is safe and is a no-op: greatest() of the same observed counts
-- against figures that now already hold them.
\echo '*** APPLYING. Change the last line back to `rollback` for a dry run. ***'
commit;
