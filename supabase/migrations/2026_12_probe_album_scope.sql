-- ****************************************************************************
-- SUPERSEDED 2026-12-17, THE SAME DAY. DO NOT RUN THIS AS A RULE.
--
-- The owner's decision changed to "define albums like we have defined them in
-- the spotify catalogue" -- Spotify's own metadata, no exclusion list of ours.
-- The marker list below EXCLUDED `Ruby (The Complete Collection)`, 21 tracks,
-- and there is no plain `Ruby` row in the catalogue to absorb those plays: it
-- erased JENNIE's album of the year rather than demoting it.
--
-- Kept only as the record of what was tried, and because printing the verdicts
-- for review is the only reason the Ruby fault was caught at all.
-- See `2026_12_probe_album_collision.sql` for the measurement that replaced it.
-- ****************************************************************************
--
-- READ-ONLY. Which of the 69 releases count as albums for a Wrapped chart?
--
-- Decided by the owner 2026-12-17: STUDIO ONLY, SINGLES KEPT. Live albums, JP
-- editions and deluxe/complete editions are out; one-track studio releases
-- (SOLO, ADDICTED, CLICK, SaWaDiKa) stay in, because they are genuinely that
-- artist's record. This follows their 2026-11-29 track rule -- don't count
-- remixes or live versions unless Spotify merged them -- extended to releases.
--
-- WHY THIS IS PRINTED FOR REVIEW RATHER THAN APPLIED SILENTLY. A marker list
-- is exactly the kind of rule this repo has shipped wrong before (the audit
-- that offered remixes as plays to recover; the matcher that excluded the
-- release suffixes and would have undone the Power Trip fix). So every release
-- is labelled WITH ITS REASON and the whole list is readable in one screen.
--
-- THE TRACK-LEVEL MARKER LIST IS DELIBERATELY NOT REUSED. `isDifferentRecording`
-- treats `instrumental` as disqualifying, which is right for a track title and
-- WRONG for a release: `Dracula (with JENNIE) + Instrumental` is the studio
-- single bundled with its instrumental, and excluding it would drop Dracula
-- from JENNIE's chart entirely -- a song the Wrapped rules say counts for her.
-- Borrowing the neighbouring list because it looks like the same problem is the
-- "a bug's shape is not evidence about its neighbour" fault, already on record.
--
-- Catalogue metadata only. No fan, user id or play count.
set default_transaction_read_only = on;

\echo ''
\echo '=== every release, labelled, largest first ==='
with per_album as (
  select at.album,
         count(*)                   as tracks,
         min(at.album_release_date) as released
    from artist_tracks at
   where at.album is not null
   group by 1
), judged as (
  select album, tracks, released,
    case
      when album ~* '(^|[^a-z])live([^a-z]|$)|tour|concert|dome|the show'
        then 'live'
      when album ~* 'jp ver|japanese version|korean version'
        then 'edition'
      when album ~* 'complete collection|complete edition|deluxe'
        then 'deluxe'
      when album ~* 'remix|dj mix'
        then 'remix'
      -- A bracketed "... Version" that is NOT one of the above: an alternate
      -- cut bundled as its own release. Checked after `instrumental` is
      -- allowed through, so the Dracula single survives.
      when album ~* '\[[^]]*version[^]]*\]'
        then 'alt version'
      else 'STUDIO'
    end as verdict
  from per_album
)
select verdict, album, tracks, released
  from judged
 order by (verdict = 'STUDIO') desc, tracks desc, released;

\echo ''
\echo '=== the count, and what the chart is left with ==='
with per_album as (
  select at.album, count(*) as tracks
    from artist_tracks at where at.album is not null group by 1
), judged as (
  select album, tracks,
    case
      when album ~* '(^|[^a-z])live([^a-z]|$)|tour|concert|dome|the show' then 'live'
      when album ~* 'jp ver|japanese version|korean version'              then 'edition'
      when album ~* 'complete collection|complete edition|deluxe'         then 'deluxe'
      when album ~* 'remix|dj mix'                                       then 'remix'
      when album ~* '\[[^]]*version[^]]*\]'                               then 'alt version'
      else 'STUDIO'
    end as verdict
  from per_album
)
select verdict,
       count(*)                            as releases,
       sum(tracks)                         as tracks,
       count(*) filter (where tracks = 1)   as one_track
  from judged group by 1 order by (verdict = 'STUDIO') desc, 2 desc;

\echo ''
\echo '=== sanity: are the campaign songs album still STUDIO? ==='
\echo '--- if any of these is excluded the marker list is too wide ---'
select distinct at.album,
  case
    when at.album ~* '(^|[^a-z])live([^a-z]|$)|tour|concert|dome|the show' then 'live'
    when at.album ~* 'jp ver|japanese version|korean version'              then 'edition'
    when at.album ~* 'complete collection|complete edition|deluxe'         then 'deluxe'
    when at.album ~* 'remix|dj mix'                                       then 'remix'
    when at.album ~* '\[[^]]*version[^]]*\]'                               then 'alt version'
    else 'STUDIO'
  end as verdict
  from artist_tracks at
 where lower(regexp_replace(at.name, '[^a-zA-Z0-9]', '', 'g')) in (
   'jump','shutdown','ddududdudu','go','flower','solo',
   'toxictilltheend','rockstar'
 )
 order by 2, 1;

\echo ''
\echo 'done.'
