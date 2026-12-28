-- READ-ONLY. Does PAIR-BY-PAIR dedup actually compose? Asked 2026-12-28,
-- before building the second pair, because the answer decides whether the
-- second pair is sound or merely looks sound.
--
-- WHY THIS IS NOT OBVIOUS. Each dedup drops a LAST.FM play that has a twin on
-- the other side. Run two of them against the same Last.fm list and a play
-- carried by all three routes is dropped ONCE -- so the extension still
-- contributes 1 and Stats.fm still contributes 1, and the play is counted
-- twice after both dedups have run. Chaining per-pair rules fixes every
-- two-way overlap and leaves every three-way one half-fixed.
--
--   truth: 1 play.    lastfm + extension + statsfm  = 3
--   after extension<->lastfm:                        = 2
--   after statsfm<->lastfm too:                      = 2   <-- still wrong
--
-- The missing rule is extension<->statsfm, which has no Last.fm in it at all
-- and so was invisible to the pair table taken earlier (every row there was
-- paired against Last.fm).
--
-- So this asks three things:
--   1. how many fans carry all three routes,
--   2. how many carry extension + Stats.fm with NO Last.fm (a pair the earlier
--      probe could not see, and one that is live RIGHT NOW -- it does not wait
--      on the Pro gate, because neither source is Last.fm),
--   3. how many of either are actually listening, since a dormant row costs
--      nothing today.
--
-- Aggregates only: counts and day-spans. No handle, no fan, no username.
set default_transaction_read_only = on;

\echo '== how many routes does a fan carry? (extension counted from its own table) =='
with ext as (select distinct app_user_id from extension_scrobbles),
     src as (
       select app_user_id,
              bool_or(source = 'lastfm')  as lfm,
              bool_or(source = 'statsfm') as sfm
       from linked_accounts group by app_user_id
     ),
     all_fans as (
       select coalesce(s.app_user_id, e.app_user_id) as app_user_id,
              coalesce(s.lfm, false) as lfm,
              coalesce(s.sfm, false) as sfm,
              (e.app_user_id is not null) as ext
       from src s full outer join ext e on e.app_user_id = s.app_user_id
     )
select
  count(*) filter (where lfm and sfm and ext)             as all_three,
  count(*) filter (where lfm and sfm and not ext)         as lastfm_statsfm,
  count(*) filter (where lfm and ext and not sfm)         as lastfm_extension,
  count(*) filter (where sfm and ext and not lfm)         as statsfm_extension_no_lastfm,
  count(*) filter (where (lfm::int + sfm::int + ext::int) = 1) as single_route,
  count(*) filter (where (lfm::int + sfm::int + ext::int) = 0) as no_route,
  count(*)                                                as rows_seen
from all_fans;

\echo '== of the fans carrying BOTH the extension and Stats.fm, how many are listening? =='
\echo '   (this pair needs no Last.fm, so it is double counting TODAY, Pro gate or not)'
with ext_fans as (
  select app_user_id,
         max(created_at) as last_ext,
         count(*)        as ext_plays
  from extension_scrobbles group by app_user_id
),
sfm_fans as (select distinct app_user_id from linked_accounts where source = 'statsfm')
select
  count(*)                                                                as fans_both,
  count(*) filter (where e.last_ext > now() - interval '7 days')           as ext_active_7d,
  count(*) filter (where e.last_ext > now() - interval '30 days')          as ext_active_30d,
  min(e.ext_plays)                                                        as min_ext_plays,
  max(e.ext_plays)                                                        as max_ext_plays
from ext_fans e
join sfm_fans s on s.app_user_id = e.app_user_id;

\echo '== and of the all-three fans, how many are listening? =='
with ext_fans as (
  select app_user_id, max(created_at) as last_ext from extension_scrobbles group by app_user_id
),
src as (
  select app_user_id,
         bool_or(source = 'lastfm')  as lfm,
         bool_or(source = 'statsfm') as sfm
  from linked_accounts group by app_user_id
)
select
  count(*)                                                      as all_three_fans,
  count(*) filter (where e.last_ext > now() - interval '7 days')  as ext_active_7d,
  count(*) filter (where e.last_ext > now() - interval '30 days') as ext_active_30d
from src s
join ext_fans e on e.app_user_id = s.app_user_id
where s.lfm and s.sfm;
