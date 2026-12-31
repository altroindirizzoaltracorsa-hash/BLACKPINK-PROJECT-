-- Raw Last.fm plays, kept because the key is being given up.
-- Written by .github/scripts/backfill_lastfm_raw.mjs. Sibling of
-- chartsfy_scrobbles.sql and extension_scrobbles.sql -- read the key comment
-- there before changing the one here; it is the same reasoning.
--
-- WHY THIS TABLE EXISTS AT ALL, AND WHY IT IS BEING CREATED ON THE LAST DAY.
-- The owner is not renewing Last.fm Pro and stops reading the API on 1 January
-- 2027. user.getRecentTracks is the ONLY Last.fm method with dates in it, so
-- after that date no dated Last.fm history can be obtained again, at any price
-- short of re-subscribing. What we had stored until now was:
--
--   user_daily_counts        (fan, UTC day, track id) -> count, 25 songs only
--   wrapped_scrobble_charts  per-entity totals, NO dates inside
--   bu_lfm_cache_v1          all-time totals, undated
--   leaderboard_archive      a daily board snapshot
--
-- i.e. the day-level campaign history and nothing else. Two things were being
-- discarded, both at backfill_lastfm_daily.mjs:164-178:
--
--   const id = lfmTrackIdFor(s);
--   if (!id) continue;          // every NON-CAMPAIGN play, dropped
--   const day = dayKeyOf(uts);  // the SECOND reduced to a UTC date
--
-- So time of day was unrecoverable for the whole year, and a Pink Venom, Typa
-- Girl or Dracula play reached no dated store anywhere. This table keeps both.
--
-- WHY RAW STRINGS AND A NULLABLE track_id. api/ingest-scrobble.js resolves a
-- track_id AT INGEST, which is why 10,962 extension plays sat in solo_<member>
-- buckets and needed a one-off UPDATE when four targets were promoted on
-- 2026-12-16. Here artist/track/album are stored exactly as Last.fm sent them
-- and track_id is only a RECOMPUTABLE CACHE of what lfmTrackIdFor said at the
-- time: NULL means "not a campaign track", which is most of the point of this
-- table, not a failure. A later `also:` entry, casing fix or new release
-- repairs history by re-deriving from the strings.
create table if not exists lastfm_scrobbles (
  id           uuid primary key default gen_random_uuid(),
  app_user_id  uuid not null references auth.users(id) on delete cascade,
  -- WHICH Last.fm handle. A fan runs several ON PURPOSE -- Last.fm refuses
  -- scrobbles past a daily cap (error 5), so a heavy streamer needs one account
  -- per cap's worth of listening, and one board row here carries up to 38. Two
  -- of a fan's handles can therefore scrobble the same song at the same second
  -- from different Spotify accounts; without this column in the key below, one
  -- of those plays is silently dropped.
  handle       text not null,
  artist       text not null,
  track        text not null,
  -- THE ALBUM IS THE REASON THIS IS WORTH MORE THAN A TIMESTAMP FIX.
  -- getRecentTracks carries album.#text on every play, and nothing we own has
  -- ever stored a DATED album. wrapped_scrobble_charts holds album totals with
  -- no dates inside, and extension_scrobbles / chartsfy_scrobbles store no
  -- album string at all. Nullable because coverage is a property of the CLIENT
  -- the fan scrobbles with, not of the API: '' is normalised to NULL here so
  -- "this scrobbler sends no album" cannot be mistaken for an album named "".
  album        text,
  -- LAST.FM'S OWN RESOLVED IDENTITY, which is a different thing from the
  -- strings beside it and is what this project keeps needing. The `also:` dedup
  -- in cron-scrobbles.js keys on mbid precisely because Last.fm autocorrects
  -- `pOwEr tRiP` to `Power Trip` under the SAME mbid, and artist_mbid is the
  -- only field that separates BLACKPINK's LISA from the Japanese singer LiSA
  -- without guessing at letter case. Both nullable: plenty of scrobbles carry
  -- neither, and an absent mbid says nothing about the play.
  track_mbid   text,
  artist_mbid  text,
  played_at    timestamptz not null,
  -- SAME SONG, SAME SECOND, TWICE -- see chartsfy_scrobbles.sql for the long
  -- version. date.uts is a Unix SECOND, so a bulk import or a re-scrobble can
  -- land two plays of one song on one second, and the live counting path holds
  -- a COUNT rather than testing existence for exactly that reason. A plain key
  -- on (played_at, track) would make this table permanently disagree with the
  -- campaign counters about the same fan's same day, so the Nth play of one
  -- song at one instant carries occurrence = N-1, assigned by the writer.
  --
  -- STABLE ACROSS RE-RUNS only as far as Last.fm returns a fixed window in a
  -- fixed order, which it does in practice and does not promise. The cost if it
  -- ever does not is ONE DIRECTION ONLY: a re-run numbers a group differently
  -- and inserts rows that are already there under other occurrences, i.e. a
  -- duplicate, never a lost play. Reads that care should count DISTINCT
  -- (played_at, artist, track) per handle rather than trusting occurrence.
  occurrence   smallint not null default 0,
  track_id     text,
  created_at   timestamptz not null default now(),
  unique (app_user_id, handle, played_at, artist, track, occurrence)
);

-- The unique constraint's own index is prefixed (app_user_id, handle,
-- played_at), so a walk of ONE fan across ALL their handles in a time range
-- cannot use its played_at part -- handle sits in between. That walk is the
-- whole purpose of the table (a dated artist/album chart for a fan), hence this.
create index if not exists lastfm_scrobbles_user_played_idx
  on lastfm_scrobbles(app_user_id, played_at);

-- A dated artist or album chart scans by name over a range, and this table is
-- the largest of the three raw stores by an order of magnitude (~2M rows for the
-- Recap window alone, against 411k extension and ~18k chartsfy).
create index if not exists lastfm_scrobbles_artist_idx
  on lastfm_scrobbles(artist, played_at);

-- Writes happen only via the service-role key in the backfill, so RLS stays on
-- with no public write policy (service role bypasses RLS). A profile owner may
-- read their own rows if this is ever exposed client-side.
alter table lastfm_scrobbles enable row level security;

-- Re-runnable, which `create policy` is not: it has no IF NOT EXISTS, so a
-- second apply of this file would stop here with "policy already exists" -- and
-- THE GRANTS BELOW IT WOULD NEVER RUN. In one transaction, so a reader of a live
-- table sees the old policy or the new one and never the gap between them (RLS
-- with no policy denies everything, which is safe but is still an outage).
begin;
drop policy if exists "read own lastfm scrobbles" on lastfm_scrobbles;
create policy "read own lastfm scrobbles" on lastfm_scrobbles
  for select using (auth.uid() = app_user_id);
commit;

-- Grants, stated rather than inherited. Supabase stopped auto-granting Data API
-- access to new public tables on 2026-10-30, so WITHOUT THIS LINE the backfill
-- is refused at runtime on a table that looks correctly locked down --
-- chartsfy_tokens.sql omitted it and the whole read path would have been denied
-- by Postgres. The service role bypasses RLS but NOT table grants.
grant select, insert, update, delete on table lastfm_scrobbles to service_role;
-- `select` to authenticated is what the policy above is for: without a grant the
-- policy is still there, still correct, and matches nothing. It exposes only the
-- owner's own rows. Nothing in the site reads this from the browser today; if
-- that stays true, dropping this line is a safe tightening.
grant select on table lastfm_scrobbles to authenticated;
