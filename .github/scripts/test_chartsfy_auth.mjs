// Chartsfy OAuth handler — behaviour under mocks. No network, no credentials.
//
// Built the way test_backfill_lastfm.mjs builds the cron: the REAL source is
// read and its import lines swapped for fakes, so what runs here is the code
// that ships. A hand-written copy of the flow would pass for ever while the
// handler drifted.
//
// The three things that are expensive to get wrong, and are therefore what
// this leans on:
//   - their authorization code is single-use AND is burned by a failed
//     exchange, so a retry can never succeed and will misreport the cause;
//   - their refresh tokens rotate, so a second concurrent exchange is not a
//     harmless duplicate;
//   - the authorize host MOVED on 2026-12-10 and the old one still answers,
//     so a stale constant does not fail — it quietly works against an endpoint
//     the docs no longer describe.

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const SRC = new URL('../../api/chartsfy-auth.js', import.meta.url);
let loadSeq = 0;

// ── the harness ────────────────────────────────────────────────────────────
// One place that records everything the handler did, so each case can assert
// on calls that were NOT made as easily as on calls that were.
function makeWorld({ tokenResponse, profileResponse } = {}) {
  const w = {
    redis: new Map(),
    rows: { chartsfy_tokens: [], linked_accounts: [] },
    upsertOpts: {},
    calls: [],            // every outbound request, in order
    redirects: [],
  };

  w.fetch = async (url, opts = {}) => {
    w.calls.push({ url: String(url), method: opts.method || 'GET',
                   headers: opts.headers || {}, body: opts.body || null });
    if (String(url).includes('/oauth/token')) {
      const r = tokenResponse || { ok: true, status: 200, json: {
        access_token: 'at_1', token_type: 'Bearer', expires_in: 3600,
        refresh_token: 'rt_1', scope: 'plays.read profile.read' } };
      return { ok: r.ok, status: r.status, json: async () => r.json };
    }
    if (String(url).includes('/v1/me/profile')) {
      const r = profileResponse || { ok: true, status: 200, json: { username: 'blinkfan' } };
      return { ok: r.ok, status: r.status, json: async () => r.json };
    }
    throw new Error('unexpected fetch: ' + url);
  };

  w.res = {
    statusCode: 0, headers: {}, payload: null,
    setHeader() {}, status(c) { this.statusCode = c; return this; },
    json(o) { this.payload = o; return this; },
    send(t) { this.sent = t; return this; },
    writeHead(c, h) { this.statusCode = c; this.headers = h || {}; w.redirects.push(h?.Location); return this; },
    end() { return this; },
  };
  return w;
}

// Replace the three imports with fakes bound to one world, then import the
// result as a module. Everything below the import lines is untouched source.
async function loadHandler(w) {
  const src = await readFile(SRC, 'utf8');
  const body = src.replace(/^import .*?;$/gm, '').replace(/^\/\/.*$/gm, (m) => m);
  // A UNIQUE SPECIFIER PER LOAD. data: URLs are cached by their text, so
  // identical source returned the FIRST module every time and every case
  // shared one world -- §3 then "passed" by reading §1's empty call list,
  // which is a check passing on the wrong object rather than on the right
  // behaviour. The nonce makes each load its own module.
  const nonce = `// load ${++loadSeq}\n`;
  const prelude = nonce + `
    const __w = globalThis.__CFY_WORLD;
    const randomBytes = (n) => ({ toString: () => 'r'.repeat(n).slice(0, 22) + (__w.nonce = (__w.nonce || 0) + 1) });
    const createHash = globalThis.__CFY_createHash;
    const fetch = __w.fetch;
    const Redis = { fromEnv: () => ({
      async set(k, v, o) { __w.redis.set(k, v); __w.redisTtl = o?.ex; },
      async get(k) { return __w.redis.get(k) ?? null; },
      async getdel(k) { const v = __w.redis.get(k); __w.redis.delete(k); return v ?? null; },
    }) };
    const createClient = () => ({
      auth: { getUser: async (t) => t === 'good-session'
        ? { data: { user: { id: 'uid-1' } }, error: null }
        : { data: {}, error: new Error('bad') } },
      from: (table) => ({
        upsert: async (row, opts) => {
          __w.rows[table].push(row); __w.upsertOpts[table] = opts; return { error: null };
        },
      }),
    });
  `;
  globalThis.__CFY_WORLD = w;
  globalThis.__CFY_createHash = createHash;
  const mod = 'data:text/javascript;base64,' +
    Buffer.from(prelude + body, 'utf8').toString('base64');
  return import(mod);
}

const ENV = {
  CHARTSFY_CLIENT_ID: 'cfy_test', CHARTSFY_CLIENT_SECRET: 'cfs_test',
  SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_KEY: 'svc',
};
Object.assign(process.env, ENV);

// ── 1. PKCE ────────────────────────────────────────────────────────────────
console.log('\n--- 1. the challenge really is the hash of the verifier');
{
  const w = makeWorld();
  const { pkcePair, buildAuthorizeUrl } = await loadHandler(w);
  const { verifier, challenge } = pkcePair();
  // Derived independently here. Asserting "a challenge is present" would pass
  // against a handler that sent the verifier itself, which is PKCE with the
  // security removed and looks identical from outside.
  const expect = createHash('sha256').update(verifier).digest('base64url');
  check(challenge === expect, 'the challenge is SHA-256(verifier), base64url', challenge.slice(0, 12) + '…');
  check(challenge !== verifier, 'and is not just the verifier resent');
  check(!/[+/=]/.test(challenge), 'base64url, not base64 — no +, / or = to be re-encoded');

  const url = new URL(buildAuthorizeUrl({ clientId: 'cfy_test', state: 's1', challenge }));
  console.log('\n--- 2. the authorize URL');
  // THE HOST. It moved on 2026-12-10 and the old one still serves a consent
  // screen, so this cannot be caught by trying it — only by pinning it.
  check(url.origin === 'https://chartsfy.com.br', 'points at the CURRENT authorize host', url.origin);
  check(url.pathname === '/oauth/authorize', 'at /oauth/authorize', url.pathname);
  check(!url.origin.includes('developers'), 'not the docs host, and not the API host', url.origin);
  check(url.searchParams.get('redirect_uri') === 'https://blinksunited.com/api/chartsfy-auth',
        'with the registered return URL exactly', url.searchParams.get('redirect_uri'));
  check(url.searchParams.get('response_type') === 'code', 'asking for a code');
  check(url.searchParams.get('code_challenge') === challenge, 'carrying the challenge');
  check(url.searchParams.get('code_challenge_method') === 'S256', 'and naming S256',
        url.searchParams.get('code_challenge_method'));
  // The RAW query, not the parsed value: URLSearchParams would decode either
  // form back to a space, so a parsed check cannot tell them apart and would
  // pass whichever we sent.
  check(/scope=plays\.read%20profile\.read/.test(url.search),
        'scopes separated by %20, not + — a bare decodeURIComponent on their side reads + literally',
        (url.search.match(/scope=[^&]*/) || [''])[0]);
  const scope = url.searchParams.get('scope');
  check(/plays\.read/.test(scope), 'scope asks for plays.read', scope);
  // The two we deliberately do NOT ask for, each for its own reason.
  check(!/library\.read/.test(scope), 'but not library.read — all-time totals would double count', scope);
  check(!/tracks\.read/.test(scope), 'and not tracks.read — no endpoint consumes it', scope);
}

// ── 3. a state we never issued ─────────────────────────────────────────────
console.log('\n--- 3. a callback we did not start');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  await mod.default({ method: 'GET', url: '/api/chartsfy-auth?code=abc&state=forged', headers: {} }, w.res);
  // THE ASSERTION THAT MATTERS IS THE ABSENCE. Redirecting to an error page
  // while still having POSTed the code would spend a real authorization code
  // on a forged callback, and nothing visible would differ.
  check(w.calls.length === 0, 'no token request is made at all', `${w.calls.length} calls`);
  check(/error=chartsfy_expired/.test(w.redirects[0] || ''), 'and the fan is sent back with a reason',
        w.redirects[0]);
}

// ── 4. the happy path ──────────────────────────────────────────────────────
console.log('\n--- 4. a real authorization');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const started = new URL(w.res.payload.url);
  const state = started.searchParams.get('state');
  check(!!state && w.redis.size === 1, 'the start stores one pending record', `ttl=${w.redisTtl}s`);
  check(w.redisTtl === 600, 'expiring with their 10-minute code, not outliving it', `${w.redisTtl}s`);
  const stored = JSON.parse(w.redis.get([...w.redis.keys()][0]));
  check(stored.uid === 'uid-1', 'bound to the signed-in fan on the server side', stored.uid);
  // The verifier must never be in anything the browser sees.
  check(!started.search.includes(stored.verifier), 'and the verifier is not in the redirect URL');

  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=code-1&state=${state}`, headers: {} }, w.res);

  const tokenCall = w.calls.find(c => c.url.includes('/oauth/token'));
  check(!!tokenCall, 'the code is exchanged');
  check(tokenCall.url.startsWith('https://developers-api.chartsfy.com.br/'),
        'at the API host, not the authorize host', new URL(tokenCall.url).origin);
  // Their docs call out body-encoding explicitly, and their own early curl
  // samples omitted the Content-Type — so "it matches the docs' example" is
  // not evidence the request is well formed.
  check(/application\/x-www-form-urlencoded/.test(tokenCall.headers['Content-Type'] || ''),
        'body-encoded, with the Content-Type actually set', tokenCall.headers['Content-Type']);
  check(!tokenCall.url.includes('?'), 'and nothing in the query string');
  const sent = new URLSearchParams(tokenCall.body);
  check(sent.get('code_verifier') === stored.verifier, 'sending the verifier it kept');
  check(sent.get('grant_type') === 'authorization_code', 'as an authorization_code grant');
  check(sent.get('redirect_uri') === 'https://blinksunited.com/api/chartsfy-auth',
        'with the same return URL as the authorize step');

  const row = w.rows.chartsfy_tokens[0];
  check(row?.app_user_id === 'uid-1', 'tokens stored against the fan', row?.app_user_id);
  check(row?.refresh_token === 'rt_1', 'including the rotating refresh token');
  check(row?.chartsfy_username === 'blinkfan', 'and the account name', row?.chartsfy_username);
  check(new Date(row.access_expires_at).getTime() > Date.now(), 'with an expiry in the future');

  const link = w.rows.linked_accounts[0];
  check(link?.source === 'chartsfy' && link?.source_username === 'blinkfan',
        'a linked_accounts row is written for the rest of the site');
  // created_at on that row is the `since` anchor. Re-linking must not move it,
  // or every play counted since the first link is silently discarded.
  check(w.upsertOpts.linked_accounts?.ignoreDuplicates === true,
        're-linking does not reset the since anchor',
        JSON.stringify(w.upsertOpts.linked_accounts));
  check(/linked=chartsfy/.test(w.redirects.at(-1) || ''), 'and the fan lands back on /account',
        w.redirects.at(-1));
}

// ── 5. a failed exchange is never retried ──────────────────────────────────
console.log('\n--- 5. a failed exchange');
{
  const w = makeWorld({ tokenResponse: { ok: false, status: 400, json: { error: 'invalid_grant' } } });
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const state = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=code-2&state=${state}`, headers: {} }, w.res);

  const tokenCalls = w.calls.filter(c => c.url.includes('/oauth/token'));
  // "If the redirect_uri or code_verifier is wrong, the code is used up too."
  // So a retry cannot succeed, and its failure would describe a spent code
  // rather than the real fault — a redirect_uri typo diagnosed as an expiry.
  check(tokenCalls.length === 1, 'the code is exchanged exactly once, never retried',
        `${tokenCalls.length} attempts`);
  check(w.rows.chartsfy_tokens.length === 0, 'nothing is stored');
  check(/error=chartsfy_token_invalid_grant/.test(w.redirects.at(-1) || ''),
        'and the reason survives to the page', w.redirects.at(-1));
}

// ── 6. the callback URL is spendable once ──────────────────────────────────
console.log('\n--- 6. replaying the callback');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const state = new URL(w.res.payload.url).searchParams.get('state');
  const hit = () => mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=code-3&state=${state}`, headers: {} }, w.res);
  await hit();
  const after1 = w.calls.filter(c => c.url.includes('/oauth/token')).length;
  await hit();
  const after2 = w.calls.filter(c => c.url.includes('/oauth/token')).length;
  // A callback URL sits in history and in referrer logs. A second visit must
  // not start a second exchange against a rotating-refresh-token account.
  check(after1 === 1 && after2 === 1, 'a second visit exchanges nothing',
        `${after1} then ${after2}`);
  check(/error=chartsfy_expired/.test(w.redirects.at(-1) || ''),
        'and says the link has been used', w.redirects.at(-1));
}

// ── 7. a profile failure must not lose the tokens ──────────────────────────
console.log('\n--- 7. the profile call fails');
{
  const w = makeWorld({ profileResponse: { ok: false, status: 500, json: {} } });
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const state = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=code-4&state=${state}`, headers: {} }, w.res);
  // The display name is cosmetic; the authorization is not. Sending the fan
  // back to start again would burn a working link over a nameplate.
  check(w.rows.chartsfy_tokens.length === 1, 'the tokens are still stored');
  check(/linked=chartsfy/.test(w.redirects.at(-1) || ''), 'and the link still succeeds',
        w.redirects.at(-1));
}

// ── 7b. the preview reads back what THIS build emits ───────────────────────
// Added after a deploy claim was made from git history instead of from the
// deployment, and was wrong. The start is a POST behind a session, so nothing
// could observe the live function's output; this makes it readable.
console.log('\n--- 7b. the build can be asked what URL it produces');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  await mod.default({ method: 'GET', url: '/api/chartsfy-auth?preview=1', headers: {} }, w.res);
  const body = String(w.res.payload ?? w.res.sent ?? '');
  check(/^https:\/\/chartsfy\.com\.br\/oauth\/authorize\?/.test(body),
        'it returns the authorize URL', body.slice(0, 48));
  check(/scope=plays\.read%20profile\.read/.test(body),
        'and shows the scope encoding, which is the thing that could not be seen',
        (body.match(/scope=[^&]*/) || [''])[0]);
  // The secret must never be in anything a URL carries.
  check(!/cfs_/.test(body) && !/client_secret/.test(body),
        'and carries no secret', 'clean');
}

// ── 8. reading plays, and the rotating refresh token ───────────────────────
// This half is where a mistake is expensive and silent. Their refresh tokens
// ROTATE -- each refresh invalidates the one just sent -- so a fan whose token
// is lost falls off the board with nothing in any log, and has to re-authorize
// by hand before they are ever counted again.
console.log('\n--- 8. reading a fan\'s plays');
{
  const sbRows = new Map([['uid-1', {
    app_user_id: 'uid-1', access_token: 'at_old',
    access_expires_at: new Date(Date.now() - 1000).toISOString(),  // expired
    refresh_token: 'rt_old',
  }]]);
  const w = makeWorld();
  let pages = [
    { items: [{ track: 'JUMP', artist: 'BLACKPINK', playedAt: '2026-12-10T10:00:00Z' }], nextCursor: 'c2' },
    { items: [{ track: 'GO', artist: 'BLACKPINK', playedAt: '2026-12-10T11:00:00Z' }], nextCursor: null },
  ];
  let pageAt = 0;
  w.fetch = async (url, opts = {}) => {
    w.calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body || null,
                   headers: opts.headers || {} });
    if (String(url).includes('/oauth/token')) {
      return { ok: true, status: 200, json: async () => ({
        access_token: 'at_new', expires_in: 3600, refresh_token: 'rt_new' }) };
    }
    const p = pages[pageAt++];
    return { ok: true, status: 200, json: async () => p };
  };
  const redis = { store: new Map(),
    async set(k, v, o) { if (o?.nx && this.store.has(k)) return null; this.store.set(k, v); return 'OK'; },
    async del(k) { this.store.delete(k); } };
  const sb = { from: () => ({
    select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: sbRows.get('uid-1') }) }) }) }),
    update: (patch) => ({ eq: async (_c, id) => { Object.assign(sbRows.get(id), patch); return { error: null }; } }),
  }) };

  const mod = await loadHandler(w);
  const items = await mod.fetchChartsfyPlays({
    sb, redis, appUserId: 'uid-1',
    fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });

  check(Array.isArray(items) && items.length === 2, 'both pages are followed', `${items?.length} plays`);
  const playCalls = w.calls.filter(c => c.url.includes('/v1/me/plays'));
  check(playCalls.length === 2, 'via the cursor, not by asking twice for page one', `${playCalls.length}`);
  check(playCalls[1].url.includes('cursor=c2'), 'sending the cursor it was given');
  check(playCalls[0].url.includes('from=') && playCalls[0].url.includes('to='),
        'bounded by the window, not asking for everything');
  // The `|| playCalls.length === 2` this used to carry made it pass whatever
  // the header said -- a check that cannot fail, which this repo rates worse
  // than no check at all.
  check(playCalls.every(c => c.headers.Authorization === 'Bearer at_new'),
        'every page is read with the REFRESHED token, not the expired one',
        playCalls.map(c => c.headers.Authorization).join(' | '));

  // THE ROTATION. The new refresh token must replace the old one, or the next
  // run presents a token their side has already invalidated.
  check(sbRows.get('uid-1').refresh_token === 'rt_new',
        'the NEW refresh token is stored, not the spent one',
        sbRows.get('uid-1').refresh_token);
  check(sbRows.get('uid-1').access_token === 'at_new', 'and the new access token');
  check(redis.store.size === 0, 'the refresh lock is released afterwards');
}

console.log('\n--- 8b. a refresh that returns no new refresh token');
{
  const row = { app_user_id: 'uid-1', access_token: 'at_old',
                access_expires_at: new Date(Date.now() - 1000).toISOString(),
                refresh_token: 'rt_keep' };
  const w = makeWorld();
  w.fetch = async (url) => String(url).includes('/oauth/token')
    ? { ok: true, status: 200, json: async () => ({ access_token: 'at_new', expires_in: 3600 }) }
    : { ok: true, status: 200, json: async () => ({ items: [], nextCursor: null }) };
  const redis = { store: new Map(),
    async set(k, v, o) { if (o?.nx && this.store.has(k)) return null; this.store.set(k, v); return 'OK'; },
    async del(k) { this.store.delete(k); } };
  const sb = { from: () => ({
    select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: row }) }) }) }),
    update: (patch) => ({ eq: async () => { Object.assign(row, patch); return { error: null }; } }),
  }) };
  const mod = await loadHandler(w);
  await mod.fetchChartsfyPlays({ sb, redis, appUserId: 'uid-1',
    fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });
  // Writing null over a working refresh token would end the link silently.
  check(row.refresh_token === 'rt_keep', 'the working one is kept, not overwritten with null',
        String(row.refresh_token));
}

console.log('\n--- 8c. a page that fails');
{
  const row = { app_user_id: 'uid-1', access_token: 'at_ok',
                access_expires_at: new Date(Date.now() + 3600_000).toISOString(),
                refresh_token: 'rt' };
  const w = makeWorld();
  let n = 0;
  w.fetch = async () => ++n === 1
    ? { ok: true, status: 200, json: async () => ({ items: [{ track: 'JUMP', artist: 'BLACKPINK', playedAt: 'x' }], nextCursor: 'c2' }) }
    : { ok: false, status: 500, json: async () => ({}) };
  const redis = { store: new Map(), async set() { return 'OK'; }, async del() {} };
  const sb = { from: () => ({
    select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: row }) }) }) }),
    update: () => ({ eq: async () => ({ error: null }) }),
  }) };
  const mod = await loadHandler(w);
  const out = await mod.fetchChartsfyPlays({ sb, redis, appUserId: 'uid-1',
    fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });
  // A PARTIAL LIST MUST NOT COME BACK AS A LIST. One page of a fan's week
  // returned as [..] is indistinguishable from a quiet week, and would publish
  // an under-count as though it were measured -- the same rule the Stats.fm
  // and ListenBrainz branches already follow with sourcesComplete.
  check(out === null, 'the fan reads as UNREAD, not as a short week', String(out));
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
