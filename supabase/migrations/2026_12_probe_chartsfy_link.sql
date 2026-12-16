-- READ-ONLY. Did the Chartsfy link actually store anything?
--
-- Reported 2026-12-16: "I connected chartsfy account but it's not sending
-- scrobbles and nowhere on our website says 'connected'".
--
-- Two separate questions and they have different answers:
--   * no scrobbles  -- EXPECTED. CHARTSFY_ENABLED is off by design, so the
--     cron's Chartsfy branch contributes nothing. Not what this probe is for.
--   * nothing says connected -- that is either (a) the link never completed and
--     stored nothing, or (b) it stored a row the account page does not show.
--     Only the data tells those apart, and the page cannot: an absent row and
--     an unrendered row look identical from the browser.
--
-- NEVER PRINTS A TOKEN. access_token / refresh_token are reported only as
-- "present or not" and as an expiry time. The whole point of this file is that
-- it can be run without handing a public Actions log a working credential.
-- The Chartsfy username is masked for the same reason -- first two characters
-- and a length is enough to recognise your own account.
set default_transaction_read_only = on;

\echo '=== does the table even exist? (a never-applied migration looks exactly like a failed link) ==='
select
  to_regclass('public.chartsfy_tokens') is not null as chartsfy_tokens_exists,
  to_regclass('public.linked_accounts') is not null as linked_accounts_exists;

\echo ''
\echo '=== chartsfy_tokens: one row per (fan, chartsfy account) ==='
select
  count(*)                                                   as rows,
  count(*) filter (where access_token  is not null)          as with_access_token,
  count(*) filter (where refresh_token is not null)          as with_refresh_token,
  min(updated_at)                                            as oldest_update,
  max(updated_at)                                            as newest_update
from chartsfy_tokens;

\echo ''
\echo '=== each row, masked ==='
select
  left(chartsfy_username, 2) || repeat('*', greatest(length(chartsfy_username) - 2, 0)) as account,
  length(chartsfy_username)                      as name_len,
  access_token  is not null                      as has_access,
  refresh_token is not null                      as has_refresh,
  access_expires_at,
  access_expires_at < now()                      as access_expired,
  updated_at
from chartsfy_tokens
order by updated_at desc
limit 20;

\echo ''
\echo '=== the exact stored spelling (masking it cost two probe cycles) ==='
-- The account page UPPERCASES every name it draws, so the spelling on screen
-- is never the stored one, and the masked form above ("Lo*** (15)") was not
-- enough to address the account from the overlap probe. These are the OWNER's
-- own linked accounts, named by them in the report that started this; a fan's
-- would stay masked.
select chartsfy_username from chartsfy_tokens order by updated_at desc limit 5;

\echo ''
\echo '=== linked_accounts rows for chartsfy -- THIS is what the account page lists ==='
-- The page renders whatever linked_accounts holds. A chartsfy_tokens row with
-- no linked_accounts row means the exchange succeeded and the second write did
-- not, which is exactly "connected but nothing says so".
select
  count(*) as chartsfy_linked_rows,
  min(created_at) as first_linked,
  max(created_at) as last_linked
from linked_accounts
where source = 'chartsfy';

\echo ''
\echo '=== and the two sides compared, per fan ==='
select
  count(*) filter (where t.app_user_id is not null and l.app_user_id is null) as token_but_no_linked_row,
  count(*) filter (where t.app_user_id is null and l.app_user_id is not null) as linked_row_but_no_token,
  count(*) filter (where t.app_user_id is not null and l.app_user_id is not null) as both
from chartsfy_tokens t
full outer join (select * from linked_accounts where source = 'chartsfy') l
  on l.app_user_id = t.app_user_id
 and l.source_username = t.chartsfy_username;

\echo ''
\echo '=== every source on the board, for scale ==='
select source, count(*) as rows
from linked_accounts
group by source
order by rows desc;
