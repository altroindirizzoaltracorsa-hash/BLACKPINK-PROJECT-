-- Chartsfy OAuth tokens — ONE ROW PER FAN PER CHARTSFY ACCOUNT.
--
-- The first version keyed on app_user_id alone, i.e. one Chartsfy account per
-- fan. That is wrong: a Chartsfy account carries exactly one Last.fm (or
-- Apple) account, so a fan with two Last.fm handles needs two Chartsfy links,
-- and under the old key the second silently overwrote the first.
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

-- THE DROP IS GUARDED. This file is re-appliable and the rekey needs the old
-- table gone, but a drop that runs against rows nobody checked for is how a
-- migration eats a fan's link. The table measured empty on 2026-12-11; this
-- refuses rather than trusting that measurement to still hold.
do $$
declare n bigint;
begin
  if to_regclass('public.chartsfy_tokens') is not null then
    execute 'select count(*) from chartsfy_tokens' into n;
    if n > 0 then
      raise exception
        'chartsfy_tokens holds % row(s) — refusing to drop. Re-key it by hand (add chartsfy_username to the primary key) rather than losing links.', n;
    end if;
    execute 'drop table chartsfy_tokens';
  end if;
end $$;

create table chartsfy_tokens (
  app_user_id        uuid not null references auth.users(id) on delete cascade,

  -- PART OF THE KEY, so it cannot be null. The first version let a link be
  -- stored without it, reasoning that a display name is cosmetic and losing a
  -- working authorization over one would be wasteful. That stopped being true
  -- the moment a fan could hold two: the username is now the only thing that
  -- tells one of their links from the other, so a row without it is a row we
  -- cannot attribute. A failed profile lookup now fails the link instead.
  chartsfy_username  text not null,

  access_token       text not null,
  access_expires_at  timestamptz not null,

  -- THEIR REFRESH TOKENS ROTATE: each refresh invalidates the one just sent
  -- and returns a new pair. So this column is the fan's only way back in, and
  -- two concurrent refreshes for the same ACCOUNT destroy each other's token
  -- and drop it off the board until they re-authorize by hand. The cron is the
  -- only thing that refreshes, under a lock keyed on this pair — a per-fan
  -- lock would serialise a fan's two accounts against each other for no
  -- reason, and worse, would not protect a fan whose two accounts refresh in
  -- different runs.
  refresh_token      text,

  scope              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  primary key (app_user_id, chartsfy_username)
);

alter table chartsfy_tokens enable row level security;

-- Deliberately no policies: RLS on with none defined denies every anon/authed
-- request, which is the intent. The service key bypasses RLS.

-- AND THE GRANT IS SEPARATE FROM RLS, which the first version of this file got
-- wrong by omitting it: the service role bypasses row-level security but NOT
-- table grants, so without this the auth handler and the cron would both be
-- refused by Postgres on a table whose RLS was configured exactly as intended.
-- Supabase auto-grants Data API access to new public tables in some projects
-- and not others, so leaving it out means the read path works or does not
-- depending on the project -- which is the worst of the three outcomes.
-- `test_sql_grants.mjs` is what caught it; the same note is on linked_accounts.
--
-- NOTHING for `anon` or `authenticated`, deliberately. These are bearer tokens
-- for a third-party account: a grant that let a fan read their own row would
-- still put a live token where a compromised client could take it.
grant select, insert, update, delete on chartsfy_tokens to service_role;

comment on table chartsfy_tokens is
  'Chartsfy OAuth tokens, one row per fan per Chartsfy account (one Chartsfy account = one Last.fm or Apple account). Service key only.';
comment on column chartsfy_tokens.chartsfy_username is
  'Part of the primary key: with several accounts per fan this is the only thing that tells them apart.';
comment on column chartsfy_tokens.refresh_token is
  'Rotating: invalidated by each refresh. Concurrent refreshes for one account break that link.';
