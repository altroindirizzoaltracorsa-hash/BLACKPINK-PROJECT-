-- IS ONE RECAP'S "YOU STREAMED N" THE WHOLE OF THIS PERSON'S STREAMING?
--
-- Read-only. Asked 2026-12-31: "are you really sure i only streamed 159,906 of
-- the campaign songs?"
--
-- api/wrapped.js computes the personal panel for ONE app_user_id -- the profile
-- the reader is signed in as. A person who signs in under more than one profile
-- gets a separate Recap for each, and neither one knows about the other. The
-- board's top window totals are 200,264 / 159,906 / 151,734 / 133,788, which is
-- a suspiciously tight cluster at the top, and the owner has named four handles
-- of their own in conversation (blinksunited, blackpinkshazam, alice9629,
-- demibandwout). So the question is answerable: do those handles sit on ONE
-- app_user_id or several?
--
-- WHAT WOULD MAKE 159,906 RIGHT: all four handles on one profile, and that
-- profile summing to 159,906. WHAT WOULD MAKE IT SHORT: the handles spread
-- across profiles, in which case the Recap counts one of them and the rest are
-- invisible to it.
--
-- PRIVACY: the handles below are ones the owner named themselves and that the
-- public leaderboard already displays; app_user_ids are masked to 8 characters.
-- No other fan's rows, no per-day listening. The Actions log is public.
set default_transaction_read_only = on;

\echo '=== 1. THE NAMED HANDLES AND THE PROFILE EACH SITS ON ==='
select
  la.source,
  la.source_username,
  left(la.app_user_id::text, 8) || '...' as masked_profile,
  la.created_at::date                    as linked_on
from public.linked_accounts la
where lower(la.source_username) in
      ('blinksunited', 'blackpinkshazam', 'alice9629', 'demibandwout',
       'alice2996', 'lovesickblink16', 'snetilw', 'prettysavageice')
order by masked_profile, la.source, la.source_username;

\echo ''
\echo '=== 2. EVERY HANDLE ON EACH OF THOSE PROFILES (count only, no names) ==='
\echo '--- a profile carrying many handles is the normal case for a heavy'
\echo '--- streamer: Last.fm refuses scrobbles past a daily cap.'
with owned as (
  select distinct la.app_user_id
  from public.linked_accounts la
  where lower(la.source_username) in
        ('blinksunited', 'blackpinkshazam', 'alice9629', 'demibandwout',
         'alice2996', 'lovesickblink16', 'snetilw', 'prettysavageice')
)
select
  left(la.app_user_id::text, 8) || '...' as masked_profile,
  la.source,
  count(*)                               as handles
from public.linked_accounts la
join owned o on o.app_user_id = la.app_user_id
group by 1, 2
order by 1, 2;

\echo ''
\echo '=== 3. EACH OF THOSE PROFILES WINDOW TOTAL (the Recap number) ==='
\echo '--- community total is 2,614,742 over the same window, measured in'
\echo '--- 2026_12_probe_wrapped_share.sql.'
with owned as (
  select distinct la.app_user_id::text as app_user_id
  from public.linked_accounts la
  where lower(la.source_username) in
        ('blinksunited', 'blackpinkshazam', 'alice9629', 'demibandwout',
         'alice2996', 'lovesickblink16', 'snetilw', 'prettysavageice')
), w as (
  select t.app_user_id,
    (select coalesce(sum(v::text::numeric), 0) from jsonb_each(to_jsonb(t)) as e(k, v)
      where jsonb_typeof(v) = 'number'
        and k not in ('app_user_id','day_key','updated_at','by_source','id')) as plays
  from public.user_daily_counts t where t.day_key >= '2026-06-30'
)
select
  left(w.app_user_id, 8) || '...'                   as masked_profile,
  sum(w.plays)                                      as window_plays,
  round(100.0 * sum(w.plays) / 2614742.0, 2)        as pct_of_community
from w join owned o on o.app_user_id = w.app_user_id
group by 1
order by 2 desc;

\echo ''
\echo '=== 4. THEIR COMBINED TOTAL, if these profiles are one person ==='
\echo '--- NOT a figure to publish: it is only correct if every profile above'
\echo '--- really is theirs AND no two of them count the same plays.'
with owned as (
  select distinct la.app_user_id::text as app_user_id
  from public.linked_accounts la
  where lower(la.source_username) in
        ('blinksunited', 'blackpinkshazam', 'alice9629', 'demibandwout',
         'alice2996', 'lovesickblink16', 'snetilw', 'prettysavageice')
), w as (
  select t.app_user_id,
    (select coalesce(sum(v::text::numeric), 0) from jsonb_each(to_jsonb(t)) as e(k, v)
      where jsonb_typeof(v) = 'number'
        and k not in ('app_user_id','day_key','updated_at','by_source','id')) as plays
  from public.user_daily_counts t where t.day_key >= '2026-06-30'
)
select
  count(distinct w.app_user_id)              as profiles,
  sum(w.plays)                               as combined_window_plays,
  round(100.0 * sum(w.plays) / 2614742.0, 2) as pct_of_community
from w join owned o on o.app_user_id = w.app_user_id;

rollback;
