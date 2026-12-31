-- READ-ONLY PROBE. Did the owner's plays of six songs reach user_daily_counts?
--
-- WHY. The Recap's per-song breakdown reported ZERO for heaven, sth, v12,
-- cobra, cutuoff and sweat on profile be1c2f49..., and the owner says they
-- streamed all six -- "not many times, but I did". A zero in that column has
-- three possible causes with three different fixes and they are not
-- distinguishable from the figure:
--
--   (a) the plays are on one of their OTHER TWO PROFILES. The Recap is computed
--       per app_user_id and they have three (be1c2f49, 82d5bc02, 65200784).
--       Then nothing is lost and the Recap is answering about one profile.
--   (b) the plays are in a RAW TABLE we own (extension_scrobbles,
--       chartsfy_scrobbles) and never reached the daily store. FOUR of the six
--       -- v12, cobra, cutuoff, sweat -- had no user_daily_counts column until
--       2026-12-29, so any play before then had nowhere to be written. The
--       raw-play backfill (2026_12_backfill_daily_from_raw.sql) should have
--       repaired that; whether it did is a fact about the data, not the code.
--   (c) the plays came through STATS.FM or LISTENBRAINZ, for which NO day-level
--       backfill exists (the open task). Then they are visible in
--       wrapped_scrobble_charts (captured per-track, per-source) and absent
--       from user_daily_counts, and that gap is real and unrepaired.
--
-- WHAT IS PRINTED. The six songs' figures for the three profiles the owner has
-- named themselves in conversation, plus board-wide aggregates. app_user_id is
-- masked to 8 characters. No handle but the ones they named, no other fan's
-- figures, no individual timestamps -- the Actions log is public.
--
-- NO TEMPORARY VIEW. `default_transaction_read_only = on` forbids CREATE
-- [TEMPORARY] VIEW -- a temp object is still a write -- and a CTE is scoped to
-- one statement, so the owner CTE is repeated in each section below. That is
-- deliberate duplication, not an oversight.
-- COLUMN TYPES DIFFER BETWEEN THE TABLES, and that is what the first run of
-- this probe died on (`operator does not exist: uuid = text`).
-- user_daily_counts.app_user_id is TEXT; linked_accounts, extension_scrobbles,
-- chartsfy_scrobbles and wrapped_scrobble_charts all hold it as UUID. So the
-- owner CTE emits text and EVERY join casts the table side to text -- one rule
-- in every section, rather than remembering which table is which.
set default_transaction_read_only = on;
set statement_timeout = '120s';

\echo
\echo '=== 0. the three profiles, resolved from the handles the owner named ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(o.app_user_id::text, 8) as profile,
       count(*)                     as linked_accounts,
       string_agg(distinct la.source, ', ' order by la.source) as sources
  from owner o
  join public.linked_accounts la on la.app_user_id::text = o.app_user_id
 group by 1
 order by 2 desc;

\echo
\echo '=== 1. user_daily_counts: the six songs, per owner profile, whole window ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(t.app_user_id::text, 8) as profile,
       sum(t.heaven)   as heaven,
       sum(t.sth)      as sth,
       sum(t.v12)      as v12,
       sum(t.cobra)    as cobra,
       sum(t.cutuoff)  as cutuoff,
       sum(t.sweat)    as sweat,
       sum(t.heaven + t.sth + t.v12 + t.cobra + t.cutuoff + t.sweat) as six_total
  from public.user_daily_counts t
  join owner o on o.app_user_id = t.app_user_id::text
 where t.day_key >= '2026-06-30'
 group by 1
 order by 8 desc;

\echo
\echo '=== 2. user_daily_counts: the six songs BOARD-WIDE, and when each column first carried a play ==='
select 'heaven'  as song, sum(heaven)  as plays, count(*) filter (where heaven  > 0) as rows_nonzero, min(day_key) filter (where heaven  > 0) as first_day from public.user_daily_counts where day_key >= '2026-06-30'
union all select 'sth',     sum(sth),     count(*) filter (where sth     > 0), min(day_key) filter (where sth     > 0) from public.user_daily_counts where day_key >= '2026-06-30'
union all select 'v12',     sum(v12),     count(*) filter (where v12     > 0), min(day_key) filter (where v12     > 0) from public.user_daily_counts where day_key >= '2026-06-30'
union all select 'cobra',   sum(cobra),   count(*) filter (where cobra   > 0), min(day_key) filter (where cobra   > 0) from public.user_daily_counts where day_key >= '2026-06-30'
union all select 'cutuoff', sum(cutuoff), count(*) filter (where cutuoff > 0), min(day_key) filter (where cutuoff > 0) from public.user_daily_counts where day_key >= '2026-06-30'
union all select 'sweat',   sum(sweat),   count(*) filter (where sweat   > 0), min(day_key) filter (where sweat   > 0) from public.user_daily_counts where day_key >= '2026-06-30'
 order by 2 desc;

\echo
\echo '=== 3. extension_scrobbles (raw, ours): the six track_ids, per owner profile ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(e.app_user_id::text, 8) as profile,
       e.track_id,
       count(*)                     as plays,
       min(e.listened_at)::date     as first_play,
       max(e.listened_at)::date     as last_play
  from public.extension_scrobbles e
  join owner o on o.app_user_id = e.app_user_id::text
 where e.track_id in ('heaven','sth','v12','cobra','cutuoff','sweat')
   and e.listened_at >= timestamptz '2026-06-30 00:00:00+00'
 group by 1, 2
 order by 3 desc;

\echo
\echo '=== 4. chartsfy_scrobbles (raw, ours): the six track_ids, per owner profile ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(c.app_user_id::text, 8) as profile,
       coalesce(c.track_id, '(unresolved)') as track_id,
       count(*)                 as plays,
       min(c.played_at)::date   as first_play,
       max(c.played_at)::date   as last_play
  from public.chartsfy_scrobbles c
  join owner o on o.app_user_id = c.app_user_id::text
 where (c.track_id in ('heaven','sth','v12','cobra','cutuoff','sweat')
        or c.track =  'Heaven'
        or c.track ilike 'Someone to Hold%'
        or c.track ilike 'V12%' or c.track ilike 'Cobra%'
        or c.track ilike 'Cut U Off%' or c.track ilike 'Sweat%')
   and c.played_at >= timestamptz '2026-06-30 00:00:00+00'
 group by 1, 2
 order by 3 desc;

\echo
\echo '=== 5. wrapped_scrobble_charts (captured per-track, per-source): the six titles ==='
\echo '    THIS is where a Stats.fm / ListenBrainz play shows up with no daily row behind it.'
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(w.app_user_id::text, 8) as profile,
       w.source,
       w.track,
       sum(w.plays) as plays
  from public.wrapped_scrobble_charts w
  join owner o on o.app_user_id = w.app_user_id::text
 where w.kind = 'track'
   and (   w.track ilike 'heaven'
        or w.track ilike 'someone to hold%'
        or w.track ilike 'v12%'
        or w.track ilike 'cobra%'
        or w.track ilike 'cut u off%'
        or w.track ilike 'sweat%')
 group by 1, 2, 3
 order by 4 desc
 limit 60;

\echo
\echo '=== 6. same, BOARD-WIDE by source: how much of these six is captured but never counted ==='
select w.source,
       lower(w.track) as track,
       count(distinct w.app_user_id) as fans,
       sum(w.plays)                  as plays
  from public.wrapped_scrobble_charts w
 where w.kind = 'track'
   and (   w.track ilike 'heaven'
        or w.track ilike 'someone to hold%'
        or w.track ilike 'v12%'
        or w.track ilike 'cobra%'
        or w.track ilike 'cut u off%'
        or w.track ilike 'sweat%')
 group by 1, 2
 order by 4 desc
 limit 60;

\echo
\echo '=== 7. for scale: the SAME profiles on two songs that DO report, as a control ==='
with owner as (
  select distinct app_user_id::text as app_user_id
    from public.linked_accounts
   where lower(source_username) in ('blinksunited','blackpinkshazam','alice9629',
         'demibandwout','alice2996','lovesickblink16','snetilw','prettysavageice')
)
select left(t.app_user_id::text, 8) as profile,
       sum(t.tarantino) as tarantino,
       sum(t.sawadika)  as sawadika,
       sum(t.rockstar)  as rockstar
  from public.user_daily_counts t
  join owner o on o.app_user_id = t.app_user_id::text
 where t.day_key >= '2026-06-30'
 group by 1
 order by 2 desc;

\echo
\echo 'done.'
rollback;
