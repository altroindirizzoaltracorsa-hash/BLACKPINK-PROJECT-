-- READ-ONLY. Did any YouTube video actually cross a 100M milestone while we
-- have been watching?
--
-- WHY: /api/youtube-milestones?crossed_within=120 returned ZERO crossings, and
-- zero has two completely different causes that look identical from outside --
-- the detection is broken, or no video has crossed. Across ~150 tracked videos
-- that reads as too few, but most of them are old performance clips gaining a
-- few thousand views a day, which need decades per 100M step. So the expected
-- number is dominated by a handful of fast videos and may genuinely be small.
-- This computes the same transition in SQL, independently of the JS, so the
-- two can disagree.
--
-- The rule mirrored here is the endpoint's: a crossing is a reading BELOW a
-- 100M boundary followed by one at or above it. A first reading is not a
-- crossing, and a fall back through a boundary is not one either.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. what history do we even have? ==='
\echo '    If the span is short, zero crossings says nothing about the code.'
select
  count(*)                                   as rows,
  count(distinct video_ref)                  as videos,
  min(date)                                  as first_day,
  max(date)                                  as last_day,
  (max(date) - min(date))                    as days_spanned
from youtube_video_daily_stats;

\echo ''
\echo '=== 2. crossings, computed in SQL ==='
with seq as (
  select
    s.video_ref,
    s.date,
    s.views,
    lag(s.views) over (partition by s.video_ref order by s.captured_at) as prev_views
  from youtube_video_daily_stats s
)
select
  v.title,
  seq.date                                   as first_seen_above,
  (floor(seq.views / 100000000.0) * 100)::bigint || 'M'  as milestone,
  seq.prev_views,
  seq.views
from seq
join youtube_videos v on v.id = seq.video_ref
where seq.prev_views is not null
  and floor(seq.views / 100000000.0) > floor(seq.prev_views / 100000000.0)
order by seq.date desc
limit 40;

\echo ''
\echo '=== 3. how close is anything to crossing? ==='
\echo '    The fastest movers decide whether crossings are rare or the code is'
\echo '    wrong. A video needing 400 days is not evidence of a bug.'
with latest as (
  select distinct on (s.video_ref) s.video_ref, s.views, s.date
  from youtube_video_daily_stats s
  order by s.video_ref, s.captured_at desc
)
select
  v.title,
  l.views,
  ((floor(l.views / 100000000.0) + 1) * 100000000 - l.views)::bigint as to_go,
  r.views_per_day::bigint                                            as per_day,
  case when r.views_per_day > 0
    then round(((floor(l.views / 100000000.0) + 1) * 100000000 - l.views) / r.views_per_day)
  end                                                                as days_out
from latest l
join youtube_videos v on v.id = l.video_ref
left join youtube_video_rates r on r.video_ref = l.video_ref
where r.views_per_day > 0
order by days_out nulls last
limit 15;
