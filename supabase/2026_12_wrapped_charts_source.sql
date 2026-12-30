-- Make wrapped_scrobble_charts carry WHICH SCROBBLER a row came from.
--
-- WHY. The capture read Last.fm and nothing else, so 58 of the 176 fans active
-- this month have no personal Wrapped charts at all (measured 2026-12-30) --
-- 32 of them are on Stats.fm with no Last.fm handle, and the extension's
-- 411,229 plays were never read. The owner, 2026-12-30: "Then try to do it so
-- we can detect issues. Also remember to pull the extension numbers!"
--
-- WHY `source` GOES IN THE PRIMARY KEY AND NOT BESIDE IT. The key was
-- (app_user_id, handle, kind, artist, album, track), and `handle` means a
-- different thing per source: a Last.fm handle, a Stats.fm user id, a Spotify
-- account name. Nothing stops two of them being the same string -- a fan whose
-- Last.fm and Stats.fm are both `blackpinkshazam` is an ordinary case -- and a
-- collision would silently merge two sources into one row, last writer wins.
-- That is exactly the failure `handle` itself was added to the key to prevent,
-- arriving one axis over.
--
-- WHY THE DEFAULT IS 'lastfm'. Every existing row came from the Last.fm
-- capture, so the default states what they are rather than leaving 146,611 rows
-- carrying a NULL that the next reader has to guess about. A NULL would also be
-- unusable in the key.
--
-- Idempotent and re-runnable, like every file here.
begin;

alter table wrapped_scrobble_charts
  add column if not exists source text not null default 'lastfm';

-- An ALLOWLIST, so a typo in the capture script fails at the database rather
-- than quietly creating a fifth source nothing reads.
--
-- WIDENED 2026-12-30 FOR listenbrainz, and the omission is this repo's own
-- recorded fault arriving a second time: "linked_accounts.source carries a
-- CHECK constraint and 'chartsfy' was not in it ... the constraint had already
-- been widened once, in a separate file, in SQL, that nothing in the JS half
-- references." Same shape here. A DRY RUN CANNOT CATCH IT -- nothing is
-- written, so the first write run is where it surfaces, with every account
-- reported as failed and `rows STORED: 0`.
--
-- test_wrapped_capture.mjs now compares the keys of READERS in the capture
-- script against this list, so the next source added fails a test instead of
-- a production run. musicat is deliberately NOT here: nothing writes it yet,
-- and a constraint listing a source no reader produces is a promise with
-- nothing behind it.
alter table wrapped_scrobble_charts
  drop constraint if exists wrapped_charts_source_chk;
alter table wrapped_scrobble_charts
  add constraint wrapped_charts_source_chk
  check (source in ('lastfm', 'statsfm', 'extension', 'chartsfy', 'listenbrainz'));

-- Repointed only when it is not already right. A bare drop-and-add would work
-- too, but it drops the unique index for the length of the rebuild on every
-- apply, and this file is applied by hand against a live table.
do $$
declare
  cols text;
begin
  select string_agg(a.attname, ',' order by k.ord)
    into cols
    from pg_constraint c
    join lateral unnest(c.conkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
   where c.conrelid = 'wrapped_scrobble_charts'::regclass
     and c.contype = 'p';

  if cols is distinct from 'app_user_id,source,handle,kind,artist,album,track' then
    raise notice 'repointing primary key (was: %)', coalesce(cols, '<none>');
    alter table wrapped_scrobble_charts drop constraint if exists wrapped_scrobble_charts_pkey;
    alter table wrapped_scrobble_charts
      add primary key (app_user_id, source, handle, kind, artist, album, track);
  else
    raise notice 'primary key already carries source; leaving it alone';
  end if;
end $$;

commit;

-- ── WHO IS COVERED, AND BY WHAT ────────────────────────────────────────────
--
-- A SECOND VIEW RATHER THAN A WIDER FIRST ONE. wrapped_scrobble_charts_pooled
-- drops app_user_id by design (it is the community chart), so it cannot answer
-- "how many fans carry more than one source" -- and that is the number the
-- overlap question turns on.
--
-- WHY THE OVERLAP HAS TO BE VISIBLE AT ALL. The read SUMS across sources, so a
-- fan whose Spotify feeds both the extension and Last.fm is counted twice.
-- Measured per fan per artist on 2026-12-30: of 400,164 extension plays on the
-- 10 fans who carry both, taking the per-artist MAX instead of the sum would
-- remove 231,794 -- 58%. Summing is kept because the evidence cannot justify
-- cutting that much:
--
--   * Every one of those 10 rows sits AT its own agreement ceiling
--     (thinner/thicker), so the agreement figure is saturated and carries
--     almost no information. On five artists it could hardly do otherwise:
--     two unrelated Spotify accounts both streaming BLACKPINK agree perfectly
--     on the artist dimension. CLAUDE.md records this exact misreading.
--   * The heaviest fan reports 164,514 extension plays against 67,018 on
--     Last.fm, across 10 Spotify accounts; another 160,647 against 91,478
--     across 57. If these were one account's listening Last.fm would be the
--     SUPERSET and larger. It is far smaller, which is what Last.fm's daily
--     scrobble cap (error 5) does -- and refusing those scrobbles is why the
--     extension exists at all.
--   * Nothing in any table binds a Spotify account to a Last.fm handle, so
--     neither choice is provably right. Summing over-counts and is REVERSIBLE
--     because the per-source rows are kept; cutting 58% of a one-shot capture
--     is not.
--
-- So the decision is the owner's, it is made on the read rather than at
-- capture, and this view is what makes it a number instead of a guess.
create or replace view wrapped_scrobble_charts_sources as
  with per_fan as (
    select app_user_id, count(distinct source) as sources
      from wrapped_scrobble_charts
     group by app_user_id
  )
  select c.source,
         count(*)::int                       as rows,
         count(distinct c.app_user_id)::int  as fans,
         -- ARTIST-KIND ONLY, because sum(plays) over every kind counts one
         -- play up to three times (once as an artist, once as an album, once
         -- as a track) and would be a headline figure that means nothing.
         sum(c.plays) filter (where c.kind = 'artist')::bigint as artist_plays,
         count(distinct c.app_user_id) filter (
           where p.sources > 1)::int         as fans_sharing_with_another_source,
         min(c.window_from)                  as window_from,
         max(c.window_to)                    as window_to
    from wrapped_scrobble_charts c
    join per_fan p using (app_user_id)
   group by c.source;

-- service_role only, for the same reason the pooled view is: a view runs with
-- its OWNER's rights and is NOT covered by the table's RLS policy, so granting
-- it to `authenticated` would expose every fan's listening to any signed-in
-- reader.
grant select on table wrapped_scrobble_charts_sources to service_role;
