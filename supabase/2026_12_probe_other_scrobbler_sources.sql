-- READ-ONLY. What the Wrapped capture could read BESIDES Last.fm, and whether
-- a second source's plays may be ADDED to Last.fm's or would double count.
--
-- The capture (capture_wrapped_charts.mjs) reads Last.fm and nothing else, so
-- a fan on Stats.fm, Chartsfy or the extension has no personal charts at all.
-- The owner, 2026-12-30: "Then try to do it so we can detect issues. Also
-- remember to pull the extension numbers!"
--
-- Section 6 is the one that decides a design question rather than sizing it.
-- Aggregates, column names and counts only. No handle, no title, no fan name.
set default_transaction_read_only = on;

\echo '=== 1. COLUMNS: does each raw-play table carry an artist AND a title string?'
\echo '    A table holding only a resolved track_id cannot feed an artist or album'
\echo '    chart at all -- that is the whole question here, not a formality.'
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('extension_scrobbles', 'chartsfy_scrobbles')
 order by table_name, ordinal_position;

\echo ''
\echo '=== 2. REACH: fans per source, and how many have NO Last.fm'
with la as (
  select app_user_id, source from linked_accounts where app_user_id is not null
), lfm as (
  select distinct app_user_id from la where source = 'lastfm'
)
select la.source,
       count(distinct la.app_user_id)                                as fans,
       count(distinct la.app_user_id) filter (
         where la.app_user_id not in (select app_user_id from lfm))   as fans_without_lastfm
  from la
 group by la.source
 order by fans desc;

\echo ''
\echo '=== 3. EXTENSION DEPTH'
with lfm as (
  select distinct app_user_id from linked_accounts where source = 'lastfm'
)
select count(*)                                   as rows,
       count(distinct app_user_id)                as fans,
       count(distinct app_user_id) filter (
         where app_user_id not in (select app_user_id from lfm)) as fans_without_lastfm,
       min(listened_at)::date                     as oldest,
       max(listened_at)::date                     as newest,
       count(*) filter (where listened_at >= '2026-06-01'
                          and listened_at <  '2027-01-01')        as rows_in_window
  from extension_scrobbles;

\echo ''
\echo '=== 4. CHARTSFY DEPTH: expected shallow -- the store started 2026-12-28.'
select count(*) as rows, count(distinct app_user_id) as fans,
       min(played_at)::date as oldest, max(played_at)::date as newest
  from chartsfy_scrobbles;

\echo ''
\echo '=== 5. WHO ALREADY HAS WRAPPED CHARTS (app_user_id is TEXT on'
\echo '    user_daily_counts and UUID on the other two -- cast, do not compare)'
with capt as (
  select distinct app_user_id::text as id from wrapped_scrobble_charts
), act as (
  select distinct app_user_id::text as id from user_daily_counts where day_key >= '2026-12-01'
)
select (select count(*) from capt)                            as fans_captured,
       (select count(*) from act)                             as fans_active_this_month,
       (select count(*) from act
         where id not in (select id from capt))               as active_but_uncaptured;

\echo ''
\echo '=== 6. THE DECIDING MEASUREMENT: for a fan carrying BOTH Last.fm and the'
\echo '    extension, do the two report the SAME listening (so a sum would double'
\echo '    count and the max is right) or DIFFERENT Spotify accounts (so they must'
\echo '    be added)? Per fan, per artist, over the extension window.'
\echo ''
\echo '    agreement = sum(per-artist minima) / the thicker side. CEILING is'
\echo '    thinner/thicker: a row whose sides differ fourfold CANNOT read above'
\echo '    25% however perfectly the plays match, so read agreement against its'
\echo '    own ceiling and never alone -- CLAUDE.md records that exact misreading.'
with ext as (
  select app_user_id,
         lower(btrim(artist)) as artist,
         count(*)::bigint     as plays
    from extension_scrobbles
   where listened_at >= '2026-06-01' and listened_at < '2027-01-01'
     and artist is not null and btrim(artist) <> ''
   group by 1, 2
), lfm as (
  select app_user_id,
         lower(btrim(artist)) as artist,
         sum(plays)::bigint   as plays
    from wrapped_scrobble_charts
   where kind = 'artist'
   group by 1, 2
), both_fans as (
  select distinct e.app_user_id from ext e join lfm l using (app_user_id)
), per_fan as (
  select f.app_user_id,
         coalesce(sum(e.plays), 0)::bigint as ext_plays,
         coalesce(sum(l.plays), 0)::bigint as lfm_plays,
         coalesce(sum(least(coalesce(e.plays, 0), coalesce(l.plays, 0))), 0)::bigint as shared
    from both_fans f
    left join ext e on e.app_user_id = f.app_user_id
    left join lfm l on l.app_user_id = f.app_user_id and l.artist = e.artist
   group by 1
)
select row_number() over (order by ext_plays desc) as n,
       ext_plays, lfm_plays, shared,
       round(100.0 * shared / nullif(greatest(ext_plays, lfm_plays), 0), 1) as agreement_pct,
       round(100.0 * least(ext_plays, lfm_plays)
                   / nullif(greatest(ext_plays, lfm_plays), 0), 1)          as ceiling_pct,
       (select count(distinct spotify_account) from extension_scrobbles x
         where x.app_user_id = per_fan.app_user_id)                         as ext_spotify_accounts
  from per_fan
 order by ext_plays desc;

\echo ''
\echo '    Totals, so the blast radius of either choice is one number each.'
\echo '    A high agreement is NECESSARY AND NOT SUFFICIENT on a campaign board:'
\echo '    every fan streams the same handful of artists, so two unrelated'
\echo '    accounts agree closely by construction. Read it with the account count.'
with ext as (
  select app_user_id, lower(btrim(artist)) as artist, count(*)::bigint as plays
    from extension_scrobbles
   where listened_at >= '2026-06-01' and listened_at < '2027-01-01'
     and artist is not null and btrim(artist) <> ''
   group by 1, 2
), lfm as (
  select app_user_id, lower(btrim(artist)) as artist, sum(plays)::bigint as plays
    from wrapped_scrobble_charts where kind = 'artist' group by 1, 2
)
select count(distinct e.app_user_id)                       as fans_with_both,
       sum(e.plays)                                        as ext_plays_on_those_fans,
       sum(least(e.plays, coalesce(l.plays, 0)))            as would_be_removed_by_max
  from ext e
  left join lfm l on l.app_user_id = e.app_user_id and l.artist = e.artist
 where e.app_user_id in (select app_user_id from lfm);
