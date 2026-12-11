-- Read-only: did a Chartsfy link land, and did it land COMPLETELY?
--
-- Aggregates only. This touches a table of OAuth tokens, so it prints counts
-- and booleans and never a token, a username or an app_user_id. Read-only is
-- enforced by Postgres rather than by intention.
set default_transaction_read_only = on;

select
  (select count(*) from chartsfy_tokens)                                   as token_rows,
  (select count(*) from chartsfy_tokens where chartsfy_username is not null) as with_username,
  (select count(*) from chartsfy_tokens where refresh_token is not null)     as with_refresh,
  (select count(*) from chartsfy_tokens where access_expires_at > now())     as access_still_valid,
  (select count(*) from linked_accounts where source = 'chartsfy')           as linked_rows,
  -- THE ONE THAT MATTERS. The cron walks linked_accounts; a token row with no
  -- linked row is a fan who authorized successfully and will never be read.
  (select count(*) from chartsfy_tokens t
     where not exists (select 1 from linked_accounts l
                        where l.app_user_id = t.app_user_id and l.source = 'chartsfy'))
                                                                            as tokens_without_link;
