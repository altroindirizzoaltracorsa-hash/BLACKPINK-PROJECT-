-- Is the gap hitting ACTIVE fans, or only the dead-handle tail?
--
-- Settled so far: the capture and the join are sound -- 122 captured ids all
-- match a Last.fm-linked fan, 0 orphans, 250 handles match exactly, 0 case
-- mismatches -- and the 62 with nothing are 59 single-handle rows, which is
-- the mistyped-handle population this project already documents. What that
-- does NOT say is whether the people who actually use the site are inside the
-- 122 or outside it, and a report of an empty personal panel is a report from
-- someone who plainly does use it.
--
-- READ-ONLY, AGGREGATES ONLY. The repository is public. Fans are identified
-- by RANK, never by id, handle, username or email.
set local default_transaction_read_only = on;

-- 1. The ten heaviest voters, by rank alone: do they have captured rows?
--    A fan at the top of this list is by definition an active user, so a
--    "no" here is a different problem from the dead-handle tail.
select rank,
       case when rows > 0 then 'captured' else 'NO ROWS' end as state,
       rows,
       lastfm_handles
  from (
    select row_number() over (order by v.votes desc) as rank,
           coalesce((select count(*) from wrapped_scrobble_charts w
                      where w.app_user_id = v.app_user_id), 0) as rows,
           (select count(*) from linked_accounts l
             where l.app_user_id = v.app_user_id and l.source = 'lastfm') as lastfm_handles
      from (select app_user_id, count(*) as votes
              from vma_user_votes group by app_user_id) v
  ) t
 where rank <= 10
 order by rank;

-- 2. The same question across everyone who has been counted on the board in
--    the last 30 days -- the population that would notice an empty panel.
select case when w.rows > 0 then 'captured' else 'NO ROWS' end as state,
       count(*)                                                as fans
  from (
    select distinct d.app_user_id,
           (select count(*) from wrapped_scrobble_charts x
             where x.app_user_id = d.app_user_id) as rows
      from user_daily_counts d
     where d.day_key >= to_char(now() - interval '30 days', 'YYYY-MM-DD')
  ) w
 group by 1
 order by 1;

-- 3. And of those recently-active fans with no rows, how many have a Last.fm
--    account linked at all. A fan on Stats.fm or Chartsfy only was never in
--    the capture's reach, which is a missing SOURCE rather than a missing read.
select case when (select count(*) from linked_accounts l
                   where l.app_user_id = w.app_user_id and l.source = 'lastfm') > 0
            then 'has lastfm linked'
            else 'no lastfm linked' end as lastfm,
       count(*)                         as active_fans_with_no_rows
  from (
    select distinct d.app_user_id
      from user_daily_counts d
     where d.day_key >= to_char(now() - interval '30 days', 'YYYY-MM-DD')
       and not exists (select 1 from wrapped_scrobble_charts x
                        where x.app_user_id = d.app_user_id)
  ) w
 group by 1
 order by 1;
