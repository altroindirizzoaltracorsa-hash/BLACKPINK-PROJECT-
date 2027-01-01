-- Per-fan, per-day, per-artist NON-CAMPAIGN play counts, for the daily to-do
-- list ("stream a song by each of the five today").
--
-- WHY A FUNCTION AND NOT A READ FROM THE ENDPOINT. PostgREST can neither
-- GROUP BY nor SELECT DISTINCT, and it CAPS A SELECT AT 1000 ROWS while
-- IGNORING .limit() above that. Two separate diagnostics in this project have
-- already reported confident nonsense off an arbitrary unsorted slice of 1000
-- rows (the Chartsfy overlap probe read "largely disjoint"; the Wrapped
-- community panel computed its totals from 1000 of 146,611 chart rows). A
-- heavy fan plays hundreds of songs a day, so counting these in JavaScript
-- would mean paging thousands of rows on every page view. Grouped here, one
-- fan's 90 days come back as a few hundred rows at most.
--
-- WHY NON-CAMPAIGN ONLY, AND WHY THAT IS NOT AN OMISSION. The campaign half of
-- the list is read from user_daily_counts, which every source already feeds --
-- including these two. Counting campaign plays here as well would count them
-- TWICE for exactly the fans who use these sources. The two filters below are
-- each the table's own documented meaning of "not a campaign track", not a
-- guess:
--   * chartsfy_scrobbles.track_id IS NULL  -- its own header says NULL means
--     "not a campaign track, which is the whole point of the table".
--   * extension_scrobbles.track_id in the five classifyArtist() buckets --
--     ingest-scrobble.js files a non-campaign play under 'bp_group' or
--     'solo_<member>' and a campaign play under its track id.
--
-- WHY THE ARTIST STRING COMES BACK RAW. Deciding which of the five a credit
-- names is a RULE, and this project has one of it (lib/artist_credit.mjs).
-- Writing that rule again in SQL is how "JENNIE, Grand Theft Auto VI" ends up
-- credited by the Wrapped and not by this list, with nothing anywhere to say
-- so -- the shape CLAUDE.md records costing four title matchers a month of
-- silent disagreement. So SQL groups, and JavaScript judges.
--
-- THE DAY IS THE UTC DAY, spelled as UTC on purpose. The site's whole day
-- boundary is 00:00 UTC because that is when Spotify's streaming day resets
-- worldwide, and CLAUDE.md records six copies of a local-hour boundary going
-- wrong at a DST changeover. `at time zone 'UTC'` converts a timestamptz to the
-- UTC wall clock; it is NOT a named local zone and must never become one.
--
-- Read-only by construction and STABLE, so Postgres may cache it per statement.
begin;

create or replace function todo_raw_artist_days(
  p_uid  uuid,
  p_from timestamptz,
  p_to   timestamptz
) returns table (
  source  text,
  day_key text,
  label   text,      -- extension: the artist BUCKET; chartsfy: the RAW credit
  plays   bigint
) language sql stable security definer set search_path = public as $$
  select 'extension'::text,
         ((e.listened_at at time zone 'UTC')::date)::text,
         e.track_id,
         count(*)::bigint
    from extension_scrobbles e
   where e.app_user_id = p_uid
     and e.listened_at >= p_from
     and e.listened_at <  p_to
     -- ENUMERATED, never `like 'solo%'`: `solo` IS a campaign track id
     -- (JENNIE's SOLO), so a prefix match would pull campaign plays into the
     -- non-campaign half and double count them.
     and e.track_id in ('bp_group', 'solo_jisoo', 'solo_jennie', 'solo_rose', 'solo_lisa')
   group by 1, 2, 3

  union all

  select 'chartsfy'::text,
         ((c.played_at at time zone 'UTC')::date)::text,
         c.artist,
         count(*)::bigint
    from chartsfy_scrobbles c
   where c.app_user_id = p_uid
     and c.played_at >= p_from
     and c.played_at <  p_to
     and c.track_id is null
   group by 1, 2, 3
$$;

-- Grants, stated rather than inherited -- Supabase stopped auto-granting Data
-- API access to new objects on 2026-10-30, and chartsfy_tokens.sql configured
-- RLS exactly as intended while omitting this, which would have had the whole
-- read path refused by Postgres on an object that looked correctly locked down.
-- service_role only: this returns one fan's listening, so it is not for
-- `authenticated`, where any signed-in reader could ask about any fan.
revoke all on function todo_raw_artist_days(uuid, timestamptz, timestamptz) from public;
grant execute on function todo_raw_artist_days(uuid, timestamptz, timestamptz) to service_role;

commit;
