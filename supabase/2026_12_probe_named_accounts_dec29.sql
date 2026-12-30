-- Did the three accounts the owner named get their 29 December plays back?
--
-- READ-ONLY. Reported as: *"yesterday streams. Blinksunited misses entirely from
-- 29/12, blackpinkshazam has VERY LOW streams, and i think my account is under
-- counted as well."*
--
-- NAMING THESE HANDLES IS THE EXCEPTION, NOT THE RULE. The Actions log is
-- public and this file's standing rule is aggregates only -- but these are the
-- three accounts the OWNER named in their own report, and a probe that answered
-- about the board instead of about them would not answer the question asked.
-- It prints their day totals and nothing else: no per-song breakdown, no other
-- fan, and no handle the owner did not themselves put in writing.
--
-- A BOARD ROW KEY IS NOT A PROFILE USERNAME, which cost two empty probes
-- already: `blinksunited` and `blackpinkshazam` have no profiles.username row at
-- all and exist only as linked_accounts.source_username. So the join starts
-- there, matches case-insensitively (the stored spelling is `Blinksunited`), and
-- strips a leading @ the way normHandle does.
set statement_timeout = '120s';
set default_transaction_read_only = on;

with named(handle) as (
  values ('blinksunited'), ('blackpinkshazam'), ('alice9629'), ('demibandwout')
),
-- A handle can sit on several rows and a row can carry several handles, so this
-- resolves to DISTINCT fans rather than assuming one each.
fans as (
  select distinct la.app_user_id, lower(regexp_replace(la.source_username, '^@', '')) as handle,
         la.source
    from linked_accounts la
    join named n on lower(regexp_replace(la.source_username, '^@', '')) = n.handle
),
cols as (
  select string_agg(format('coalesce(%I,0)', column_name), ' + ' order by column_name) as sum_expr
    from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer', 'bigint', 'smallint')
     and column_name not in ('id')
)
select 'resolved handles' as section, handle, source, app_user_id::text as fan
  from fans
 order by handle, source;

-- The day totals, 26-30 December. Summed over every numeric column so a song
-- added later is included with nothing to edit here.
do $$
declare
  sum_expr text;
  r record;
begin
  select string_agg(format('coalesce(%I,0)', column_name), ' + ' order by column_name)
    into sum_expr
    from information_schema.columns
   where table_schema = 'public' and table_name = 'user_daily_counts'
     and data_type in ('integer', 'bigint', 'smallint')
     and column_name not in ('id');

  raise notice '--- day totals, 2026-12-26 .. 2026-12-30 (handle / day / plays) ---';
  for r in execute format($q$
    select f.handle, f.source, d.day_key, (%s) as plays, d.updated_at
      from linked_accounts la
      join (values ('blinksunited'),('blackpinkshazam'),('alice9629'),('demibandwout')) v(h)
        on lower(regexp_replace(la.source_username, '^@', '')) = v.h
      join lateral (select lower(regexp_replace(la.source_username,'^@','')) as handle,
                           la.source, la.app_user_id) f on true
      -- ::text ON BOTH SIDES. linked_accounts.app_user_id is uuid and
      -- user_daily_counts.app_user_id is text, so a bare join is
      -- `operator does not exist: text = uuid` -- which this repo has now
      -- hit three times on three different probes.
      join user_daily_counts d on d.app_user_id = f.app_user_id::text
     where d.day_key between '2026-12-26' and '2026-12-30'
     order by f.handle, f.source, d.day_key
  $q$, sum_expr)
  loop
    raise notice '% / % / % : % plays (written %)', r.handle, r.source, r.day_key, r.plays, r.updated_at;
  end loop;
end $$;

rollback;
