-- Raw Chartsfy plays, kept so a 2027 recap can have artist and album charts.
-- Written by api/cron-scrobbles.js (storeChartsfyRawPlays). Scoped in
-- supabase/SCOPE_chartsfy_raw_plays.md; read that before changing the key.
--
-- WHY A TABLE AT ALL. `countCfyByTrack` increments one counter per TRACKS id
-- and DISCARDS the play: `cfyTrackIdFor` returns null for anything not in that
-- list and the tally loop skips it. So a Chartsfy fan's Pink Venom play, album
-- cut or member credit was read, unmatched and binned. An artist or album chart
-- needs the plays themselves, and no backfill can supply them -- Chartsfy's
-- import measured about five days deep, so anything from before this table
-- exists is gone for good.
--
-- WHY RAW STRINGS AND A NULLABLE track_id. api/ingest-scrobble.js resolves a
-- track_id AT INGEST, which is why 10,962 extension plays sat in solo_<member>
-- buckets and needed a one-off UPDATE when four targets were promoted on
-- 2026-12-16. Here `artist` and `track` are stored exactly as Chartsfy sent
-- them and `track_id` is only a RECOMPUTABLE CACHE of what cfyTrackIdFor said
-- at the time: NULL means "not a campaign track", which is the whole point of
-- the table, not a failure. A later `also:` entry, casing fix or new release
-- repairs history by re-deriving from the strings.
create table if not exists chartsfy_scrobbles (
  id                uuid primary key default gen_random_uuid(),
  app_user_id       uuid not null references auth.users(id) on delete cascade,
  -- WHICH Chartsfy account. One carries one Last.fm (or Apple) account, so a
  -- fan with two handles links two, and omitting this would file one account's
  -- plays under the other's name -- silently, since both answer.
  chartsfy_username text not null,
  artist            text not null,
  track             text not null,
  played_at         timestamptz not null,
  -- SAME SONG, SAME SECOND, TWICE. Last.fm stamps are second-granular, so a
  -- bulk import or a re-scrobble can land two plays of one song on the same
  -- second. The counting path (`seen` in cron-scrobbles.js) holds a COUNT
  -- rather than testing existence for exactly this reason: its first version
  -- deduped on existence and "silently threw away a genuine play whenever two
  -- shared a timestamp and a track", which test_chartsfy_cron.mjs §7 feeds.
  --
  -- A plain unique key on (played_at, track) would reproduce that bug
  -- permanently and make this table disagree with the campaign counters about
  -- the same fan's same day. So the Nth play of one song at one instant carries
  -- occurrence = N-1, assigned by the writer, and both rows survive.
  --
  -- It is stable across the 3h re-read: the writer groups by the same columns
  -- the constraint names, so a re-read recomputes the same occurrences and
  -- ON CONFLICT DO NOTHING makes it a no-op. A run that saw one play and a
  -- later run that sees two inserts only the second.
  occurrence        smallint not null default 0,
  track_id          text,
  created_at        timestamptz not null default now(),
  unique (app_user_id, chartsfy_username, played_at, artist, track, occurrence)
);

-- The unique constraint's own index serves lookups prefixed by
-- (app_user_id, chartsfy_username, played_at). A chart that walks one fan
-- across ALL their Chartsfy accounts cannot use the played_at part of it,
-- because chartsfy_username sits in between -- hence this one.
create index if not exists chartsfy_scrobbles_user_played_idx
  on chartsfy_scrobbles(app_user_id, played_at);

-- Writes happen only via the service-role key in api/cron-scrobbles.js, so RLS
-- stays on with no public write policy (service role bypasses RLS). A profile
-- owner may read their own rows if this is ever exposed client-side.
alter table chartsfy_scrobbles enable row level security;

-- Re-runnable, which `create policy` is not: it has no IF NOT EXISTS, so a
-- second apply of this file would stop here with "policy already exists" --
-- and THE GRANTS BELOW IT WOULD NEVER RUN. In one transaction, so a reader of
-- a live table sees the old policy or the new one and never the gap between
-- them (RLS with no policy denies everything, which is safe but is still an
-- outage).
begin;
drop policy if exists "read own chartsfy scrobbles" on chartsfy_scrobbles;
create policy "read own chartsfy scrobbles" on chartsfy_scrobbles
  for select using (auth.uid() = app_user_id);
commit;

-- Grants, stated rather than inherited. Supabase stopped auto-granting Data API
-- access to new public tables on 2026-10-30, and this table is created after
-- that date, so WITHOUT THIS LINE the writer below would be refused at runtime.
-- chartsfy_tokens.sql configured RLS exactly as intended and omitted this, and
-- the whole read path would have been denied by Postgres on a table that looked
-- correctly locked down. The service role bypasses RLS but NOT table grants.
grant select, insert, update, delete on table chartsfy_scrobbles to service_role;
-- `select` to authenticated is what the policy above is for: without a grant
-- the policy is still there, still correct, and matches nothing. It exposes
-- only the owner's own rows. Nothing in the site reads this from the browser
-- today; if that stays true, dropping this line is a safe tightening.
grant select on table chartsfy_scrobbles to authenticated;
