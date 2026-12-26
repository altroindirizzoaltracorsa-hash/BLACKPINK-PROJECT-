-- READ-ONLY. For every fan with a Chartsfy link: do they use the extension AT
-- ALL, ever?
--
-- WHY A WINDOW COULD NOT ANSWER IT. `?overlap=1` compares Chartsfy plays
-- against `extension_scrobbles` over the last N hours, and on 2026-12-26 all
-- six Chartsfy accounts belonging to the other four fans came back with
-- `extensionPlays: 0` -- so the probe refused a verdict for every one of them,
-- correctly: nothing to compare is not the same as nothing coincides. But the
-- question the gate actually turns on is narrower and is not time-bounded. A
-- fan with NO extension rows at all cannot be double counted by the extension,
-- whatever any window says, and that is a fact this table holds outright.
--
-- The reverse does NOT follow and must not be read into it: extension rows
-- present only means a comparison is POSSIBLE, never that the plays coincide.
-- That still needs `?overlap=1` scoped per Spotify account, read on the offset
-- distribution rather than the match count (~20% matched at a ~77s median with
-- zero exact-second hits is the measured chance baseline; a real duplicate is
-- ~90%+ at a near-zero median with many exact hits).
--
-- AGGREGATES AND LINK METADATA ONLY. No titles, no artists, no timestamps of
-- individual plays, no email, no user id. Board display names and Chartsfy
-- usernames appear because both are already public -- the board is a public
-- page and the Chartsfy usernames are already in this repo's Actions logs,
-- which are public because the repository is.
--
-- A SECOND QUESTION THIS CANNOT ANSWER, recorded so nobody reads it as
-- answered: `PalSpoti` and `DJhues` (same fan) each returned EXACTLY 127 plays
-- over the same 48h window. Two Chartsfy accounts bound to the same underlying
-- Last.fm would double count against EACH OTHER -- entirely inside Chartsfy,
-- where no check looks -- and that is indistinguishable from coincidence from
-- here, because the Last.fm handle behind a Chartsfy account is not visible to
-- us (`/v1/me/profile` returns no source field; CLAUDE.md). `?overlap=1&clock=1`
-- per account is what would settle it: identical per-hour histograms are not a
-- coincidence.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. every fan with Chartsfy: do they use the extension at all, EVER? ==='
with cfy as (
  select app_user_id, count(*) as chartsfy_accounts,
         string_agg(chartsfy_username, ', ' order by chartsfy_username) as chartsfy_names,
         min(created_at) as first_linked
  from chartsfy_tokens
  group by app_user_id
)
select
  coalesce(p.username, '(no profile row)')            as board_row,
  c.chartsfy_accounts,
  c.chartsfy_names,
  c.first_linked::date                                as linked_on,
  count(es.id)                                        as extension_plays_ever,
  count(distinct es.spotify_account)                  as extension_accounts,
  min(es.listened_at)::date                           as ext_first,
  max(es.listened_at)::date                           as ext_last,
  case when count(es.id) = 0
       then 'NO EXTENSION ROWS EVER -- extension cannot double count this fan'
       else 'HAS EXTENSION ROWS -- needs the per-account overlap read'
  end                                                 as verdict
from cfy c
left join profiles p on p.id = c.app_user_id::text
left join extension_scrobbles es on es.app_user_id::text = c.app_user_id::text
group by 1, 2, 3, 4
order by extension_plays_ever desc, board_row;

\echo ''
\echo '=== 2. the same, as one line: how many of them need a real comparison? ==='
with cfy as (select distinct app_user_id from chartsfy_tokens),
     per as (
       select c.app_user_id, count(es.id) as n
       from cfy c
       left join extension_scrobbles es on es.app_user_id::text = c.app_user_id::text
       group by 1
     )
select
  count(*)                              as fans_with_chartsfy,
  count(*) filter (where n = 0)          as cannot_double_count,
  count(*) filter (where n > 0)          as needs_overlap_read,
  (select count(*) from chartsfy_tokens) as chartsfy_accounts_total
from per;

\echo ''
\echo '=== 3. their OTHER linked sources, so "no extension" is not read as "no risk" ==='
\echo '    Last.fm is Pro-gated and contributes nothing today, but it is the'
\echo '    source Chartsfy READS -- a fan whose own Last.fm is also linked here'
\echo '    is the dormant double count CLAUDE.md records, waiting on the gate'
\echo '    lifting rather than on anything we do.'
select
  la.source,
  count(*)                                  as links,
  count(distinct la.app_user_id)            as fans
from linked_accounts la
where la.app_user_id in (select app_user_id from chartsfy_tokens)
group by 1
order by links desc;
