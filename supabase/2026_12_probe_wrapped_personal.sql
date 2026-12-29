-- Why the Wrapped's PERSONAL member/album panels still read "coming soon"
-- while the community ones are full.
--
-- READ-ONLY. The repository is public, so Actions logs are public: this prints
-- COUNTS ONLY. No handle, no user id, no fan's titles. Artist and album names
-- are not printed here either, because the question is about coverage.
--
-- The page falls back to the "coming soon" card when `y.artists` / `y.albums`
-- are absent, and api/wrapped.js makes them absent when scrobbleCharts(sb,
-- appUserId) comes back with no rows for THAT fan. So the question is simply:
-- how many fans have rows at all, and is the gap in the capture or in the read?
set local default_transaction_read_only = on;

-- 1. How far the capture reached, in fans rather than rows. 146,611 rows says
--    nothing about how many PEOPLE they cover, and the personal panel is a
--    per-person question.
select 'fans with any captured rows' as what,
       count(distinct app_user_id)   as fans,
       count(distinct handle)        as handles,
       count(*)                      as rows
  from wrapped_scrobble_charts;

-- 2. The same, split by kind -- a fan can hold tracks and no albums if their
--    scrobbler never sent an album, which is exactly the case the album card
--    exists for.
select kind,
       count(distinct app_user_id) as fans,
       count(*)                    as rows
  from wrapped_scrobble_charts
 group by kind
 order by kind;

-- 3. THE DENOMINATOR. How many fans COULD have been captured: a board row
--    carrying at least one Last.fm account. The capture walks exactly this
--    set, so (3) minus (1) is what it failed to read.
select 'fans with a lastfm account linked' as what,
       count(distinct app_user_id)         as fans,
       count(*)                            as handles
  from linked_accounts
 where source = 'lastfm';

-- 4. The shape of the miss, per fan: a fan whose ONLY Last.fm handle 404s is
--    uncapturable; a fan with one dead handle and one live one should have
--    rows. Counting fans, never handles -- a dead handle costs a call, but
--    what it destroys is the whole person's panel.
select case when c.app_user_id is null then 'no captured rows'
            else 'captured' end as state,
       count(*)                 as fans
  from (select distinct app_user_id from linked_accounts where source = 'lastfm') l
  left join (select distinct app_user_id from wrapped_scrobble_charts) c
         on c.app_user_id = l.app_user_id
 group by 1
 order by 1;

-- 5. Whether the fans who DO have rows have enough of them to render. The
--    page needs a non-empty list; one row is a list of one and renders as a
--    chart of one, which looks broken in a different way.
select case when n = 0 then '0'
            when n < 5 then '1-4'
            when n < 25 then '5-24'
            else '25+' end as album_rows_per_fan,
       count(*)            as fans
  from (select app_user_id, count(*) as n
          from wrapped_scrobble_charts
         where kind = 'album'
         group by app_user_id) t
 group by 1
 order by 1;
