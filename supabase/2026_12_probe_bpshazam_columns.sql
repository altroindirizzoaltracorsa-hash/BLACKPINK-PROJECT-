-- by_source credits "BU Extension" with ~4,700 plays on 2026-12-27 for this
-- row, while extension_scrobbles holds 258 tracked rows for that fan and day,
-- from ONE Spotify account -- which cannot play 4,700 songs in 24 hours. Two
-- numbers that cannot both describe the same plays.
--
-- This prints the row's OWN stored columns beside the extension's raw row
-- count, per day, so the discrepancy is read rather than reasoned about:
--   does the stored `jump` column say 1789 (agreeing with by_source) or 258-ish
--   (agreeing with the raw plays)?
--
-- READ-ONLY. Counts only, for the one account the owner named themselves.
set default_transaction_read_only = on;

with fan as (
  select distinct la.app_user_id as uid_uuid, la.app_user_id::text as uid
  from linked_accounts la
  where lower(la.source_username) = 'blackpinkshazam'
),
camp as (
  select c.column_name
  from information_schema.columns c
  where c.table_name = 'user_daily_counts'
    and c.column_name in ('jump','shutdown','go','ddududu','flower','rockstar','solo','ttte')
),
stored as (
  select d.day_key,
         (to_jsonb(d) ->> 'jump')     as jump,
         (to_jsonb(d) ->> 'shutdown') as shutdown,
         (to_jsonb(d) ->> 'go')       as go,
         (to_jsonb(d) ->> 'ddududu')  as ddududu,
         (to_jsonb(d) ->> 'flower')   as flower,
         (to_jsonb(d) ->> 'rockstar') as rockstar
  from user_daily_counts d
  where d.app_user_id in (select uid from fan)
    and d.day_key between '2026-12-26' and '2026-12-30'
),
raw as (
  -- day_key on user_daily_counts is TEXT, not date -- the fifth type mismatch
  -- this repo has produced (text vs uuid on app_user_id was the other four), so
  -- the bucket is cast to text here rather than joined as a date.
  select ((e.created_at at time zone 'UTC')::date)::text as day_key,
         count(*)                                   as ext_rows,
         count(*) filter (where e.track_id is not null) as ext_tracked,
         count(distinct e.spotify_account)          as accounts
  from extension_scrobbles e
  where e.app_user_id in (select uid_uuid from fan)
    and (e.created_at at time zone 'UTC')::date between '2026-12-26' and '2026-12-30'
  group by 1
)
select s.day_key,
       s.jump, s.shutdown, s.go, s.ddududu, s.flower, s.rockstar,
       coalesce(r.ext_rows, 0)    as ext_rows,
       coalesce(r.ext_tracked, 0) as ext_tracked,
       coalesce(r.accounts, 0)    as ext_accounts
from stored s
left join raw r on r.day_key = s.day_key
order by s.day_key;

-- And the count of campaign columns found, so a silently-empty column list
-- cannot read as "the columns are all zero".
select count(*) as campaign_columns_found from camp;

rollback;
