-- READ-ONLY. Is "7% of plays fall in the last two UTC hours" a property of the
-- FANDOM, or of one heavy listener?
--
-- The earlier probe (2026_12_probe_day_boundary_lag.sql) pooled 116k plays over
-- 30 days and reported one percentage. Pooling hides concentration: if one
-- account contributes most of the rows, that figure describes that person's
-- bedtime and nothing else. The owner's challenge was aimed at this, and it is
-- the right thing to be suspicious of.
--
-- Aggregates only: per-account figures are reported as a DISTRIBUTION (median,
-- quartiles, counts), never one person's row and never a username.
set default_transaction_read_only = on;

\echo ''
\echo '=== how concentrated is the sample? ==='
with recent as (
  select app_user_id, listened_at
    from extension_scrobbles
   where listened_at >= now() - interval '30 days'
), per as (
  select app_user_id, count(*) n from recent group by app_user_id
)
select
  (select count(*) from per)                                   as accounts,
  (select count(*) from recent)                                as plays,
  (select max(n) from per)                                     as biggest_account_plays,
  round(100.0 * (select max(n) from per) / (select count(*) from recent), 1)
                                                               as biggest_account_pct,
  round(100.0 * (select sum(n) from (select n from per order by n desc limit 3) t)
        / (select count(*) from recent), 1)                    as top3_pct;

\echo ''
\echo '=== the pooled figure, with the single biggest account removed ==='
with recent as (
  select app_user_id, extract(hour from listened_at at time zone 'UTC')::int h
    from extension_scrobbles
   where listened_at >= now() - interval '30 days'
), per as (
  select app_user_id, count(*) n from recent group by app_user_id
), top1 as (select app_user_id from per order by n desc limit 1),
   rest as (select h from recent where app_user_id not in (select app_user_id from top1))
select count(*) as plays_excl_top1,
       round(100.0 * count(*) filter (where h = 23)  / nullif(count(*),0), 2) as pct_last_hour,
       round(100.0 * count(*) filter (where h >= 22) / nullif(count(*),0), 2) as pct_last_2h
  from rest;

\echo ''
\echo '=== per-account, so one bedtime cannot speak for everyone ==='
-- Only accounts with enough plays for a percentage to mean anything.
with recent as (
  select app_user_id, extract(hour from listened_at at time zone 'UTC')::int h
    from extension_scrobbles
   where listened_at >= now() - interval '30 days'
), per as (
  select app_user_id,
         count(*) n,
         100.0 * count(*) filter (where h >= 22) / count(*) as pct2h
    from recent group by app_user_id
), elig as (select * from per where n >= 200)
select count(*)                                              as accounts_200plus,
       round(min(pct2h), 1)                                  as min_pct,
       round((percentile_cont(0.25) within group (order by pct2h))::numeric, 1) as p25,
       round((percentile_cont(0.50) within group (order by pct2h))::numeric, 1) as median,
       round((percentile_cont(0.75) within group (order by pct2h))::numeric, 1) as p75,
       round(max(pct2h), 1)                                  as max_pct,
       count(*) filter (where pct2h = 0)                     as accounts_with_none
  from elig;

\echo ''
\echo '=== and how many of those accounts even have a chartsfy link ==='
select count(distinct la.app_user_id) as accounts_with_chartsfy_and_extension
  from linked_accounts la
 where la.source = 'chartsfy'
   and exists (select 1 from extension_scrobbles e
                where e.app_user_id = la.app_user_id
                  and e.listened_at >= now() - interval '30 days');
