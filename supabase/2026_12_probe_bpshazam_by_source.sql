-- WHY THIS EXISTS
-- I told the owner that blackpinkshazam's 27-28 December volume "came from
-- Last.fm". That was inferred from the row's write timestamp -- which only
-- proves the Last.fm backfill TOUCHED the row, never that it supplied the
-- figure -- and a dry re-read of Last.fm for those two days settles it:
--
--   last.fm tracked plays, 27-28 Dec   641
--   the daily store holds            7,240
--   the extension supplied             437
--
-- So ~6,000 plays are attributed to nothing anybody has checked. This asks the
-- row itself which scrobbler put them there, instead of naming a third source
-- on reasoning. blackpinkshazam carries ListenBrainz as well as Last.fm, and
-- ListenBrainz is read LIVE by the hourly cron, so it was never inside the Pro
-- gate at all -- but that is the hypothesis, not the finding.
--
-- READ-ONLY. Figures only, for the one account the owner named in their own
-- report; by_source is the per-scrobbler split the history calendar reads.
set default_transaction_read_only = on;

with fan as (
  select distinct la.app_user_id::text as uid
  from linked_accounts la
  where lower(la.source_username) = 'blackpinkshazam'
),
handles as (
  select la.source, la.source_username
  from linked_accounts la
  where la.app_user_id::text in (select uid from fan)
  order by la.source, la.source_username
)
select 'LINKED ACCOUNTS ON THIS ROW' as section, source, source_username, null::text as c3, null::text as c4
from handles
union all
select 'DAILY ROW', d.day_key::text,
       -- the row's own total across every tracked column, computed from the
       -- table's columns rather than a hand-kept list of 25 ids
       (select sum((to_jsonb(d) ->> c.column_name)::numeric)
          from information_schema.columns c
         where c.table_name = 'user_daily_counts'
           and c.data_type in ('integer','bigint','numeric','smallint')
           and c.column_name not in ('id'))::text,
       coalesce(d.by_source::text, '(null)'),
       d.updated_at::text
from user_daily_counts d
where d.app_user_id in (select uid from fan)
  and d.day_key between '2026-12-26' and '2026-12-30'
order by 1 desc, 2;

rollback;
