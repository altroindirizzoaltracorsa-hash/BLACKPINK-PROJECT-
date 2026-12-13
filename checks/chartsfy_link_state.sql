-- Read-only: did a Chartsfy link land, and did it land COMPLETELY?
--
-- Aggregates only. This touches a table of OAuth tokens, so it prints counts
-- and booleans and never a token, a username or an app_user_id. Read-only is
-- enforced by Postgres rather than by intention.
set default_transaction_read_only = on;

-- IS THIS EVEN THE RIGHT DATABASE? All-zero rows above have two completely
-- different causes: nothing was written, or this check is pointed somewhere
-- the site never writes to (SUPABASE_DB_URL here vs SUPABASE_URL on Vercel --
-- two separate settings that nothing forces to agree). linked_accounts has
-- hundreds of rows in the live project, so it tells the two apart in one
-- number. A zero here means the check is wrong, not the link.
select
  (select count(*) from linked_accounts)                                   as linked_accounts_total,
  (select count(*) from profiles)                                          as profiles_total,
  (select count(*) from chartsfy_tokens)                                   as token_rows,
  -- One row per fan PER ACCOUNT, so these two differ once anybody links a
  -- second Chartsfy account -- which is the normal case for a fan with two
  -- Last.fm handles, not an anomaly.
  (select count(distinct app_user_id) from chartsfy_tokens)                as fans,
  (select count(*) from chartsfy_tokens where refresh_token is not null)     as with_refresh,
  (select count(*) from chartsfy_tokens where access_expires_at > now())     as access_still_valid,
  (select count(*) from linked_accounts where source = 'chartsfy')           as linked_rows,
  -- THE ONE THAT MATTERS, AND IT IS NOW PER ACCOUNT. The cron walks
  -- linked_accounts and reads the token row for THAT account name, so matching
  -- on app_user_id alone would call a fan covered because their OTHER account
  -- has a linked row -- reporting as healthy exactly the account that is never
  -- read.
  (select count(*) from chartsfy_tokens t
     where not exists (select 1 from linked_accounts l
                        where l.app_user_id = t.app_user_id
                          and l.source = 'chartsfy'
                          and l.source_username = t.chartsfy_username))
                                                                            as tokens_without_link,
  -- The mirror image: a linked row the cron will try to read and find no
  -- tokens for. Reads as UNREAD every run, for ever, with nothing to say why.
  (select count(*) from linked_accounts l
     where l.source = 'chartsfy'
       and not exists (select 1 from chartsfy_tokens t
                        where t.app_user_id = l.app_user_id
                          and t.chartsfy_username = l.source_username))
                                                                            as links_without_tokens;
