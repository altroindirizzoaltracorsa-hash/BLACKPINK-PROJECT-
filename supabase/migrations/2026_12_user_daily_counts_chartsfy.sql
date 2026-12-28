-- Chartsfy's own contribution to a day, stored BESIDE that day's totals.
--
-- WHY A COLUMN AND NOT A REDIS KEY (which is what shipped first):
--
-- Chartsfy delivers a play up to ~2h late, so the end of a UTC day arrives
-- after that day's row has been written and closed. Repairing it means working
-- out how much of the stored total was Chartsfy's, re-reading Chartsfy's figure
-- for that day now that it has caught up, and adding only the difference.
--
-- That needs the Chartsfy share remembered. The first version kept it in Redis,
-- which put the total and the share in TWO STORES WITH NO TRANSACTION BETWEEN
-- THEM: whichever was written first, a failure of the other either lost the
-- correction or re-applied it next run, and a missing key meant skipping the
-- fan entirely. The owner's framing removed the problem rather than managing
-- it -- keep Chartsfy's own day figure, take the larger of successive readings,
-- and leave every other scrobbler's finished contribution alone:
--
--     others   = stored_total - chartsfy_counts      (derived, never stored)
--     repaired = others + max(chartsfy_counts, now)
--
-- With the share in THIS row, the repair is one atomic write and re-running it
-- is identical by construction. `others` is whatever is left after subtracting
-- Chartsfy's part, so anything that legitimately raised the day in between --
-- a client submit, a later extension read -- is carried along untouched.
--
-- NULL means "we never recorded Chartsfy's share for this day", which is NOT
-- the same as zero and must never be read as it: zero would make the whole of
-- a fan's Chartsfy day look new and add it on top of a row that already holds
-- it. The repair skips a null rather than guessing.
alter table user_daily_counts
  add column if not exists chartsfy_counts jsonb;

comment on column user_daily_counts.chartsfy_counts is
  'Chartsfy''s per-track share of this day, as of the last run that counted it. '
  'NULL = never recorded (skip the repair), not zero. See '
  'supabase/migrations/2026_12_user_daily_counts_chartsfy.sql.';
