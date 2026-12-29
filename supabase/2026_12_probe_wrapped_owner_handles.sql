-- The owner reports every scrobbler linked on their profile and an empty
-- personal panel. My last answer GUESSED they were one of the 36 fans with no
-- Last.fm linked. That was an inference, not a measurement, and they say it is
-- wrong -- so this asks instead of reasoning.
--
-- The handles below are ALREADY in CLAUDE.md, which is public, so naming them
-- here discloses nothing new. No id, email or username is printed: every
-- result is a count.
--
-- Four things can produce an empty panel and they need different fixes:
--   a) the handle is linked but the capture never wrote rows for it
--   b) rows exist under a DIFFERENT fan than the one signing in
--   c) the handle is not linked as source='lastfm' at all
--   d) the handle is linked to no board row
-- A single "no rows" cannot tell these apart, which is why each is asked for
-- separately.
set local default_transaction_read_only = on;

-- 1. Is the handle linked, and as what source? Counting rows, never printing
--    the fan. `sources` says whether it is on the board under some OTHER
--    source name, which would put it outside the capture's reach entirely.
select h.handle,
       (select count(*) from linked_accounts l
         where lower(l.source_username) = lower(h.handle)) as linked_rows,
       (select count(*) from linked_accounts l
         where lower(l.source_username) = lower(h.handle)
           and l.source = 'lastfm')                        as as_lastfm,
       coalesce((select string_agg(distinct l.source, ',' order by l.source)
                   from linked_accounts l
                  where lower(l.source_username) = lower(h.handle)), '-') as sources
  from (values ('Alice9629'), ('Alice2996'), ('Lovesickblink16'),
               ('demibandwout'), ('Snetilw')) as h(handle);

-- 2. Did the capture write anything under that handle?
select h.handle,
       (select count(*) from wrapped_scrobble_charts w
         where lower(w.handle) = lower(h.handle))                    as captured_rows,
       (select count(distinct w.app_user_id) from wrapped_scrobble_charts w
         where lower(w.handle) = lower(h.handle))                    as fans
  from (values ('Alice9629'), ('Alice2996'), ('Lovesickblink16'),
               ('demibandwout'), ('Snetilw')) as h(handle);

-- 3. THE (b) CASE, which a per-handle count cannot see: does the FAN who owns
--    that handle have rows from any of their handles? A fan whose Last.fm is
--    dead but who also carries a live handle should still have a full panel,
--    and if they do not, the fault is in the read rather than the capture.
select h.handle,
       (select count(*) from wrapped_scrobble_charts w
         where w.app_user_id in (select l.app_user_id from linked_accounts l
                                  where lower(l.source_username) = lower(h.handle)))
         as rows_for_that_fan_from_any_handle,
       (select count(*) from linked_accounts l2
         where l2.app_user_id in (select l.app_user_id from linked_accounts l
                                   where lower(l.source_username) = lower(h.handle)))
         as total_accounts_on_that_fan
  from (values ('Alice9629'), ('Alice2996'), ('Lovesickblink16'),
               ('demibandwout'), ('Snetilw')) as h(handle);

-- 4. BOARD-WIDE, and the question my guess should have started from: of the
--    fans with NO captured rows, what sources do they actually carry? If the
--    answer is dominated by fans who DO have lastfm, the gap is a failed read
--    and not a missing source, and my last summary had the cause backwards.
select l.source,
       count(distinct l.app_user_id) as fans_with_no_captured_rows
  from linked_accounts l
 where not exists (select 1 from wrapped_scrobble_charts w
                    where w.app_user_id = l.app_user_id)
 group by l.source
 order by 2 desc;
