-- READ-ONLY. How many handles of each kind sit on ONE row, for the rows the
-- count-based Stats.fm/Last.fm dedup would touch.
--
-- WHY THIS QUESTION. The count method takes, per song, `max(lastfm, statsfm)`
-- instead of adding the two. That is exactly right when the two sides describe
-- ONE set of plays, and the arithmetic goes two different ways when a row
-- carries several accounts:
--
--   SEVERAL SPOTIFY ACCOUNTS -> ONE LAST.FM.  Last.fm holds the union of all of
--   them while Stats.fm reads one, so Last.fm is the SUPERSET. Truth is the
--   Last.fm figure, today's count is lastfm + statsfm, and `max` returns the
--   Last.fm figure. CORRECT, and it is the safe direction.
--
--   SEVERAL STATS.FM ACCOUNTS ON ONE ROW.  Production reads and ADDS every one
--   of them (`for (const [, sfm] of statsfmFetched)` in api/cron-scrobbles.js),
--   so today's count is lastfm + sfmA + sfmB + ... A `max` against only ONE of
--   them leaves the others added on top, and the probe compounds it by reading
--   only the first (`la.find(a => a.type === 'statsfm')`). So the simulated
--   figure UNDERSTATES the overlap on such a row -- it is a floor, not a
--   measurement, and an understated removal over-counts, which is the
--   recoverable direction.
--
--   STATS.FM READING AN ACCOUNT THAT FEEDS NO LAST.FM ON THE ROW.  The two
--   sides are then DISJOINT and should be added; `max` would delete real plays.
--   This is the one direction that cannot be undone, and no table we own can
--   rule it out: CLAUDE.md records that nothing joins a Spotify account to a
--   Last.fm account, so only the fan knows.
--
-- What this probe decides is which of those three shapes the board actually
-- holds, so the rule can be designed for the real distribution rather than for
-- the one-handle-each case the measurement happened to sample.
--
-- Aggregates only: counts. No handle, no username, no fan id. The repository
-- is public and so is the Actions log.
set default_transaction_read_only = on;

\echo '== handles per fan, per source (is one-each the norm or the exception?) =='
select source,
       count(*)                                   as fans,
       sum(n)                                     as handles,
       round(avg(n), 2)                           as avg_per_fan,
       count(*) filter (where n = 1)              as fans_with_one,
       count(*) filter (where n > 1)              as fans_with_several,
       max(n)                                     as most_on_one_fan
from (
  select app_user_id, source, count(*) as n
  from linked_accounts
  group by app_user_id, source
) t
group by source
order by fans desc;

\echo '== the rows the count dedup would touch: both sources, handle counts =='
-- `lfm` counts Last.fm AND Libre.fm together, because `sfmLfmOverlap` treats
-- both as the Last.fm side (Libre.fm is the same protocol and the same kind of
-- scrobble), so a row carrying one of each is a two-handle row for this rule.
with per_fan as (
  select app_user_id,
         count(*) filter (where source in ('lastfm', 'librefm')) as lfm,
         count(*) filter (where source = 'statsfm')              as sfm
  from linked_accounts
  group by app_user_id
)
select lfm as lastfm_handles, sfm as statsfm_accounts, count(*) as fans
from per_fan
where lfm > 0 and sfm > 0
group by lfm, sfm
order by fans desc, lastfm_handles, statsfm_accounts;

\echo '== summary of those rows =='
with per_fan as (
  select app_user_id,
         count(*) filter (where source in ('lastfm', 'librefm')) as lfm,
         count(*) filter (where source = 'statsfm')              as sfm
  from linked_accounts
  group by app_user_id
)
select count(*)                                as rows_with_both,
       count(*) filter (where lfm = 1 and sfm = 1) as one_each,
       -- A second Stats.fm account is where the simulated figure understates,
       -- because production adds every one of them and the probe read one.
       count(*) filter (where sfm > 1)         as rows_the_sim_understates,
       count(*) filter (where lfm > 1)         as rows_with_several_lastfm,
       max(sfm)                                as most_statsfm_on_one_row,
       max(lfm)                                as most_lastfm_on_one_row
from per_fan
where lfm > 0 and sfm > 0;

\echo '== how many Spotify accounts a fan runs on the extension, for scale =='
-- NOT the Spotify->Last.fm binding, which exists nowhere. It is the only
-- evidence we hold that fans run SEVERAL Spotify accounts at all, which is the
-- premise of the first shape above. A fan with 56 of them is on the record.
-- `count(distinct ...) over (partition by ...)` is not implemented in Postgres
-- and the first version of this query used it: the step errored AFTER the three
-- tables above had printed, so the run went red with most of its answer already
-- in the log. Read the tables, not the exit code.
with per_fan as (
  select app_user_id, count(distinct spotify_account) as n
  from extension_scrobbles
  group by app_user_id
)
select count(*)                        as fans,
       sum(n)                          as spotify_accounts,
       count(*) filter (where n > 1)   as fans_with_several,
       max(n)                          as most_on_one_fan
from per_fan;
