-- What the live capture has written so far. AGGREGATES ONLY -- no fan id, no
-- handle, no per-fan figure: the Actions log is public and this table is one
-- fan's listening.
set default_transaction_read_only = on;
\set ON_ERROR_STOP on

\echo '== rows per source (fans, not rows, is the number that matters) =='
select source,
       count(*)                       as rows,
       count(distinct app_user_id)    as fans,
       count(distinct day_key)        as days,
       sum(bp + jisoo + jennie + rose + lisa) as plays,
       count(*) filter (where bp + jisoo + jennie + rose + lisa = 0) as measured_zero_rows,
       count(*) filter (where truncated)                            as capped_windows
  from user_artist_days
 group by source order by source;

\echo '== per artist, board-wide (plays that counted for NOTHING before today) =='
select sum(bp) as blackpink, sum(jisoo) as jisoo, sum(jennie) as jennie,
       sum(rose) as rose, sum(lisa) as lisa
  from user_artist_days;

\echo '== window width, to judge how close the 100-song cap is =='
select min(songs_seen) as min_songs, round(avg(songs_seen)) as avg_songs,
       max(songs_seen) as max_songs
  from user_artist_days where songs_seen is not null;

\echo 'done.'
