-- READ-ONLY. Which `spotify_account` strings does extension_scrobbles actually
-- hold for the fan whose Chartsfy account is being compared, and when did each
-- last send?
--
-- WHY NOT THE WINDOWED PROBE. `?overlap=1` answered this with 34 account
-- strings over 14 days and `extensionTruncated: true` at exactly 20,000 rows --
-- the read hit its cap, so a name's ABSENCE from that list means nothing. This
-- repo has the same fault on record twice (PostgREST's 1,000-row default on
-- this very endpoint; a capped Actions log read as complete), and the round
-- number is the tell both times. A COUNT over the table cannot truncate.
--
-- THE QUESTION BEHIND IT. The owner is setting up a deliberate double-count
-- test and named the Spotify account as `snetilw`. The extension does not store
-- a Spotify username: api/ingest-scrobble.js writes
-- `String(body.account).slice(0,200)` and the extension passes
-- `account.name || account.id`, i.e. the SessionBox PROFILE name. So `snetilw`
-- may be stored verbatim, may be stored under a profile name that looks nothing
-- like it, or may not be sending at all -- three states an exact-match filter
-- reports identically as zero.
--
-- Aggregates only: account strings, counts and dates. No titles, no artists, no
-- per-play timestamps, no user id, no email. These account strings are the
-- owner's own and already appear in this repo's (public) Actions logs.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. is there anything stored under `snetilw`, in any casing? ==='
select
  count(*)                                   as rows_matching,
  count(distinct es.spotify_account)          as distinct_spellings,
  string_agg(distinct es.spotify_account, ', ') as spellings,
  min(es.listened_at)::date                  as first_play,
  max(es.listened_at)                        as last_play
from extension_scrobbles es
where es.spotify_account ilike '%snetilw%';

\echo ''
\echo '=== 2. every account string on the Chartsfy-linked fans, exact counts ==='
\echo '    Ordered by most recent, because the test needs the account that is'
\echo '    sending NOW -- a big lifetime count on a profile that stopped weeks'
\echo '    ago is the wrong one to scope the comparison to.'
select
  es.spotify_account,
  count(*)                     as plays,
  min(es.listened_at)::date    as first_play,
  max(es.listened_at)          as last_play
from extension_scrobbles es
where es.app_user_id in (select app_user_id::text from chartsfy_tokens)
   or es.app_user_id::text in (select app_user_id::text from chartsfy_tokens)
group by 1
order by max(es.listened_at) desc, plays desc;

\echo ''
\echo '=== 3. anything at all in the last 24h? (the test window) ==='
select
  count(*)                                    as plays_24h,
  count(distinct es.spotify_account)           as accounts_24h,
  string_agg(distinct es.spotify_account, ', ') as which
from extension_scrobbles es
where es.listened_at >= now() - interval '24 hours';
