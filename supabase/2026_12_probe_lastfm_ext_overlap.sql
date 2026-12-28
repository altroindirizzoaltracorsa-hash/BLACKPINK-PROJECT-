-- READ-ONLY. How many fans could be double counted Last.fm <-> extension?
--
-- The extension sends EVERY qualifying Spotify play to us (background.js
-- dispatch(): its only gate is profile.enabled === false -- no Last.fm filter,
-- no dedup). So a fan whose Spotify ALSO scrobbles to Last.fm -- Spotify's own
-- Last.fm connection, Pano, Web Scrobbler -- has the same listening arriving
-- twice, and nothing subtracts that pair. It is invisible today only because
-- the Pro gate means Last.fm contributes nothing; buying Pro activates it.
--
-- This sizes the POPULATION, which is measurable now. It cannot size the
-- OVERLAP: that needs Last.fm plays, which error 33 refuses. Do not read a
-- row count here as a count of double-counted plays.
--
-- Aggregates only: counts and day spans, never a handle, never a fan.
set default_transaction_read_only = on;

\echo '== each side on its own =='
select
  (select count(distinct app_user_id) from linked_accounts where source = 'lastfm') as fans_with_lastfm,
  (select count(distinct app_user_id) from extension_scrobbles)                     as fans_with_extension,
  (select count(distinct spotify_account) from extension_scrobbles)                 as spotify_accounts;

\echo '== fans carrying BOTH -- the exposed population =='
select count(*) as fans_with_lastfm_and_extension
from (
  select app_user_id from linked_accounts where source = 'lastfm'
  intersect
  select distinct app_user_id from extension_scrobbles
) x;

\echo '== of those, who is actually still sending extension plays =='
with exposed as (
  select app_user_id from linked_accounts where source = 'lastfm'
  intersect
  select distinct app_user_id from extension_scrobbles
)
select
  count(*) filter (where last_seen > now() - interval '7 days')  as active_last_7d,
  count(*) filter (where last_seen > now() - interval '30 days') as active_last_30d,
  count(*)                                                      as all_both_sided
from (
  select e.app_user_id, max(e.listened_at) as last_seen
  from extension_scrobbles e
  join exposed b on b.app_user_id = e.app_user_id
  group by e.app_user_id
) y;

\echo '== how many Spotify accounts does an exposed fan run? (dedup density) =='
with exposed as (
  select app_user_id from linked_accounts where source = 'lastfm'
  intersect
  select distinct app_user_id from extension_scrobbles
)
select
  min(n_acct) as fewest, max(n_acct) as most,
  round(avg(n_acct), 1) as mean,
  count(*) filter (where n_acct > 1) as fans_running_several
from (
  select e.app_user_id, count(distinct e.spotify_account) as n_acct
  from extension_scrobbles e
  join exposed b on b.app_user_id = e.app_user_id
  group by e.app_user_id
) z;
