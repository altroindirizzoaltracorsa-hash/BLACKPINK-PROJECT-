-- Follow-up: 122 of 184 Last.fm-linked fans have captured rows, so the
-- personal panel works for most of the board. This asks what the other 62
-- have in common, and whether the ids line up between the two tables.
--
-- READ-ONLY, COUNTS ONLY. The repository is public. No handle, no user id,
-- no email, no fan's titles.
--
-- `profiles` is deliberately not joined here: it is the LEGACY account row,
-- keyed by TEXT, and is not auth.users -- so `profiles.id = app_user_id`
-- compares a text id against a uuid and answers a different question from the
-- one being asked, if it runs at all.
set local default_transaction_read_only = on;

-- 1. THE ID JOIN ITSELF. If `wrapped_scrobble_charts.app_user_id` ever held a
--    value that is not a real fan id, every row would be unreachable from the
--    personal path while still pooling correctly into the community one --
--    which is exactly the symptom. A captured id matching no linked account
--    would be that bug.
select 'captured ids that match a lastfm-linked fan' as what,
       count(*) as ids
  from (select distinct app_user_id from wrapped_scrobble_charts) c
 where exists (select 1 from linked_accounts l
                where l.app_user_id = c.app_user_id and l.source = 'lastfm');

select 'captured ids matching NO linked account at all' as what,
       count(*) as ids
  from (select distinct app_user_id from wrapped_scrobble_charts) c
 where not exists (select 1 from linked_accounts l
                    where l.app_user_id = c.app_user_id);

-- 2. Whether a captured HANDLE is spelled the same way in both tables. The
--    capture stores the handle as linked_accounts gave it; if the two ever
--    diverged in case or whitespace the rows would still pool but could not
--    be attributed back. Counts only.
select 'captured handles that match a linked handle exactly' as what,
       count(*) as handles
  from (select distinct handle from wrapped_scrobble_charts) w
 where exists (select 1 from linked_accounts l
                where l.source = 'lastfm' and l.source_username = w.handle);

select 'captured handles matching only case-insensitively' as what,
       count(*) as handles
  from (select distinct handle from wrapped_scrobble_charts) w
 where not exists (select 1 from linked_accounts l
                    where l.source = 'lastfm' and l.source_username = w.handle)
   and exists (select 1 from linked_accounts l
                where l.source = 'lastfm' and lower(l.source_username) = lower(w.handle));

-- 3. THE 62, BY HOW MANY HANDLES THEY CARRY. A fan with one handle that 404s
--    is uncapturable and always was; a fan with several live-looking handles
--    and still no rows is a different problem. Counting fans, never handles.
select case when n = 1 then '1 handle'
            when n <= 3 then '2-3 handles'
            else '4+ handles' end as handles_on_the_row,
       count(*)                   as fans_with_no_captured_rows
  from (select l.app_user_id, count(*) as n
          from linked_accounts l
         where l.source = 'lastfm'
           and not exists (select 1 from wrapped_scrobble_charts w
                            where w.app_user_id = l.app_user_id)
         group by l.app_user_id) t
 group by 1
 order by 1;

-- 4. Whether the 62 also carry a scrobbler the capture does not read. A fan
--    whose Last.fm is dead but whose Stats.fm works is reachable by another
--    route, so this says how much of the gap is recoverable at all.
select case when exists (select 1 from linked_accounts o
                          where o.app_user_id = t.app_user_id
                            and o.source <> 'lastfm')
            then 'has another scrobbler linked'
            else 'last.fm only' end as other_sources,
       count(*)                     as fans_with_no_captured_rows
  from (select distinct l.app_user_id
          from linked_accounts l
         where l.source = 'lastfm'
           and not exists (select 1 from wrapped_scrobble_charts w
                            where w.app_user_id = l.app_user_id)) t
 group by 1
 order by 1;

-- 5. And how recently those 62 linked, as the only activity signal available
--    without joining a table keyed differently.
select case when max_created > now() - interval '30 days' then 'linked in last 30d'
            when max_created > now() - interval '90 days' then 'linked 30-90d ago'
            else 'linked over 90d ago' end as linked_when,
       count(*)                            as fans_with_no_captured_rows
  from (select l.app_user_id, max(l.created_at) as max_created
          from linked_accounts l
         where l.source = 'lastfm'
           and not exists (select 1 from wrapped_scrobble_charts w
                            where w.app_user_id = l.app_user_id)
         group by l.app_user_id) t
 group by 1
 order by 1;
