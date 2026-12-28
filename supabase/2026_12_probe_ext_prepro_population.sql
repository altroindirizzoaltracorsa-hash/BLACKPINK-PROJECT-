-- WAS ANY REAL FAN RUNNING THE EXTENSION BEFORE LAST.FM WENT PRO-ONLY?
--
-- The owner's statement, 2026-12-28: "we published the extension only after
-- lastfm went pro gated, before that it was just us admins using it."
--
-- That is theirs to know and is taken as fact. What it does NOT settle, and
-- what this asks, is whether a non-admin slipped in early -- a beta tester, an
-- early adopter -- because that is the only population for whom the
-- extension+Last.fm double count could have run live between 2026-08-09 (the
-- first extension row) and 2026-12-01 (the Pro gate). After 12-01 Last.fm
-- contributes nothing, so the overlap cannot exist whoever is running it.
--
-- It CANNOT tell an admin from a fan -- we hold no such flag -- so it reports
-- COUNTS and lets the owner read the population size against what they know.
-- A small number corroborates "admins only"; a large one would not.
--
-- READ-ONLY, AGGREGATES ONLY. The Actions log is public, so no username, no
-- profile id, no handle and no per-fan figure leaves this file.

set default_transaction_read_only = on;

\echo ''
\echo '=== 1. EXTENSION USERS, BEFORE vs AFTER THE PRO GATE (2026-12-01) ==='
\echo '(a fan counted in both columns was running it before AND after)'
\echo ''

select
  count(*) filter (where first_play <  timestamptz '2026-12-01 00:00+00') as started_before_pro_gate,
  count(*) filter (where first_play >= timestamptz '2026-12-01 00:00+00') as started_after_pro_gate,
  count(*)                                                                as extension_fans_total
from (
  select app_user_id, min(listened_at) as first_play
  from extension_scrobbles
  group by app_user_id
) f;

\echo ''
\echo '=== 2. OF THE EARLY ONES, HOW MANY ALSO HAD LAST.FM LINKED? ==='
\echo '(this is the exposed set: both routes live in the same window)'
\echo ''

with early as (
  select app_user_id, min(listened_at) as first_play, count(*) as plays
  from extension_scrobbles
  where listened_at < timestamptz '2026-12-01 00:00+00'
  group by app_user_id
)
select
  count(*)                                             as early_extension_fans,
  count(*) filter (where la.app_user_id is not null)   as of_which_also_lastfm,
  sum(e.plays)                                         as plays_before_pro_gate,
  max(e.plays)                                         as biggest_single_fan,
  round(100.0 * max(e.plays) / nullif(sum(e.plays), 0), 1) as biggest_fan_pct
from early e
left join (
  select distinct app_user_id from linked_accounts where source = 'lastfm'
) la on la.app_user_id = e.app_user_id;

\echo ''
\echo '=== 3. CONCENTRATION: is the pre-gate volume a few accounts or many? ==='
\echo '(a handful of fans holding nearly all of it is what "admins only" looks'
\echo ' like from here; it is corroboration, never proof)'
\echo ''

with early as (
  select app_user_id, count(*) as plays
  from extension_scrobbles
  where listened_at < timestamptz '2026-12-01 00:00+00'
  group by app_user_id
), ranked as (
  select plays, row_number() over (order by plays desc) as rn, sum(plays) over () as total
  from early
)
select
  rn                                              as fan_rank,
  plays,
  round(100.0 * plays / nullif(total, 0), 1)      as pct_of_pre_gate_plays,
  round(100.0 * sum(plays) over (order by rn) / nullif(total, 0), 1) as cumulative_pct
from ranked
order by rn
limit 10;

\echo ''
\echo '=== 4. WHEN DID THE EXTENSION POPULATION ACTUALLY ARRIVE? ==='
\echo '(first play per fan, by month -- the publication date should show as a'
\echo ' step, and the owner says that step is December)'
\echo ''

select
  to_char(date_trunc('month', first_play), 'YYYY-MM') as first_play_month,
  count(*)                                            as fans_starting
from (
  select app_user_id, min(listened_at) as first_play
  from extension_scrobbles
  group by app_user_id
) f
group by 1
order by 1;

\echo ''
\echo 'READ IT AS: section 2 bounds who the historical extension+Last.fm double'
\echo 'count could ever have reached. Zero there means the concern is retired'
\echo 'outright; a few means it is admin rows only, which is the owner s call.'
\echo ''
