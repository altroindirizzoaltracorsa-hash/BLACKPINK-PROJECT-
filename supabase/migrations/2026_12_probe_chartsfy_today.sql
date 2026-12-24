-- READ-ONLY. What has Chartsfy actually contributed to the owner's row today?
--
-- The owner linked Chartsfy account `Alice9629` on 2026-12-24 with
-- CHARTSFY_ENABLED left ON, so ~10 hourly runs have read it. Two questions:
--   1. How much of today's figure came from Chartsfy rather than the other
--      sources? `user_daily_counts.chartsfy_counts` is exactly that share --
--      it is stored in the day's own row precisely so the day-end repair can
--      do `others = stored_total - chartsfy_counts` without a second store.
--   2. Is it plausibly a DUPLICATE of the extension's plays? Sized here, not
--      decided here: coincidence needs timestamps, which is `?overlap=1`'s job.
--
-- NO IDENTITY IS PRINTED. Not the uuid, not the email, not the Spotify account
-- names. The repository is public, so this log is public. The per-song daily
-- counts ARE already public (they are what blinksunited.com/leaderboard shows),
-- so printing the owner's own counts discloses nothing new; a user id or an
-- email would. Spotify account names are grouped and masked for the same reason.
--
-- THE ACCOUNT IS RESOLVED VIA `chartsfy_tokens`, not via an email. The owner
-- told us the Chartsfy username, and that row carries the app_user_id, so the
-- lookup needs no personal identifier at any point and none is committed here.
--
-- SECOND JOB: settle an off-by-one I introduced. 2026_12_probe_signup_order.sql
-- showed the owner's `profiles` row (2026-06-01) has no `auth.users` twin among
-- the first seven, and I reported that as "you do not exist in auth.users at
-- all". That does not follow from looking at eight rows. If the owner's CURRENT
-- account is itself auth.users #1 (2026-06-29 14:11:06 -- the person who sets up
-- an auth system is usually the first to register on it), then the second signup
-- is 14:16:35, not 14:11:06. `auth_users_created_before_it` answers it: 0 means
-- this account IS the first auth row and my earlier answer was off by one.
--
-- NOTE ON TYPES: chartsfy_tokens.app_user_id is `uuid`; user_daily_counts
-- .app_user_id is `text`. The cast is required and is not cosmetic -- without
-- it the join raises rather than silently returning nothing, which is the
-- better failure, but it has to be written.
set default_transaction_read_only = on;

\echo ''
\echo '=== 0. which account, and is it auth.users #1? (TIMES ONLY) ==='
select
  ct.created_at                                           as chartsfy_linked_utc,
  au.created_at                                           as account_created_utc,
  (select count(*) from auth.users x
     where x.created_at < au.created_at)                  as auth_users_created_before_it,
  (select count(*) from chartsfy_tokens y
     where y.app_user_id = ct.app_user_id)                as chartsfy_accounts_on_this_user
from chartsfy_tokens ct
join auth.users au on au.id = ct.app_user_id
where lower(ct.chartsfy_username) = 'alice9629';

\echo ''
\echo '=== 1. today and the three days before: total vs Chartsfy share ==='
\echo '    A Chartsfy share on a day BEFORE the link would mean the column is'
\echo '    being back-filled, which it should not be.'
with me as (
  select app_user_id::text as uid
  from chartsfy_tokens
  where lower(chartsfy_username) = 'alice9629'
  limit 1
)
select
  u.day_key,
  u.updated_at,
  (select coalesce(sum(v::numeric), 0)
     from jsonb_each_text(to_jsonb(u)) e(k, v)
    where k not in ('app_user_id', 'day_key', 'updated_at', 'chartsfy_counts')
      and v ~ '^[0-9]+$')                                  as total_all_tracks,
  (select coalesce(sum(v::numeric), 0)
     from jsonb_each_text(coalesce(u.chartsfy_counts, '{}'::jsonb)) e(k, v)
    where v ~ '^[0-9]+$')                                  as chartsfy_share,
  (u.chartsfy_counts is null)                              as share_column_absent
from user_daily_counts u, me
where u.app_user_id = me.uid
  and u.day_key >= to_char((now() at time zone 'UTC')::date - 3, 'YYYY-MM-DD')
order by u.day_key desc;

\echo ''
\echo '=== 2. today, per song: what Chartsfy put in ==='
with me as (
  select app_user_id::text as uid
  from chartsfy_tokens
  where lower(chartsfy_username) = 'alice9629'
  limit 1
)
select e.k as track, e.v as chartsfy_plays_today
from user_daily_counts u, me, jsonb_each_text(coalesce(u.chartsfy_counts, '{}'::jsonb)) e(k, v)
where u.app_user_id = me.uid
  and u.day_key = to_char((now() at time zone 'UTC')::date, 'YYYY-MM-DD')
  and e.v ~ '^[1-9]'
order by e.v::numeric desc;

\echo ''
\echo '=== 3. the same day on the extension side, SIZED not judged ==='
\echo '    Counts and masked account labels only. Equal-looking totals are NOT'
\echo '    evidence of duplication and unequal ones are not evidence against:'
\echo '    only coinciding TIMESTAMPS settle that, which is ?overlap=1.'
with me as (
  select app_user_id as uid
  from chartsfy_tokens
  where lower(chartsfy_username) = 'alice9629'
  limit 1
)
select
  left(coalesce(es.spotify_account, '(none)'), 2) || '***('
    || length(coalesce(es.spotify_account, '')) || ')'      as account_masked,
  count(*)                                                  as plays_today,
  min(es.listened_at)                                       as earliest_utc,
  max(es.listened_at)                                       as latest_utc
from extension_scrobbles es, me
where es.app_user_id::text = me.uid::text
  and es.listened_at >= (now() at time zone 'UTC')::date
group by 1
order by plays_today desc;
