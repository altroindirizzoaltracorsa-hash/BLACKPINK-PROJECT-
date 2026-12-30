-- Per-fan artist and track play counts from the RAW-PLAY tables, for the
-- Wrapped capture.
--
-- WHY FUNCTIONS AND NOT A READ FROM THE SCRIPT. extension_scrobbles holds
-- 411,229 rows and PostgREST can neither GROUP BY nor SELECT DISTINCT, so the
-- alternatives were paging 411 requests of a thousand rows each to count them
-- in JavaScript, or a view with the window baked into it -- a hardcoded date
-- inside a view being exactly the kind of fact that outlives what it describes.
-- The window is a parameter here, so a later run with a later end is the same
-- call with a different argument.
--
-- WHY THE 1000-ROW CAP IS WHY THESE ARE PER FAN. PostgREST caps a select at
-- 1000 rows and IGNORES .limit() above it, which has already made two separate
-- diagnostics in this project report confident nonsense off an arbitrary
-- unsorted slice (the Chartsfy overlap probe read "largely disjoint" off 1000
-- extension plays; the Wrapped community panel computed its totals from 1000 of
-- 146,611 chart rows). A per-fan call returns at most p_track_limit + a handful,
-- so the cap cannot bite -- and the caller still checks the returned count
-- against the limit rather than assuming it.
--
-- WHY NO ALBUM ROWS. Neither table stores an album string: the extension sends
-- artist and title, and so does Chartsfy. Resolving a title to an album HERE
-- would put attribution at ingest, which is what this table's own header warns
-- against and what cost 10,962 extension plays a one-off UPDATE when four
-- targets were promoted. The track rows carry everything an album chart needs,
-- so api/wrapped.js can derive it later against whatever the catalogue says
-- then. Said plainly: an extension-only fan has no album chart until that is
-- built, and there is exactly one such fan today.
--
-- Read-only by construction (no write of any kind) and STABLE, so Postgres may
-- cache it within a statement.
begin;

-- ── WHICH FANS, AND UNDER WHICH HANDLE ─────────────────────────────────────
--
-- The extension pools a fan's Spotify accounts under one handle, '(all
-- accounts)', while Chartsfy reports its real username. THAT ASYMMETRY IS
-- DELIBERATE: the `handle` column exists so two sources cannot overwrite each
-- other, and for Last.fm it also preserves a distinction that will be
-- unrecoverable after 1 January. The extension's raw rows are OURS and are not
-- going anywhere -- spotify_account stays on every row in extension_scrobbles
-- -- so pooling here loses nothing, while one fan's 57 Spotify accounts would
-- otherwise multiply this table by 57 for a chart that sums them anyway.
create or replace function wrapped_raw_fans(
  p_source text,
  p_from   timestamptz,
  p_to     timestamptz
) returns table (
  app_user_id uuid,
  handle      text,
  plays       bigint,
  first_play  timestamptz,
  last_play   timestamptz
) language sql stable security definer set search_path = public as $$
  select e.app_user_id,
         '(all accounts)'::text,
         count(*)::bigint,
         min(e.listened_at),
         max(e.listened_at)
    from extension_scrobbles e
   where p_source = 'extension'
     and e.listened_at >= p_from and e.listened_at < p_to
   group by e.app_user_id
  union all
  select c.app_user_id,
         c.chartsfy_username,
         count(*)::bigint,
         min(c.played_at),
         max(c.played_at)
    from chartsfy_scrobbles c
   where p_source = 'chartsfy'
     and c.played_at >= p_from and c.played_at < p_to
   group by c.app_user_id, c.chartsfy_username;
$$;

-- ── THE COUNTS FOR ONE FAN ─────────────────────────────────────────────────
--
-- `artist` is the string the source sent, trimmed and otherwise untouched.
-- Case is NOT folded: 'LISA' and 'LiSA' are different people, which this
-- project has already shipped and reverted a merge over, and attribution is a
-- rule over these strings that lives in api/wrapped.js.
--
-- Ordered by plays desc so that p_track_limit cuts the TAIL. A chart is read
-- from the top: one missing row at rank 2 matters and twenty at the bottom do
-- not, and an unordered cut would drop them at random.
create or replace function wrapped_raw_counts(
  p_source      text,
  p_user        uuid,
  p_from        timestamptz,
  p_to          timestamptz,
  p_track_limit int default 500
) returns table (
  kind   text,
  artist text,
  track  text,
  plays  bigint
) language sql stable security definer set search_path = public as $$
  with plays as (
    select btrim(e.artist) as artist, btrim(e.title) as track
      from extension_scrobbles e
     where p_source = 'extension'
       and e.app_user_id = p_user
       and e.listened_at >= p_from and e.listened_at < p_to
       and e.artist is not null and btrim(e.artist) <> ''
    union all
    select btrim(c.artist), btrim(c.track)
      from chartsfy_scrobbles c
     where p_source = 'chartsfy'
       and c.app_user_id = p_user
       and c.played_at >= p_from and c.played_at < p_to
       and c.artist is not null and btrim(c.artist) <> ''
  )
  select 'artist'::text, p.artist, ''::text, count(*)::bigint
    from plays p
   group by p.artist
  union all
  select * from (
    select 'track'::text, p.artist, p.track, count(*)::bigint as plays
      from plays p
     where p.track is not null and p.track <> ''
     group by p.artist, p.track
     order by plays desc
     limit greatest(p_track_limit, 1)
  ) t;
$$;

-- SECURITY DEFINER, so the service role's own grants are what matter and a
-- future RLS policy on either raw table cannot silently empty this. Execute is
-- granted to service_role ONLY: these functions return one fan's listening,
-- and `authenticated` would let any signed-in reader pass somebody else's
-- app_user_id. The table's own RLS policy does not protect a function.
revoke all on function wrapped_raw_fans(text, timestamptz, timestamptz) from public;
revoke all on function wrapped_raw_counts(text, uuid, timestamptz, timestamptz, int) from public;
grant execute on function wrapped_raw_fans(text, timestamptz, timestamptz) to service_role;
grant execute on function wrapped_raw_counts(text, uuid, timestamptz, timestamptz, int) to service_role;

commit;
