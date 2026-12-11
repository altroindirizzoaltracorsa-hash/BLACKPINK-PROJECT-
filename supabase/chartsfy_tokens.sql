-- Chartsfy OAuth tokens, one row per linked fan.
--
-- NOT columns on linked_accounts. That table is selected by /api/leaderboard,
-- /api/collabs, /api/cron-scrobbles and the admin paths, usually as
-- `select source, source_username, app_user_id` over every row; hanging OAuth
-- refresh tokens off it would carry fan credentials through queries that have
-- no business reading them, and widen the blast radius of any `select *`.
--
-- Service key only. There is no RLS policy here on purpose: nothing with an
-- anon key should ever read this table, and a policy that let a fan read their
-- own row would still put a bearer token where a compromised client could take
-- it. Every reader (the auth handler and the cron) runs server-side with
-- SUPABASE_SERVICE_KEY.

create table if not exists chartsfy_tokens (
  app_user_id        uuid primary key references auth.users(id) on delete cascade,
  chartsfy_username  text,
  access_token       text not null,
  access_expires_at  timestamptz not null,

  -- THEIR REFRESH TOKENS ROTATE: each refresh invalidates the one just sent and
  -- returns a new pair. So this column is the fan's only way back in, and two
  -- concurrent refreshes for the same fan destroy each other's token and drop
  -- that fan off the board until they re-authorize by hand. The cron is the
  -- only thing that refreshes, under a per-fan lock; the auth handler never
  -- refreshes opportunistically.
  refresh_token      text,

  scope              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

alter table chartsfy_tokens enable row level security;

-- Deliberately no policies: RLS on with none defined denies every anon/authed
-- request, which is the intent. The service key bypasses RLS.

comment on table chartsfy_tokens is
  'Chartsfy OAuth tokens per fan. Service key only; refresh tokens rotate, so only the cron refreshes, under a lock.';
comment on column chartsfy_tokens.refresh_token is
  'Rotating: invalidated by each refresh. Concurrent refreshes for one fan break the link.';
