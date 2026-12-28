-- 2026-12 — recover the FLOWER / SOLO / toxic till the end / Rockstar plays
-- the extension filed under solo_<member>.
--
-- RUN THE PREVIEW FIRST: supabase/migrations/2026_12_backfill_targets_preview.sql
-- It writes nothing and prints exactly which rows this will touch, the artist
-- and title strings being matched, and the near misses this leaves alone.
--
-- MEASURED BY THAT PREVIEW, 2026-12-16:
--
--   ttte     <- solo_rose     4,959 plays   7 fans   from 2026-08-23
--   flower   <- solo_jisoo    4,846 plays   6 fans   from 2026-08-23
--   rockstar <- solo_lisa       981 plays   6 fans   from 2026-08-23
--   solo     <- solo_jennie     176 plays   4 fans   from 2026-09-02
--
-- 10,962 plays, against the 911 these four currently carry. Near misses: 0.
-- Exactly four artist/title pairs match, all canonical: 'ROSÉ'/'toxic till
-- the end', 'JISOO'/'FLOWER', 'LISA'/'Rockstar', 'JENNIE'/'SOLO'.
--
-- WHY THESE ROWS ARE WRONG. api/ingest-scrobble.js matches plays against a
-- hand-written list that did not carry these four until they were promoted
-- from /streams-targets-only on 2026-12-16. matchTrack() returned null,
-- classifyArtist() filed the play under the generic 'solo_<member>' bucket,
-- and the card, the per-song board and the campaign *_all sums all read as if
-- it had not been played. The matcher is fixed; this repairs the history.
--
-- Identical in shape to the 2026_11 ADDICTED pair, which is the precedent for
-- every clause below.
--
-- THE PREDICATE MIRRORS matchTrack() EXACTLY (norm + keyName + the artist
-- substring test), so the recovered rows are precisely the ones the fixed
-- matcher would have produced at ingest time. ROSÉ is matched on the
-- accent-free stem 'ros' because matchTrack() deAccent()s both sides and so
-- accepts 'ROSE' as well as 'ROSÉ'; Postgres has no deAccent here without
-- unaccent, and 'ros' cannot collide with another member.
--
-- 'rockstar' and 'solo' are common titles, and the predicate is title AND
-- artist, never title alone — so Post Malone's Rockstar and every other
-- unrelated SOLO are untouched. The preview's near-miss query returned 0 rows,
-- which is the evidence for that rather than the argument for it.
--
-- IDEMPOTENT: re-running changes nothing, because rows already carrying the
-- target id are excluded by `track_id is distinct from` in the predicate.
--
-- REVERSIBLE: the rule is deterministic and every row it moves came from a
-- single known bucket (confirmed by the preview before applying), so the
-- inverse is the same predicate setting track_id back. The raw artist/title
-- columns are never modified, so nothing is lost either way.
--
-- NOT A DOUBLE COUNT: extension_counts() groups by track_id, so a play is
-- counted under exactly one id. Moving it from solo_rose to ttte MOVES the
-- count; it does not add one. The fan's "Solo Scrobbles" total is built from
-- the same rows and is unaffected in size.
--
-- WHAT VISIBLY CHANGES: almost all of it lands in ALL-TIME, because the plays
-- are spread over four months. extension_counts() derives today/week from
-- listened_at, so only the handful of rows from the current UTC day and week
-- move those two. Expect the four all-time boards to jump and the daily board
-- to barely move.
--
-- Apply via the "Apply SQL" workflow with
--   file: supabase/migrations/2026_12_backfill_targets_extension_scrobbles.sql

begin;

\echo '== before =='
select track_id, count(*) as plays
from extension_scrobbles
where track_id in ('flower', 'solo', 'ttte', 'rockstar',
                   'solo_jisoo', 'solo_jennie', 'solo_rose', 'solo_lisa')
group by track_id
order by track_id;

update extension_scrobbles e
set track_id = m.target
from (values
  ('flower',   'flower',          '%jisoo%'),
  ('solo',     'solo',            '%jennie%'),
  ('ttte',     'toxictilltheend', '%ros%'),
  ('rockstar', 'rockstar',        '%lisa%')
) as m(target, title_key, artist_like)
where e.track_id is distinct from m.target
  and regexp_replace(lower(regexp_replace(coalesce(e.title, ''), '\(.*?\)|\[.*?\]', '', 'g')),
                     '[^a-z0-9]', '', 'g') = m.title_key
  and lower(regexp_replace(coalesce(e.artist, ''), '\(.*?\)|\[.*?\]', '', 'g')) like m.artist_like;

\echo ''
\echo '== after =='
select track_id, count(*) as plays
from extension_scrobbles
where track_id in ('flower', 'solo', 'ttte', 'rockstar',
                   'solo_jisoo', 'solo_jennie', 'solo_rose', 'solo_lisa')
group by track_id
order by track_id;

commit;
