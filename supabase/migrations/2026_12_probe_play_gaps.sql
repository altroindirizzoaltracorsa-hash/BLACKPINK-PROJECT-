-- READ-ONLY. How long is each play actually lasting?
--
-- THE CHALLENGE THAT PROMPTED IT, and it was right: "if i turned off the
-- skipper, it's not a matter of how much of the song has been played or not."
-- Correct -- a song played through clears both bars (the extension's 40s and
-- Last.fm's 50%-or-4-minutes), so full playback cannot produce a shortfall.
--
-- TWO THINGS ALREADY REFUTE THE EXPLANATION I GAVE:
--   1. The capture ratio is FLAT either side of the moment the skipper went
--      off -- hour 15: 72.7%, hour 16: 72.2%, hour 17: 74.3%. If the skipper
--      determined it, 15 and 17 could not match within two points.
--   2. The extension recorded 36 plays in hour 16, i.e. one every 100 seconds.
--      A 3-minute song played through caps out near 20 an hour.
-- So the tracks were not playing to completion -- but "100 seconds" is
-- arithmetic off an hourly count, not a measurement of plays. This measures the
-- plays.
--
-- WHAT THE ANSWER MEANS, decided before looking so the reading is not fitted to
-- whatever comes back:
--   gaps clustering ~64-81s  -> Skipper Pro is still running; it did not stop.
--   gaps clustering ~100s    -> something is advancing tracks around Last.fm's
--                               50% bar for a 3-minute song, which is exactly
--                               how a STABLE partial capture arises.
--   gaps clustering ~180-210s -> songs really are playing through, the
--                               threshold story is dead, and the shortfall is
--                               something else entirely (a Last.fm daily cap,
--                               a refusal, or an import gap) -- in which case
--                               this is a real loss and matters far more than
--                               the double count.
--
-- A GAP IS A LOWER BOUND ON A PLAY'S LENGTH, not the length itself: it is the
-- distance between two recorded START times, so a pause or a tab switch
-- inflates it and nothing deflates it. That direction is the safe one here --
-- it cannot manufacture the "too short" reading the first two hypotheses need.
--
-- Aggregates only: second-counts and percentiles. No titles, no artists, no
-- individual timestamps, no user id, no email.
set default_transaction_read_only = on;

\echo ''
\echo '=== gaps between consecutive plays, per hour (seconds) ==='
with g as (
  select
    date_trunc('hour', es.listened_at) as hr,
    extract(epoch from (es.listened_at
      - lag(es.listened_at) over (order by es.listened_at)))::int as gap_s
  from extension_scrobbles es
  where es.spotify_account ilike 'snetilw'
    and es.listened_at >= now() - interval '12 hours'
)
select
  to_char(hr, 'YYYY-MM-DD HH24:00')                    as utc_hour,
  count(*) filter (where gap_s is not null)            as gaps,
  min(gap_s)                                           as min_s,
  percentile_disc(0.25) within group (order by gap_s)  as p25_s,
  percentile_disc(0.50) within group (order by gap_s)  as median_s,
  percentile_disc(0.75) within group (order by gap_s)  as p75_s,
  max(gap_s)                                           as max_s
from g
where gap_s is not null and gap_s between 1 and 1800
group by 1
order by 1;

\echo ''
\echo '=== the whole window, and how the gaps are distributed ==='
with g as (
  select extract(epoch from (es.listened_at
    - lag(es.listened_at) over (order by es.listened_at)))::int as gap_s
  from extension_scrobbles es
  where es.spotify_account ilike 'snetilw'
    and es.listened_at >= now() - interval '12 hours'
)
select
  count(*) filter (where gap_s between 1 and 45)    as "<=45s",
  count(*) filter (where gap_s between 46 and 85)   as "46-85s (skipper band)",
  count(*) filter (where gap_s between 86 and 120)  as "86-120s",
  count(*) filter (where gap_s between 121 and 170) as "121-170s",
  count(*) filter (where gap_s >= 171)              as ">=171s (full play)",
  percentile_disc(0.50) within group (order by gap_s) as overall_median_s
from g
where gap_s is not null and gap_s between 1 and 1800;
