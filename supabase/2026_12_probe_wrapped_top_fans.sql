-- Which fans have captured Wrapped rows, by RANK.
--
-- Settled already: the capture and the join are sound (122 captured ids all
-- match a Last.fm-linked fan, 0 orphans, 250 handles match exactly, 0 case
-- mismatches), and the 62 with nothing are 59 single-handle rows -- the
-- mistyped-handle population this project already documents.
--
-- What is NOT settled is whether a given active fan is inside the 122. A
-- report of an empty personal panel comes from someone who plainly uses the
-- site, and "the pipeline works for most people" does not answer it for them.
-- So this prints the VOTE COUNT beside each rank: a fan reading their own
-- "votes you cast" tile can find their own row without anyone printing an id.
--
-- READ-ONLY, AGGREGATES ONLY. The repository is public. No id, handle,
-- username or email -- rank and a public-facing vote total only.
--
-- NOTE ON TYPES, learned by failing: `user_daily_counts.app_user_id` is TEXT
-- while `wrapped_scrobble_charts.app_user_id` is UUID, so joining them needs
-- an explicit cast. They are not interchangeable and `uuid = text` is an
-- error, not a coercion.
set local default_transaction_read_only = on;

-- 1. The twenty heaviest voters: rank, their vote total (so a fan can find
--    themselves), how many Last.fm handles they carry, and whether the
--    capture reached them.
select rank,
       votes,
       lastfm_handles,
       case when rows > 0 then 'captured' else 'NO ROWS' end as state,
       rows
  from (
    select row_number() over (order by v.votes desc) as rank,
           v.votes,
           (select count(*) from linked_accounts l
             where l.app_user_id = v.app_user_id and l.source = 'lastfm') as lastfm_handles,
           coalesce((select count(*) from wrapped_scrobble_charts w
                      where w.app_user_id = v.app_user_id), 0) as rows
      from (select app_user_id, count(*) as votes
              from vma_user_votes group by app_user_id) v
  ) t
 where rank <= 20
 order by rank;

-- 2. The same question across everyone counted on the board in the last 30
--    days -- the population that would notice an empty panel. Cast, per the
--    note above.
select case when exists (select 1 from wrapped_scrobble_charts x
                          where x.app_user_id::text = w.app_user_id)
            then 'captured' else 'NO ROWS' end as state,
       count(*)                                as recently_active_fans
  from (select distinct d.app_user_id
          from user_daily_counts d
         where d.day_key >= to_char(now() - interval '30 days', 'YYYY-MM-DD')) w
 group by 1
 order by 1;

-- 3. And of the recently-active fans with no rows, how many have a Last.fm
--    account linked at all. A fan on Stats.fm or Chartsfy only was never in
--    the capture's reach -- a missing SOURCE, not a failed read, and it needs
--    a different fix from a dead handle.
select case when exists (select 1 from linked_accounts l
                          where l.app_user_id::text = w.app_user_id
                            and l.source = 'lastfm')
            then 'has lastfm linked' else 'no lastfm linked' end as lastfm,
       count(*)                                                  as active_fans_with_no_rows
  from (select distinct d.app_user_id
          from user_daily_counts d
         where d.day_key >= to_char(now() - interval '30 days', 'YYYY-MM-DD')
           and not exists (select 1 from wrapped_scrobble_charts x
                            where x.app_user_id::text = d.app_user_id)) w
 group by 1
 order by 1;
