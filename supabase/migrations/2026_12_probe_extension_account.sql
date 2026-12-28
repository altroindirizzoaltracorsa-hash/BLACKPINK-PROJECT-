-- READ-ONLY. Is the extension's side of the 2026-12-27 overlap test arriving?
--
-- The extension's own popup logs "Scrobbled" with a sequence number, which
-- proves it SENT. Only a row here proves we received -- and a send that never
-- lands would make the overlap read as "disjoint, safe", which is the opposite
-- of the truth.
--
-- AGGREGATES ONLY, AND DELIBERATELY NOT THE ACCOUNT LIST. The overlap endpoint
-- returns a map of every Spotify account label in the window; this repository
-- is PUBLIC and so are its Actions logs, so printing it would publish other
-- fans' account names. Counts answer this without naming anyone.
set local default_transaction_read_only = on;

\echo '== the test account, by hour, last 6h (ilike: the stored spelling is cased) =='
select date_trunc('hour', created_at) as hour_utc, count(*) as rows
  from extension_scrobbles
 where spotify_account ilike 'velvet%'
   and created_at > now() - interval '6 hours'
 group by 1 order by 1 desc;

\echo ''
\echo '== and the totals: first, newest, and how far behind now =='
select count(*) as rows_ever,
       min(created_at) as first_seen,
       max(created_at) as newest,
       round(extract(epoch from (now() - max(created_at)))/60.0, 1) as newest_minutes_ago
  from extension_scrobbles
 where spotify_account ilike 'velvet%';

\echo ''
\echo '== which tracks, so the overlap has something to match on =='
-- Track ids only (our own ids), never a title or an artist string.
select track_id, count(*) as plays
  from extension_scrobbles
 where spotify_account ilike 'velvet%'
   and created_at > now() - interval '6 hours'
 group by 1 order by plays desc limit 12;
