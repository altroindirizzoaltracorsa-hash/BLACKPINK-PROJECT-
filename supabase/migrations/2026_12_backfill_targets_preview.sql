-- PREVIEW ONLY — selects, no writes. Run this before the backfill beside it.
--
-- THE SAME FAULT AS ADDICTED, FOUR TIMES OVER. FLOWER (JISOO), SOLO (JENNIE),
-- toxic till the end (ROSÉ) and Rockstar (LISA) were promoted from
-- /streams-targets-only to tracked songs on 2026-12-16 and added to
-- api/ingest-scrobble.js then. Every extension play of them BEFORE that
-- missed matchTrack(), fell through to classifyArtist() and was filed under
-- the generic 'solo_<member>' bucket. It counted toward the fan's "Solo
-- Scrobbles" and toward nothing else — the card, the per-song board and the
-- campaign sums all read as if those plays had not happened.
--
-- These are 2018–2024 catalogue singles, not a fresh release, so unlike
-- ADDICTED there may be a long tail here. That is what this preview is for:
-- nobody should guess the size before applying the repair.
--
-- The rows are intact. ingest stores the real artist and title alongside the
-- bucket, so this is recoverable by re-classifying them.
--
-- THE PREDICATE MIRRORS matchTrack() EXACTLY, same as the ADDICTED pair:
--
--   norm(s)    lower-case, drop (...) and [...], collapse spaces, trim
--   keyName(s) norm(s) with every non-alphanumeric removed
--   match      keyName(title) = <key> AND norm(artist) contains <artist>
--
-- Mirroring it rather than writing something broader means the recovered
-- history agrees with what the live matcher does from now on. A looser rule
-- would recover plays the matcher will keep missing tomorrow, and the two
-- would disagree forever. If a case turns out to matter it belongs in
-- matchTrack first and in a second backfill after.
--
-- WHY ROSÉ IS MATCHED ON 'ros' AND NOT 'rosé'. matchTrack() calls deAccent()
-- on both sides before the substring test, so it matches a scrobble credited
-- 'ROSE' as well as 'ROSÉ'. Postgres has no deAccent here without unaccent,
-- so the predicate uses the accent-free stem that both spellings share. It is
-- the same set of rows, reached a different way — and 'ros' cannot collide
-- with another member.
--
-- WHY 'rockstar' IS SAFE DESPITE BEING A COMMON TITLE. The artist test pins
-- it to LISA, so Post Malone's Rockstar and every other one cannot be caught.
-- The same reasoning covers SOLO, which is an even more common title: the
-- predicate is title AND artist, never title alone.
--
-- Apply via the "Apply SQL" workflow with
--   file: supabase/migrations/2026_12_backfill_targets_preview.sql

\echo '== what is in the buckets now, for scale =='
select track_id, count(*) as plays, count(distinct app_user_id) as users
from extension_scrobbles
where track_id in ('flower', 'solo', 'ttte', 'rockstar',
                   'solo_jisoo', 'solo_jennie', 'solo_rose', 'solo_lisa', 'bp_group')
group by track_id
order by track_id;

\echo ''
\echo '== rows that WOULD be re-classified, per song and current bucket =='
with m(target, title_key, artist_like) as (values
  ('flower',   'flower',          '%jisoo%'),
  ('solo',     'solo',            '%jennie%'),
  ('ttte',     'toxictilltheend', '%ros%'),
  ('rockstar', 'rockstar',        '%lisa%')
)
select m.target,
       e.track_id                   as current_bucket,
       count(*)                     as plays,
       count(distinct e.app_user_id) as users,
       min(e.listened_at)           as first_play,
       max(e.listened_at)           as last_play
from extension_scrobbles e
join m on regexp_replace(lower(regexp_replace(coalesce(e.title, ''), '\(.*?\)|\[.*?\]', '', 'g')),
                         '[^a-z0-9]', '', 'g') = m.title_key
      and lower(regexp_replace(coalesce(e.artist, ''), '\(.*?\)|\[.*?\]', '', 'g')) like m.artist_like
where e.track_id is distinct from m.target
group by m.target, e.track_id
order by m.target, e.track_id;

\echo ''
\echo '== the exact artist/title strings being matched, so the rule is readable =='
with m(target, title_key, artist_like) as (values
  ('flower',   'flower',          '%jisoo%'),
  ('solo',     'solo',            '%jennie%'),
  ('ttte',     'toxictilltheend', '%ros%'),
  ('rockstar', 'rockstar',        '%lisa%')
)
select m.target, e.artist, e.title, count(*) as plays
from extension_scrobbles e
join m on regexp_replace(lower(regexp_replace(coalesce(e.title, ''), '\(.*?\)|\[.*?\]', '', 'g')),
                         '[^a-z0-9]', '', 'g') = m.title_key
      and lower(regexp_replace(coalesce(e.artist, ''), '\(.*?\)|\[.*?\]', '', 'g')) like m.artist_like
where e.track_id is distinct from m.target
group by m.target, e.artist, e.title
order by plays desc
limit 40;

\echo ''
\echo '== NEAR MISSES this deliberately leaves alone =='
-- Titles that normalise close to a target but fail the artist test, or carry a
-- different-recording marker. Printed so the decision to skip them is visible
-- rather than silent — the same reason the ADDICTED preview printed its own.
select e.track_id, e.artist, e.title, count(*) as plays
from extension_scrobbles e
where regexp_replace(lower(regexp_replace(coalesce(e.title, ''), '\(.*?\)|\[.*?\]', '', 'g')),
                     '[^a-z0-9]', '', 'g')
      in ('flower', 'solo', 'toxictilltheend', 'rockstar')
  and e.track_id not in ('flower', 'solo', 'ttte', 'rockstar')
  and not (
       lower(e.artist) like '%jisoo%' or lower(e.artist) like '%jennie%'
    or lower(e.artist) like '%ros%'   or lower(e.artist) like '%lisa%'
  )
group by e.track_id, e.artist, e.title
order by plays desc
limit 30;
