-- Migration: add 'chartsfy' to the linked_accounts source CHECK constraint.
--
-- WITHOUT THIS, EVERY CHARTSFY LINK STORED ITS TOKENS AND NO linked_accounts
-- ROW. Measured 2026-12-16: 1 row in chartsfy_tokens with both tokens, 0 rows
-- in linked_accounts with source='chartsfy'. The fan was redirected to
-- "connected" regardless, because the insert's error was never read.
--
-- The constraint had already been widened once (add_statsfm_source.sql, for
-- librefm/musicat/statsfm) and nobody widened it for chartsfy. A source string
-- in the server code that the database refuses is invisible at every level
-- above Postgres, which is why test_linked_account_sources.mjs now compares the
-- two lists rather than trusting either.
--
-- Idempotent: drops the constraint if present and re-adds the full list.

alter table linked_accounts drop constraint if exists linked_accounts_source_check;

alter table linked_accounts
  add constraint linked_accounts_source_check
  check (source in ('lastfm', 'listenbrainz', 'librefm', 'musicat', 'statsfm', 'chartsfy'));
