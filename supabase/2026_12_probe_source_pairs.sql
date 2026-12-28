-- READ-ONLY. Size EVERY remaining double-count pair, not just the one built.
--
-- The Last.fm <-> extension dedup shipped 2026-12-28 for 11 exposed fans. That
-- was chosen on a guess about scale, and the guess was never checked against
-- the other pairs. Last.fm reaches ~86% of the board, so ANY source intersected
-- with it is mostly that source's own size -- which means the biggest exposure
-- is whichever source is on the most rows, and that may not be the extension.
--
-- WHAT COUNTS AS A PAIR HERE: both sources report the SAME listening, because
-- the fan's Spotify feeds both. Stats.fm reads Spotify directly; the extension
-- reads Spotify directly; Chartsfy reads the fan's Last.fm. Only the day and
-- week figures are at stake -- the 2026-12-03 `since` windowing already stops
-- Stats.fm's ALL-TIME re-counting Last.fm's frozen all-time, and nothing else.
--
-- Aggregates only: counts. No handle, no fan, no username.
set default_transaction_read_only = on;

\echo '== board reach of each source =='
select source, count(distinct app_user_id) as fans, count(*) as handles
from linked_accounts
group by source
order by fans desc;

\echo '== each source paired against Last.fm (the day/week overlap) =='
with lfm as (select distinct app_user_id from linked_accounts where source = 'lastfm')
select
  s.source,
  count(distinct s.app_user_id)                                        as fans_with_source,
  count(distinct s.app_user_id) filter (where l.app_user_id is not null) as also_lastfm
from (select distinct source, app_user_id from linked_accounts where source <> 'lastfm') s
left join lfm l on l.app_user_id = s.app_user_id
group by s.source
order by also_lastfm desc;

\echo '== the extension, counted from its own table (linked_accounts does not list it) =='
with lfm as (select distinct app_user_id from linked_accounts where source = 'lastfm')
select
  count(distinct e.app_user_id)                                         as fans_with_extension,
  count(distinct e.app_user_id) filter (where l.app_user_id is not null) as also_lastfm
from extension_scrobbles e
left join lfm l on l.app_user_id = e.app_user_id;
