-- OUTCOME, 2026-12-16: THERE WAS NO ttte GAP. This probe's second query is
-- what settled it -- fan 539382 holds flower 3,012 / solo 173 / rockstar 663
-- / ttte 1,874, and the board matched the first three to the digit, so their
-- row had plainly refreshed. The missing ttte figure turned out to be the
-- GitHub notice cap in probe-page.yml collapsing a 213-row board into five
-- lines; probe-board-field.yml reads overall_ttte max 2,923. Kept because the
-- per-fan holdings view is the thing that broke the false hypothesis.
--
-- PROBE ONLY — selects, no writes. No usernames: fans are shown as a short
-- hash of their id, which is enough to tell "the same person" from "a
-- different person" without identifying either.
--
-- WHAT THE FIRST PROBE SETTLED. For flower, rockstar and solo the board's top
-- all-time figure EQUALS the biggest single extension holder, to the digit
-- (3,011/3,012 · 663 · 173). For ttte the biggest holder has 2,308 and the
-- board's top reads 127. And the all-dead-guard candidate is dead: ttte's
-- holders have MORE working sources than flower's (3 Stats.fm vs 2), and the
-- same number with none.
--
-- THE QUESTION NOW. If one fan holds both the 3,012 flower plays and the
-- 2,308 ttte plays, then their row plainly DID refresh — flower moved — and a
-- refresh problem is ruled out entirely, leaving something specific to the
-- `ttte` id in the counting path. If they are different fans, the ttte holder
-- may simply not have been reached.
--
-- Everything each top holder owns is printed on one row, so the comparison is
-- within a fan rather than across them.

\echo '== the top holder of each song, and what that same fan holds of the others =='
with per as (
  select track_id, app_user_id, count(*) as n
  from extension_scrobbles
  where track_id in ('flower', 'solo', 'ttte', 'rockstar')
  group by track_id, app_user_id
), top as (
  select distinct on (track_id) track_id, app_user_id, n
  from per
  order by track_id, n desc
)
select t.track_id                                as top_holder_of,
       left(md5(t.app_user_id::text), 6)         as fan,
       coalesce(f.n, 0)                          as their_flower,
       coalesce(s.n, 0)                          as their_solo,
       coalesce(x.n, 0)                          as their_ttte,
       coalesce(r.n, 0)                          as their_rockstar
from top t
left join per f on f.app_user_id = t.app_user_id and f.track_id = 'flower'
left join per s on s.app_user_id = t.app_user_id and s.track_id = 'solo'
left join per x on x.app_user_id = t.app_user_id and x.track_id = 'ttte'
left join per r on r.app_user_id = t.app_user_id and r.track_id = 'rockstar'
order by t.track_id;

\echo ''
\echo '== every fan holding any of the four, one row each =='
-- The whole population is only a handful of fans, so the full picture costs
-- nothing and removes the need to guess which rows the summary hid.
select left(md5(app_user_id::text), 6) as fan,
       count(*) filter (where track_id = 'flower')   as flower,
       count(*) filter (where track_id = 'solo')     as solo,
       count(*) filter (where track_id = 'ttte')     as ttte,
       count(*) filter (where track_id = 'rockstar') as rockstar,
       max(listened_at)                              as last_play
from extension_scrobbles
where track_id in ('flower', 'solo', 'ttte', 'rockstar')
group by app_user_id
order by ttte desc, flower desc;

\echo ''
\echo '== does the ttte holder have a profile row at all? =='
-- An extension play is keyed by app_user_id. A fan with no profile, or whose
-- profile carries no linked account, may never be walked by the refresh --
-- which would be a different bug with a different fix.
with holders as (
  select distinct app_user_id from extension_scrobbles where track_id = 'ttte'
)
select left(md5(h.app_user_id::text), 6)                       as fan,
       (p.id is not null)                                      as has_profile,
       (select count(*) from linked_accounts la
         where la.app_user_id = h.app_user_id)                 as linked_accounts,
       (select count(*) from extension_scrobbles e
         where e.app_user_id = h.app_user_id
           and e.track_id = 'ttte')                            as ttte_plays
from holders h
left join profiles p on p.id::text = h.app_user_id::text
order by ttte_plays desc;
