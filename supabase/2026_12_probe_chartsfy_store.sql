-- READ ONLY. Does the raw Chartsfy play store actually work?
--
-- WHY NOT JUST WAIT FOR A RUN. A refresh with `read 0` never calls the insert,
-- so it reports no failure and proves nothing -- the zero-cannot-tell-working-
-- from-broken shape this project keeps hitting. The grant is the one thing that
-- can be settled without a single play: chartsfy_tokens had RLS configured
-- exactly as intended and no `service_role` grant, and the whole path would
-- have been refused by Postgres on a table that looked correctly locked down.
-- `has_table_privilege` answers that directly.
--
-- No fan data: privileges, constraint shape, and row COUNTS only.
set default_transaction_read_only = on;

\echo '== can the writer actually write? (the chartsfy_tokens failure mode) =='
select has_table_privilege('service_role', 'chartsfy_scrobbles', 'INSERT') as service_insert,
       has_table_privilege('service_role', 'chartsfy_scrobbles', 'SELECT') as service_select,
       has_table_privilege('authenticated', 'chartsfy_scrobbles', 'SELECT') as auth_select,
       relrowsecurity                                                      as rls_on
from pg_class where oid = 'chartsfy_scrobbles'::regclass;

\echo ''
\echo '== the unique key the writer aims ON CONFLICT at =='
-- A column list that drifts from the writer throws 42P10 at runtime, on a table
-- that looks perfectly configured. Printed in order so it can be read against
-- the onConflict string in api/cron-scrobbles.js.
select con.conname,
       (select string_agg(att.attname, ',' order by u.ord)
          from unnest(con.conkey) with ordinality as u(attnum, ord)
          join pg_attribute att on att.attrelid = con.conrelid and att.attnum = u.attnum
       ) as key_columns
from pg_constraint con
where con.conrelid = 'chartsfy_scrobbles'::regclass and con.contype in ('u', 'p')
order by con.contype desc;

\echo ''
\echo '== track_id must be NULLABLE -- an untracked play is the point =='
select column_name, data_type, is_nullable
from information_schema.columns
where table_name = 'chartsfy_scrobbles'
order by ordinal_position;

\echo ''
\echo '== what has landed so far (counts only) =='
select count(*)                                   as rows,
       count(*) filter (where track_id is null)    as untracked_plays,
       count(*) filter (where occurrence > 0)      as same_second_duplicates,
       count(distinct chartsfy_username)           as accounts,
       count(distinct app_user_id)                 as fans,
       min(played_at)                              as oldest,
       max(played_at)                              as newest
from chartsfy_scrobbles;
