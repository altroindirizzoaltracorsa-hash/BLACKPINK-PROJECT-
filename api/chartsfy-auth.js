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

// THE COUNTING GATE. Linking is always allowed; CONTRIBUTING TO THE NUMBERS was
// not, until the measurement below was taken.
//
// WHY THE GATE EXISTED: Chartsfy carries a fan's Last.fm plays, and a fan's
// Spotify listening can reach Last.fm by routes we do not control (Spotify's
// own Last.fm connection, Pano, Web Scrobbler) while ALSO reaching us through
// the BU extension. Those would be the same plays arriving twice. So the link,
// the tokens and the read path shipped and the arithmetic stayed off until the
// overlap could be measured against `extension_scrobbles` -- the only way to
// size it, since both sides carry UTC timestamps.
//
// ON SINCE 2026-12-16, ON THE OWNER'S DECISION AND ON A MEASUREMENT.
// `?overlap=1` against the one linked account, over 72 hours: 32 Chartsfy
// plays, 5,768 extension plays, and **zero** of them the same play within ten
// minutes. At that density ten-minute windows cover most of the timeline, so a
// shared set of plays would have matched; it did not. One fan and one window
// does not settle the board, which is why the owner's call was to turn it on
// while the blast radius is a single row and re-measure as fans link.
//
// THE DEFAULT IS NOW ON, AND THE ALLOWLIST IS INVERTED RATHER THAN DROPPED.
// It used to read "anything unrecognised is OFF", so a typo in Vercel's free
// text box could only fail safe. Safe has changed direction: the decision is
// that Chartsfy counts, so the values that are recognised are the ones that
// turn it OFF, and a typo now fails to the decided state instead of silently
// reverting it. Unset means ON -- including on a preview and a fresh deploy,
// which is correct now and was not before.
//
// OFF AGAIN SINCE 2026-12-26, AND THE REASON IS THAT THE MEASUREMENT ABOVE
// COVERS ONE ACCOUNT OF EIGHT. The 2026-12-16 decision was explicitly "turn it
// on while the blast radius is a single row and re-measure as fans link". Fans
// linked. A refresh run on 2026-12-26 read EIGHT Chartsfy accounts across FIVE
// board rows -- `Almaxbnk` alone has three -- so six of them belong to four
// people whose setup nobody has measured, and the 2026-12-25 overlap work
// covered only `Alice9629`.
//
// That matters more now than it did a week ago, because until 2026-12-26 the
// 600-play page cap meant a heavy account read null and contributed NOTHING no
// matter what this gate said. The watermark fixed that. So the gate stopped
// being the thing holding the arithmetic back and became the only thing.
//
// The owner's instruction, in their words: "run it across the other four fans
// but don't make it live yet". This is the "not live yet".
//
// ON AGAIN SINCE 2026-12-27, AND THE CONDITION IT WAS WAITING ON NO LONGER
// DECIDES ANYTHING. "Run it across the other four fans" was never an interest
// in those four fans for their own sake -- it was the only way to find out
// whether any of them double counted. `dropExtensionTwins()` in
// `api/cron-scrobbles.js` now removes a Chartsfy play that the extension
// already carried, per fan, per run, so a fan whose Spotify feeds both routes
// is counted once whether or not anybody ever measured them. The measurement
// stopped being load-bearing, which is why the owner's answer was "if we can
// easily detect the duplicates, then yes push it live".
//
// DETECTION IS EASY ON THE DATA WE HAVE, measured rather than assumed. On the
// 2026-12-27 settled window (`&ending_hours_ago=2`, which is the reading that
// counts -- see the UNSETTLED verdict in the overlap probe) the two routes
// carried THE SAME PLAYS: 40 of 40 extension plays matched a Chartsfy play,
// median offset 1s and widest 6s, against a 15s tolerance. The unsettled
// window read 58% and that was the window, not the data -- demonstrated by
// running the lag zone as its own control.
//
// WHAT IS STILL UNMEASURED, so that nobody reads this as settled: the fan ran
// the extension with its skipper OFF for that window. With the skipper on, the
// extension applies a play-fraction threshold that Last.fm does not, so some
// extension plays are genuinely unique to it and the offsets may widen. That
// can only over-count (a twin we fail to recognise), never under-count, which
// is the recoverable direction -- see the note above `dropExtensionTwins`.
//
// THE ALLOWLIST IS INVERTED AGAIN, for the reason it has been inverted every
// time: the recognised values are the ones that match the DECIDED state, so a
// typo in Vercel's free-text box fails to the decision rather than silently
// reversing it. The decision today is that Chartsfy counts, so unset means ON
// -- previews and fresh deploys included.
//
// TO TURN IT OFF: flip this function's default back (one line, one commit).
// Setting `CHARTSFY_ENABLED=0` works too but is NOT faster -- a Vercel env var
// is read by a BUILD, the redeploy button reports its refusal as "Canceled",
// and that has cost two investigations already (see CLAUDE.md). Either way it
// takes a commit touching something outside `data/`, so take the one that
// records the decision where the next reader will find it.
export function chartsfyCountingEnabled(env = process.env) {
  const v = String(env.CHARTSFY_ENABLED ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(v);
}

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

// ── library.read, OPT-IN PER LINK, NOT A NEW DEFAULT ─────────────────────────
//
// WHAT IT BUYS, read off Chartsfy's own docs bundle rather than guessed (the
// docs site is a JS app, so this is in `/assets/index-*.js`, fetched from a
// GitHub runner because the session proxy refuses the host):
//
//   /v1/me/library/tracks   "Tracks in the user's library, ordered by play count."
//   /v1/me/library/artists  "Artists in the user's library, ordered by play count."
//   /v1/me/library/albums   "Albums in the user's library, ordered by play count."
//
// and the consent screen the fan reads: "See the library of tracks, albums,
// and artists". Those are play COUNTS, not a saved-items list -- which is the
// question `?endpoints=1` could not answer from a bodiless 403, and the thing
// that decides whether a fan's ALL TIME figure can keep moving after Last.fm
// is switched off on 2027-01-01.
//
// WHY IT IS NOT SIMPLY ADDED TO SCOPES. A scope in the constant above is asked
// of EVERY future link, and nothing reads these endpoints yet -- which is the
// exact objection the `tracks.read` note makes one line up. So it is opt-in:
// one deliberate re-authorization widens one account's grant, everybody else's
// consent screen is byte-identical, and the default needs no deploy to restore
// because it was never changed.
//
// SCOPE IS PER GRANT, which is what makes "one test account" real rather than a
// hope: a refresh token minted under the narrow scope stays narrow however
// often it is refreshed, so no existing link is affected and no fan is asked
// for anything new until this becomes the default on purpose.
const LIBRARY_SCOPES = `${SCOPES} library.read`;

// The one place that turns a request's opt-in into a scope string, so the POST
// and the preview cannot disagree about what a given flag produces -- a
// preview that reports a different scope from the one the link requests is the
// fault `?preview=1` was built to make impossible.
export function scopesFor(which) {
  return String(which || '').trim().toLowerCase() === 'library' ? LIBRARY_SCOPES : SCOPES;
}

// ONE MATCHER FOR "WHICH ACCOUNT DID THEY MEAN", shared by every admin probe.
// Exact first, then an UNAMBIGUOUS prefix and only unambiguous: a name read off
// a screenshot loses trailing characters (`Lovesickblink16` photographed as
// `LOVESICKBLINKS` cost two probe cycles), while a prefix matching two rows is
// refused rather than guessed. Case-insensitive because the unique index is on
// `lower(source_username)` and the page uppercases every name it draws, so the
// spelling a reader copies is never the stored one. Compared in JS rather than
// with `ilike` since `_` and `%` are LIKE wildcards and a username may hold one.
// Factored out when the second probe needed it: two copies of a matcher drift,
// and this file already records four title matchers that did.
export function matchChartsfyAccount(rows, wantLower) {
  const all = rows || [];
  const exact = all.find(r => String(r.chartsfy_username || '').toLowerCase() === wantLower);
  if (exact) return { row: exact };
  const pre = all.filter(r => String(r.chartsfy_username || '').toLowerCase().startsWith(wantLower));
  if (pre.length === 1) return { row: pre[0] };
  if (pre.length > 1) return { ambiguous: pre.length };
  return {};
}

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

export function buildAuthorizeUrl({ clientId, state, challenge, scopes = SCOPES }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  // %20, NOT +, for the space between scopes. URLSearchParams emits `+`,
  // which is correct for application/x-www-form-urlencoded and is what any
  // complete parser accepts -- but a server that runs a bare
  // decodeURIComponent over the value reads "plays.read+profile.read", which
  // matches no scope it knows. Their own documented example uses %20, so
  // this matches the one form they have certainly tested. Any literal + in a
  // value is already %2B by this point, so the replace cannot corrupt one.
  return `${AUTHORIZE_URL}?${q.toString().replace(/\+/g, '%20')}`;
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

    // Opt-in only, and the DEFAULT IS UNCHANGED for anything that does not ask:
    // an absent, empty or unrecognised value is the narrow scope, so a typo
    // here can only produce today's behaviour rather than silently widening
    // every fan's consent screen.
    const scopes = scopesFor(req.body && req.body.scopes);
    return res.status(200).json({
      ok: true,
      url: buildAuthorizeUrl({ clientId, state, challenge, scopes }),
      // Echoed so the browser can report what it is about to ask for. A fan
      // sent to a consent screen listing a permission the page never mentioned
      // is how a link gets abandoned halfway.
      scopes,
    });
  }

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'POST or GET' });

  const url   = new URL(req.url, 'https://blinksunited.com');

  // ── PREVIEW ──────────────────────────────────────────────────────────────
  // GET ?preview=1 returns the authorize URL this BUILD produces, with dummy
  // state and challenge. No auth, because there is nothing to protect: the
  // client_id is public by design (it travels in every redirect a fan makes)
  // and the secret is never in this URL.
  //
  // It exists because the start is a POST behind a Supabase session, so there
  // was no way to read what the deployed function actually builds — and on
  // 2026-12-11 that gap produced a wrong claim: a `+`/`%20` scope fix was
  // declared live on the evidence that its commit was an ancestor of main
  // with code commits after it, while the running build still emitted `+`.
  // Git says what was pushed; only the deployment says what is running. This
  // makes the difference observable with probe-page.yml instead of arguable.
  if (url.searchParams.get('preview')) {
    if (!clientId) return res.status(500).send('chartsfy not configured');
    // `&scopes=library` previews the opt-in link without starting one, so
    // "does the running build know about library.read" is readable rather than
    // inferred from a commit being an ancestor of main -- the same gap this
    // block exists for.
    const preview = buildAuthorizeUrl({
      clientId, state: 'PREVIEW_STATE', challenge: 'PREVIEW_CHALLENGE',
      scopes: scopesFor(url.searchParams.get('scopes')),
    });
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    // THE GATE'S STATE GOES HERE FOR THE SAME REASON THE URL DOES: it is an
    // env var, a new one needs a commit rather than a redeploy to take effect
    // (CLAUDE.md), and the only honest way to know which way the RUNNING build
    // reads it is to ask the running build. Inferring it from the Vercel
    // settings page is the same mistake as inferring a deploy from git log. It
    // is a boolean about our own configuration, not a secret.
    return res.status(200).send(
      `${preview}\ncounting=${chartsfyCountingEnabled() ? 'ON' : 'off'}`);
  }

  // ── REACHABILITY, FROM VERCEL ────────────────────────────────────────────
  // GET ?probe=1&key=ADMIN_SECRET
  //
  // WHY THIS IS NOT probe-chartsfy-token.yml. That workflow asks the same
  // question from a GITHUB runner, and on 2026-12-14 -- after Chartsfy said
  // they had added a Cloudflare rule to allow the API -- it still came back
  // `cf-mitigated: challenge` from a Pittsburgh edge. That answers whether
  // GITHUB can reach them, which nothing depends on. The exchange runs HERE,
  // from Vercel, and an allowlist written for one set of addresses says
  // nothing about another: reading the GitHub result as "still blocked for us"
  // would be the same error as every other label in this repo that asserted a
  // cause nobody checked.
  //
  // NO SECRET IS SENT and no token is minted: the code was never issued, so
  // the best possible outcome is their application answering `invalid_grant`.
  // That answer is the whole point -- an OAuth error in JSON means we are
  // through the edge and the integration can proceed; an HTML challenge page
  // means we are not, whatever anyone has been told.
  if (url.searchParams.get('probe')) {
    const secret = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || url.searchParams.get('key');
    if (!secret || given !== secret) return res.status(401).json({ ok: false, error: 'unauthorized' });
    const out = {};
    for (const [name, target, init] of [
      ['token', TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'THIS_CODE_WAS_NEVER_ISSUED',
          client_id: clientId || 'unset',
          redirect_uri: 'https://blinksunited.com/api/chartsfy-auth',
        }).toString(),
      }],
      ['apiRoot', API_BASE + '/', { method: 'GET' }],
    ]) {
      try {
        const r = await fetch(target, init);
        const body = (await r.text()).slice(0, 300);
        out[name] = {
          status: r.status,
          server: r.headers.get('server'),
          // THE HEADER THAT DECIDES IT. `cf-mitigated: challenge` is
          // Cloudflare's JS challenge, which a server-to-server client cannot
          // pass by construction -- it is not a credential problem and no
          // header we send changes it.
          cfMitigated: r.headers.get('cf-mitigated'),
          cfRay: r.headers.get('cf-ray'),
          contentType: r.headers.get('content-type'),
          looksLikeChallenge: /just a moment|cdn-cgi\/challenge/i.test(body),
          body,
        };
      } catch (e) {
        out[name] = { error: String(e && e.message || e) };
      }
    }
    const t = out.token || {};
    out.verdict = t.error ? 'unreachable: ' + t.error
      : (t.looksLikeChallenge || t.cfMitigated) ? 'EDGE STILL REFUSES US (Cloudflare challenge) — not a credential problem'
      : /json/i.test(t.contentType || '') ? 'THROUGH THE EDGE — their application answered; read the OAuth error'
      : 'reached something that is neither a challenge nor JSON — read the body';
    out.from = 'vercel';
    res.setHeader('cache-control', 'no-store');
    return res.status(200).json(out);
  }

  // ── THE DOUBLE-COUNT COMPARISON THE DEDUP IS BUILT ON ────────────────────
  // GET ?overlap=1&account=<chartsfy username>&hours=48&key=ADMIN_SECRET
  //
  // A fan whose Spotify scrobbles to BOTH the BU extension and Last.fm would
  // have the same play counted twice once Chartsfy (which reads Last.fm)
  // starts contributing. That was never a theory to settle by reasoning: both
  // sides carry UTC timestamps, so the same window from both tells you whether
  // the events coincide. This probe is what answered it on 2026-12-27 (same
  // plays, widest offset 6s), and `dropExtensionTwins()` in
  // `api/cron-scrobbles.js` is what acts on the answer.
  //
  // THE GATE IS NO LONGER WAITING ON THIS, and the probe is more useful for it.
  // `CHARTSFY_ENABLED` defaults ON since 2026-12-27 because the dedup makes an
  // unmeasured fan safe rather than because every fan was measured. So this is
  // now how you CHECK the dedup's tolerance against a fan's real offsets --
  // widest-offset creeping toward `CFY_DEDUP_TOL_S` is the thing to watch --
  // instead of a gate to unlock.
  //
  // READ-ONLY, ADMIN-GATED, AND AGGREGATES ONLY. It reads one fan's listening
  // history, so it prints counts, percentages and second-offsets and never a
  // track title, an artist or a timestamp of an individual play.
  //
  // IT REFUSES A VERDICT WHEN EITHER SIDE IS EMPTY, which is the trap this
  // probe would otherwise walk into: no extension rows in the window gives
  // `matched: 0`, which reads exactly like "the sources are disjoint, safe to
  // turn on" and means "there was nothing to compare".
  // ── DOES CHARTSFY EXPOSE ALL-TIME TOTALS? ────────────────────────────────
  //
  // THE QUESTION HAS A DEADLINE. From 2027-01-01 Last.fm is not read at all
  // (the owner: "if we keep getting data from lastfm, then we will have to
  // keep paying for it"), and Chartsfy feeds today and this week only -- so a
  // Chartsfy-only fan's ALL TIME figure, the first number on their own page,
  // stops moving. The fallback is a fan emailing a screenshot of their Last.fm
  // profile. The owner named the condition that would retire that: "This IF
  // chartsfy doesn't change things and allows us to see directly the all time
  // scrobbles."
  //
  // AND WE ALREADY DECIDED NOT TO ASK. `library.read` is a documented Chartsfy
  // scope that SCOPES deliberately omits, because on 2026-12-03 a fan's
  // all-time library would have double counted against Last.fm's live totals.
  // That reasoning was right and it expires on 1 January, when there are no
  // live Last.fm totals to double count against.
  //
  // A SCOPE EXISTING IS NOT AN ENDPOINT EXISTING, which this file already
  // records for `tracks.read` ("documented as a scope ... but no documented
  // endpoint consumes it"). So this asks the server rather than the docs, by
  // the method that settled libre.fm and the token block: ask for something
  // that cannot succeed and read WHICH LAYER answers.
  //
  //   404 on a path  -> no such endpoint; the screenshot route stands.
  //   403/401 naming a scope -> THE ENDPOINT EXISTS and only the grant is
  //                             missing, which is one re-authorization away.
  //
  // THE NEGATIVE CONTROL IS WHAT MAKES EITHER READING MEAN ANYTHING. A server
  // that answers 404 for everything and one that answers 403 for everything
  // produce identical-looking tables, so a path that CANNOT exist is asked
  // alongside the real ones, and the verdict is REFUSED when the control does
  // not come back distinguishable.
  //
  // KEY NAMES ONLY, NEVER VALUES -- the `?shape=1` rule. A 200 here would be a
  // fan's listening history, and this runs in a public Actions log.
  if (url.searchParams.get('endpoints')) {
    const admin = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || url.searchParams.get('key');
    if (!admin || given !== admin) return res.status(401).json({ ok: false, error: 'unauthorized' });

    const clientId = process.env.CHARTSFY_CLIENT_ID;
    const secret   = process.env.CHARTSFY_CLIENT_SECRET;
    if (!clientId || !secret) return res.status(500).json({ ok: false, error: 'chartsfy client not configured' });

    const account = url.searchParams.get('account') || '';
    if (!account) return res.status(400).json({ ok: false, error: 'account is required — a fan can hold several' });
    const sb = supabase();
    if (!sb) return res.status(500).json({ ok: false, error: 'supabase not configured' });

    const { data: rows } = await sb.from('chartsfy_tokens')
      .select('app_user_id, chartsfy_username, access_token, access_expires_at, refresh_token, scope').limit(500);
    const m = matchChartsfyAccount(rows, account.toLowerCase());
    if (m.ambiguous) return res.status(409).json({
      ok: false, error: `"${account}" is a prefix of ${m.ambiguous} accounts — give the full name`,
    });
    if (!m.row) return res.status(404).json({ ok: false, error: 'no chartsfy_tokens row for that account', rows: (rows || []).length });

    const redis = Redis.fromEnv();
    let access = m.row.access_token;
    if (!m.row.access_expires_at || new Date(m.row.access_expires_at).getTime() - 60_000 < Date.now()) {
      access = await refreshAccessToken(sb, redis, m.row, clientId, secret);
    }
    // UNREAD IS NOT ABSENT: without a token every path would answer 401 and the
    // table would read as "Chartsfy exposes nothing", which is the opposite of
    // what it would mean.
    if (!access) return res.status(502).json({ ok: false, error: 'could not obtain an access token — nothing below would be measurable' });

    // The two positive controls come first on purpose: if `profile` and `plays`
    // do not answer 200, the token is the problem and every row under them is
    // noise rather than evidence.
    const CANDIDATES = [
      ['profile (control: we HOLD this scope)', '/v1/me/profile'],
      ['plays (control: we HOLD this scope)',   '/v1/me/plays?limit=1'],
      ['library',                                '/v1/me/library'],
      // All three are DOCUMENTED, each "ordered by play count" in Chartsfy's
      // own words. `library/albums` was missing from the first version of this
      // list, which is why a guessed path list can never prove absence: it
      // answered 404 under the name `/v1/me/albums` and the real one was never
      // asked for.
      ['library/tracks',                         '/v1/me/library/tracks'],
      ['library/artists',                        '/v1/me/library/artists'],
      ['library/albums',                         '/v1/me/library/albums'],
      ['tracks',                                 '/v1/me/tracks'],
      ['artists',                                '/v1/me/artists'],
      ['albums',                                 '/v1/me/albums'],
      ['top/tracks',                             '/v1/me/top/tracks'],
      ['top/artists',                            '/v1/me/top/artists'],
      ['scrobbles',                              '/v1/me/scrobbles'],
      ['CONTROL: cannot exist',                  '/v1/me/bu-probe-no-such-endpoint'],
    ];

    const results = [];
    for (const [name, path] of CANDIDATES) {
      try {
        // SLOWER THAN THE CRON'S PACE on purpose. The first run answered 429 on
        // the `plays` positive control, and a rate-limited control is a control
        // that proves nothing -- twelve paths back to back is a burst the real
        // caller never makes. 12 x 1.6s is twenty seconds, which a probe can
        // afford and a refused control cannot.
        const r = await paced(() => fetch(API_BASE + path, {
          headers: { authorization: `Bearer ${access}`, accept: 'application/json' },
        }), 1600);
        const text = (await r.text()).slice(0, 600);
        let keys = null;
        try {
          const j = JSON.parse(text);
          if (Array.isArray(j)) keys = [`<array ${j.length}>`, ...(j[0] && typeof j[0] === 'object' ? Object.keys(j[0]).slice(0, 25) : [])];
          else if (j && typeof j === 'object') keys = Object.keys(j).slice(0, 25);
        } catch { /* not JSON, or truncated mid-object: keys stay null */ }
        results.push({
          name, path, status: r.status,
          // The words that separate "you may not" from "there is no such
          // thing". Matched on the BODY because the status alone does not
          // say which, and a scope name in the text is the whole finding.
          mentionsScope: /scope|insufficient|forbidden|permission/i.test(text),
          contentType: r.headers.get('content-type'),
          // WHICH LAYER ANSWERED. A 403 from Chartsfy's app ("insufficient
          // scope") and a 403 from Cloudflare's bot challenge mean opposite
          // things and look identical in a status column -- that exact pair
          // cost this repo a wrong diagnosis once already, and `cf-mitigated`
          // is what settled it. Cheap, so always collected.
          server: r.headers.get('server'),
          cfMitigated: r.headers.get('cf-mitigated'),
          looksLikeChallenge: /just a moment|cdn-cgi\/challenge/i.test(text),
          // NON-2xx ONLY. The whole finding lives in a refusal's wording, and
          // a 200 body here is a fan's listening history going into a public
          // Actions log. `keys` above already reports a success's shape.
          body: r.status >= 300 ? text.slice(0, 200) : undefined,
          keys,
        });
      } catch (e) {
        results.push({ name, path, error: String(e && e.message || e) });
      }
    }

    const byName = (n) => results.find(x => x.name.startsWith(n));
    const control = byName('CONTROL');
    const profile = byName('profile');
    const real = results.filter(x => !x.name.startsWith('CONTROL') && !x.name.includes('control:'));
    const distinguishable = control && real.some(x => x.status !== control.status);
    const found = real.filter(x => x.status && x.status !== 404 && x.status !== control?.status);

    let verdict;
    if (!profile || profile.status !== 200) {
      verdict = 'NO VERDICT — the positive control did not answer 200, so the token is the problem and nothing below is evidence about Chartsfy';
    } else if (!distinguishable) {
      verdict = `NO VERDICT — every path answered ${control?.status}, the control included, so this cannot tell "no such endpoint" from "refused". Ask Chartsfy directly.`;
    } else if (!found.length) {
      verdict = 'NO ALL-TIME ENDPOINT FOUND — every candidate matched the impossible control. The screenshot route stands, OR the paths guessed here are simply not the ones they use: this probe guesses names and cannot prove absence.';
    } else {
      verdict = 'SOMETHING ANSWERS — see `found`. A 403 naming a scope means the endpoint EXISTS and only the grant is missing (one re-authorization); a 200 means we can read it with what we already hold.';
    }

    return res.status(200).json({
      ok: true,
      account: m.row.chartsfy_username,
      // THE GRANT THIS ROW ACTUALLY HOLDS, not the constant. After an opt-in
      // re-authorization a 403 has two causes with opposite fixes -- the fan
      // did not finish the re-link, or the scope did not help -- and the
      // status column cannot tell them apart. This can.
      scopeOnThisRow: m.row.scope || null,
      scopeWide: LIBRARY_SCOPES,
      scopesWeHold: SCOPES,
      // Said in the body, not in a comment, because this is the sentence a
      // reader needs and a caveat left in the source never reaches them.
      caveat: 'Path names are GUESSED. A clean sweep of 404s is evidence about these twelve paths and NOT proof that Chartsfy exposes no all-time figure — only their docs or their team can settle that.',
      controlStatus: control?.status ?? null,
      distinguishable,
      verdict,
      found,
      results,
    });
  }

  // ── `?library=tracks|artists|albums` — WHAT THOSE ENDPOINTS ACTUALLY HOLD ──
  //
  // `?endpoints=1` settles whether a path exists and whether we may read it.
  // It reports key NAMES and never a value, so it cannot answer the three
  // questions that decide whether a Chartsfy fan's ALL TIME figure can keep
  // moving once Last.fm is switched off on 1 January:
  //
  //   the values   does BLACKPINK's figure match what the fan's own Last.fm
  //                says? "Ordered by play count" names the sort, not the span,
  //                so the count could be lifetime or a window.
  //   the depth    how far down the list goes, and whether it pages.
  //   the shape    which field holds the count, and what identifies the artist.
  //
  // THE REPO IS PUBLIC, SO THIS LOG IS PUBLIC. A fan's library is their
  // listening history, and dumping it here would publish it. So: aggregates
  // and shape by default, and the only named rows ever returned are OUR OWN
  // five tracked artists -- the figures the campaign is already about and the
  // only ones that answer the question. Everything else is counted, never
  // listed. Same rule as `?overlap=1`, where `&titles=1` is a separate flag.
  if (url.searchParams.get('library')) {
    const admin = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || url.searchParams.get('key');
    if (!admin || given !== admin) return res.status(401).json({ ok: false, error: 'unauthorized' });

    const which = String(url.searchParams.get('library')).trim().toLowerCase();
    if (!['tracks', 'artists', 'albums'].includes(which)) {
      return res.status(400).json({ ok: false, error: 'library must be tracks, artists or albums' });
    }
    const clientId = process.env.CHARTSFY_CLIENT_ID;
    const secret   = process.env.CHARTSFY_CLIENT_SECRET;
    if (!clientId || !secret) return res.status(500).json({ ok: false, error: 'chartsfy client not configured' });
    const account = url.searchParams.get('account') || '';
    if (!account) return res.status(400).json({ ok: false, error: 'account is required — a fan can hold several' });

    const sb = supabase();
    if (!sb) return res.status(500).json({ ok: false, error: 'supabase not configured' });
    const { data: rows } = await sb.from('chartsfy_tokens')
      .select('app_user_id, chartsfy_username, access_token, access_expires_at, refresh_token, scope').limit(500);
    const m = matchChartsfyAccount(rows, account.toLowerCase());
    if (m.ambiguous) return res.status(409).json({ ok: false, error: `"${account}" is a prefix of ${m.ambiguous} accounts — give the full name` });
    if (!m.row) return res.status(404).json({ ok: false, error: 'no chartsfy_tokens row for that account' });

    const redis = Redis.fromEnv();
    let access = m.row.access_token;
    if (!m.row.access_expires_at || new Date(m.row.access_expires_at).getTime() - 60_000 < Date.now()) {
      access = await refreshAccessToken(sb, redis, m.row, clientId, secret);
    }
    if (!access) return res.status(502).json({ ok: false, error: 'could not obtain an access token' });

    // THE GRANT IS PER ROW, so a narrow row here is not a fact about Chartsfy.
    // Named before any request goes out, or a 403 below reads as "the endpoint
    // refuses us" when it means "this particular link was never widened".
    const rowScope = m.row.scope || '';
    if (!/library\.read/.test(rowScope)) {
      return res.status(409).json({
        ok: false,
        error: 'this account was not linked with library.read — re-link it via /badges?cfyLibrary=1',
        scopeOnThisRow: rowScope || null,
        // The stored string can UNDERSTATE the grant: the callback writes
        // `tok.body.scope || SCOPES`, so a token response that omits `scope`
        // is recorded as narrow however wide the consent actually was. The
        // 200/403 from the endpoint is the ground truth; this is a label.
        note: 'the stored scope can understate a real grant — ?endpoints=1 answers it from the endpoint itself',
      });
    }

    const pages = [];
    let cursor = '';
    let items = [];
    let itemKeys = null;
    let topKeys = null;
    // Walk a bounded number of pages: the depth is one of the questions, and a
    // read that stops at page one cannot tell a short library from a capped
    // one. `complete` says which happened, so a truncated read is never
    // reported as the whole library.
    const MAX_PAGES = Math.min(20, Math.max(1, Number(url.searchParams.get('pages')) || 5));
    let complete = false;
    for (let p = 0; p < MAX_PAGES; p++) {
      // 50, because that is what the server returns: asked for 100 and got 50,
      // so the limit is capped and sending 100 only misstates the page size in
      // this log. Measured, not assumed.
      const qs = new URLSearchParams({ limit: '50' });
      if (cursor) qs.set('cursor', cursor);
      let r, body = null, retried = false;
      try {
        for (;;) {
          r = await fetch(`${API_BASE}/v1/me/library/${which}?${qs}`, {
            headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
          });
          // A 429 ENDED THE WHOLE READ IN THE FIRST VERSION, and the result
          // was a short library reported as a short library -- `complete:
          // false` said so, but the figure still invited being read as the
          // whole thing. One backed-off retry, once per page, so a throttle
          // costs a pause instead of the tail of the list.
          if (r.status !== 429 || retried) break;
          retried = true;
          await new Promise(s => setTimeout(s, 2500));
        }
        body = await r.json().catch(() => null);
      } catch (e) {
        pages.push({ page: p, error: String(e && e.message || e) });
        break;
      }
      if (!r.ok || !body) { pages.push({ page: p, status: r?.status ?? null, retried }); break; }
      if (!topKeys) topKeys = Object.keys(body);
      const batch = Array.isArray(body.items) ? body.items : Array.isArray(body) ? body : [];
      if (!itemKeys && batch[0]) itemKeys = Object.keys(batch[0]);
      items = items.concat(batch);
      pages.push({ page: p, status: r.status, got: batch.length });
      cursor = body.nextCursor || body.next || '';
      if (!cursor || !batch.length) { complete = true; break; }
      // Paced like every other Chartsfy call in this file (PACE_MS): 400ms
      // drew a 429 on the third page.
      await new Promise(s => setTimeout(s, PACE_MS));
    }

    // Which field holds the count is READ, not assumed: the docs say "ordered
    // by play count" and never name the field, and guessing one that is absent
    // yields zeros that look exactly like "this fan played nothing".
    const COUNT_FIELDS = ['playCount', 'plays', 'count', 'playcount', 'scrobbles', 'total'];
    // THE SUBJECT FIELD DIFFERS PER ENDPOINT, and a single ordered list got it
    // wrong: an album row is `{album, artist, cover, plays}`, so a list headed
    // by `name`/`artist` reported the ARTIST as the row's name and the album
    // titles never appeared at all -- fifty rows reading "BLACKPINK" where the
    // whole point was which record. Each endpoint's own subject comes first.
    const NAME_FIELDS = {
      artists: ['name', 'artist', 'artistName'],
      albums:  ['album', 'albumName', 'title', 'name'],
      tracks:  ['track', 'trackName', 'title', 'name'],
    }[which];
    const pick = (o, fields) => fields.find(f => o && o[f] !== undefined && o[f] !== null) || null;
    const countField = items.length ? pick(items[0], COUNT_FIELDS) : null;
    const nameField  = items.length ? pick(items[0], NAME_FIELDS) : null;

    // OUR FIVE ARTISTS ONLY. Everything else is counted and never named.
    const OURS = ['blackpink', 'jisoo', 'jennie', 'rosé', 'rose', 'lisa'];
    const nameOf = (it) => String((nameField && it[nameField]) ||
      (it && it.artist && (it.artist.name || it.artist)) || '').normalize('NFC');
    const mine = [];
    if (nameField || items.some(it => it && it.artist)) {
      for (const it of items) {
        const n = nameOf(it);
        const hay = n.toLowerCase();
        // `artists` matches the artist itself; `tracks`/`albums` carry a
        // credited artist, so match on that where it is present.
        const credit = String(it?.artist?.name || it?.artist || it?.artistName || '').toLowerCase();
        if (OURS.some(a => hay === a || credit === a || credit.split(/,\s*/).includes(a))) {
          mine.push({ name: n, credit: credit || null, count: countField ? it[countField] : null });
        }
      }
    }

    return res.status(200).json({
      ok: true,
      account: m.row.chartsfy_username,
      which,
      scopeOnThisRow: rowScope,
      itemsRead: items.length,
      pagesRead: pages.length,
      complete,
      // `complete: false` means WE STOPPED, not that the library ends here.
      depthNote: complete ? 'the cursor was spent, so this is everything Chartsfy holds for this account'
                          : `stopped at the ${MAX_PAGES}-page cap — the library is deeper than this read`,
      topKeys,
      itemKeys,
      countField,
      nameField,
      // A missing count field is reported as missing, never as zero.
      countFieldFound: !!countField,
      pages,
      // Capped, because an album library returns ~50 BLACKPINK rows and a log
      // nobody can read is not a log -- the same rule this repo applies to the
      // 316 identical Pro-gate lines. The list is already server-sorted by
      // plays, so the cap keeps the rows that matter.
      ours: mine.slice(0, 25),
      oursCounted: mine.length,
      oursPlaysInThisRead: mine.reduce((s, x) => s + (Number(x.count) || 0), 0),
      othersCounted: items.length - mine.length,
      caveat: 'Aggregates and our own five artists only — this log is public. "Ordered by play count" names the sort, not the span: whether these counts are lifetime or windowed is NOT settled by this response.',
    });
  }

  if (url.searchParams.get('overlap')) {
    const admin = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || url.searchParams.get('key');
    if (!admin || given !== admin) return res.status(401).json({ ok: false, error: 'unauthorized' });

    const account = url.searchParams.get('account') || '';
    const hours = Math.min(336, Math.max(1, Number(url.searchParams.get('hours')) || 48));
    const tolSec = Math.min(600, Math.max(5, Number(url.searchParams.get('tolerance')) || 90));
    const sb = supabase();
    if (!sb) return res.status(500).json({ ok: false, error: 'supabase not configured' });
    if (!account) return res.status(400).json({ ok: false, error: 'account is required — a fan can hold several' });

    // CASE-INSENSITIVE, because that is how the account's identity actually
    // works everywhere else: the unique index is on `lower(source_username)`
    // and the page uppercases every name it draws, so the name a reader copies
    // off the screen is never the stored spelling. An exact compare here
    // answered "no such account" for an account that is plainly there.
    // Compared in JS rather than with ilike: `_` and `%` are LIKE wildcards
    // and a username may contain one.
    const { data: rows } = await sb.from('chartsfy_tokens')
      .select('app_user_id, chartsfy_username').limit(500);
    const want = account.toLowerCase();
    const all = rows || [];
    // Exact first, then an UNAMBIGUOUS PREFIX -- and only unambiguous. The
    // name on screen is uppercased by the page, so a reader copying it off a
    // screenshot gets the letters and loses any trailing character; a prefix
    // that matches exactly one row is the same account by any reading, and one
    // that matches two is refused rather than guessed.
    const hit = matchChartsfyAccount(all, want);
    if (hit.ambiguous) return res.status(409).json({
      ok: false, error: `"${account}" is a prefix of ${hit.ambiguous} accounts — give the full name`,
    });
    let row = hit.row;
    if (!row) return res.status(404).json({
      ok: false, error: 'no chartsfy_tokens row for that account',
      // Masked: enough to tell which name to ask for without printing fans'
      // account names into an Actions log.
      rows: (rows || []).length,
      candidates: (rows || []).map(r => {
        const u = String(r.chartsfy_username || '');
        return u.slice(0, 2) + '*'.repeat(Math.max(u.length - 2, 0)) + ` (${u.length})`;
      }),
    });

    const redisForDepth = Redis.fromEnv();

    // ── HOW FAR BACK DOES THEIR IMPORT REACH? (`&depth=1&from=&to=`) ───────
    //
    //   ?overlap=1&depth=1&account=X&from=2026-06-01&to=2026-07-01&key=…
    //
    // THE 600-PLAY CEILING IS OURS, NOT THEIRS. `fetchChartsfyPlays` walks 12
    // pages of 50 and returns null past that, deliberately, so a partial year
    // can never be mistaken for a complete one. That safety makes the reader
    // useless for asking "do you hold June?", because a deep history and an
    // empty one both come back null. So this walks further and reports what it
    // saw, including whether it ran out of pages.
    //
    // Their endpoint takes from/to, and Chartsfy said connecting pulls "all
    // their last.fm data" — but that was their answer to a different question
    // and has never been checked. This is the check.
    //
    // DATES, NEVER TIMES. The rest of this probe prints no timestamp of an
    // individual play; a DATE is the entire answer here and a time is not, so
    // it reports the oldest and newest day and a count per month.
    if (url.searchParams.get('depth')) {
      const fromISO = new Date(url.searchParams.get('from') || '2026-01-01').toISOString();
      const toISO = new Date(url.searchParams.get('to') || Date.now()).toISOString();
      if (!Number.isFinite(Date.parse(fromISO)) || !Number.isFinite(Date.parse(toISO))) {
        return res.status(400).json({ ok: false, error: 'from/to must be dates' });
      }
      const pages = Math.min(200, Math.max(1, Number(url.searchParams.get('pages')) || 120));
      // `&limit=` EXISTS TO SETTLE WHAT THE CRON'S PAGE SIZE SHOULD BE. Asking
      // for a bigger page is the only way to make a week-wide window fit the
      // run budget (see fetchChartsfyPlays), and whether Chartsfy honours it is
      // THEIR decision, undocumented, and not inferable from any other field --
      // a silently capped page returns the same plays, the same days and the
      // same `complete` as a respected one. So ask, then read `biggestPage`.
      const pageLimit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      // `&pace=` — THE ONLY REMAINING WAY TO LEARN THEIR LIMIT, since they
      // publish no headers (measured: 0 found) and no public documentation
      // exists. FLOORED AT 200ms deliberately: this is a diagnostic against
      // somebody else's small service, and a probe that can be handed an
      // arbitrarily small number is a probe that can get our client_id blocked
      // -- which has already happened once here, via their Cloudflare rules.
      // Step down gradually and read `rateLimitHits`; a non-zero count is the
      // answer, and the existing 1200ms back-off keeps finding it harmless.
      const paceMs = Math.min(5000, Math.max(200, Number(url.searchParams.get('pace')) || PACE_MS));
      const r = await fetchChartsfyPlays({
        sb, redis: redisForDepth, appUserId: row.app_user_id,
        chartsfyUsername: row.chartsfy_username,
        fromISO, toISO, maxPages: pages, pageLimit, paceMs, allowPartial: true,
      });
      if (!r) return res.status(502).json({
        ok: false, account: row.chartsfy_username,
        error: 'could not read this account (token, or Chartsfy refused)',
      });
      const days = r.items.map(p => String(p?.playedAt || '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      const byMonth = days.reduce((m, d) => { const k = d.slice(0, 7); m[k] = (m[k] || 0) + 1; return m; }, {});
      res.setHeader('cache-control', 'no-store');
      return res.status(200).json({
        ok: true, account: row.chartsfy_username,
        from: fromISO.slice(0, 10), to: toISO.slice(0, 10),
        plays: r.items.length,
        oldestDay: days[0] || null,
        newestDay: days[days.length - 1] || null,
        byMonth,
        pagesAllowed: pages,
        complete: r.complete,
        // THE COST FIGURES. `pagesUsed` x 1.1s is what this read would cost the
        // cron; `biggestPage` says whether the page size asked for was actually
        // given. biggestPage < pageLimit means Chartsfy capped us and the cron
        // cannot buy its way out of the 600-play ceiling with page size alone.
        pageLimit,
        pagesUsed: r.pagesUsed,
        biggestPage: r.biggestPage,
        pageLimitHonoured: r.biggestPage >= Math.min(pageLimit, r.items.length),
        estimatedSecondsForCron: Math.round(r.pagesUsed * 1.1),
        // CAN WE GO FASTER? Chartsfy's own answer, not ours. An EMPTY object is
        // itself a finding -- it means they publish no limit, so the 1 req/sec
        // in PACE_MS's comment has no source we can point at and must not be
        // quoted as "their stated ceiling". rateLimitHits > 0 at the current
        // pace would mean we are already over, which would settle it the other
        // way without anyone having to speed up and find out.
        rateLimitHeaders: r.rateLimitHeaders,
        rateLimitHeadersFound: Object.keys(r.rateLimitHeaders || {}).length,
        rateLimitHits: r.rateLimitHits,
        paceMsInUse: paceMs,
        paceMsDefault: PACE_MS,
        // A FIGURE THAT CANNOT SURVIVE BEING QUOTED WITHOUT ITS HEDGE CARRIES
        // THE HEDGE. This repo has three separate records of a measurement
        // taken on the wrong account and then quoted flat — including on this
        // very endpoint, where an idle test account's empty hours were written
        // up as "nobody streams then".
        caveat: !r.complete
          ? `INCOMPLETE — ran out of ${pages} pages with more to come, so these counts are a floor `
            + `and oldestDay is NOT the oldest play Chartsfy holds. Narrow the window or raise &pages=.`
          : days.length
            ? `Complete for this window. An absence before ${days[0]} means EITHER Chartsfy holds no `
              + `history that far back OR this account was not streaming then — this cannot tell them `
              + `apart. Ask it of an account that was definitely streaming in the month you care about.`
            : `No plays in this window at all. That is not evidence about Chartsfy's history depth `
              + `unless this account was definitely streaming then.`,
      });
    }

    // `&ending_hours_ago=` — END THE WINDOW BEFORE THE LAG ZONE.
    //
    // Chartsfy re-checks Last.fm hourly and drops `nowplaying` tracks, and our
    // own cron is hourly on top, so the most recent ~2h of a window holds plays
    // the extension has already sent and Chartsfy does not hold YET. Reading a
    // window that ends at `now` therefore counts those as unmatched and reports
    // an overlap lower than the truth — which on this endpoint is the dangerous
    // direction, because a depressed figure reads as "largely disjoint, safe to
    // leave the sum alone".
    //
    // Measured 2026-12-27 on a pair the owner had deliberately wired through
    // BOTH routes (one Spotify account, extension + Web Scrobbler -> Last.fm ->
    // Chartsfy): a 3h window ending at now gave 14 of 24 and 32, i.e. 58%, on
    // listening that is 100% the same plays by construction. The median offset
    // of the matched pairs was ONE SECOND, so the matching was never in doubt;
    // the window was.
    //
    // CLAUDE.md records this gap in as many words -- "the endpoint only takes
    // 'the last N hours', so settling it needs a window that EXCLUDES the
    // recent plays" -- and until now there was no way to ask for one.
    //
    // APPLIED TO BOTH SIDES, which is the whole point: `fromMs`/`toMs` are
    // computed once here and are the only bounds either side uses, so the
    // comparison cannot end up measuring two different spans. Offsetting one
    // side alone would not fail loudly, it would quietly destroy or
    // manufacture matches.
    const endAgoH = Math.max(0, Math.min(720,
      Number(url.searchParams.get('ending_hours_ago') || 0) || 0));
    const toMs = Date.now() - endAgoH * 3600_000;
    const fromMs = toMs - hours * 3600_000;
    const redis = redisForDepth;
    const plays = await fetchChartsfyPlays({
      sb, redis, appUserId: row.app_user_id, chartsfyUsername: row.chartsfy_username,
      fromISO: new Date(fromMs).toISOString(), toISO: new Date(toMs).toISOString(),
    });

    // `&clock=1` — WHEN, IN THE UTC DAY, DOES THIS ACCOUNT ACTUALLY LISTEN?
    //
    // This exists because the figure that justified the day repair was taken
    // from the WRONG POPULATION. It pooled `extension_scrobbles` -- a
    // different set of fans, on different accounts -- and reported "7.25% of
    // plays fall in the last two UTC hours" as though it described Chartsfy.
    // It also turned out to be 10 accounts with one of them contributing 39%,
    // so it was a single listener's bedtime wearing a fandom-wide label.
    //
    // Chartsfy's plays are not in any table we own, so the only way to ask the
    // question of the right population is to ask Chartsfy. Counts per hour and
    // nothing else: never a title, never an artist, never a timestamp.
    if (url.searchParams.get('clock')) {
      if (!plays) return res.status(502).json({ ok: false, error: 'chartsfy unread' });
      const byHour = Array(24).fill(0);
      const byDay = {};
      let dated = 0, minMs = Infinity, maxMs = -Infinity;
      let rawNewest = null, rawOldest = null;
      for (const p of plays) {
        const raw = String(p.playedAt ?? '');
        const ms = Date.parse(raw);
        if (!Number.isFinite(ms)) continue;
        const d = new Date(ms);
        byHour[d.getUTCHours()]++;
        const k = d.toISOString().slice(0, 10);
        byDay[k] = (byDay[k] || 0) + 1;
        if (ms < minMs) { minMs = ms; rawOldest = raw; }
        if (ms > maxMs) { maxMs = ms; rawNewest = raw; }
        dated++;
      }
      const pct = (n) => dated ? Math.round((n / dated) * 1000) / 10 : null;
      // THE HOUR HISTOGRAM IS ONLY WORTH READING IF THESE THREE HOLD, and the
      // first version printed the histogram without any of them. The owner
      // said flatly that they stream in the hours it reported as empty, which
      // is evidence about the READ, not about their listening -- so the probe
      // now has to show whether what came back can bear the question.
      //
      // 1. IS `playedAt` EVEN UTC? Chartsfy is a Brazilian service. A naive
      //    local timestamp with no designator would be read as UTC here and
      //    the whole histogram would be rotated by hours, which is exactly how
      //    a busy evening lands in an empty-looking bucket. The raw string is
      //    printed so the answer is read rather than reasoned.
      // 2. DOES IT COVER THE WINDOW ASKED FOR? `from`/`to` honouring is
      //    recorded in CLAUDE.md as unsettled. If the span is far shorter than
      //    `hours`, the histogram describes a slice and not a week.
      // 3. ARE WHOLE DAYS MISSING? A per-day count where some days read 0 and
      //    others read 60 is a partial read wearing a pattern's clothes.
      const tzOf = (s) => !s ? null
        : /[Zz]$/.test(s) ? 'Z (UTC)'
        : /[+-]\d{2}:?\d{2}$/.test(s) ? `offset ${s.slice(-6)}`
        : 'NONE — naive local time, so these hours may be wrong';
      return res.status(200).json({
        ok: true, account: row.chartsfy_username, hours, plays: dated,
        byUtcHour: byHour,
        lastHourPct:  pct(byHour[23]),
        lastTwoHrPct: pct(byHour[22] + byHour[23]),
        // Can the histogram bear the question at all?
        rawNewest, rawOldest,
        timezoneDesignator: tzOf(rawNewest),
        spanHoursCovered: dated ? Math.round((maxMs - minMs) / 3600_000) : 0,
        spanHoursRequested: hours,
        perDay: byDay,
        daysWithPlays: Object.keys(byDay).length,
        // THE HISTOGRAM REFUSES TO SPEAK WHEN THE DAYS ARE SPARSE, because
        // that is exactly how it misled once already. A read covering 4 of 7
        // days was reported as "0% of plays fall in the last two hours" — and
        // the account turned out to be a TEST account, streamed occasionally.
        // Its empty hours were its idleness, not anybody's listening.
        //
        // An account somebody really streams on has plays on most days. One
        // that does not cannot describe a listening pattern at all, so the
        // verdict is withheld rather than printed with a footnote nobody
        // carries into the summary.
        usable: Object.keys(byDay).length >= Math.max(2, Math.floor((hours / 24) * 0.8)),
        caveat: Object.keys(byDay).length < Math.max(2, Math.floor((hours / 24) * 0.8))
          ? `UNUSABLE: plays on only ${Object.keys(byDay).length} of ~${Math.round(hours / 24)} days. `
            + `An account streamed this rarely cannot show which hours are busy — `
            + `the empty hours are its idleness. Point this at an account somebody streams on daily.`
          : `one account over ${hours}h — do not generalise this to other fans`,
      });
    }

    // PAGED, AND TRUNCATION IS REPORTED. PostgREST caps a select at 1000 rows,
    // and the first run of this probe returned exactly 1000 extension plays
    // against 32 Chartsfy plays and 0 matches -- which reads as "the sources
    // are disjoint, safe to enable" and actually meant "I read an arbitrary
    // slice of one side". A sorted, paged read is the only way the zero means
    // anything, and if the cap below is ever hit the verdict is refused rather
    // than computed from a partial side.
    const EXT_CAP = 20000, PAGE = 1000;
    const ext = [];
    let extTruncated = false;
    // ONE SPOTIFY ACCOUNT, OR THE MATCH MEANS NOTHING. `&ext_account=` scopes
    // the extension side; without it every account the fan runs is pooled.
    //
    // That pooling is not merely noisy, it is FATAL FOR THIS QUESTION, and the
    // reason is what campaign streamers do: the same playlist on several
    // accounts at once. So account A's Chartsfy plays sit within seconds of
    // account B's extension rows BY DESIGN, and a pooled read reports a
    // duplicate that is really two people's — or rather two accounts' — honest
    // separate listening. The column has been written since the extension
    // shipped (`spotify_account`, part of the ingest dedup key); nothing was
    // reading it here.
    const extAccount = (url.searchParams.get('ext_account') || '').trim();
    for (let off = 0; off < EXT_CAP; off += PAGE) {
      let q = sb.from('extension_scrobbles')
        .select('listened_at, spotify_account')
        .eq('app_user_id', row.app_user_id)
        .gte('listened_at', new Date(fromMs).toISOString())
        .lt('listened_at', new Date(toMs).toISOString());
      // CASE-INSENSITIVE, because an exact compare cost a whole probe cycle on
      // 2026-12-26: the owner named the Spotify account as `snetilw` and the
      // extension had stored `Snetilw`, so the filter matched nothing while the
      // account was actively sending (866 plays, the newest one minute after
      // the probe ran). The response then read `extensionPlays: 0`, which is
      // indistinguishable from "played nothing" — the same casing fault as
      // Stats.fm's `LiSA`, in a different field, and the same
      // zero-cannot-tell-working-from-broken shape this file keeps recording.
      //
      // `%` and `_` are escaped: ilike takes a PATTERN, and a profile name
      // containing either would otherwise match more accounts than it names —
      // which on this endpoint would silently widen the comparison and
      // manufacture matches, the one direction that inflates.
      if (extAccount) {
        q = q.ilike('spotify_account', extAccount.replace(/[\\%_]/g, m => `\\${m}`));
      }
      const { data: page } = await q
        // `id` completes the sort; `listened_at` is second-granular and ties
        // constantly, so on its own it cannot order a paginated read. This one
        // is a diagnostic rather than a counting path, but a probe that
        // silently double-counts candidate plays reports a match rate nobody
        // can trust -- and this endpoint exists to decide a dedup tolerance.
        .order('listened_at', { ascending: true })
        .order('id', { ascending: true })
        .range(off, off + PAGE - 1);
      if (!page || !page.length) break;
      ext.push(...page);
      if (page.length < PAGE) break;
      if (off + PAGE >= EXT_CAP) extTruncated = true;
    }
    // Which accounts are in there, as counts — never a title or a timestamp.
    // This is how a fan finds the string to pass to `ext_account`, and it is
    // also the evidence for the warning below: "I pooled 3 accounts" is a fact
    // the reader needs in order to discount the figure.
    const extByAccount = ext.reduce((m, r) => {
      const k = r.spotify_account || '(none recorded)';
      m[k] = (m[k] || 0) + 1; return m;
    }, {});
    const extAccountsInWindow = Object.keys(extByAccount).length;

    // ── WHAT SHAPE IS A PLAY? (`&shape=1`) ───────────────────────────────
    // `countCfyByTrack` in the cron reads `p.track` and `p.artist`. NOBODY HAS
    // EVER PRINTED A RAW ITEM, so whether those are the field names Chartsfy
    // uses is an assumption, and a wrong one would make every play match
    // nothing and count ZERO -- indistinguishable from "they played nothing",
    // which is the failure shape this repo keeps hitting. Reported 2026-12-16:
    // an ADDICTED playlist on the linked account with nothing reaching the
    // ADDICTED count.
    //
    // KEYS ONLY, NEVER VALUES. The key names settle the question and are not
    // the fan's listening history; a title or an artist would be. If the keys
    // turn out right, THEN widen it deliberately.
    if (url.searchParams.get('shape')) {
      const sample = (plays || []).slice(0, 3);
      return res.status(200).json({
        ok: true, account, plays: plays === null ? null : plays.length,
        itemKeys: [...new Set(sample.flatMap(o => Object.keys(o || {})))].sort(),
        nestedKeys: Object.fromEntries(sample.flatMap(o => Object.entries(o || {})
          .filter(([, v]) => v && typeof v === 'object')
          .map(([k, v]) => [k, Array.isArray(v)
            ? ['[array]', ...new Set((v[0] && typeof v[0] === 'object') ? Object.keys(v[0]) : [])]
            : Object.keys(v)]))),
        // What the cron's matcher would read off these items, as a presence
        // check rather than a value: if either is false for every play, the
        // matcher is comparing empty strings and can never count anything.
        // ── THE STRINGS THEMSELVES (`&titles=1`) ─────────────────────────
        // Only when asked for, because unlike key names these ARE the fan's
        // listening history. Use it on your own account.
        //
        // It is here because the keys came back right -- `artist`, `track`,
        // `playedAt`, all present -- so "the matcher reads the wrong fields"
        // is refuted and the next question is what the fields CONTAIN. That is
        // the same step `probe-statsfm-title.yml` exists for: when a count
        // reads 0, the endpoint cannot say which condition refused, and this
        // repo's standing rule is to read the vendor's strings rather than
        // guess at the matcher.
        //
        // Distinct pairs with counts, not a play-by-play: enough to see a
        // spelling, not a timeline of somebody's evening.
        ...(url.searchParams.get('titles') ? { pairs: Object.entries(
          (plays || []).reduce((m, o) => {
            const k = `${o?.artist ?? ''} — ${o?.track ?? ''}`;
            m[k] = (m[k] || 0) + 1; return m;
          }, {})).sort((a, b) => b[1] - a[1]).slice(0, 30)
            .map(([k, n]) => `${n}× ${k}`) } : {}),
        cronReads: sample.map(o => ({
          hasTrack: typeof o?.track === 'string' && !!o.track,
          hasArtist: typeof o?.artist === 'string' && !!o.artist,
          hasPlayedAt: !!o?.playedAt,
        })),
      });
    }

    const cfyTimes = plays === null ? null
      : plays.map(pl => Date.parse(pl.playedAt)).filter(Number.isFinite);
    const extTimes = (ext || []).map(r => Date.parse(r.listened_at)).filter(Number.isFinite);
    const m = plays === null ? null : matchTimestamps(cfyTimes, extTimes, tolSec);

    res.setHeader('cache-control', 'no-store');
    return res.status(200).json({
      ok: true, account, hours, toleranceSeconds: tolSec,
      // UNREAD IS NOT ZERO. null here means the Chartsfy read failed or
      // walked out of pages, which must never be reported as "no plays".
      // The window that was actually measured, so a figure can never be quoted
      // without the span it came from -- and so "ends at now" is visible as the
      // caveat it is rather than being the silent default it used to be.
      windowFromISO: new Date(fromMs).toISOString(),
      windowToISO: new Date(toMs).toISOString(),
      windowEndsHoursAgo: endAgoH,
      windowSettled: endAgoH >= 2,
      chartsfyPlays: cfyTimes === null ? null : cfyTimes.length,
      chartsfyRead: cfyTimes !== null,
      extensionPlays: extTimes.length,
      extensionTruncated: extTruncated,
      extensionAccount: extAccount || null,
      extensionAccounts: extByAccount,
      ...(m || {}),
      verdict:
        cfyTimes === null ? 'CHARTSFY UNREAD — says nothing either way'
        : extTruncated
          ? 'NO VERDICT — the extension side hit the read cap, so a miss may just be an unread row'
        : !cfyTimes.length || !extTimes.length
          ? 'NO VERDICT — one side is empty in this window, so there was nothing to compare'
        // A MATCH ACROSS POOLED ACCOUNTS IS NOT EVIDENCE OF A DUPLICATE.
        // Scoped, a hit means one play reached us twice. Unscoped with several
        // accounts in the window it may be two accounts playing the same
        // playlist in step, which is what campaign streaming IS. Only the
        // duplicate direction is refused: a LOW match rate is still safe to
        // report, because pooling can only ever manufacture matches, never
        // hide them.
        : (!extAccount && extAccountsInWindow > 1 && m.matchedPct > 15)
          ? `NO VERDICT — ${extAccountsInWindow} Spotify accounts pooled on the extension side, `
            + `so this ${m.matchedPct}% may be two accounts streaming the same playlist in step. `
            + `Re-run with &ext_account=<the one bound to this Chartsfy account>.`
        : m.matchedPct >= 70 ? 'OVERLAPPING — the same plays reach us twice; enabling counting would double count this fan'
        // A WINDOW ENDING AT `now` CANNOT REPORT DISJOINTNESS, and this clause
        // is the one that stops it trying. Chartsfy is hours behind by design,
        // so its side of a fresh window is simply short -- every play the
        // extension sent in the lag zone counts as a miss. That pushes the
        // figure DOWN, i.e. toward "safe", which is the direction nobody
        // questions. Re-ask with &ending_hours_ago=2 or more.
        : (endAgoH < 2 && m.matchedPct < 70)
          ? `UNSETTLED — this window ends at now, and Chartsfy lags Last.fm by up to ~2h, `
            + `so ${m.matchedPct}% is a FLOOR and not a measurement. `
            + `Re-run with &ending_hours_ago=2 (or more) before reading it as disjoint.`
        : m.matchedPct <= 15 ? 'LARGELY DISJOINT in this window — but one fan and one window is not the board'
        : 'PARTIAL — read the numbers, do not take a side from one figure',
    });
  }

  // ── CALLBACK ─────────────────────────────────────────────────────────────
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

  // THE USERNAME IS REQUIRED, AND THIS REVERSES AN EARLIER DECISION. It used
  // to be treated as cosmetic -- a failed lookup kept the tokens, on the
  // reasoning that losing a working authorization over a display name was
  // wasteful. That held while a fan could have only one Chartsfy account. A
  // Chartsfy account carries exactly one Last.fm (or Apple) account, so a fan
  // with two handles links two, and the username is then the ONLY thing that
  // tells their links apart. A row without it cannot be attributed, and a
  // second failed link would be indistinguishable from the first. Failing
  // costs one more click; ambiguity costs a fan's plays going to the wrong
  // place with nothing to show it.
  let username = null;
  try {
    const p = await fetch(`${API_BASE}/v1/me/profile`, {
      headers: { Authorization: `Bearer ${tok.body.access_token}`, Accept: 'application/json' },
    });
    if (p.ok) username = (await p.json())?.username || null;
  } catch { /* fall through to the guard below */ }
  if (!username) return bounce(res, 'chartsfy_no_profile');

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
  }, { onConflict: 'app_user_id,chartsfy_username' });
  if (upErr) return bounce(res, 'chartsfy_store_failed');

  // The linked_accounts row is what the rest of the site and the cron see, and
  // its created_at is the `since` anchor: a source counts only from the moment
  // it was linked. Re-authorizing an existing link must NOT move that date
  // forward — that would silently discard every play counted since the first
  // link — so an existing row is left exactly as it is.
  //
  // THIS WRITE FAILED SILENTLY FOR EVERY LINK UNTIL 2026-12-16, and the fan was
  // told "Chartsfy connected" anyway. Reported as "I connected chartsfy account
  // but it's not sending scrobbles and nowhere on our website says connected".
  // Measured: one `chartsfy_tokens` row with both tokens, ZERO linked_accounts
  // rows. Three faults stacked, and the third is why the first two lasted:
  //   1. `source` has a CHECK constraint and 'chartsfy' was not in it, so
  //      Postgres rejected the row (23514). The constraint had been widened for
  //      librefm/musicat/statsfm and nobody widened it again.
  //   2. `onConflict: 'app_user_id,source,source_username'` names a constraint
  //      that does not exist. The real unique index is on
  //      `(source, lower(source_username))` — an EXPRESSION index, which
  //      ON CONFLICT cannot be pointed at by column list at all (42P10). So
  //      even with the CHECK fixed this could not have worked.
  //   3. THE RESULT WAS NEVER READ. A bare `await` on a Supabase write swallows
  //      the error into a resolved promise, so both of the above were invisible
  //      from the browser, from the log, and from every test.
  //
  // So: a plain insert whose error is checked, with the duplicate case decided
  // on the code rather than assumed.
  const { error: linkErr } = await sb.from('linked_accounts')
    .insert({ app_user_id: pending.uid, source: 'chartsfy', source_username: username });

  if (linkErr && linkErr.code === '23505') {
    // Already linked — but the unique index is GLOBAL (one scrobble account can
    // only ever belong to one profile), so "already linked" does not mean
    // "already linked to YOU". Only this fan's own rows are read, so there is no
    // LIKE pattern to get wrong and no other fan's data to touch.
    const { data: mine } = await sb.from('linked_accounts')
      .select('source_username')
      .eq('app_user_id', pending.uid)
      .eq('source', 'chartsfy');
    const ours = (mine || []).some(r =>
      String(r.source_username || '').toLowerCase() === username.toLowerCase());
    if (!ours) {
      // Someone else holds it. Keeping the tokens would let the cron read that
      // account's plays for this fan as well as for its owner — the same plays
      // counted twice under two profiles, which is the exact fault the global
      // unique index exists to prevent. So the authorization goes back.
      await sb.from('chartsfy_tokens')
        .delete()
        .eq('app_user_id', pending.uid)
        .eq('chartsfy_username', username);
      return bounce(res, 'chartsfy_already_linked');
    }
    // It is this fan's own row. Nothing to do, and deliberately nothing to
    // update: leaving it untouched is what preserves the `since` anchor.
  } else if (linkErr) {
    return bounce(res, 'chartsfy_store_failed');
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

// ── Reading a fan's plays ───────────────────────────────────────────────────
// Used by api/cron-scrobbles.js. Exported from here rather than written there
// so the three hosts, the scopes and the refresh rules live in ONE file: the
// authorize host already moved once without a changelog, and a second copy of
// it is the drift this repo keeps paying for.

// ONE REQUEST PER SECOND, PER client_id -- NOT per user. Their limit follows
// the app, so every fan we read shares one budget and a loop that reads two
// fans back to back is already over it. This pacer is process-wide and
// deliberately a little slower than their stated ceiling: a 429 costs a whole
// retry, so paying 100ms is cheaper than being right at the line.
// THE SOURCE FOR THAT CEILING, MEASURED 2026-12-25 -- it had none before, and
// an unsourced number in a comment is the fault this repo keeps paying for.
// Their 429 carries `retry-after: 1`, i.e. the server stating one request per
// second itself. It appears ONLY on a refusal: a successful response publishes
// no rate-limit header at all (0 found across an 8-request walk), and no public
// Chartsfy documentation exists, so this could not be learned by asking nicely.
//
//   pace     429s   header            8 pages cost
//   1100ms     0    (none)            ~8.8s
//    550ms     2    retry-after: 1    ~6.8s
//    300ms     5    retry-after: 1    ~8.4s
//
// SO DO NOT LOWER THIS. Going faster is not faster: each 429 costs a full
// 1200ms back-off plus the retry, which at 300ms cancels the entire saving and
// spends five refusals of somebody else's service to do it. The 100ms of margin
// is doing exactly the job the line above claims.
//
// `paceMs` stays threaded through for the depth probe (floored at 200ms) so the
// measurement is repeatable if they ever change it; the default is untouched,
// so no caller -- the cron included -- goes faster by itself.
//
// THE SCOPE MATTERS MORE THAN THE PACE. One budget per client_id means ~200
// linked fans cost ~200 SEQUENTIAL pages at 1.1s each, which no pace fixes. A
// watermark read (only what is new since last run, ~1 page per fan) is the
// fix; pace only sets the headroom above it.
const PACE_MS = 1100;
let _lastCall = 0;
async function paced(fn, paceMs = PACE_MS) {
  const wait = _lastCall + paceMs - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  _lastCall = Date.now();
  return fn();
}

// THE REFRESH LOCK IS NOT OPTIONAL. Their refresh tokens ROTATE: each refresh
// invalidates the one just sent. Two concurrent refreshes for one fan destroy
// each other's token and that fan silently falls off the board until they
// re-authorize by hand -- there is no error anywhere that says so. The NX lock
// is the same shape as catalog_fetch_dispatch_lock in api/streams.js.
const REFRESH_LOCK_TTL_S = 60;

async function refreshAccessToken(sb, redis, row, clientId, secret) {
  // Keyed on the PAIR. A per-fan lock would serialise one fan's two accounts
  // against each other for no reason, and -- worse -- would not protect a fan
  // whose two accounts are refreshed in different runs.
  const lockKey = `bu_cfy_refresh:${row.app_user_id}:${row.chartsfy_username}`;
  const got = await redis.set(lockKey, '1', { nx: true, ex: REFRESH_LOCK_TTL_S });
  if (!got) {
    // Somebody else is refreshing this fan right now. Do NOT refresh too --
    // read back what they stored and use that. Returning null here instead
    // would have the caller skip the fan for a run, which is the gentler
    // failure but still a wrong zero on a daily goal.
    await new Promise(r => setTimeout(r, 1500));
    const { data } = await sb.from('chartsfy_tokens')
      .select('access_token, access_expires_at')
      .eq('app_user_id', row.app_user_id)
      .eq('chartsfy_username', row.chartsfy_username).limit(1).maybeSingle();
    return data?.access_token || null;
  }

  const tok = await paced(() => postForm(TOKEN_URL, {
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: secret,
    refresh_token: row.refresh_token,
  }));

  if (!tok.ok || !tok.body?.access_token) {
    // invalid_grant here means the refresh token is spent or revoked, and no
    // retry can recover it -- the fan has to re-authorize. Clearing the row's
    // refresh token would be tidier and is deliberately NOT done: a bad
    // morning at their end would then log every fan out permanently.
    await redis.del(lockKey);
    return null;
  }

  await sb.from('chartsfy_tokens').update({
    access_token: tok.body.access_token,
    access_expires_at: new Date(Date.now() + ((tok.body.expires_in || 3600) * 1000)).toISOString(),
    // The NEW refresh token, or the old one if they did not rotate it this
    // time. Writing null over a working token would end the link.
    refresh_token: tok.body.refresh_token || row.refresh_token,
    updated_at: new Date().toISOString(),
  }).eq('app_user_id', row.app_user_id).eq('chartsfy_username', row.chartsfy_username);

  await redis.del(lockKey);
  return tok.body.access_token;
}

// How many of `a`'s instants have a partner in `b` within `tolSec`. Greedy and
// one-to-one: a single extension play cannot absorb five Chartsfy plays and
// make a repeat-listener look like a perfect mirror. Both arrays are sorted
// here rather than by the caller, because neither API promises an order.
//
// Returns the match from BOTH directions. One is not the other: 40 Chartsfy
// plays all matching into 200 extension plays is "Chartsfy is a subset", which
// is still a double count, while the reverse is not.
export function matchTimestamps(a, b, tolSec) {
  const tol = tolSec * 1000;
  const A = [...a].sort((x, y) => x - y);
  const B = [...b].sort((x, y) => x - y);
  const usedB = new Array(B.length).fill(false);
  const deltas = [];
  let i = 0;
  for (const t of A) {
    while (i < B.length && B[i] < t - tol) i++;
    let best = -1, bestD = Infinity;
    for (let j = i; j < B.length && B[j] <= t + tol; j++) {
      if (usedB[j]) continue;
      const d = Math.abs(B[j] - t);
      if (d < bestD) { bestD = d; best = j; }
    }
    if (best >= 0) { usedB[best] = true; deltas.push(Math.round(bestD / 1000)); }
  }
  const matched = deltas.length;
  const sorted = [...deltas].sort((x, y) => x - y);
  return {
    matched,
    matchedPct: A.length ? Math.round(matched / A.length * 1000) / 10 : 0,
    matchedPctOfExtension: B.length ? Math.round(matched / B.length * 1000) / 10 : 0,
    medianOffsetSeconds: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    maxOffsetSeconds: sorted.length ? sorted[sorted.length - 1] : null,
    exactSameSecond: deltas.filter(d => d === 0).length,
  };
}

// Every play in [fromISO, toISO), oldest-first is not guaranteed so callers
// filter by timestamp rather than trusting order. Returns null -- NOT [] --
// when the fan could not be read, because an empty array is a real answer
// ("played nothing") and a failure must never be counted as one.
//
// `allowPartial` is for the depth probe ONLY and changes the return shape to
// `{ items, complete }`. The cron must keep the null: "we have some of this
// fan's week" and "this fan played nothing" are different facts and only one
// of them may be counted. But "we ran out of pages" is precisely what the
// depth question needs to see, and collapsing it into null would make a deep
// history indistinguishable from an empty one — the same conflation, one
// level up.
export async function fetchChartsfyPlays({ sb, redis, appUserId, chartsfyUsername,
                                           fromISO, toISO, maxPages = 12,
                                           // PAGE SIZE IS THE ONLY LEVER THAT MAKES A BIG WINDOW
                                           // AFFORDABLE, because every page costs PACE_MS (1.1s)
                                           // and the real budget is therefore REQUESTS, not plays.
                                           // A 7-day window (what a Sunday run asks for) at ~400
                                           // plays/day is ~2,800 plays = 56 pages = 62 SECONDS for
                                           // ONE account, against SCROBBLE_RUN_BUDGET_MS = 240s for
                                           // the whole 213-row board. So raising `maxPages` on its
                                           // own trades a silent under-read for a worse failure --
                                           // starving every other fan, which is precisely the clock
                                           // exhaustion of 2026-11-19. Stays at 50 until a larger
                                           // size is MEASURED to be honoured: an ignored `limit`
                                           // looks identical to a respected one in every field
                                           // except `biggestPage`, which is why that is reported.
                                           pageLimit = 50,
                                           // FOR THE DEPTH PROBE ONLY, so the real limit can be
                                           // measured rather than inherited from an unsourced
                                           // comment. Defaults to PACE_MS, so no caller that omits
                                           // it -- the cron included -- changes behaviour.
                                           paceMs = PACE_MS,
                                           allowPartial = false }) {
  const clientId = process.env.CHARTSFY_CLIENT_ID;
  const secret   = process.env.CHARTSFY_CLIENT_SECRET;
  if (!clientId || !secret) return null;

  // Which ACCOUNT, not just which fan: a fan can hold several, and reading
  // "the first row for this fan" would silently read one account's plays while
  // the cron believed it was reading the other's.
  if (!chartsfyUsername) return null;
  const { data: row } = await sb.from('chartsfy_tokens')
    .select('app_user_id, chartsfy_username, access_token, access_expires_at, refresh_token')
    .eq('app_user_id', appUserId)
    .eq('chartsfy_username', chartsfyUsername).limit(1).maybeSingle();
  if (!row) return null;

  // Refresh a minute early. Their access token lasts about an hour and a
  // token that expires mid-pagination costs the whole fan.
  let access = row.access_token;
  if (!row.access_expires_at || new Date(row.access_expires_at).getTime() - 60_000 < Date.now()) {
    access = await refreshAccessToken(sb, redis, row, clientId, secret);
    if (!access) return null;
  }

  const items = [];
  let cursor = null;
  // Counted on SUCCESSFUL pages only, so a 429 retry (which rewinds `page`)
  // does not inflate the cost figure the budget decision is made from.
  let pagesUsed = 0;
  let biggestPage = 0;
  // WHAT DOES THE SERVER SAY ITS OWN LIMIT IS? PACE_MS is documented as "a
  // little slower than their stated ceiling", but nothing in this repo records
  // where that ceiling was stated -- and an unsourced number in a comment is
  // the fault this file keeps paying for. Rate-limit headers are Chartsfy's own
  // answer and cost nothing to read, so they are COLLECTED rather than the
  // limit being probed by going faster and seeing what breaks. Matched on shape
  // because the header names vary by framework, and merged across pages so a
  // 429's headers -- the most specific ones there are -- always survive.
  const rateLimitHeaders = {};
  let rateLimitHits = 0;
  for (let page = 0; page < maxPages; page++) {
    const q = new URLSearchParams({ from: fromISO, to: toISO, limit: String(pageLimit) });
    if (cursor) q.set('cursor', cursor);
    const r = await paced(() => fetch(`${API_BASE}/v1/me/plays?${q}`, {
      headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
    }), paceMs);
    // 429 is their documented back-off and asks for one second. Anything else
    // that is not ok is a failure for this fan, and a partial list must not be
    // returned as if it were complete.
    try {
      r.headers.forEach((v, k) => {
        if (/ratelimit|retry-after|x-rate/i.test(k)) rateLimitHeaders[k] = v;
      });
    } catch { /* a header iteration must never cost a fan their plays */ }
    if (r.status === 429) { rateLimitHits++; await new Promise(x => setTimeout(x, 1200)); page--; continue; }
    if (!r.ok) return null;
    const body = await r.json().catch(() => null);
    if (!body || !Array.isArray(body.items)) return null;
    items.push(...body.items);
    pagesUsed++;
    if (body.items.length > biggestPage) biggestPage = body.items.length;
    cursor = body.nextCursor || null;
    if (!cursor) return allowPartial ? { items, complete: true, pagesUsed, biggestPage, rateLimitHeaders, rateLimitHits } : items;
  }
  // Ran out of pages with a cursor still outstanding: we have SOME of this
  // fan's week, which would under-count them. Null, so the caller treats it as
  // unread rather than as a short week.
  return allowPartial ? { items, complete: false, pagesUsed, biggestPage, rateLimitHeaders, rateLimitHits } : null;
}
