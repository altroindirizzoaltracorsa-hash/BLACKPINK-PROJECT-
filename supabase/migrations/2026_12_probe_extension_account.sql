-- READ-ONLY. Is the extension recording under the account a new overlap test
-- is pointed at?
--
-- A new Chartsfy-vs-extension test was started 2026-12-27 with Chartsfy on
-- Lovesickblink16 and the extension on a Spotify account the owner named.
-- /api/chartsfy-auth?overlap=1 reported 0 extension rows for it over 14 days,
-- and 0 ROWS AND A WRONG LABEL LOOK IDENTICAL from there -- which is the fault
-- that cost two probe cycles the first time (the page uppercases every name it
-- draws, so Lovesickblink16 was photographed as LOVESICKBLINKS). A zero read as
-- "disjoint" when it means "nothing was recorded" supports the opposite
-- conclusion.
--
-- AGGREGATES ONLY, AND DELIBERATELY NOT THE ACCOUNT LIST. The endpoint returns
-- a map of every Spotify account label in the window, which is how a fan finds
-- the string to pass -- but this repository is PUBLIC and so are its Actions
-- logs, so printing that map would publish other fans' account names. Counts
-- answer the question without naming anyone.
set local default_transaction_read_only = on;

\echo '== does the extension hold anything under this name, last 14 days =='
select count(*) filter (where spotify_account ilike 'velvet%')      as velvet_rows,
       count(*)                                                      as rows_all_accounts,
       count(distinct spotify_account)                               as accounts_seen,
       max(created_at) filter (where spotify_account ilike 'velvet%') as newest_velvet,
       max(created_at)                                               as newest_any
  from extension_scrobbles
 where created_at > now() - interval '14 days';

\echo ''
\echo '== and ever, in case the test account predates the window =='
select count(*) filter (where spotify_account ilike 'velvet%') as velvet_rows_ever,
       min(created_at) filter (where spotify_account ilike 'velvet%') as first_velvet,
       count(distinct spotify_account) as accounts_ever
  from extension_scrobbles;

\echo ''
\echo '== how many accounts have sent in each of the last 7 days =='
-- Tells a dead extension from a quiet one WITHOUT naming an account: if the
-- count is healthy and velvet_rows is 0, the label is wrong rather than the
-- extension being off.
select date_trunc('day', created_at)::date as day,
       count(*) as rows,
       count(distinct spotify_account) as accounts
  from extension_scrobbles
 where created_at > now() - interval '7 days'
 group by 1 order by 1 desc;
