-- PROBE ONLY — selects, no writes. Aggregates only: counts and source types,
-- never a username and never one fan's figures.
--
-- THE QUESTION. The 2026-12-16 backfill moved 10,962 extension plays out of
-- the solo_<member> buckets and onto their real track ids, verified exactly
-- (every song gained what its bucket lost). Three of the four then appeared on
-- the leaderboard: overall_flower's top fan went 1,006 -> 3,011, rockstar
-- reads 663, solo 173. `ttte` did NOT: it reads 127 / 125 / 102 / 16 / 10,
-- about 380 in total, against 4,959 plays now carrying that id.
--
-- Already ruled out by measurement, so do not re-check these:
--   * probe truncation      — asked for ttte alone, same five figures
--   * the refresh rotation  — two refreshes, byte-identical results
--   * extension_counts()    — groups by track_id with no filter of any kind
--
-- So the remaining difference has to be the FANS, not the plays. The leading
-- candidate is that the fans holding the ttte plays are not being refreshed:
-- a fan whose only LINKED ACCOUNT is a Pro-gated Last.fm hits the all-dead
-- guard, which rethrows and keeps the row's last-known values. The extension
-- is not a linked account, so it cannot rescue them. If that is it, ROSÉ's
-- seven fans differ from JISOO's six purely by who they happen to be.
--
-- A fan with NO linked account at all is the other shape worth seeing, and it
-- is a different bug with a different fix, which is why the left join is a
-- LEFT join and a null source is printed rather than dropped.

\echo '== per song: how many plays, how many fans, how recent =='
select track_id,
       count(*)                      as plays,
       count(distinct app_user_id)   as fans,
       min(listened_at)              as first_play,
       max(listened_at)              as last_play
from extension_scrobbles
where track_id in ('flower', 'solo', 'ttte', 'rockstar')
group by track_id
order by track_id;

\echo ''
\echo '== per song: what scrobblers do the holding fans have LINKED? =='
-- The decisive one. `(none)` means the fan has no linked account at all.
select e.track_id,
       coalesce(la.source, '(none)') as linked_source,
       count(distinct e.app_user_id) as fans
from extension_scrobbles e
left join linked_accounts la on la.app_user_id = e.app_user_id
where e.track_id in ('flower', 'solo', 'ttte', 'rockstar')
group by e.track_id, coalesce(la.source, '(none)')
order by e.track_id, linked_source;

\echo ''
\echo '== per song: fans who have NO source other than lastfm/librefm =='
-- i.e. exactly the population the Pro gate's all-dead guard freezes. If ttte
-- is high here and flower is not, the candidate above is confirmed.
with holders as (
  select distinct track_id, app_user_id
  from extension_scrobbles
  where track_id in ('flower', 'solo', 'ttte', 'rockstar')
)
select h.track_id,
       count(*) filter (where not exists (
         select 1 from linked_accounts la
         where la.app_user_id = h.app_user_id
           and la.source not in ('lastfm', 'librefm')
       )) as fans_with_no_working_source,
       count(*) as fans_total
from holders h
group by h.track_id
order by h.track_id;

\echo ''
\echo '== how the plays are spread across fans, per song =='
-- Printed as a distribution, not per fan: if ttte is one huge holder and the
-- rest tiny, "the top fan is not refreshing" explains the board; if it is
-- spread evenly, it does not.
select track_id,
       max(n)                                    as biggest_holder,
       round(avg(n))                             as mean_per_fan,
       percentile_disc(0.5) within group (order by n) as median_per_fan
from (
  select track_id, app_user_id, count(*) as n
  from extension_scrobbles
  where track_id in ('flower', 'solo', 'ttte', 'rockstar')
  group by track_id, app_user_id
) s
group by track_id
order by track_id;
