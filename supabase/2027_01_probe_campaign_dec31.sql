-- READ-ONLY. Why /api/streams?action=backfill-history answers
-- "No artist_tracks row carries 5H1sKFMzDeMtXwND3V6hRY" for jump, and what the
-- real 30/31 December figures are for all eight campaign tracks.
--
-- Prints Spotify catalogue metadata and play counts only -- song names, album
-- names, track ids, dates, stream totals. No fan data of any kind, because the
-- Actions log is public.
--
-- Run: Apply SQL workflow, file = supabase/2027_01_probe_campaign_dec31.sql
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. does any artist_tracks row carry each campaign Spotify id? ==='
\echo '(track_ref null = the id is in no row, which is what backfill-history reports)'
with ids(k, sid) as (values
  ('jump',     '5H1sKFMzDeMtXwND3V6hRY'),
  ('flower',   '69CrOS7vEHIrhC2ILyEi0s'),
  ('solo',     '2wVDWtLKXunswWecARNILj'),
  ('ttte',     '1z5ebC9238uGoBgzYyvGpQ'),
  ('rockstar', '65ZihkVQO3KqPj7ZKxmcev'),
  ('shutdown', '6tCd8bPvYnceDG7W9M1RMk'),
  ('ddududu',  '69BIczdH6QMnFx7dsSssN8'),
  ('go',       '0mYa3o6tlUN5HRippmKmwH')
)
select i.k, i.sid, t.id as track_ref, t.name, t.album
from ids i
left join artist_tracks t on t.source_track_ids @> array[i.sid]
order by i.k, t.id;

\echo ''
\echo '=== 2. 30 + 31 December, via the id match (the path backfill-history uses) ==='
with ids(k, sid) as (values
  ('jump',     '5H1sKFMzDeMtXwND3V6hRY'),
  ('flower',   '69CrOS7vEHIrhC2ILyEi0s'),
  ('solo',     '2wVDWtLKXunswWecARNILj'),
  ('ttte',     '1z5ebC9238uGoBgzYyvGpQ'),
  ('rockstar', '65ZihkVQO3KqPj7ZKxmcev'),
  ('shutdown', '6tCd8bPvYnceDG7W9M1RMk'),
  ('ddududu',  '69BIczdH6QMnFx7dsSssN8'),
  ('go',       '0mYa3o6tlUN5HRippmKmwH')
)
select i.k, t.name, s.date, s.streams, s.daily_delta, s.stale
from ids i
join artist_tracks t on t.source_track_ids @> array[i.sid]
join track_daily_stats s on s.track_ref = t.id
where s.date between date '2026-12-29' and date '2027-01-02'
order by i.k, s.date;

\echo ''
\echo '=== 3. the same eight BY NAME, with the ids each row really carries ==='
\echo '(check-track.yml looks up by name and found JUMP, so the names exist)'
select t.id, t.artist_id, t.name, t.album, t.source_track_ids
from artist_tracks t
where lower(t.name) in ('jump','shut down','ddu-du ddu-du','go','flower','solo',
                        'toxic till the end','rockstar')
order by lower(t.name), t.id;

\echo ''
\echo '=== 4. 30 Dec - 2 Jan for every row found by name ==='
select t.name, s.date, s.streams, s.daily_delta, s.stale
from artist_tracks t
join track_daily_stats s on s.track_ref = t.id
where lower(t.name) in ('jump','shut down','ddu-du ddu-du','go','flower','solo',
                        'toxic till the end','rockstar')
  and s.date between date '2026-12-29' and date '2027-01-02'
order by lower(t.name), s.date, t.id;

\echo ''
\echo '=== 5. how far track_daily_stats reaches (is 1 Jan in yet?) ==='
select max(date) as newest_day, count(*) filter (where date = (select max(date) from track_daily_stats)) as rows_on_newest
from track_daily_stats;
