-- WHY DID ONE FAN'S SHARE OF THE COMMUNITY FALL FROM ~10% TO ~6%?
--
-- Read-only. Asked 2026-12-31 by the owner, who saw "6.08% of every campaign
-- stream we logged was you" on the Recap and remembered it reading over 10%.
--
-- The share is mine.totalPlays / community.totalPlays in api/wrapped.js, and
-- BOTH SIDES COME FROM THE SAME AGGREGATION over user_daily_counts, so a fall
-- can come from either end. The denominator grew by over a million plays in
-- two backfills on 2026-12-30 (raw extension/chartsfy, then Last.fm day by
-- day); the numerator grew by much less. This measures both rather than
-- inferring one from the other.
--
-- THE TRACK SET IS MIRRORED FROM trackIdsOf(), NOT SPELLED OUT: every numeric
-- column of the row, minus the few that are not songs. jsonb_typeof(v) =
-- 'number' is the exact analogue of `typeof row[k] === 'number'`, so
-- chartsfy_counts (jsonb) and by_source (jsonb) fall out by type, exactly as
-- they do in the handler. A hand-written id list here would be a second copy
-- of the one thing CLAUDE.md records drifting every single time.
--
-- PRIVACY: aggregates, plus ONE fan's own window figures -- the owner's, which
-- they asked about -- under a masked id. No handles, no per-day listening, no
-- other fan's figures. The Actions log is public.
set default_transaction_read_only = on;

\echo '=== WINDOW: the Wrapped counts day_key >= 2026-06-30 ==='

-- Every row in the window, with its play total computed the handler's way.
create temporary view wshare as
select
  t.app_user_id,
  t.day_key,
  (select coalesce(sum(v::text::numeric), 0)
     from jsonb_each(to_jsonb(t)) as e(k, v)
    where jsonb_typeof(v) = 'number'
      and k not in ('app_user_id', 'day_key', 'updated_at', 'by_source', 'id')
  ) as plays
from public.user_daily_counts t
where t.day_key >= '2026-06-30';

\echo ''
\echo '=== 1. THE DENOMINATOR, AND HOW MUCH OF IT IS NEW ==='
\echo '--- user_daily_counts itself began 2026-08-13, so every row dated'
\echo '--- before that was CREATED by the Last.fm backfill on 2026-12-30.'
select
  sum(plays)                                                   as community_plays,
  count(distinct app_user_id)                                  as fans,
  sum(plays) filter (where day_key <  '2026-08-13')            as plays_before_the_table_existed,
  round(100.0 * sum(plays) filter (where day_key < '2026-08-13')
        / nullif(sum(plays), 0), 1)                            as pct_of_total,
  min(day_key)                                                 as first_day,
  max(day_key)                                                 as last_day
from wshare;

\echo ''
\echo '=== 2. THE COMMUNITY, MONTH BY MONTH ==='
select
  substr(day_key, 1, 7) as month,
  sum(plays)            as community_plays,
  count(distinct app_user_id) as fans_with_a_row
from wshare
group by 1
order by 1;

\echo ''
\echo '=== 3. WHICH ROW IS THE REPORTING FAN (window total nearest 159,906) ==='
\echo '--- masked id only. Listed with its neighbours so a near-miss is visible'
\echo '--- rather than silently reported as the match.'
with f as (
  select app_user_id, sum(plays) as total
  from wshare group by 1
)
select
  left(app_user_id, 8) || '...' as masked_id,
  total,
  round(100.0 * total / (select sum(plays) from wshare), 2) as pct_of_community
from f
order by abs(total - 159906)
limit 5;

\echo ''
\echo '=== 4. THE TOP WINDOW TOTALS, for scale ==='
with f as (
  select app_user_id, sum(plays) as total
  from wshare group by 1
)
select
  left(app_user_id, 8) || '...' as masked_id,
  total,
  round(100.0 * total / (select sum(plays) from wshare), 2) as pct_of_community
from f
order by total desc
limit 8;

\echo ''
\echo '=== 5. THAT FAN, MONTH BY MONTH ==='
\echo '--- if their July/August is near zero while the community has a lot of'
\echo '--- it, the whole fall is the denominator gaining months they were not'
\echo '--- streaming in (or were not reachable in).'
with target as (
  select app_user_id from wshare group by 1
  order by abs(sum(plays) - 159906) limit 1
)
select
  substr(w.day_key, 1, 7) as month,
  sum(w.plays)            as their_plays,
  (select sum(x.plays) from wshare x
    where substr(x.day_key,1,7) = substr(w.day_key,1,7)) as community_plays,
  round(100.0 * sum(w.plays) / nullif((select sum(x.plays) from wshare x
    where substr(x.day_key,1,7) = substr(w.day_key,1,7)), 0), 2) as their_pct
from wshare w
where w.app_user_id = (select app_user_id from target)
group by 1
order by 1;

\echo ''
\echo '=== 6. WHAT COUNTS AS A CAMPAIGN SONG, with community window plays ==='
\echo '--- this list IS the answer: whatever numeric columns the table has.'
select
  e.k            as song_id,
  sum(e.v::text::numeric) as community_plays
from public.user_daily_counts t,
     lateral jsonb_each(to_jsonb(t)) as e(k, v)
where t.day_key >= '2026-06-30'
  and jsonb_typeof(e.v) = 'number'
  and e.k not in ('app_user_id', 'day_key', 'updated_at', 'by_source', 'id')
group by 1
order by 2 desc;

\echo ''
\echo '=== 7. THAT FAN, SONG BY SONG ==='
with target as (
  select app_user_id from wshare group by 1
  order by abs(sum(plays) - 159906) limit 1
)
select
  e.k            as song_id,
  sum(e.v::text::numeric) as their_plays
from public.user_daily_counts t,
     lateral jsonb_each(to_jsonb(t)) as e(k, v)
where t.day_key >= '2026-06-30'
  and t.app_user_id = (select app_user_id from target)
  and jsonb_typeof(e.v) = 'number'
  and e.k not in ('app_user_id', 'day_key', 'updated_at', 'by_source', 'id')
group by 1
order by 2 desc;

rollback;
