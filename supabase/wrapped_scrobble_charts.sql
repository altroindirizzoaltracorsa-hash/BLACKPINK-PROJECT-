-- Per-fan artist and album play counts for the Wrapped, captured from Last.fm.
-- Written by .github/scripts/capture_wrapped_charts.mjs. Read by api/wrapped.js.
--
-- WHY THIS EXISTS. index.html has had the renderers, the dedup note and an
-- honest "coming soon" card for both charts since 2026-12-05, and nothing on
-- the server could fill them: user_daily_counts holds only the 24 campaign
-- tracks, which is exactly the data test_wrapped_artists.mjs exists to stop
-- anyone ranking the five members over -- those are spread LISA 8, JENNIE 5,
-- BLACKPINK 4, JISOO 3, ROSÉ 1, so a ranking over them measures which songs we
-- track rather than what anyone played.
--
-- WHY A TABLE AND NOT A LIVE READ. The direct Last.fm read ends on 1 January
-- (the owner's decision, recorded in CLAUDE.md), so these figures are readable
-- for a few days and then never again. They are captured once and stored.
-- Re-deriving them later is not an option that exists.
--
-- WHY NOT RAW PLAYS. Measured rather than assumed: one account reports 388,619
-- plays all time and 28,251 in June alone, so paging user.getRecentTracks for
-- its window is ~900 requests and the board would be tens of thousands of pages
-- and millions of rows. user.getWeeklyArtistChart and getWeeklyAlbumChart take
-- an arbitrary from/to and return per-artist and per-album playcounts directly
-- -- confirmed honouring the range (one day / one month / six months returned
-- 0 / 13,000 / 78,630 plays, three increasing totals; an ignored range gives
-- the same figure three times). So this is 2 calls per fan.
--
-- WHAT IS LOST BY STORING AGGREGATES, said plainly: there is no per-day or
-- per-track detail here. Dated campaign-track history is user_daily_counts'
-- job and backfill_lastfm.mjs fills it; this table answers "which artists and
-- which albums", which is all the two waiting charts ask for.
--
-- WHY THE CREDIT STRING IS STORED RAW. Last.fm credits by STRING, and the
-- strings really in use are "BLACKPINK", "JISOO", "Jennie", "Lisa", "Rosé",
-- "Lady Gaga, BLACKPINK", "Dua Lipa, BLACKPINK", "LISA, Anitta, Rema, FIFA
-- Sound", "JENNIE, Grand Theft Auto VI" -- casing varies and collaborations
-- carry several names. Attribution to a member is therefore a RULE over these
-- strings, and the rule has already been got wrong once in this repo on a
-- neighbouring axis (MEMBER_MAP folding 'LiSA' into LISA, reverted). Storing
-- the string means the rule can be re-decided without a re-fetch that will be
-- impossible. api/ingest-scrobble.js resolving at ingest is why 10,962
-- extension plays needed a one-off UPDATE.
create table if not exists wrapped_scrobble_charts (
  app_user_id  uuid not null references auth.users(id) on delete cascade,
  -- WHICH SCROBBLER. Not cosmetic and not beside the key but IN it: `handle`
  -- means a different thing per source (a Last.fm handle, a Stats.fm user id, a
  -- Spotify account name) and nothing stops two of them being the same string,
  -- so without this a fan whose Last.fm and Stats.fm are both
  -- `blackpinkshazam` would have one source silently overwrite the other --
  -- the same failure `handle` was added to the key to prevent, one axis over.
  -- An allowlist, so a typo in the capture fails here rather than quietly
  -- creating a fifth source nothing reads.
  -- (Added by supabase/2026_12_wrapped_charts_source.sql, which is what a live
  -- database applies; this is what a fresh project gets.)
  source       text not null default 'lastfm'
                 check (source in ('lastfm', 'statsfm', 'extension', 'chartsfy')),
  -- WHICH handle. A fan averages 1.93 Last.fm handles and one carries 38, so
  -- without this a second handle's chart would overwrite the first's silently
  -- -- and a fan links a second handle precisely because Last.fm's daily cap
  -- refused the first, i.e. the heaviest listeners are the ones it would eat.
  handle       text not null,
  -- 'artist' or 'album'. One table because they are the same measurement over
  -- the same window from the same pair of calls, and two tables would be two
  -- places for the window bounds to disagree.
  -- 'artist', 'album' or 'track'. One table because all three are the same
  -- measurement over the same window from the same three calls, and separate
  -- tables would be three places for the window bounds to disagree.
  --
  -- WHY 'track' IS HERE AT ALL. The page has an ALL SONGS / CAMPAIGN toggle,
  -- and the campaign side of it cannot be built from artist-level counts --
  -- there is no way to filter an artist total down to 24 songs. The obvious
  -- alternative was a hand-written map from campaign track id to member, and
  -- test_wrapped_artists.mjs exists specifically to refuse that. Per-track
  -- counts carry Last.fm's OWN credit string, so the artist is data rather
  -- than a map somebody maintains.
  kind         text not null check (kind in ('artist', 'album', 'track')),
  -- The credit string exactly as Last.fm returned it. For kind='album' this is
  -- the album's artist.
  artist       text not null,
  -- The album name, '' for kind='artist' rather than NULL so it can sit in the
  -- primary key: a NULL in a key matches nothing, so two artist rows for one
  -- fan would both insert instead of conflicting.
  album        text not null default '',
  -- The track name for kind='track', '' otherwise. Same empty-string-not-NULL
  -- reason as `album`: a NULL in a primary key matches nothing, so every row
  -- would insert instead of conflicting and a re-run would duplicate the lot.
  track        text not null default '',
  plays        integer not null check (plays >= 0),
  mbid         text,
  -- THE WINDOW TRAVELS WITH THE FIGURE, because each fan's differs: it starts
  -- at the day THEY linked, since their earlier plays are not ours to count.
  -- A play count with no span attached is the single most-repeated failure in
  -- this project's history, and here the span is not even the same between two
  -- rows of one table. Stored per row so every row is self-describing.
  window_from  timestamptz not null,
  window_to    timestamptz not null,
  fetched_at   timestamptz not null default now(),
  primary key (app_user_id, source, handle, kind, artist, album, track)
);

-- The read in api/wrapped.js is "every row, grouped" for the community panel
-- and "this fan's rows" for the personal one.
create index if not exists wrapped_charts_user_idx
  on wrapped_scrobble_charts(app_user_id, kind);
create index if not exists wrapped_charts_kind_plays_idx
  on wrapped_scrobble_charts(kind, plays desc);

-- Writes happen only via the service-role key in the capture script, so RLS
-- stays on with no public write policy. A profile owner may read their own.
alter table wrapped_scrobble_charts enable row level security;

-- Re-runnable, which `create policy` is not: it has no IF NOT EXISTS, so a
-- second apply of this file would stop here with "policy already exists" and
-- THE GRANTS BELOW IT WOULD NEVER RUN. In one transaction, so a reader of a
-- live table sees the old policy or the new one and never the gap between them
-- (RLS with no policy denies everything, which is safe and is still an outage).
begin;
drop policy if exists "read own wrapped charts" on wrapped_scrobble_charts;
create policy "read own wrapped charts" on wrapped_scrobble_charts
  for select using (auth.uid() = app_user_id);
commit;

-- Grants, stated rather than inherited. Supabase stopped auto-granting Data API
-- access to new public tables on 2026-10-30 and this table is created after
-- that date, so WITHOUT THIS LINE every write below would be refused at runtime
-- on a table that looked correctly locked down. chartsfy_tokens.sql shipped
-- exactly that bug. The service role bypasses RLS but NOT table grants.
grant select, insert, update, delete on table wrapped_scrobble_charts to service_role;
-- `select` to authenticated is what the policy above is for: without a grant
-- the policy is still there, still correct, and matches nothing. It exposes
-- only the owner's own rows. api/wrapped.js reads this server-side with the
-- service role, so if nothing ever reads it from the browser, dropping this
-- line is a safe tightening.
grant select on table wrapped_scrobble_charts to authenticated;

-- ── POOLED ACROSS FANS, BECAUSE POSTGREST CAPS A SELECT AT 1000 ROWS ───────
--
-- NOT AN OPTIMISATION. api/wrapped.js first read this table directly with
-- `.limit(200000)`, and PostgREST's server-side max-rows ignored it: the
-- community panel computed its totals from EXACTLY 1000 of 146,611 rows --
-- 0.7% -- and produced figures that looked entirely reasonable. BLACKPINK's
-- pooled 1,332,443 plays rendered as a `complete` of 23,660, the album chart
-- read "rosie 12, Ruby 7", and the whole campaign total came to 18.
--
-- An arbitrary unsorted slice is indistinguishable from a real answer, which
-- is exactly how this cap once made the Chartsfy overlap probe report
-- "largely disjoint" off 1000 extension plays. THE ROUND NUMBER IS THE CLUE,
-- both times.
--
-- So the grouping happens in Postgres and the handful of rows that survive it
-- come back in one request. The window bounds are aggregated too: min(from)
-- and max(to) are what a pooled figure's span honestly is, and a pooled count
-- with no span is the failure this file's own table comment is about.
create or replace view wrapped_scrobble_charts_pooled as
  select kind, artist, album, track,
         sum(plays)::bigint              as plays,
         count(distinct app_user_id)::int as fans,
         min(window_from)                 as window_from,
         max(window_to)                   as window_to
    from wrapped_scrobble_charts
   group by kind, artist, album, track;

-- The view is read server-side with the service role. `authenticated` is NOT
-- granted: the table's RLS policy scopes a fan to their own rows, and a view
-- runs with its OWNER's rights, so granting it here would expose every fan's
-- listening to any signed-in reader. A view is not covered by the underlying
-- table's policy -- that is the whole trap, and it is why this line is narrow.
grant select on table wrapped_scrobble_charts_pooled to service_role;
