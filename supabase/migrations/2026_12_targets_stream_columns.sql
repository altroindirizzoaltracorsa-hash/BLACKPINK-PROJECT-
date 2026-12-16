-- 2026-12-16 — make the four 1 Billion Project targets count per-user, like
-- every other tracked single.
--
-- Adds `flower`, `solo`, `ttte` and `rockstar` to user_daily_counts.
--
-- WHY FOUR AT ONCE, which no previous migration here did. These are not new
-- releases. They shipped on 2026-12-15 as /streams TARGETS ONLY: their Spotify
-- totals appeared on the page and their share cards drew, but a fan scrobbling
-- one earned no badge and moved no goal, because no list in
-- api/cron-scrobbles.js, api/ingest-scrobble.js, api/statsfm.js,
-- api/leaderboard.js or index.html named them. The owner asked on 2026-12-16
-- for them to count, so all five lists carry them now and this column is the
-- only part that needs a human to apply it — the same shape as the `newtrick`,
-- `addicted`, `sth`, `lwm`, `powertrip`, `sunshowers` and `ccety` migrations.
--
--   flower   — JISOO,  "FLOWER"              (2023, ME)
--   solo     — JENNIE, "SOLO"                (2018, SOLO)
--   ttte     — ROSÉ,   "toxic till the end"  (2024, rosie)
--   rockstar — LISA,   "Rockstar"            (2024, Alter Ego)
--
-- Until this runs, the cron and the live submit both no-op on these four
-- through their own isolated guarded upserts — each track gets its OWN
-- try/catch, so one unmigrated column cannot discard another track's counts.
-- Nothing breaks before it is applied; the badges "Today's Challenge" grid
-- simply has no row for them and the per-day history has nowhere to put a
-- count.
--
-- THE TITLES ARE SPOTIFY'S, lowercase included. "toxic till the end" is
-- genuinely lowercase on the release and is stored that way; the matchers
-- lowercase both sides, so the case here is documentation rather than
-- behaviour. `ROSÉ` is NFC (one U+00C9) everywhere, per CLAUDE.md.
--
-- NO `also:` SPELLING LIST EXISTS FOR THESE YET, and that is a known gap
-- rather than an oversight. audit-track-spellings.yml is what finds a song's
-- other Last.fm spellings and it needs the API key, which is Pro-gated
-- (error 33) as of 2026-12-01. These are catalogue singles with years of
-- scrobbles behind them, so splits are likely — Power Trip was 46% short from
-- exactly this. Run the audit for all four the day the key works. The
-- fingerprint meanwhile is all-time low while daily looks right.
--
-- THE SECOND HALF OF THIS FILE IS THE PART THAT SILENTLY DOES NOTHING IF
-- FORGOTTEN. The `\ir` below re-applies the voting board's definitions so a
-- new track joins its streamed-ever eligibility gate — but that gate's two
-- sums LIST EVERY COLUMN BY HAND. On ccety the re-apply ran green (ALTER
-- TABLE, CREATE FUNCTION, done., under ON_ERROR_STOP=1) while the new single
-- counted zero toward eligibility, because nobody had added it to the sums.
-- Nothing logs that. Both sums in supabase/vma_user_votes.sql now carry all
-- four, and that file says so at the sums.
--
-- Idempotent; safe to re-run. Apply via the "Apply SQL" workflow with
--   file: supabase/migrations/2026_12_targets_stream_columns.sql
-- or paste into the Supabase SQL editor.

alter table public.user_daily_counts add column if not exists flower   integer not null default 0;
alter table public.user_daily_counts add column if not exists solo     integer not null default 0;
alter table public.user_daily_counts add column if not exists ttte     integer not null default 0;
alter table public.user_daily_counts add column if not exists rockstar integer not null default 0;

-- Re-apply the function definitions now that the columns exist. Relative to
-- this file's directory (supabase/migrations/), so ../ points at supabase/.
\ir ../vma_user_votes.sql
