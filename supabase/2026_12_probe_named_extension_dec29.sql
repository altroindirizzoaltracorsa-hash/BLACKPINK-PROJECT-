-- Did the EXTENSION deliver the 29 December plays for the three named accounts?
--
-- READ-ONLY. The owner's correction, 2026-12-30: *"On all 3 accounts I streamed
-- with the extension + statsfm (this one only on my account)"*. So for
-- `blinksunited` and `blackpinkshazam` the extension is the ONLY source that
-- should carry the 29th, and the Last.fm figure this file recorded for them
-- (240 plays) says nothing about whether they streamed -- it says what Last.fm
-- happened to hold.
--
-- THREE THINGS IT SEPARATES, because a single count cannot tell them apart:
--
--   1. plays that reached extension_scrobbles at all (the fan's client worked);
--   2. of those, plays that resolved to a TRACKED song at ingest (track_id is
--      one of the campaign columns) -- a play filed under `solo_<member>` is a
--      real play of a real song that counts toward no campaign track;
--   3. what user_daily_counts ended up holding for that day.
--
-- (1) >> (3) means the plays arrived and the daily store lost them. (1) ~ 0
-- means the client sent nothing, which is a different problem in a different
-- place. (2) << (1) means the matcher refused them, which is a third.
--
-- NAMING THESE HANDLES IS THE EXCEPTION the sibling probe already states: these
-- are the accounts the OWNER named in their own report, and it prints day
-- totals only -- no per-song breakdown and no other fan.
--
-- ::text ON THE JOIN. linked_accounts.app_user_id is uuid and
-- user_daily_counts.app_user_id is text; extension_scrobbles.app_user_id is
-- uuid. Four probes in this repo have now tripped over that.
set statement_timeout = '180s';
set default_transaction_read_only = on;

do $$
declare
  sum_expr text;
  track_cols text;
  r record;
begin
  -- The campaign columns, read from the table rather than hand-listed, so a song
  -- added later is covered with nothing to edit here.
  select string_agg(format('coalesce(%I,0)', column_name), ' + ' order by column_name),
         string_agg(quote_literal(column_name), ',' order by column_name)
    into sum_expr, track_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer', 'bigint', 'smallint')
     and column_name <> 'id';

  raise notice '=== 26-30 Dec: extension rows vs what the daily store holds ===';
  raise notice 'handle | day | ext rows | of them tracked | daily store';

  for r in execute format($q$
    with fans as (
      select distinct la.app_user_id,
             lower(regexp_replace(la.source_username, '^@', '')) as handle
        from linked_accounts la
        join (values ('blinksunited'),('blackpinkshazam'),('alice9629')) v(h)
          on lower(regexp_replace(la.source_username, '^@', '')) = v.h
    ),
    days as (
      select d::date as day from generate_series('2026-12-26'::date, '2026-12-30'::date, '1 day') d
    ),
    ext as (
      select f.handle, (e.listened_at at time zone 'UTC')::date as day,
             count(*) as rows_all,
             count(*) filter (where e.track_id in (%2$s)) as rows_tracked
        from public.extension_scrobbles e
        join fans f on f.app_user_id = e.app_user_id
       where e.listened_at >= timestamptz '2026-12-26 00:00:00+00'
         and e.listened_at <  timestamptz '2026-12-31 00:00:00+00'
       group by 1, 2
    ),
    store as (
      select f.handle, d.day_key::date as day, (%1$s) as plays
        from fans f
        join public.user_daily_counts d on d.app_user_id = f.app_user_id::text
       where d.day_key between '2026-12-26' and '2026-12-30'
    )
    select f.handle, dd.day,
           coalesce(x.rows_all, 0) as rows_all,
           coalesce(x.rows_tracked, 0) as rows_tracked,
           coalesce(s.plays, -1) as plays
      from (select distinct handle from fans) f
      cross join days dd
      left join ext   x on x.handle = f.handle and x.day = dd.day
      left join store s on s.handle = f.handle and s.day = dd.day
     order by f.handle, dd.day
  $q$, sum_expr, track_cols)
  loop
    raise notice '% | % | % | % | %', r.handle, r.day, r.rows_all, r.rows_tracked,
      case when r.plays < 0 then 'NO ROW' else r.plays::text end;
  end loop;

  -- A fan can run several Spotify accounts through the extension, so a count
  -- that pools them hides "one of my four stopped sending". Counted, never named
  -- -- the account strings are the fan's own and the Actions log is public.
  raise notice '=== how many Spotify accounts each sent from, 26-30 Dec ===';
  for r in execute $q$
    with fans as (
      select distinct la.app_user_id,
             lower(regexp_replace(la.source_username, '^@', '')) as handle
        from linked_accounts la
        join (values ('blinksunited'),('blackpinkshazam'),('alice9629')) v(h)
          on lower(regexp_replace(la.source_username, '^@', '')) = v.h
    )
    select f.handle, (e.listened_at at time zone 'UTC')::date as day,
           count(distinct e.spotify_account) as accounts
      from public.extension_scrobbles e
      join fans f on f.app_user_id = e.app_user_id
     where e.listened_at >= timestamptz '2026-12-26 00:00:00+00'
       and e.listened_at <  timestamptz '2026-12-31 00:00:00+00'
     group by 1, 2
     order by 1, 2
  $q$
  loop
    raise notice '% | % | % account(s)', r.handle, r.day, r.accounts;
  end loop;
end $$;

rollback;
