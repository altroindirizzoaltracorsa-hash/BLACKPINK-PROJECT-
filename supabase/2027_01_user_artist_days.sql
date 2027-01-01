-- Per-fan, per-day, per-artist NON-CAMPAIGN play counts for the sources that
-- have no raw-play table: ListenBrainz and Stats.fm.
--
-- WHY THIS EXISTS. The daily to-do list asks "did this fan play a song by each
-- of the five today", and "any song by that artist" counts -- not only the 25
-- campaign tracks. For the extension and Chartsfy that question is answered
-- from their raw-play tables by todo_raw_artist_days(). For ListenBrainz and
-- Stats.fm there was no answer at all: the cron fetches a fan's FULL week of
-- listens (ListenBrainz) or their whole top-100 ranking for the window
-- (Stats.fm), matches it against TRACKS, counts the matches into
-- user_daily_counts and lets the rest fall out of scope when the function
-- returns. The non-campaign plays were in our hands for the duration of one
-- function call and then gone.
--
-- WHY NOT A THIRD RAW-PLAY TABLE, which is the obvious shape and is wrong
-- here. extension_scrobbles is ~246k rows; the raw Last.fm store built in
-- December is ROLLED BACK because the database sits at 336-338 MB against its
-- limit with the Pro-vs-leave decision still open. This table is five small
-- integers per fan per day per source: ~57 fans x 2 sources x 365 days is
-- ~42,000 rows a year, which is noise next to one day of raw plays. A store
-- sized to the QUESTION rather than to the data stream is the whole design.
--
-- WHAT IT COSTS, stated rather than hidden: no per-play timestamps, so these
-- rows can never feed a cross-source dedup, and no titles, so they can never
-- feed an album or song chart. They answer "how many plays of this artist on
-- this day" and nothing else. If a dedup or a chart ever needs these sources,
-- it needs a different store and this one does not stand in its way.
--
-- NON-CAMPAIGN ONLY, AND DISJOINT BY CONSTRUCTION. user_daily_counts already
-- carries every campaign play from these two sources, and the to-do list reads
-- it as the campaign half. A row here that counted campaign plays as well
-- would count them TWICE for exactly the fans these sources serve. The writers
-- enforce it per play: a ListenBrainz listen is counted here only where
-- trackMatches() claims no track, and a Stats.fm item only where
-- sfmTrackIdOf() returns null -- each the same matcher that fills the campaign
-- half, so the two halves cannot disagree about where a play belongs.
--
-- THE DAY IS THE UTC DAY. Written by the caller as a YYYY-MM-DD string from
-- the site's own 00:00 UTC boundary, never derived from a named zone here.
-- CLAUDE.md records six copies of a local-hour boundary going wrong at a DST
-- changeover and a seventh that hid as an accurate conversion of a wrong hour.
--
-- app_user_id is TEXT to match user_daily_counts, which the to-do list reads in
-- the same request. The raw-play tables hold it as UUID, so todo_raw_artist_days
-- takes a uuid and this takes text; that asymmetry is the existing schema's,
-- not a choice made here.
begin;

create table if not exists user_artist_days (
  app_user_id text not null,
  day_key     text not null,
  -- 'listenbrainz' | 'statsfm'. IN THE PRIMARY KEY, so one fan's two sources
  -- cannot overwrite each other. CLAUDE.md records exactly that fault on
  -- wrapped_scrobble_charts, where `handle` means a different thing per source
  -- and two rows could collide silently, last writer wins.
  source      text not null,
  bp     integer not null default 0,
  jisoo  integer not null default 0,
  jennie integer not null default 0,
  rose   integer not null default 0,
  lisa   integer not null default 0,
  -- How many distinct songs the source's window held, and whether that window
  -- was cut short. Stats.fm's top/tracks is capped at 100 distinct songs, so a
  -- very broad listener's tail is not in these figures -- and a count that
  -- cannot say it is short gets quoted as if it were complete. CLAUDE.md
  -- records that costing a wrong finding more than once.
  songs_seen  integer,
  truncated   boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (app_user_id, day_key, source)
);

create index if not exists user_artist_days_uid_day
  on user_artist_days (app_user_id, day_key);

-- MERGED WITH greatest(), NEVER REPLACED, and the reason is the same one the
-- rest of this project's daily figures rest on. The cron recomputes today from
-- scratch every hour, so a re-read of the same window is normally the same
-- answer -- but a throttled Stats.fm call or a short ListenBrainz page comes
-- back LOWER, and that is a worse reading rather than a retraction. A plain
-- upsert would let one bad hour erase a good one.
--
-- It is a FUNCTION because PostgREST cannot express `greatest` in an upsert,
-- and because read-then-write from the handler would race the three fans the
-- cron refreshes concurrently.
create or replace function user_artist_day_merge(
  p_app_user_id text,
  p_day_key     text,
  p_source      text,
  p_bp          integer,
  p_jisoo       integer,
  p_jennie      integer,
  p_rose        integer,
  p_lisa        integer,
  p_songs_seen  integer default null,
  p_truncated   boolean default false
) returns void language sql volatile security definer set search_path = public as $$
  insert into user_artist_days as u
         (app_user_id, day_key, source, bp, jisoo, jennie, rose, lisa, songs_seen, truncated, updated_at)
  values (p_app_user_id, p_day_key, p_source,
          greatest(coalesce(p_bp, 0), 0), greatest(coalesce(p_jisoo, 0), 0),
          greatest(coalesce(p_jennie, 0), 0), greatest(coalesce(p_rose, 0), 0),
          greatest(coalesce(p_lisa, 0), 0),
          p_songs_seen, coalesce(p_truncated, false), now())
  on conflict (app_user_id, day_key, source) do update set
    bp     = greatest(u.bp,     excluded.bp),
    jisoo  = greatest(u.jisoo,  excluded.jisoo),
    jennie = greatest(u.jennie, excluded.jennie),
    rose   = greatest(u.rose,   excluded.rose),
    lisa   = greatest(u.lisa,   excluded.lisa),
    -- The widest window this day was ever read over, for the same reason the
    -- counts take the larger value.
    songs_seen = greatest(coalesce(u.songs_seen, 0), coalesce(excluded.songs_seen, 0)),
    -- STICKY. Once a day has been read through a truncated window, the figures
    -- stored for it may be short, and a later complete-looking read of a
    -- DIFFERENT hour does not make the earlier shortfall go away.
    truncated  = u.truncated or excluded.truncated,
    updated_at = now();
$$;

-- Grants, stated rather than inherited -- Supabase stopped auto-granting Data
-- API access to new objects, and chartsfy_tokens.sql configured RLS exactly as
-- intended while omitting this, which would have had the whole read path
-- refused by Postgres on an object that looked correctly locked down.
--
-- service_role ONLY, on the table and on the function. These rows are one
-- fan's listening; `authenticated` would let any signed-in reader ask about
-- any fan, which is the exposure CLAUDE.md records for a view granted too
-- widely. RLS is enabled with no policy so that even a leaked anon key reaches
-- nothing -- service_role bypasses RLS, which is how the cron and the endpoint
-- still read and write it.
alter table user_artist_days enable row level security;

revoke all on table user_artist_days from public, anon, authenticated;
grant select, insert, update on table user_artist_days to service_role;

revoke all on function user_artist_day_merge(text, text, text, integer, integer, integer, integer, integer, integer, boolean) from public;
grant execute on function user_artist_day_merge(text, text, text, integer, integer, integer, integer, integer, integer, boolean) to service_role;

commit;
