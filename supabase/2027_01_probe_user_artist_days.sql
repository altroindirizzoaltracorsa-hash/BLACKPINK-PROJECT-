-- PROBE: user_artist_days and user_artist_day_merge, as they really landed.
--
-- WHY THIS EXISTS. apply-sql reports `CREATE TABLE / GRANT / COMMIT / done.`
-- whatever the object ends up looking like, and CLAUDE.md records a green
-- re-apply that counted nothing, a CHECK constraint that silently rejected
-- every row, and a grant omitted on a table whose RLS was configured exactly as
-- intended. A green apply is not a measurement.
--
-- AGGREGATES AND SCHEMA ONLY. The Actions log is public and this table holds
-- one fan's listening, so nothing here selects a real row, a handle or a count.
--
-- IT WRITES AND ROLLS BACK, deliberately, rather than running read-only: the
-- one property that cannot be read out of the catalogue is whether
-- user_artist_day_merge really keeps the LARGER value, and that is the property
-- the whole store rests on -- the cron recomputes today every hour and a
-- throttled read comes back lower. The synthetic id below is not a real fan's
-- and the transaction ends in ROLLBACK, so nothing survives this file.
\set ON_ERROR_STOP on

\echo '== columns =='
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'user_artist_days'
 order by ordinal_position;

\echo '== primary key (must be fan + day + SOURCE, or two sources overwrite each other) =='
select a.attname
  from pg_index i
  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
 where i.indrelid = 'public.user_artist_days'::regclass and i.indisprimary
 order by array_position(i.indkey, a.attnum);

\echo '== row level security (expect rowsecurity = t, 0 policies: service_role bypasses) =='
select relrowsecurity as rls_enabled,
       (select count(*) from pg_policies where tablename = 'user_artist_days') as policies
  from pg_class where oid = 'public.user_artist_days'::regclass;

\echo '== grants (expect service_role only; anon/authenticated must appear NOWHERE) =='
select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
  from information_schema.role_table_grants
 where table_schema = 'public' and table_name = 'user_artist_days'
 group by grantee order by grantee;

\echo '== the function =='
select p.proname,
       p.provolatile as volatile_v_s_i,   -- v = VOLATILE, it writes
       p.prosecdef   as security_definer,
       pg_get_function_identity_arguments(p.oid) as args
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'user_artist_day_merge';

\echo '== function grants (expect service_role only) =='
select grantee, privilege_type
  from information_schema.routine_privileges
 where routine_schema = 'public' and routine_name = 'user_artist_day_merge'
 order by grantee;

\echo '== THE MERGE ARITHMETIC, against the real Postgres, then rolled back =='
begin;

-- A synthetic id that is not a uuid a fan could hold. app_user_id is TEXT here
-- (matching user_daily_counts), so this is legal and unmistakably not real.
select user_artist_day_merge('probe-not-a-real-fan', '1999-12-31', 'listenbrainz',
                             10, 20, 30, 40, 50, 77, false);

\echo '-- after the first write (expect 10/20/30/40/50, songs 77, truncated f)'
select bp, jisoo, jennie, rose, lisa, songs_seen, truncated
  from user_artist_days
 where app_user_id = 'probe-not-a-real-fan';

-- A LOWER re-read, which is what a throttled window or a short page looks like.
-- Every figure must HOLD, or one bad hour erases a good one.
select user_artist_day_merge('probe-not-a-real-fan', '1999-12-31', 'listenbrainz',
                             1, 2, 3, 4, 5, 9, false);

\echo '-- after a LOWER re-read (expect UNCHANGED 10/20/30/40/50, songs 77)'
select bp, jisoo, jennie, rose, lisa, songs_seen, truncated
  from user_artist_days
 where app_user_id = 'probe-not-a-real-fan';

-- A HIGHER one, per column, plus the cap flag. truncated is STICKY: a day read
-- through a capped window stays flagged, because a later complete-looking read
-- of a different hour does not make the earlier shortfall go away.
select user_artist_day_merge('probe-not-a-real-fan', '1999-12-31', 'listenbrainz',
                             11, 20, 0, 999, 50, 5, true);

\echo '-- after a MIXED re-read (expect 11/20/30/999/50, songs 77, truncated t)'
select bp, jisoo, jennie, rose, lisa, songs_seen, truncated
  from user_artist_days
 where app_user_id = 'probe-not-a-real-fan';

-- The SECOND source must be its own row, not an overwrite of the first.
select user_artist_day_merge('probe-not-a-real-fan', '1999-12-31', 'statsfm',
                             1, 1, 1, 1, 1, 3, false);

\echo '-- two sources, one fan, one day (expect TWO rows, listenbrainz untouched)'
select source, bp, jisoo, jennie, rose, lisa
  from user_artist_days
 where app_user_id = 'probe-not-a-real-fan'
 order by source;

rollback;

\echo '== nothing survived the probe (expect 0) =='
select count(*) as leftover_probe_rows
  from user_artist_days where app_user_id = 'probe-not-a-real-fan';

\echo 'done.'
