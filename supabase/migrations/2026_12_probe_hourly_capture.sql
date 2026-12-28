-- READ-ONLY. Hour by hour, how many plays did the extension record for one
-- Spotify account -- so it can be set beside what Chartsfy/Last.fm captured for
-- the same hours.
--
-- THE QUESTION: with the skipper off, are scrobbles still going missing?
-- Chartsfy's own per-hour read (?clock=1) shows 14:1, 15:16, 16:26, 17:26, 18:6
-- for 2026-12-26, which LOOKS like full capture from hour 16 once the skipper
-- stopped. But "26 an hour" only means full capture if the extension also
-- recorded ~26 in those hours, and that figure cannot be derived from the
-- overlap probe: its counts are a TRAILING 24h window, so a delta between two
-- readings is (new plays - plays that aged out), and whether anything aged out
-- depends on what this account did yesterday. Dividing one by the other gave
-- ~71%, which would mean a real ~29% shortfall -- and that number is an
-- artefact of the window, not a measurement. Per-hour counts from the table
-- cannot drift that way.
--
-- THREE CAUSES FIT THE CUMULATIVE GAP AND THEY HAVE DIFFERENT CONSEQUENCES:
--   1. Old skipper-on plays still inside the trailing window -- harmless, ages
--      out by itself.
--   2. Chartsfy's import lag at the leading edge (newest play 18:13 against a
--      19:08 clock) -- harmless, arrives within the hour.
--   3. Last.fm genuinely dropping a share of unskipped plays -- NOT harmless:
--      it would mean a Last.fm-only fan is permanently short by that fraction,
--      which matters far more than the double-count question this test was set
--      up for.
-- Only a per-hour comparison separates them: (1) shows as early hours short,
-- (2) as the newest hour short, (3) as EVERY hour short by a similar fraction.
--
-- Aggregates only: an hour and a count. No titles, no artists, no per-play
-- timestamps, no user id, no email. The account string is the owner's own and
-- already appears in this repo's (public) Actions logs.
set default_transaction_read_only = on;

\echo ''
\echo '=== extension plays per UTC hour, last 36h, for this one account ==='
\echo '    Set these beside Chartsfy ?clock=1 for the same hours. Equal counts'
\echo '    in the skipper-off hours means nothing was lost; a uniform shortfall'
\echo '    across every hour means Last.fm is dropping plays.'
select
  to_char(date_trunc('hour', es.listened_at), 'YYYY-MM-DD HH24:00') as utc_hour,
  count(*)                                                          as extension_plays
from extension_scrobbles es
where es.spotify_account ilike 'snetilw'
  and es.listened_at >= now() - interval '36 hours'
group by 1
order by 1;

\echo ''
\echo '=== and the totals, so the per-hour rows can be checked against them ==='
select
  count(*)                        as plays_36h,
  min(es.listened_at)             as first_play,
  max(es.listened_at)             as last_play
from extension_scrobbles es
where es.spotify_account ilike 'snetilw'
  and es.listened_at >= now() - interval '36 hours';
