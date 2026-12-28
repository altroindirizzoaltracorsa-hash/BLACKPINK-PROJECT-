-- READ-ONLY. Can we SEE a Last.fm <-> Chartsfy collision coming?
--
-- Chartsfy reads a fan's Last.fm account. If that same Last.fm handle is ALSO
-- linked to us directly, then the moment the Pro gate lifts we read the same
-- listening twice -- once direct, once through Chartsfy -- and nothing
-- subtracts it (dropExtensionTwins covers Chartsfy <-> extension only).
--
-- The question this answers is NOT "who overlaps". It is "is the binding
-- visible at all". chartsfy_tokens holds a CHARTSFY username; which Last.fm
-- account Chartsfy reads is not in /v1/me/profile and not in any column we
-- own. So a name match is an INFERENCE, not a binding -- and this file already
-- records "ownership was inferred from a username" as its own recurring fault.
-- Counting the name matches bounds how often that inference would even fire.
--
-- Aggregates only: counts, never a handle, never a fan.
set default_transaction_read_only = on;

\echo '== how many fans carry each side =='
select
  (select count(distinct app_user_id) from chartsfy_tokens)                                as fans_with_chartsfy,
  (select count(*) from chartsfy_tokens)                                                   as chartsfy_accounts,
  (select count(*) from linked_accounts where source = 'lastfm')                           as lastfm_handles,
  (select count(distinct app_user_id) from linked_accounts where source = 'lastfm')         as fans_with_lastfm;

\echo '== fans holding BOTH -- the population at risk when Pro lands =='
select count(*) as fans_with_chartsfy_and_lastfm
from (
  select app_user_id from chartsfy_tokens
  intersect
  select app_user_id from linked_accounts where source = 'lastfm'
) x;

\echo '== would a NAME match even fire? (inference only, not a binding) =='
select
  count(*) filter (where exact_match)  as same_name_same_fan,
  count(*)                             as chartsfy_accounts_on_both_sided_fans
from (
  select c.app_user_id,
         exists (
           select 1 from linked_accounts l
           where l.app_user_id = c.app_user_id
             and l.source = 'lastfm'
             and lower(l.source_username) = lower(c.chartsfy_username)
         ) as exact_match
  from chartsfy_tokens c
  where exists (select 1 from linked_accounts l2
                where l2.app_user_id = c.app_user_id and l2.source = 'lastfm')
) y;
