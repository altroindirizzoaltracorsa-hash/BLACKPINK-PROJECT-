-- READ-ONLY. Which JISOO videos the YouTube board holds, and which it never
-- recorded at all.
--
-- Reported 2026-12-27: ADDICTED, Your Love, the earthquake and ADDICTED dance
-- performance videos missing from the board, and FLOWER's dance performance
-- possibly filed under the group. Two causes have different fixes and look
-- identical from the page:
--   * never recorded -- snapshot_youtube.py has MIN_VIEWS = 50,000,000, so a
--     video under the floor has NO ROW and no history that can be recovered;
--   * recorded but filtered at read time -- the board defaults to
--     kinds = mv,performance, so anything classified otherwise is held and
--     simply not shown, and showing it is a one-word change.
set local default_transaction_read_only = on;

\echo '== every JISOO-channel video we hold, newest reading first =='
select v.title, v.kind, v.channel,
       (select s.views from youtube_video_daily_stats s
         where s.video_ref = v.id order by s.date desc limit 1) as views,
       (select max(s.date) from youtube_video_daily_stats s where s.video_ref = v.id) as last_read
  from youtube_videos v
 where v.channel ilike '%jisoo%'
 order by views desc nulls last;

\echo ''
\echo '== the five named, searched by title across EVERY channel =='
select v.title, v.kind, v.channel,
       (select s.views from youtube_video_daily_stats s
         where s.video_ref = v.id order by s.date desc limit 1) as views
  from youtube_videos v
 where v.title ilike '%addicted%' or v.title ilike '%your love%'
    or v.title ilike '%earthquake%' or v.title ilike '%flower%'
 order by v.channel, views desc nulls last;

\echo ''
\echo '== what KINDS exist, and how many of each sit above/below the 50M floor =='
-- If a kind holds many rows and is not mv/performance, the board is hiding
-- them at read time and that is the cheaper fix.
select v.kind,
       count(*) as videos,
       count(*) filter (where lv.views >= 50000000) as at_or_above_50m,
       count(*) filter (where lv.views <  50000000) as below_50m
  from youtube_videos v
  left join lateral (
       select s.views from youtube_video_daily_stats s
        where s.video_ref = v.id order by s.date desc limit 1
  ) lv on true
 group by v.kind order by videos desc;
