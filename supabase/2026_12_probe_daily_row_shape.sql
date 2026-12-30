-- WHY DOES user_daily_counts HOLD 60 ROWS FOR 24-28 DECEMBER AND 213 FOR TODAY?
--
-- Found while chasing the owner's 29/12 report. Rows per day:
--   24/12 60 · 25/12 60 · 26/12 60 · 27/12 60 · 28/12 60 · 29/12 172 · 30/12 213
--
-- 60 five days running is not a coincidence, and a day that was "today" when it
-- was written should carry as many rows as the board does. Three readings fit
-- and they are not the same problem:
--
--   A. rows are being REMOVED after the day passes (there is one delete in the
--      codebase -- ?action=purge-handle-keys, admin-only, matching 'h:%' -- so
--      if the ids differ in shape per day, that is the one to look at).
--   B. the ids changed SHAPE on 29/12, so the older days hold one population
--      and the newer days another.
--   C. nothing is wrong and the board's 215 ranked fans simply do not all have
--      a daily row, in which case the Wrapped is reading a far smaller
--      population than the leaderboard shows and always was.
--
-- Also settles a join that silently found nothing: profiles.id did not match
-- user_daily_counts.app_user_id, linked_accounts.app_user_id OR
-- extension_scrobbles.app_user_id in the previous probe, so every per-account
-- section of it reported an empty result that reads exactly like "this fan has
-- no data".
--
-- READ-ONLY, aggregates and id SHAPES only -- never an id, never a handle.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. rows per day since 2026-11-01, by the SHAPE of app_user_id ==='
\echo '    (uuid = a signed-in owner; h: = a handle-derived recovery row, the'
\echo '     only shape ?action=purge-handle-keys deletes)'

select day_key,
       count(*) as rows,
       count(*) filter (where app_user_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-') as uuid_rows,
       count(*) filter (where app_user_id like 'h:%')                    as h_rows,
       count(*) filter (where app_user_id not like 'h:%'
                          and app_user_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-') as other_rows
from public.user_daily_counts
where day_key >= '2026-11-01'
group by 1 order by 1;

\echo ''
\echo '=== 2. when was each day last written? ==='
\echo '    (a past day whose rows were all touched TODAY was rewritten; one'
\echo '     whose newest write is its own day was left alone)'

select day_key,
       count(*) as rows,
       min(updated_at)::date as oldest_write,
       max(updated_at)::date as newest_write
from public.user_daily_counts
where day_key >= '2026-12-15'
group by 1 order by 1;

\echo ''
\echo '=== 3. how many DISTINCT fans have ever had a row, by shape ==='

select count(distinct app_user_id)                                           as fans_total,
       count(distinct app_user_id) filter (where app_user_id like 'h:%')     as fans_h,
       count(distinct app_user_id) filter (where app_user_id ~ '^[0-9a-f]{8}-') as fans_uuid
from public.user_daily_counts;

\echo ''
\echo '=== 4. what shape are the ids in each table? (first two chars only) ==='
\echo '    (this is what made every per-account join in the last probe empty)'

select 'profiles.id'                 as col, left(id::text, 2)          as starts, count(*)
from public.profiles group by 1,2 order by 1,3 desc limit 6;

select 'user_daily_counts.app_user_id' as col, left(app_user_id, 2) as starts, count(*)
from public.user_daily_counts group by 1,2 order by 1,3 desc limit 6;

select 'linked_accounts.app_user_id' as col, left(app_user_id::text, 2) as starts, count(*)
from public.linked_accounts group by 1,2 order by 1,3 desc limit 6;

\echo ''
\echo '=== 5. do profiles.id and linked_accounts.app_user_id ever match? ==='

select (select count(*) from public.profiles)                        as profiles,
       (select count(*) from public.linked_accounts)                 as linked,
       (select count(*) from public.profiles p
          join public.linked_accounts la on la.app_user_id::text = p.id) as id_matches,
       (select count(*) from public.profiles p
          join public.user_daily_counts u on u.app_user_id = p.id)   as daily_matches;

\echo ''
\echo '=== 6. the board rows the owner named: do they exist anywhere? ==='
\echo '    (named because the owner named them in their own report)'

select 'profiles.username' as where_, username as value
from public.profiles
where lower(username) in ('blinksunited','blackpinkshazam','_demibandwout','demibandwout')
union all
select 'linked_accounts.source_username', source || '/' || source_username
from public.linked_accounts
where lower(source_username) in ('blinksunited','blackpinkshazam','_demibandwout','demibandwout')
order by 1, 2;

\echo ''
\echo 'done.'
