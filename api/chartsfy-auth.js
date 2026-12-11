// Chartsfy OAuth — per-fan authorization.
//
//   POST /api/chartsfy-auth        Authorization: Bearer <supabase access token>
//        -> { ok: true, url }      the authorize URL to send the browser to
//   GET  /api/chartsfy-auth?code=&state=
//        -> exchanges the code, stores the tokens, redirects to /account
//
// Env: CHARTSFY_CLIENT_ID, CHARTSFY_CLIENT_SECRET, SUPABASE_URL,
//      SUPABASE_SERVICE_KEY, and Upstash via Redis.fromEnv().
// Schema: supabase/chartsfy_tokens.sql
//
// WHY THE START IS A POST AND NOT A LINK. A browser navigation cannot carry an
// Authorization header, so a plain <a href> to this endpoint arrives with no
// way to tell which fan it is. The page POSTs with its Supabase session, gets a
// URL back and navigates to it; the fan's identity is bound to the `state` on
// the server side, where the browser cannot edit it. Putting an app_user_id in
// the query string instead would let anyone link a Chartsfy account onto
// somebody else's profile by editing the URL.
//
// THE AUTHORIZE HOST IS NOT THE API HOST, AND IT MOVED ON 2026-12-10. It was
// developers.chartsfy.com.br/oauth/authorize when their docs first shipped and
// is chartsfy.com.br/oauth/authorize now, announced in no changelog. The old
// route STILL SERVES A CONSENT SCREEN, so a stale constant does not fail — it
// works, against an endpoint the docs no longer describe, until the day it is
// switched off. Three hosts are in play and they are easy to confuse:
//   chartsfy.com.br              authorize (the fan's browser goes here)
//   developers-api.chartsfy.com.br  token exchange + every /v1 call (we go here)
//   developers.chartsfy.com.br   docs and the app dashboard (neither of us)

import { Redis } from '@upstash/redis';
import { createClient } from '@supabase/supabase-js';
import { randomBytes, createHash } from 'crypto';

const AUTHORIZE_URL = 'https://chartsfy.com.br/oauth/authorize';
const TOKEN_URL     = 'https://developers-api.chartsfy.com.br/oauth/token';
const API_BASE      = 'https://developers-api.chartsfy.com.br';

// Must match a registered return URL "character for character" (their words),
// so this is a constant rather than anything derived from the request. Building
// it from req.headers.host would silently produce the preview deployment's
// hostname on every preview and fail only there.
const REDIRECT_URI = 'https://blinksunited.com/api/chartsfy-auth';

// plays.read is the one that matters: the dated per-play feed we count from.
// profile.read only names the account in the UI.
//
// NOT library.read: the 2026-12-03 rule is that a newly linked source counts
// only from the moment it is linked, so a fan's all-time Chartsfy library would
// double count against Last.fm's frozen totals. We never want those numbers.
//
// NOT tracks.read: it is documented as a scope and appears in Chartsfy's own
// example scope string, but no documented endpoint consumes it. Asking a fan to
// grant a permission we cannot spend is a worse look than a short consent list.
const SCOPES = 'plays.read profile.read';

// Their authorization code "expires after 10 minutes and works only once", so
// the pending record has no reason to outlive it.
const PENDING_TTL_S = 600;
const pendingKey = (state) => `bu_cfy_pkce:${state}`;

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// S256 only. Their docs never state a code_challenge_method, and as of
// 2026-12-10 their consent screen no longer reads the parameter at all — it
// previously read it with an S256 default. So the method is S256 by
// construction and there is nothing to negotiate; we send the parameter anyway
// because it is free and correct, and omitting it would leave us relying on a
// default they have stopped writing down.
export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthorizeUrl({ clientId, state, challenge }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${AUTHORIZE_URL}?${q}`;
}

// Parameters go in the BODY, form-encoded, with the Content-Type set. Their
// docs call this out explicitly, and their earlier curl samples sent no
// Content-Type at all — so "it worked when I copied the docs" is not evidence
// that a request is well formed here.
async function postForm(url, params, fetchImpl) {
  const r = await (fetchImpl || fetch)(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString(),
  });
  let body = null;
  try { body = await r.json(); } catch { /* a non-JSON error page is not a token */ }
  return { ok: r.ok, status: r.status, body };
}

export default async function handler(req, res) {
  const clientId = process.env.CHARTSFY_CLIENT_ID;
  const secret   = process.env.CHARTSFY_CLIENT_SECRET;

  // ── START ────────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (!clientId) return res.status(500).json({ ok: false, error: 'chartsfy not configured' });

    const sb = supabase();
    if (!sb) return res.status(500).json({ ok: false, error: 'server not configured' });

    const accessToken = (req.body && req.body.accessToken)
      || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!accessToken) return res.status(401).json({ ok: false, error: 'not signed in' });

    const { data: { user } = {}, error: authErr } = await sb.auth.getUser(accessToken);
    if (authErr || !user) return res.status(401).json({ ok: false, error: 'session expired — sign in again' });

    const { verifier, challenge } = pkcePair();
    const state = randomBytes(16).toString('base64url');

    // The verifier NEVER leaves the server, which is the whole point of PKCE:
    // only the SHA-256 of it goes out in the redirect, and the verifier itself
    // is produced again at exchange time to prove we started this flow.
    await Redis.fromEnv().set(
      pendingKey(state),
      JSON.stringify({ uid: user.id, verifier }),
      { ex: PENDING_TTL_S },
    );

    return res.status(200).json({ ok: true, url: buildAuthorizeUrl({ clientId, state, challenge }) });
  }

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'POST or GET' });

  // ── CALLBACK ─────────────────────────────────────────────────────────────
  const url   = new URL(req.url, 'https://blinksunited.com');
  const code  = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const oauthError = url.searchParams.get('error');

  if (oauthError) return bounce(res, `chartsfy_${oauthError}`);
  if (!code || !state) return bounce(res, 'chartsfy_bad_callback');
  if (!clientId || !secret) return bounce(res, 'chartsfy_not_configured');

  const redis = Redis.fromEnv();

  // GETDEL, so a `state` is spendable exactly once. A callback URL sits in the
  // fan's history and in any referrer log; replaying it must not start a second
  // exchange. It also IS the state check their docs now mandate -- a state we
  // did not issue, or have already spent, finds nothing here and stops.
  let pending = null;
  try {
    const raw = await redis.getdel(pendingKey(state));
    pending = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch { /* fall through to the null check */ }
  if (!pending || !pending.uid || !pending.verifier) return bounce(res, 'chartsfy_expired');

  const tok = await postForm(TOKEN_URL, {
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: secret,
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: pending.verifier,
  });

  // NO RETRY, EVER, ON A FAILED EXCHANGE. Their docs: "If the redirect_uri or
  // code_verifier is wrong, the code is used up too, so start the authorization
  // again." A retry cannot succeed and the second failure would describe a
  // spent code rather than the real fault, which is how a redirect_uri typo
  // gets diagnosed as an expired code.
  if (!tok.ok || !tok.body?.access_token) {
    return bounce(res, `chartsfy_token_${tok.body?.error || tok.status}`);
  }

  // profile.read is granted, so name the account the fan just linked. A failure
  // here must not lose the tokens we have already been given: the link is
  // usable without a display name, and sending them back to start again would
  // burn a working authorization over a cosmetic field.
  let username = null;
  try {
    const p = await fetch(`${API_BASE}/v1/me/profile`, {
      headers: { Authorization: `Bearer ${tok.body.access_token}`, Accept: 'application/json' },
    });
    if (p.ok) username = (await p.json())?.username || null;
  } catch { /* keep the tokens */ }

  const sb = supabase();
  if (!sb) return bounce(res, 'chartsfy_not_configured');

  const expiresAt = new Date(Date.now() + ((tok.body.expires_in || 3600) * 1000)).toISOString();
  const { error: upErr } = await sb.from('chartsfy_tokens').upsert({
    app_user_id: pending.uid,
    chartsfy_username: username,
    access_token: tok.body.access_token,
    access_expires_at: expiresAt,
    refresh_token: tok.body.refresh_token || null,
    scope: tok.body.scope || SCOPES,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'app_user_id' });
  if (upErr) return bounce(res, 'chartsfy_store_failed');

  // The linked_accounts row is what the rest of the site and the cron see, and
  // its created_at is the `since` anchor: a source counts only from the moment
  // it was linked. ignoreDuplicates, so re-authorizing an existing link does
  // NOT move that date forward — re-linking would otherwise silently discard
  // every play counted since the first link.
  if (username) {
    await sb.from('linked_accounts').upsert(
      { app_user_id: pending.uid, source: 'chartsfy', source_username: username },
      { onConflict: 'app_user_id,source,source_username', ignoreDuplicates: true },
    );
  }

  res.writeHead(302, { Location: '/account?linked=chartsfy' });
  return res.end();
}

// Always back to the page the fan started from, with the reason in the query.
// A bare error page at an /api/ URL is a dead end on a phone: there is no back
// button out of a redirect chain that ends in plain text.
function bounce(res, reason) {
  res.writeHead(302, { Location: `/account?error=${encodeURIComponent(reason)}` });
  return res.end();
}
