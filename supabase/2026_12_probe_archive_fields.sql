set default_transaction_read_only = on;
\echo '=== the 7 fields an archived user entry carries ==='
select string_agg(k, ', ' order by k) as fields
  from public.leaderboard_archive a
  cross join lateral (select value from jsonb_each(a.users) limit 1) u
  cross join lateral jsonb_object_keys(u.value) k
 where a.period = 'daily' and a.period_key = '2026-11-22';

\echo
\echo '=== one entry, verbatim (a board row the owner named, so not a stranger) ==='
select a.users -> 'alice9629' as entry
  from public.leaderboard_archive a
 where a.period = 'daily' and a.period_key = '2026-11-22';

\echo
\echo '=== user_stamps: does it carry a per-track COUNT for the damaged days? ==='
select day_key, count(*) as rows,
       (array_agg(stamps))[1] as one_example
  from public.user_stamps
 where day_key between '2026-11-20' and '2026-11-23'
 group by 1 order by 1;
rollback;
