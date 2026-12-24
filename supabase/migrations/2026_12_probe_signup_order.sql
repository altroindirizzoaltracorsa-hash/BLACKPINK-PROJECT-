-- READ-ONLY. Who signed up first, second, third -- and WHEN.
--
-- The owner's question, 2026-12-24: "I was the first user to sign up, who was
-- the second and when?"
--
-- TIMES ONLY, DELIBERATELY. This repo's Actions logs are PUBLIC (the repository
-- is public), so a probe that printed a name would publish a fan's signup
-- record to the world. The owner can read the name in their own Supabase
-- dashboard in ten seconds -- Authentication -> Users, sorted by Created At --
-- and nothing needs to be logged for them to do it. `auth.users` additionally
-- holds EMAIL ADDRESSES, which must never be selected here under any
-- circumstances. The convention this file follows is the one CLAUDE.md already
-- states for every fan-data probe: aggregates only, never a username.
--
-- TWO TABLES, AND THEY CAN DISAGREE. `public.profiles` is the LEGACY account
-- row (its own schema file says so: "It is not auth.users. The current account
-- system is Supabase auth, and this is the earlier one"). `auth.users` is what
-- `linked_accounts.app_user_id` actually references. So "signed up" has two
-- candidate answers and reporting one without checking the other would be a
-- claim about whichever table happened to be opened -- the exact fault
-- CLAUDE.md records under "a gap reported from the tables one happens to have
-- open is a statement about one's own reading, not about the data".
--
-- `profiles.created_at` is NULLABLE (default now(), but no NOT NULL), and in
-- Postgres a NULL sorts LAST in an ASC order. So a row with no timestamp is not
-- "earliest", it is invisible at the top of this list -- counted separately
-- below rather than left to be mistaken for an absence.
set default_transaction_read_only = on;

\echo ''
\echo '=== 1. profiles (LEGACY table) -- first 8 by created_at, TIMES ONLY ==='
select
  row_number() over (order by created_at) as nth,
  created_at                              as created_utc
from public.profiles
where created_at is not null
order by created_at
limit 8;

\echo ''
\echo '=== 2. profiles -- rows with NO timestamp (cannot be placed in order) ==='
select
  count(*) filter (where created_at is null) as undated_rows,
  count(*)                                   as total_rows,
  min(created_at)                            as earliest,
  max(created_at)                            as latest
from public.profiles;

\echo ''
\echo '=== 3. how long was #1 alone? (profiles) ==='
with ordered as (
  select created_at, row_number() over (order by created_at) as nth
  from public.profiles
  where created_at is not null
)
select
  (select created_at from ordered where nth = 1) as first_signup_utc,
  (select created_at from ordered where nth = 2) as second_signup_utc,
  (select created_at from ordered where nth = 2)
    - (select created_at from ordered where nth = 1) as gap_first_to_second;

\echo ''
\echo '=== 4. auth.users (CURRENT system) -- first 8 by created_at, TIMES ONLY ==='
\echo '    NOTE: no email, no id, no name is selected here. Times only.'
select
  row_number() over (order by created_at) as nth,
  created_at                              as created_utc
from auth.users
order by created_at
limit 8;

\echo ''
\echo '=== 5. how long was #1 alone? (auth.users) ==='
with ordered as (
  select created_at, row_number() over (order by created_at) as nth
  from auth.users
)
select
  (select created_at from ordered where nth = 1) as first_signup_utc,
  (select created_at from ordered where nth = 2) as second_signup_utc,
  (select created_at from ordered where nth = 2)
    - (select created_at from ordered where nth = 1) as gap_first_to_second,
  (select count(*) from auth.users)                as total_users;

\echo ''
\echo '=== 6. do the two tables tell the same story about the early days? ==='
\echo '    A big divergence means `profiles` rows are written LAZILY (on first'
\echo '    submit, say) rather than at signup, and the order in table 1 is then'
\echo '    activity order, not signup order.'
select
  (select min(created_at) from public.profiles) as profiles_earliest,
  (select min(created_at) from auth.users)      as auth_earliest,
  (select count(*) from public.profiles
     where created_at < '2026-07-01')           as profiles_before_july,
  (select count(*) from auth.users
     where created_at < '2026-07-01')           as auth_before_july;
