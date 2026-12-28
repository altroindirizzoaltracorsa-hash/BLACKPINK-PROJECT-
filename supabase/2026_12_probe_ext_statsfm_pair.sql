-- READ-ONLY. The extension <-> Stats.fm pair: is it really double counting?
-- Asked 2026-12-28. The three-way probe found 3 fans carrying all three
-- routes and 0 carrying extension + Stats.fm with no Last.fm, so these 3 are
-- the entire population of this pair -- and the only one of the three pairs
-- that is live TODAY, because neither source is Last.fm and so neither waits
-- on the Pro gate.
--
-- LINKAGE IS NOT OVERLAP, which is the whole reason this is being asked
-- rather than assumed. A fan can run the extension on one Spotify account and
-- have Stats.fm reading a different one; then the two sources report
-- different listening, nothing is counted twice, and there is nothing to fix.
-- The earlier probe counted who has both LINKED. This asks whether the two
-- routes look like they sit on the same account.
--
-- THE TEST IS ASYMMETRIC AND THE OUTPUT SAYS SO. Stats.fm signs in with
-- Spotify, so a fan's Stats.fm handle is often their Spotify account name --
-- when it matches an extension `spotify_account` on the same fan, the two
-- routes are the same account and the double count is real. But Stats.fm also
-- lets you set a custom handle, so a NON-match proves nothing at all. A match
-- is evidence; an absence of matches is not.
--
-- WHAT SQL CANNOT ANSWER, named so nobody reads its silence as a no: whether
-- the two sources carry the same PLAYS. That needs timestamps from both sides
-- -- /api/statsfm?plays= on one, extension_scrobbles.created_at on the other
-- -- which is a probe endpoint, not a query. This is the cheap half.
--
-- NO IDENTIFIERS. The repo is public and so are Actions logs: counts, day
-- spans and ordinals only -- no username, no handle, no app_user_id. The
-- block at the bottom names them and is commented out on purpose; paste it
-- into the Supabase SQL editor, which is private, if the names are wanted.
set default_transaction_read_only = on;

\echo '== 1. the pair, re-counted today (linkage, not overlap) =='
with ext as (select distinct app_user_id from extension_scrobbles),
     src as (
       select app_user_id,
              bool_or(source = 'lastfm')  as lfm,
              bool_or(source = 'statsfm') as sfm
       from linked_accounts group by app_user_id
     )
select
  count(*) filter (where s.sfm and e.app_user_id is not null)                as extension_and_statsfm,
  count(*) filter (where s.sfm and e.app_user_id is not null and s.lfm)      as of_which_all_three,
  count(*) filter (where s.sfm and e.app_user_id is not null and not s.lfm)  as of_which_no_lastfm
from src s left join ext e on e.app_user_id = s.app_user_id;

\echo ''
\echo '== 2. one row per fan in the pair. fan = an ordinal, not an id =='
\echo '   handle_matches > 0  -> a Stats.fm handle equals one of this fan''s'
\echo '                          extension Spotify accounts: SAME ACCOUNT,'
\echo '                          so the two routes really do report the same'
\echo '                          listening and it is counted twice.'
\echo '   handle_matches = 0  -> UNDECIDED. Stats.fm allows a custom handle,'
\echo '                          so this is not evidence of separate accounts.'
with ext as (
  select app_user_id,
         count(*)                                                        as ext_plays,
         count(*) filter (where created_at > now() - interval '7 days')   as ext_7d,
         count(*) filter (where created_at > now() - interval '30 days')  as ext_30d,
         count(distinct lower(trim(coalesce(spotify_account, ''))))       as ext_accounts,
         array_agg(distinct lower(trim(coalesce(spotify_account, ''))))   as ext_names
  from extension_scrobbles
  group by app_user_id
),
sfm as (
  select app_user_id,
         count(*)                                                         as sfm_accounts,
         array_agg(distinct lower(trim(coalesce(source_username, ''))))    as sfm_names
  from linked_accounts
  where source = 'statsfm'
  group by app_user_id
),
lfm as (select distinct app_user_id from linked_accounts where source = 'lastfm')
select
  row_number() over (order by e.ext_plays desc)                           as fan,
  (l.app_user_id is not null)                                             as has_lastfm_too,
  e.ext_plays,
  e.ext_7d,
  e.ext_30d,
  e.ext_accounts,
  s.sfm_accounts,
  (select count(*) from unnest(s.sfm_names) n where n = any(e.ext_names))  as handle_matches
from ext e
join sfm s on s.app_user_id = e.app_user_id
left join lfm l on l.app_user_id = e.app_user_id
order by e.ext_plays desc;

\echo ''
\echo '== 3. the verdict, aggregated =='
with ext as (
  select app_user_id,
         max(created_at)                                                  as last_ext,
         array_agg(distinct lower(trim(coalesce(spotify_account, ''))))    as ext_names
  from extension_scrobbles group by app_user_id
),
sfm as (
  select app_user_id,
         array_agg(distinct lower(trim(coalesce(source_username, ''))))    as sfm_names
  from linked_accounts where source = 'statsfm' group by app_user_id
),
pair as (
  select e.app_user_id,
         e.last_ext,
         (select count(*) from unnest(s.sfm_names) n where n = any(e.ext_names)) as matches
  from ext e join sfm s on s.app_user_id = e.app_user_id
)
select
  count(*)                                                          as fans_in_pair,
  count(*) filter (where matches > 0)                               as same_account_confirmed,
  count(*) filter (where matches = 0)                               as undecided,
  count(*) filter (where last_ext > now() - interval '7 days')       as extension_active_7d,
  count(*) filter (where last_ext > now() - interval '30 days')      as extension_active_30d,
  count(*) filter (where last_ext <= now() - interval '30 days')     as dormant_30d
from pair;

\echo ''
\echo 'NOTE: same_account_confirmed is a floor. undecided means the handles do'
\echo 'not match, which Stats.fm custom handles make uninformative -- it does'
\echo 'NOT mean the accounts are separate. A dormant fan costs nothing today'
\echo 'whichever it is.'

-- ---------------------------------------------------------------------------
-- NAMES. Commented out because this file runs in a PUBLIC Actions log. Paste
-- it into the Supabase SQL editor (private) when the three fans need naming.
--
-- select p.username,
--        array_agg(distinct es.spotify_account) as extension_accounts,
--        array_agg(distinct la.source_username) filter (where la.source = 'statsfm') as statsfm,
--        array_agg(distinct la.source_username) filter (where la.source = 'lastfm')  as lastfm,
--        max(es.created_at) as last_extension_play
--   from profiles p
--   join extension_scrobbles es on es.app_user_id = p.id
--   join linked_accounts la     on la.app_user_id = p.id
--  where exists (select 1 from linked_accounts x
--                 where x.app_user_id = p.id and x.source = 'statsfm')
--  group by p.username
--  order by last_extension_play desc;
