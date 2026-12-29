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
    // Errors the database should return, keyed "<table>.<op>". The whole point
    // of the 2026-12-16 bug is that a write CAN fail and the handler has to say
    // so, which is untestable against a mock that always succeeds.
    errors: {},
    queries: [],          // every select/delete, with its filters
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

// A Supabase stand-in for the reader half (§8*). It records every .eq() the
// query made, because "which row came back" is not the thing under test -- a
// one-row fixture answers whichever filters are asked for, so a reader that
// dropped the account filter entirely would still get a row and still look
// right. What has to be asserted is the QUERY.
function sbFor(rowOrRows, { onUpdate } = {}) {
  const rows = rowOrRows instanceof Map ? rowOrRows : new Map([['_', rowOrRows]]);
  const filters = [];
  const sb = { filters, from: () => ({
    select: () => {
      const f = {};
      f.eq = (col, val) => { filters.push([col, val]); return f; };
      f.limit = () => ({ maybeSingle: async () => {
        // Honour an account filter when one was given, so a fixture with two
        // accounts really can hand back the wrong one.
        const want = filters.find(([c]) => c === 'chartsfy_username')?.[1];
        if (want != null && rows.has(want)) return { data: rows.get(want) };
        return { data: rows.values().next().value };
      } });
      return f;
    },
    update: (patch) => {
      // Chainable AND awaitable, and the write happens ONLY on await. The first
      // version did the write inside .eq(), so a two-.eq() narrowing wrote
      // twice and reported two updates -- a mock artefact that reads exactly
      // like the bug being tested for. A builder that runs per .eq() is not the
      // builder the handler talks to.
      const u = { cols: [] };
      const run = () => {
        const target = u.cols.find(([c]) => c === 'chartsfy_username')?.[1];
        const row = (target != null && rows.has(target)) ? rows.get(target) : rows.values().next().value;
        Object.assign(row, patch); onUpdate?.(u.cols.slice(), patch);
        return { error: null };
      };
      u.eq = (col, val) => { u.cols.push([col, val]); return u; };
      u.then = (res, rej) => Promise.resolve().then(run).then(res, rej);
      u.catch = (rej) => u.then(undefined, rej);
      return u;
    },
  }) };
  return sb;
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
      from: (table) => {
        // A thenable chain, because the handler awaits after .eq(). Deliberately
        // records the FILTERS rather than only the rows that came back: a reader
        // that lost a filter still gets the right row out of a one-row fixture,
        // so the query is the thing worth asserting on.
        const q = { table, op: 'select', filters: {} };
        const match = (r) => Object.entries(q.filters)
          .every(([k, v]) => String(r[k]) === String(v));
        const api = {
          upsert: async (row, opts) => {
            const e = __w.errors[table + '.upsert'] || null;
            if (!e) { __w.rows[table].push(row); }
            __w.upsertOpts[table] = opts; return { error: e };
          },
          insert: async (row) => {
            const e = __w.errors[table + '.insert'] || null;
            if (!e) __w.rows[table].push(row);
            return { error: e };
          },
          select(cols) { q.cols = cols; return api; },
          delete() { q.op = 'delete'; return api; },
          eq(col, val) { q.filters[col] = val; return api; },
          then(resolve, reject) {
            __w.queries.push({ ...q, filters: { ...q.filters } });
            if (q.op === 'delete') {
              __w.rows[table] = __w.rows[table].filter(r => !match(r));
              return Promise.resolve({ error: null }).then(resolve, reject);
            }
            return Promise.resolve({ data: __w.rows[table].filter(match), error: null })
              .then(resolve, reject);
          },
        };
        return api;
      },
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
  // or every play counted since the first link is silently discarded. It used
  // to be an upsert with ignoreDuplicates; that could never work, because
  // ON CONFLICT cannot name the expression index this table actually has, so
  // the row was rejected on every link and the error was never read. §4c and
  // §4d are the replacement.
  check(w.upsertOpts.linked_accounts === undefined,
        'the linked row is a plain insert, not an upsert onto a missing constraint',
        JSON.stringify(w.upsertOpts.linked_accounts));
  check(/linked=chartsfy/.test(w.redirects.at(-1) || ''), 'and the fan lands back on /account',
        w.redirects.at(-1));

  // THE CONFLICT TARGET IS THE PAIR, which is what makes a second account a
  // second row rather than an overwrite of the first. On `app_user_id` alone
  // the fan's second link REPLACES their first: the first account stops being
  // read, its plays stop arriving, and nothing anywhere reports a row that was
  // quietly displaced by one the fan expected to be added.
  const onC = String(w.upsertOpts.chartsfy_tokens?.onConflict || '');
  check(/app_user_id/.test(onC) && /chartsfy_username/.test(onC),
        'the token upsert conflicts on (fan, account), so a second link ADDS',
        onC || '(none)');
}

// ── 4b. two accounts on one fan ────────────────────────────────────────────
console.log('\n--- 4b. a fan links a second Chartsfy account');
{
  // One Chartsfy account = one Last.fm (or Apple) account, so a fan with two
  // handles has to be able to link both. This is the case the whole table
  // change exists for, so it is driven end to end rather than inferred from
  // the onConflict string above.
  const w = makeWorld();
  let seen = 0;
  const names = ['blinkfan', 'otherfan'];
  const origFetch = w.fetch;
  // BEFORE loadHandler, not after: the prelude binds `const fetch = __w.fetch`
  // once at module load, so a later reassignment is never seen. The first
  // version of this section patched it afterwards, both links came back as
  // 'blinkfan', and the two failures read exactly like the production bug this
  // section is here to rule out.
  w.fetch = async (url, opts) => {
    if (String(url).includes('/v1/me/profile')) {
      return { ok: true, status: 200, json: async () => ({ username: names[seen++] }) };
    }
    return origFetch(url, opts);
  };
  const mod = await loadHandler(w);
  for (let i = 0; i < 2; i++) {
    await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                        headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
    const st = new URL(w.res.payload.url).searchParams.get('state');
    await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=c${i}&state=${st}`, headers: {} }, w.res);
  }
  check(w.rows.chartsfy_tokens.length === 2, 'both accounts are stored',
        `rows=${w.rows.chartsfy_tokens.length}`);
  check(new Set(w.rows.chartsfy_tokens.map(r => r.chartsfy_username)).size === 2,
        'under their own names, not one on top of the other',
        w.rows.chartsfy_tokens.map(r => r.chartsfy_username).join(' | '));
  check(w.rows.linked_accounts.length === 2 &&
        new Set(w.rows.linked_accounts.map(r => r.source_username)).size === 2,
        'and both show on the account page, each removable on its own',
        w.rows.linked_accounts.map(r => r.source_username).join(' | '));
}

// ── 4b-i. the link row is written, and a refusal is NOT reported as success ─
// THE REGRESSION THIS SECTION EXISTS FOR, reported 2026-12-16: "I connected
// chartsfy account but it's not sending scrobbles and nowhere on our website
// says connected". Measured in production: 1 chartsfy_tokens row holding both
// tokens, 0 linked_accounts rows, and the fan redirected to "connected".
// Nothing above could see it, because the mock's write could not fail.
console.log('\n--- 4b-i. the linked_accounts write can fail, and then it must be said');
{
  const w = makeWorld();
  w.errors['linked_accounts.insert'] = { code: '23514', message: 'violates check constraint' };
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const st = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=c&state=${st}`, headers: {} }, w.res);

  check(w.rows.linked_accounts.length === 0, 'the fixture really did refuse the row',
        `rows=${w.rows.linked_accounts.length}`);
  // THE ONE THAT MATTERS. A rejected row with a "connected" redirect is the
  // production bug exactly: the fan is told it worked and the account page
  // lists nothing, with no error anywhere to look up.
  check(!/linked=chartsfy/.test(w.redirects.at(-1) || ''),
        'a refused row is NOT reported to the fan as connected',
        w.redirects.at(-1));
  check(/error=chartsfy_store_failed/.test(w.redirects.at(-1) || ''),
        'and the reason comes back with them',
        w.redirects.at(-1));
}

// ── 4b-ii. re-linking an account the fan already has ───────────────────────
console.log('\n--- 4b-ii. re-linking your own account');
{
  const w = makeWorld();
  // The row is already there, as it would be on a second authorization, and the
  // database answers the way Postgres does: a unique violation.
  w.rows.linked_accounts.push({ app_user_id: 'uid-1', source: 'chartsfy',
                                source_username: 'BlinkFan', created_at: '2026-01-01T00:00:00Z' });
  w.errors['linked_accounts.insert'] = { code: '23505', message: 'duplicate key value' };
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const st = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=c&state=${st}`, headers: {} }, w.res);

  check(/linked=chartsfy/.test(w.redirects.at(-1) || ''),
        'a duplicate of your own row is success, not an error',
        w.redirects.at(-1));
  // THE CASE IS DECIDED ON CASE-INSENSITIVE EQUALITY, because the unique index
  // is on lower(source_username): the stored row reads 'BlinkFan' and the
  // profile answers 'blinkfan'. A strict compare would call the fan's own
  // account somebody else's and hand back "already linked to another profile".
  check(w.rows.linked_accounts.length === 1 &&
        w.rows.linked_accounts[0].created_at === '2026-01-01T00:00:00Z',
        'and the existing row is left alone, so the since anchor does not move',
        JSON.stringify(w.rows.linked_accounts));
  check(w.rows.chartsfy_tokens.length === 1,
        'while the tokens are refreshed as usual', `rows=${w.rows.chartsfy_tokens.length}`);
}

// ── 4b-iii. the account belongs to someone else ────────────────────────────
console.log("\n--- 4b-iii. someone else's Chartsfy account");
{
  const w = makeWorld();
  // Same unique violation, but the row behind it is another profile's. The
  // index is GLOBAL — one scrobble account can only ever belong to one profile
  // — so this is a real outcome, not a hypothetical.
  w.rows.linked_accounts.push({ app_user_id: 'uid-OTHER', source: 'chartsfy',
                                source_username: 'blinkfan' });
  w.errors['linked_accounts.insert'] = { code: '23505', message: 'duplicate key value' };
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const st = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=c&state=${st}`, headers: {} }, w.res);

  check(/error=chartsfy_already_linked/.test(w.redirects.at(-1) || ''),
        'the fan is told the account is taken, not told it worked',
        w.redirects.at(-1));
  // THE TOKENS GO BACK. Keeping them would let the cron read that one Chartsfy
  // account's plays for BOTH fans — the same plays counted twice under two
  // profiles, which is the fault the global unique index exists to prevent.
  check(w.rows.chartsfy_tokens.length === 0,
        'and the authorization we just stored is given back',
        `rows=${w.rows.chartsfy_tokens.length}`);
  // Only this fan's rows are read on the way there: no scan of the table, no
  // LIKE pattern to get wrong, and nothing of another fan's in memory.
  const look = w.queries.find(q => q.table === 'linked_accounts' && q.op === 'select');
  check(look?.filters?.app_user_id === 'uid-1',
        "and the lookup is scoped to the fan, not to the whole table",
        JSON.stringify(look?.filters || null));
  check(w.rows.linked_accounts.length === 1 &&
        w.rows.linked_accounts[0].app_user_id === 'uid-OTHER',
        "while the other profile's row is untouched",
        JSON.stringify(w.rows.linked_accounts));
}

// ── 4c. the counting gate ──────────────────────────────────────────────────
console.log('\n--- 4c. CHARTSFY_ENABLED');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  const g = mod.chartsfyCountingEnabled;
  check(typeof g === 'function', 'the gate is exported, so the cron and any probe share ONE rule');
  // THE DIRECTION HAS NOW FLIPPED TWICE, AND THE PRINCIPLE HAS NOT.
  //   - off by default until 2026-12-16, while the overlap was unmeasured;
  //   - ON from 2026-12-16, on one account's zero-coincidence measurement and
  //     the owner's "turn it on while the blast radius is a single row";
  //   - OFF again from 2026-12-26, because the blast radius stopped being a
  //     single row: a refresh read EIGHT Chartsfy accounts across FIVE board
  //     rows, so six belong to four fans nobody has measured. The owner's
  //     words: "run it across the other four fans but don't make it live yet".
  //   - ON again from 2026-12-27, because the dedup retired that condition
  //     rather than satisfying it. `dropExtensionTwins()` removes a Chartsfy
  //     play the extension already carried, per fan, per run, so an unmeasured
  //     fan cannot double count. The owner's words: "if we can easily detect
  //     the duplicates, then yes push it live".
  //
  // What survives every flip, and is the thing worth testing: the gate is an
  // ALLOWLIST of recognised words rather than a truthiness test, and the words
  // it recognises are the ones matching the DECIDED state -- so a typo in
  // Vercel's free-text box fails to the decision instead of silently reversing
  // it. Both halves are asserted below, and the decision itself is stated as a
  // single constant so the next flip is one edit rather than nine.
  const DECIDED_ON = true;    // 2026-12-27: live, because the dedup makes an unmeasured fan safe
  check(g({}) === DECIDED_ON, `unset means ${DECIDED_ON ? 'ON' : 'OFF'}`, String(g({})));
  check(g({ CHARTSFY_ENABLED: '' }) === DECIDED_ON, 'and so does empty');
  // BOTH WORD LISTS MUST WORK WHICHEVER WAY THE DEFAULT POINTS, because the
  // switch somebody reaches for when the numbers look wrong is whichever one
  // is not the default.
  check(g({ CHARTSFY_ENABLED: '1' }) === true, '"1" turns it ON');
  check(g({ CHARTSFY_ENABLED: 'TRUE' }) === true, 'and "TRUE", whatever case');
  check(g({ CHARTSFY_ENABLED: 'yes' }) === true, 'and "yes"');
  check(g({ CHARTSFY_ENABLED: '0' }) === false, '"0" turns it OFF');
  check(g({ CHARTSFY_ENABLED: 'false' }) === false, 'and "false" -- the string, which is truthy in JS',
        String(g({ CHARTSFY_ENABLED: 'false' })));
  check(g({ CHARTSFY_ENABLED: 'OFF' }) === false, 'and "OFF", whatever case');
  // THE TYPO CASE IS THE WHOLE POINT OF THE ALLOWLIST. "disabled" or "nope" in
  // a box named CHARTSFY_ENABLED is a plausible thing to type, and it must not
  // move the gate off the decision in either direction.
  check(g({ CHARTSFY_ENABLED: 'disabled' }) === DECIDED_ON,
        'and anything unrecognised reads as the decided state, never the other one',
        String(g({ CHARTSFY_ENABLED: 'disabled' })));
  check(g({ CHARTSFY_ENABLED: 'enabled' }) === DECIDED_ON,
        'which holds for a plausible ON typo too, not just an OFF one',
        String(g({ CHARTSFY_ENABLED: 'enabled' })));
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

// ── 7. a profile failure must FAIL the link ────────────────────────────────
// THIS REVERSES WHAT THIS SECTION USED TO ASSERT, and the reversal is the
// point. It used to require the opposite -- tokens kept, link succeeded -- on
// the reasoning that a display name is cosmetic and burning a working
// authorization over a nameplate is wasteful. That was true while a fan could
// hold ONE Chartsfy account.
//
// A Chartsfy account carries exactly one Last.fm (or Apple) account, so a fan
// with two handles links two, and the username is then the only thing that
// tells their rows apart. A nameless row cannot be attributed, cannot be
// removed from the account page, and a second nameless link is
// indistinguishable from the first. The name stopped being cosmetic the moment
// the table went from one row per fan to one row per account.
console.log('\n--- 7. the profile call fails');
{
  const w = makeWorld({ profileResponse: { ok: false, status: 500, json: {} } });
  const mod = await loadHandler(w);
  await mod.default({ method: 'POST', url: '/api/chartsfy-auth',
                      headers: { authorization: 'Bearer good-session' }, body: {} }, w.res);
  const state = new URL(w.res.payload.url).searchParams.get('state');
  await mod.default({ method: 'GET', url: `/api/chartsfy-auth?code=code-4&state=${state}`, headers: {} }, w.res);
  check(w.rows.chartsfy_tokens.length === 0,
        'NO nameless row is stored -- a row nobody can attribute is worse than none',
        `rows=${w.rows.chartsfy_tokens.length}`);
  check(/error=chartsfy_no_profile/.test(w.redirects.at(-1) || ''),
        'and the fan is told to try again, naming the reason',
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
  // THE RUNNING BUILD'S OWN READING OF THE GATE. CHARTSFY_ENABLED is an env
  // var, a new one needs a commit rather than a redeploy to take effect, and
  // the Vercel settings page says what was saved, not what is running -- the
  // same gap that produced the wrong `%20` deploy claim.
  //
  // COMPARED AGAINST THE GATE ITSELF, not against a hardcoded word. This used
  // to assert `counting=off` because the default was off; the default flipped
  // on 2026-12-16 and the assertion failed for being a stale literal rather
  // than because anything was wrong. What has to hold in either direction is
  // that the line REPORTS THE RUNNING BUILD -- a preview that says one thing
  // while the cron does another is the whole fault this check exists for.
  const expected = mod.chartsfyCountingEnabled(process.env) ? 'ON' : 'off';
  check(new RegExp(`\ncounting=${expected}$`).test(body),
        `and says which way THIS build reads the counting gate (expected ${expected})`,
        (body.match(/counting=\w+/) || ['(absent)'])[0]);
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
  // TWO accounts on one fan, deliberately. With a single-row fixture a reader
  // that had lost its account filter would still be handed the right row and
  // every assertion below would pass -- the bug is only visible when there is
  // another row it could have taken instead.
  const sbRows = new Map([
    ['blinkfan', { app_user_id: 'uid-1', chartsfy_username: 'blinkfan',
      access_token: 'at_old',
      access_expires_at: new Date(Date.now() - 1000).toISOString(),  // expired
      refresh_token: 'rt_old' }],
    ['otherfan', { app_user_id: 'uid-1', chartsfy_username: 'otherfan',
      access_token: 'at_other', refresh_token: 'rt_other',
      access_expires_at: new Date(Date.now() + 3600_000).toISOString() }],
  ]);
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
  const updates = [];
  const sb = sbFor(sbRows, { onUpdate: (cols) => updates.push(cols) });

  const mod = await loadHandler(w);
  const items = await mod.fetchChartsfyPlays({
    sb, redis, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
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
  check(sbRows.get('blinkfan').refresh_token === 'rt_new',
        'the NEW refresh token is stored, not the spent one',
        sbRows.get('blinkfan').refresh_token);
  check(sbRows.get('blinkfan').access_token === 'at_new', 'and the new access token');
  check(redis.store.size === 0, 'the refresh lock is released afterwards');

  // WHICH ACCOUNT, asserted on the QUERY and not on the row. Both of these
  // have to be there: the fan alone matches two rows, and the account alone
  // would match another fan's identically named link.
  check(sb.filters.some(([c, v]) => c === 'app_user_id' && v === 'uid-1'),
        'the read is filtered by the fan', JSON.stringify(sb.filters));
  check(sb.filters.some(([c, v]) => c === 'chartsfy_username' && v === 'blinkfan'),
        'AND by the Chartsfy account -- not "the first row for this fan"',
        JSON.stringify(sb.filters));
  // A rotated token written back without the account filter overwrites the
  // fan's OTHER account with this one's credentials: the second link then
  // presents a token minted for the first, and Chartsfy answers for the wrong
  // Last.fm account while looking perfectly healthy.
  check(updates.length === 1 && updates[0].some(([c, v]) => c === 'chartsfy_username' && v === 'blinkfan'),
        'and the rotated token is written back to that account only',
        JSON.stringify(updates));
  check(sbRows.get('otherfan').refresh_token === 'rt_other',
        'the fan\'s other account is untouched', sbRows.get('otherfan').refresh_token);
}

console.log('\n--- 8d. a read that does not say which account');
{
  // The cron passes acct.username; if that ever arrives empty the honest
  // answer is UNREAD. Falling back to "the first row for this fan" would read
  // one Last.fm account's plays and file them under the other, silently --
  // and under a fan with one account it would even look correct, which is how
  // such a fallback survives review.
  const w = makeWorld();
  const sb = sbFor({ app_user_id: 'uid-1', chartsfy_username: 'blinkfan',
    access_token: 'at_ok', refresh_token: 'rt',
    access_expires_at: new Date(Date.now() + 3600_000).toISOString() });
  let fetched = 0;
  w.fetch = async () => { fetched++; return { ok: true, status: 200, json: async () => ({ items: [], nextCursor: null }) }; };
  const mod = await loadHandler(w);
  const out = await mod.fetchChartsfyPlays({ sb, redis: { async set() { return 'OK'; }, async del() {} },
    appUserId: 'uid-1', fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });
  check(out === null, 'it reads as UNREAD rather than guessing an account', String(out));
  check(fetched === 0, 'and asks Chartsfy nothing', `fetches=${fetched}`);
}

console.log('\n--- 8b. a refresh that returns no new refresh token');
{
  const row = { app_user_id: 'uid-1', chartsfy_username: 'blinkfan', access_token: 'at_old',
                access_expires_at: new Date(Date.now() - 1000).toISOString(),
                refresh_token: 'rt_keep' };
  const w = makeWorld();
  w.fetch = async (url) => String(url).includes('/oauth/token')
    ? { ok: true, status: 200, json: async () => ({ access_token: 'at_new', expires_in: 3600 }) }
    : { ok: true, status: 200, json: async () => ({ items: [], nextCursor: null }) };
  const redis = { store: new Map(),
    async set(k, v, o) { if (o?.nx && this.store.has(k)) return null; this.store.set(k, v); return 'OK'; },
    async del(k) { this.store.delete(k); } };
  const sb = sbFor(row);
  const mod = await loadHandler(w);
  await mod.fetchChartsfyPlays({ sb, redis, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
    fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });
  // Writing null over a working refresh token would end the link silently.
  check(row.refresh_token === 'rt_keep', 'the working one is kept, not overwritten with null',
        String(row.refresh_token));
}

console.log('\n--- 8c. a page that fails');
{
  const row = { app_user_id: 'uid-1', chartsfy_username: 'blinkfan', access_token: 'at_ok',
                access_expires_at: new Date(Date.now() + 3600_000).toISOString(),
                refresh_token: 'rt' };
  const w = makeWorld();
  let n = 0;
  w.fetch = async () => ++n === 1
    ? { ok: true, status: 200, json: async () => ({ items: [{ track: 'JUMP', artist: 'BLACKPINK', playedAt: 'x' }], nextCursor: 'c2' }) }
    : { ok: false, status: 500, json: async () => ({}) };
  const redis = { store: new Map(), async set() { return 'OK'; }, async del() {} };
  const sb = sbFor(row);
  const mod = await loadHandler(w);
  const out = await mod.fetchChartsfyPlays({ sb, redis, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
    fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z' });
  // A PARTIAL LIST MUST NOT COME BACK AS A LIST. One page of a fan's week
  // returned as [..] is indistinguishable from a quiet week, and would publish
  // an under-count as though it were measured -- the same rule the Stats.fm
  // and ListenBrainz branches already follow with sourcesComplete.
  check(out === null, 'the fan reads as UNREAD, not as a short week', String(out));

  // ── THE SAFETY ABOVE IS NOW OPTIONAL, SO BOTH SIDES OF THE SWITCH ARE
  // PINNED. `allowPartial` was added for the depth probe, which has to tell a
  // deep history from an empty one — and null collapses those two into one
  // answer. The hazard it creates is the cron picking it up: `plays` would
  // become an OBJECT where every caller expects an array, so `.filter` and
  // `.length` would quietly read undefined and the fan would count zero while
  // the run reported itself complete.
  //
  // RAN OUT OF PAGES ≠ A PAGE FAILED, and allowPartial only speaks for the
  // first. §8c above drives an HTTP 500 and still gets null WITH the flag set,
  // which is correct: a refused request says nothing about how much history
  // exists. Only an outstanding cursor does. Getting this fixture wrong is how
  // the check would have "passed" on the failure path and never exercised the
  // one it exists for.
  // AND THE FAILED PAGE STAYS NULL *WITH* THE FLAG SET. Found by mutation,
  // not by reasoning: making `if (!r.ok)` return a partial passed every other
  // check in this file, and it would have had the depth probe report a refused
  // request as "incomplete — here is a floor", i.e. an outage read as evidence
  // about how much history Chartsfy holds. Same conflation the flag exists to
  // undo, one level up.
  const outFlagged = await mod.fetchChartsfyPlays({ sb, redis, appUserId: 'uid-1',
    chartsfyUsername: 'blinkfan', fromISO: '2026-12-08T00:00:00Z', toISO: '2026-12-11T00:00:00Z',
    allowPartial: true });
  check(outFlagged === null,
        'a page that FAILED is unread even with allowPartial — only an outstanding cursor is a partial',
        JSON.stringify(outFlagged));

  const w2 = makeWorld();
  w2.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    items: [{ track: 'JUMP', artist: 'BLACKPINK', playedAt: '2026-06-14T10:00:00Z' }],
    nextCursor: 'always-more',
  }) });
  const mod2 = await loadHandler(w2);
  const partial = await mod2.fetchChartsfyPlays({ sb: sbFor(row), redis, appUserId: 'uid-1',
    chartsfyUsername: 'blinkfan', fromISO: '2026-06-01T00:00:00Z', toISO: '2026-07-01T00:00:00Z',
    maxPages: 3, allowPartial: true });
  check(partial && Array.isArray(partial.items) && partial.items.length === 3 && partial.complete === false,
        'allowPartial reports the overflow instead of hiding it, so depth is measurable',
        JSON.stringify(partial && { n: partial.items?.length, complete: partial.complete }));
  const partialNoFlag = await mod2.fetchChartsfyPlays({ sb: sbFor(row), redis, appUserId: 'uid-1',
    chartsfyUsername: 'blinkfan', fromISO: '2026-06-01T00:00:00Z', toISO: '2026-07-01T00:00:00Z',
    maxPages: 3 });
  check(partialNoFlag === null,
        'and the same overflow without the flag is still null, which is what the cron sees',
        String(partialNoFlag));
  // And the cron must never ask for it. A source assertion rather than a
  // behavioural one: the cron's call site is the thing that must not change,
  // and no fixture can notice a flag that is simply absent today.
  const cronSrc = await readFile(new URL('../../api/cron-scrobbles.js', import.meta.url), 'utf8');
  check(!/fetchChartsfyPlays\(\{[\s\S]{0,900}allowPartial/.test(cronSrc),
        'and the cron never passes it — a partial week must still read as unread there');
}

// ── library.read is OPT-IN, and the default must not have moved ─────────────
//
// The hazard this guards is not "the wide scope fails" -- that is loud, the
// fan sees a refusal on Chartsfy's own screen. It is the wide scope becoming
// the DEFAULT, which is silent: every ordinary fan is asked for a permission
// nothing reads, and the only symptom is a consent screen nobody compares.
console.log('\n--- 12. library.read is opt-in and the narrow default is intact');
{
  const w = makeWorld();
  const mod = await loadHandler(w);
  const { scopesFor, buildAuthorizeUrl } = mod;

  const NARROW = 'plays.read profile.read';
  // Spelled out rather than read back from the module: comparing the module's
  // constant against itself passes whatever it holds, which is exactly the
  // regression being guarded. The literal is the promise.
  check(scopesFor(undefined) === NARROW, 'unset means the narrow scope', scopesFor(undefined));
  check(scopesFor('') === NARROW, 'and so does empty');
  check(scopesFor('nonsense') === NARROW, 'and so does anything unrecognised — a typo cannot widen it',
        scopesFor('nonsense'));
  check(scopesFor('library') === `${NARROW} library.read`, 'only "library" widens it, and only by library.read',
        scopesFor('library'));
  check(scopesFor('LIBRARY') === `${NARROW} library.read`, 'case-insensitively');

  // EVERY EXISTING CALLER IS UNCHANGED. buildAuthorizeUrl gained a parameter
  // with a default; a caller that omits it must produce byte-identical output,
  // or the opt-in has quietly become the default by the back door.
  const narrowUrl = new URL(buildAuthorizeUrl({ clientId: 'c', state: 's', challenge: 'ch' }));
  check(narrowUrl.searchParams.get('scope') === NARROW,
        'buildAuthorizeUrl with no scopes still asks for the narrow pair',
        narrowUrl.searchParams.get('scope'));

  const wideRaw = buildAuthorizeUrl({ clientId: 'c', state: 's', challenge: 'ch', scopes: scopesFor('library') });
  check(new URL(wideRaw).searchParams.get('scope') === `${NARROW} library.read`,
        'and with the opt-in it carries all three');
  // THE %20 RULE APPLIES TO THE THIRD SCOPE TOO. A server running a bare
  // decodeURIComponent reads "plays.read+profile.read+library.read" and matches
  // nothing -- the 2026-12-11 fault, which a two-scope fixture would still
  // catch but a three-scope one is what ships.
  check(!/scope=[^&]*\+/.test(wideRaw), 'encoded with %20 and never +, the third scope included',
        (wideRaw.match(/scope=[^&]*/) || [''])[0]);
  check(/scope=plays\.read%20profile\.read%20library\.read/.test(wideRaw), 'spelled exactly as Chartsfy documents it');
}

// The page half cannot be imported, so it is asserted in source — and what is
// asserted is that the flag GATES it, not merely that the flag is mentioned.
console.log('\n--- 12b. the page asks for the wider scope only behind the flag');
{
  const pageSrc = (await readFile(new URL('../../index.html', import.meta.url), 'utf8'))
    // Comments are stripped first: this file explains the flag in prose two
    // lines above the code, and an unstripped search matches the explanation.
    // The same trap that made test_today_server_floor fail on correct code.
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const block = (pageSrc.match(/fetch\('\/api\/chartsfy-auth'[\s\S]{0,400}/) || [''])[0];
  check(block.length > 100, 'found the connect call', String(block.length));
  // WHERE the flag comes from is owned by test_chartsfy_library_flag.mjs, in a
  // browser, because the first version read location.search at click time and
  // every source check here passed while the value had already been deleted by
  // the router. What is asserted here is only that this handler takes the
  // parse-time capture.
  // Read from the whole function, not from `block`: that window starts AT the
  // fetch call and the assignment sits above it, so the first version of this
  // check failed on correct code.
  const fn = (pageSrc.match(/async function connectChartsfy\(\)[\s\S]{0,2200}?\n\}/) || [''])[0];
  check(/const wantLibrary = window\.__CFY_LIB === 1;/.test(fn), 'the flag comes from the parse-time capture');
  check(/wantLibrary\s*\?\s*\{\s*scopes:\s*'library'\s*\}\s*:\s*\{\s*\}/.test(block),
        'and the body carries scopes ONLY when the flag is set — an unconditional one would widen every link');
  check(!/body:\s*JSON\.stringify\(\{\s*scopes:/.test(block),
        'so the request is not hardcoded to the wide scope');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
