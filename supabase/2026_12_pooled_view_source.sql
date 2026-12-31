-- Add `source` to wrapped_scrobble_charts_pooled.
--
-- WHY. The Wrapped album chart is built from kind='album' rows, and two sources
-- never produce any: extension_scrobbles and chartsfy_scrobbles store no album
-- string at all. Measured on one fan: extension 205,262 plays with ZERO album
-- rows against Last.fm's 214,711 -- so roughly half that fan's listening was
-- invisible to the chart, which read PRESS PLAY 5,973 against 11,201 in-window.
--
-- The fix derives album figures from TRACK rows through the catalogue and takes,
-- PER SOURCE, whichever of the two is larger. Per source is what makes it safe:
-- summing a source's captured albums AND its derived tracks would count that
-- source twice, and the fan's own figure would go UP for the wrong reason.
--
-- The personal read already selects `source`; the pooled view grouped it away,
-- so the community chart could not apply the same rule.
--
-- APPENDED LAST ON PURPOSE: `create or replace view` accepts a new column only
-- at the end, with every existing column unchanged in name, type and position.
create or replace view wrapped_scrobble_charts_pooled as
  select kind, artist, album, track,
         sum(plays)::bigint               as plays,
         count(distinct app_user_id)::int as fans,
         min(window_from)                 as window_from,
         max(window_to)                   as window_to,
         source
    from wrapped_scrobble_charts
   group by kind, artist, album, track, source;

-- Unchanged and still narrow: a view runs with its OWNER's rights and is NOT
-- covered by the table's RLS policy, so granting it to `authenticated` would
-- expose every fan's listening to any signed-in reader.
grant select on table wrapped_scrobble_charts_pooled to service_role;

\echo 'pooled view now carries source.'
select count(*) as pooled_rows, count(distinct source) as sources
  from wrapped_scrobble_charts_pooled;
commit;
