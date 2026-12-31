-- READ-ONLY. How many fans could actually complete a 1/5/10/20/40/60 daily list?
--
--   Apply SQL  ->  file: supabase/2027_01_probe_daily_checklist_tiers.sql
--
-- The proposed list is "stream N songs by EACH of BLACKPINK, JISOO, JENNIE,
-- ROSE and LISA in a day". The binding constraint is the WEAKEST artist, not
-- the total: a fan who plays 300 songs that are all JUMP completes tier 1 for
-- BLACKPINK and tier 0 for everyone else. So every figure below is a MINIMUM
-- across the five, never a sum.
--
-- THIS IS A LOWER BOUND, AND THE BOUND IS THE WHOLE CAVEAT. user_daily_counts
-- holds the 25 CAMPAIGN columns only, so a ROSE listener playing APT. all day
-- counts 0 here. The owner has asked for the list to count ANY song by the
-- artist, which no per-day store has yet -- so real completion will be HIGHER
-- than this, by an unknown amount that is largest for the artists with the
-- fewest tracked songs. Quote these as "at least", never as "this many fans".
--
-- Aggregates only: counts and percentages, never a handle or one fan's figures.
set default_transaction_read_only = on;

\echo '=== 0. THE TRACKED SONGS EACH ARTIST HAS -- the shape behind everything below ==='
\echo 'BLACKPINK 4 (jump shutdown ddududu go) | JISOO 4 (click addicted sunshowers flower)'
\echo 'JENNIE 6 (ltal fallenangel heaven sth powertrip solo) | ROSE 2 (newtrick ttte)'
\echo 'LISA 9 (sawadika v12 cobra tarantino cutuoff sweat lwm ccety rockstar)'
\echo ''

with per_day as (
  select app_user_id, day_key,
         coalesce(jump,0)+coalesce(shutdown,0)+coalesce(ddududu,0)+coalesce(go,0)        as bp,
         coalesce(click,0)+coalesce(addicted,0)+coalesce(sunshowers,0)+coalesce(flower,0) as jisoo,
         coalesce(ltal,0)+coalesce(fallenangel,0)+coalesce(heaven,0)+coalesce(sth,0)
           +coalesce(powertrip,0)+coalesce(solo,0)                                        as jennie,
         coalesce(newtrick,0)+coalesce(ttte,0)                                            as rose,
         coalesce(sawadika,0)+coalesce(v12,0)+coalesce(cobra,0)+coalesce(tarantino,0)
           +coalesce(cutuoff,0)+coalesce(sweat,0)+coalesce(lwm,0)+coalesce(ccety,0)
           +coalesce(rockstar,0)                                                          as lisa
  from user_daily_counts
  where day_key >= '2026-12-01'
),
-- THE MINIMUM ACROSS THE FIVE is the tier a fan-day actually reached.
reached as (
  select app_user_id, day_key, least(bp, jisoo, jennie, rose, lisa) as tier_reached,
         bp, jisoo, jennie, rose, lisa
  from per_day
)
select 'December 2026, per FAN-DAY' as window,
       count(*)                                            as fan_days,
       count(*) filter (where tier_reached >= 1)           as t1,
       count(*) filter (where tier_reached >= 5)           as t5,
       count(*) filter (where tier_reached >= 10)          as t10,
       count(*) filter (where tier_reached >= 20)          as t20,
       count(*) filter (where tier_reached >= 40)          as t40,
       count(*) filter (where tier_reached >= 60)          as t60
from reached;

\echo ''
\echo '=== 2. AS A SHARE -- what fraction of active fan-days clears each rung ==='
with per_day as (
  select app_user_id, day_key,
         coalesce(jump,0)+coalesce(shutdown,0)+coalesce(ddududu,0)+coalesce(go,0)        as bp,
         coalesce(click,0)+coalesce(addicted,0)+coalesce(sunshowers,0)+coalesce(flower,0) as jisoo,
         coalesce(ltal,0)+coalesce(fallenangel,0)+coalesce(heaven,0)+coalesce(sth,0)
           +coalesce(powertrip,0)+coalesce(solo,0)                                        as jennie,
         coalesce(newtrick,0)+coalesce(ttte,0)                                            as rose,
         coalesce(sawadika,0)+coalesce(v12,0)+coalesce(cobra,0)+coalesce(tarantino,0)
           +coalesce(cutuoff,0)+coalesce(sweat,0)+coalesce(lwm,0)+coalesce(ccety,0)
           +coalesce(rockstar,0)                                                          as lisa
  from user_daily_counts where day_key >= '2026-12-01'
), reached as (
  select least(bp, jisoo, jennie, rose, lisa) as t from per_day
  where bp + jisoo + jennie + rose + lisa > 0        -- active days only
)
select count(*) as active_fan_days,
       round(100.0 * count(*) filter (where t >= 1)  / count(*), 1) as pct_t1,
       round(100.0 * count(*) filter (where t >= 5)  / count(*), 1) as pct_t5,
       round(100.0 * count(*) filter (where t >= 10) / count(*), 1) as pct_t10,
       round(100.0 * count(*) filter (where t >= 20) / count(*), 1) as pct_t20,
       round(100.0 * count(*) filter (where t >= 40) / count(*), 1) as pct_t40,
       round(100.0 * count(*) filter (where t >= 60) / count(*), 1) as pct_t60
from reached;

\echo ''
\echo '=== 3. WHICH ARTIST IS THE BOTTLENECK -- the one that decides the tier ==='
-- If one artist is the binding constraint on most days, the ladder is really
-- about that artist and the other four are decoration. ROSE has 2 tracked songs
-- against LISA's 9, so expect her -- and expect the gap to shrink once the list
-- counts any song rather than only campaign ones.
with per_day as (
  select coalesce(jump,0)+coalesce(shutdown,0)+coalesce(ddududu,0)+coalesce(go,0)        as bp,
         coalesce(click,0)+coalesce(addicted,0)+coalesce(sunshowers,0)+coalesce(flower,0) as jisoo,
         coalesce(ltal,0)+coalesce(fallenangel,0)+coalesce(heaven,0)+coalesce(sth,0)
           +coalesce(powertrip,0)+coalesce(solo,0)                                        as jennie,
         coalesce(newtrick,0)+coalesce(ttte,0)                                            as rose,
         coalesce(sawadika,0)+coalesce(v12,0)+coalesce(cobra,0)+coalesce(tarantino,0)
           +coalesce(cutuoff,0)+coalesce(sweat,0)+coalesce(lwm,0)+coalesce(ccety,0)
           +coalesce(rockstar,0)                                                          as lisa
  from user_daily_counts where day_key >= '2026-12-01'
)
select count(*) filter (where bp     = least(bp,jisoo,jennie,rose,lisa)) as bp_is_lowest,
       count(*) filter (where jisoo  = least(bp,jisoo,jennie,rose,lisa)) as jisoo_is_lowest,
       count(*) filter (where jennie = least(bp,jisoo,jennie,rose,lisa)) as jennie_is_lowest,
       count(*) filter (where rose   = least(bp,jisoo,jennie,rose,lisa)) as rose_is_lowest,
       count(*) filter (where lisa   = least(bp,jisoo,jennie,rose,lisa)) as lisa_is_lowest
from per_day where bp+jisoo+jennie+rose+lisa > 0;

\echo ''
\echo '=== 4. PER-ARTIST MEDIAN ON AN ACTIVE DAY -- where a rung sits per artist ==='
with per_day as (
  select coalesce(jump,0)+coalesce(shutdown,0)+coalesce(ddududu,0)+coalesce(go,0)        as bp,
         coalesce(click,0)+coalesce(addicted,0)+coalesce(sunshowers,0)+coalesce(flower,0) as jisoo,
         coalesce(ltal,0)+coalesce(fallenangel,0)+coalesce(heaven,0)+coalesce(sth,0)
           +coalesce(powertrip,0)+coalesce(solo,0)                                        as jennie,
         coalesce(newtrick,0)+coalesce(ttte,0)                                            as rose,
         coalesce(sawadika,0)+coalesce(v12,0)+coalesce(cobra,0)+coalesce(tarantino,0)
           +coalesce(cutuoff,0)+coalesce(sweat,0)+coalesce(lwm,0)+coalesce(ccety,0)
           +coalesce(rockstar,0)                                                          as lisa
  from user_daily_counts where day_key >= '2026-12-01'
)
select percentile_cont(0.5) within group (order by bp)::int     as bp_median,
       percentile_cont(0.5) within group (order by jisoo)::int  as jisoo_median,
       percentile_cont(0.5) within group (order by jennie)::int as jennie_median,
       percentile_cont(0.5) within group (order by rose)::int   as rose_median,
       percentile_cont(0.5) within group (order by lisa)::int   as lisa_median,
       percentile_cont(0.9) within group (order by rose)::int   as rose_p90,
       percentile_cont(0.9) within group (order by lisa)::int   as lisa_p90
from per_day where bp+jisoo+jennie+rose+lisa > 0;
