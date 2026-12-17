-- READ-ONLY. How much listening sits in the last hours of a UTC day?
--
-- WHY: Chartsfy re-checks Last.fm hourly and our cron is hourly, so a play can
-- reach us up to ~2h after it happened. Every `user_daily_counts` write is
-- pinned to `todayKey` and nothing ever writes a previous day's row, so a play
-- Chartsfy delivers AFTER the UTC day flips is counted in `weekCounts` and in
-- no day at all. The question this answers is how big that band is: if this
-- fandom listens mostly at 15:00 UTC the loss is noise, and if it listens at
-- 23:00 UTC it is most of an evening.
--
-- The hour distribution is taken from `extension_scrobbles`, which is the only
-- table we own that carries a real per-play UTC timestamp at volume. It is a
-- DIFFERENT population from the Chartsfy fans (the extension is Spotify-only),
-- so read it as "when do these fans listen", not as "this much was lost".
--
-- Aggregates only: counts and percentages per hour, never a username, a title
-- or one fan's figures.
set default_transaction_read_only = on;

\echo ''
\echo '=== plays by UTC hour (last 30 days) ==='
with recent as (
  select extract(hour from listened_at at time zone 'UTC')::int as h
    from extension_scrobbles
   where listened_at >= now() - interval '30 days'
), tot as (select count(*)::numeric n from recent)
select h as utc_hour,
       count(*) as plays,
       round(100 * count(*) / (select n from tot), 2) as pct,
       case when h >= 22 then '<-- at risk' else '' end as note
  from recent
 group by h
 order by h;

\echo ''
\echo '=== the at-risk band, summed ==='
with recent as (
  select extract(hour from listened_at at time zone 'UTC')::int as h
    from extension_scrobbles
   where listened_at >= now() - interval '30 days'
), tot as (select count(*)::numeric n from recent)
select
  round(100 * count(*) filter (where h = 23)  / (select n from tot), 2) as pct_last_hour,
  round(100 * count(*) filter (where h >= 22) / (select n from tot), 2) as pct_last_2h,
  round(100 * count(*) filter (where h >= 21) / (select n from tot), 2) as pct_last_3h,
  count(*) as plays_30d
  from recent;

\echo ''
\echo '=== how many fans would be affected (chartsfy links) ==='
select count(*) as chartsfy_links,
       count(distinct app_user_id) as fans
  from linked_accounts
 where source = 'chartsfy';

\echo ''
\echo '=== cross-check: does any stored day row post-date its own day? ==='
-- If `updated_at` is always inside the day the row is keyed to, nothing ever
-- revisits a closed day -- which is the structural half of the claim, read off
-- the data rather than off the code.
select count(*) as rows_7d,
       count(*) filter (
         where updated_at >= (day_key::date + 1)::timestamptz
       ) as rows_written_after_their_day_ended
  from user_daily_counts
 where day_key::date >= (current_date - 7);
