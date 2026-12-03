// WHEN A FAN CONNECTED A SOURCE MUST BE STAMPED ONCE AND NEVER RESET.
//
// Run: node .github/scripts/test_link_since.mjs
//
// WHY IT EXISTS. Policy taken 2026-12-03: Last.fm's all-time stays frozen and
// whatever a fan connects afterwards is summed on top FROM THE MOMENT THEY
// CONNECTED IT -- and explicitly not from a blanket "today", because a fan who
// connected a scrobbler yesterday should get their Last.fm all-time plus what
// they have streamed since yesterday. That requires a per-account anchor.
//
// THE FAILURE THIS GUARDS IS SILENT AND TOTAL. api/leaderboard.js wrote
// `linkedAccounts: linkedAccounts || [...]`, taking the client's array exactly
// as submitted. index.html rebuilds that array from the signed-in profile on
// every visit, so:
//
//   · a `since` the CLIENT invented would read "today" every day, for
//     everybody, and no window would ever go back further than one visit
//   · a `since` the SERVER stamped would be wiped by the fan's next visit
//
// Either way every source looks newly connected forever, the windows collapse
// to nothing, and the all-time figures quietly stop growing. Nothing errors
// and nothing looks wrong in a log -- which is why it is pinned rather than
// left to a careful reading of the write.
//
// This drives the real handler with Redis stubbed, so it tests the write that
// actually runs rather than a restatement of it.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = 'api/leaderboard.js';
const src = readFileSync(SRC, 'utf8');

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
];
let built = src;
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log('FAIL harness: the import lines in api/leaderboard.js have changed.');
  console.log('     Fix IMPORTS rather than letting this file test a module it never built.');
  process.exit(1);
}

const STORE = new Map();
built = `
const Redis = { fromEnv: () => ({
  get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del: async k => { globalThis.__store.delete(k); return 1; },
  incr: async () => 1,
  expire: async () => 1,
}) };
// THE SUBMIT PATH REQUIRES A VERIFIED SIGN-IN, and a stub that threw here just
// produced 401 "Sign in required" with nothing written -- which the first run
// of this test reported as "since=undefined" on every check, i.e. as the stamp
// being absent rather than as the request never arriving. So: a real auth
// answer, and a linked_accounts row matching the handle, which is what the
// handler verifies before it writes anything.
// CHAINABLE, and awaitable at any depth. The first version returned a promise
// straight from .eq(), so the handler's best-effort user_daily_counts write
// (.select().eq().eq()) threw "eq is not a function" on every submit and
// printed a failure line under each check. It did not affect the result, which
// is the problem: a test whose output is full of real errors it has decided to
// ignore trains the reader to ignore the next one.
const createClient = () => {
  // THE MOCK HONOURS THE SELECT LIST, and it has to. While it returned every
  // field regardless, narrowing the handler's query back to
  // .select('source_username') still passed — so the one change that would
  // silently kill the created_at anchor in production (every fan quietly
  // re-anchored to "now", no error anywhere) was invisible here. A mock more
  // generous than the real client tests a database we do not have.
  const cols = (c) => String(c || '').split(',').map(x => x.trim()).filter(Boolean);
  const pick = (row, c) => {
    const want = cols(c);
    if (!want.length || want.includes('*')) return row;
    const out = {};
    for (const k of want) if (k in row) out[k] = row[k];
    return out;
  };
  const q = (table, selected) => {
    const o = {
      select: (c) => q(table, c), eq: () => q(table, selected), in: () => q(table, selected),
      order: () => q(table, selected), limit: () => q(table, selected),
      maybeSingle: () => q(table, selected), single: () => q(table, selected),
      upsert: () => q(table, selected), insert: () => q(table, selected),
      delete: () => q(table, selected),
      then: (resolve) => resolve({
        data: table === 'linked_accounts'
          ? (globalThis.__linked || [])
              .map(u => (typeof u === 'string'
                ? { source_username: u }
                : { source_username: u.username, source: u.source, created_at: u.created_at }))
              .map(row => pick(row, selected))
          : [],
        error: null,
      }),
    };
    return o;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    from: (t) => q(t, null),
    rpc: async () => ({ data: [], error: null }),
  };
};
` + built;

const dir = mkdtempSync(join(tmpdir(), 'bu-since-'));
const modPath = join(dir, 'leaderboard.mjs');
writeFileSync(modPath, built);
globalThis.__store = STORE;
// supabase() returns null unless both are set, and the handler then answers 503
// "Server not configured" before it writes anything — which is the second way
// this test reported "no stamp" when the request had simply not arrived. Dummy
// values: createClient is stubbed above, so nothing is contacted.
process.env.SUPABASE_URL = 'https://example.test';
process.env.SUPABASE_SERVICE_KEY = 'test-key';

const mod = await import('file://' + modPath);
const handler = mod.default;
check(typeof handler === 'function', 'harness built the real module');

const BOARD = 'bu_leaderboard_v1';
const reset = () => {
  STORE.clear();
  STORE.set(BOARD, { users: {}, banned: [] });
};

// A submit exactly as the badges page sends it: linkedAccounts rebuilt from the
// profile, carrying NO `since` of its own, which is the real-world shape.
async function submit(accounts, scores = {}) {
  let body = null, status = 200;
  const res = {
    setHeader() {}, status(s) { status = s; return this; },
    json(b) { body = b; return this; }, end() { return this; },
  };
  await handler({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    query: {},
    body: {
      username: 'overlapfan',
      displayName: 'overlapfan',
      linkedAccounts: accounts,
      avatar: '',
      scores,
      accessToken: 'test-token',
      // The client folds extension plays in itself on this page; saying so keeps
      // the handler off the extension branch, which is not what is under test.
      extensionIncluded: true,
      updatedAt: new Date().toISOString(),
    },
  }, res);
  return { body, status };
}
// Handles this signed-in account is allowed to submit. Set wide enough to
// cover every handle the sections below use, since the handler refuses a
// submission carrying none of them.
globalThis.__linked = ['overlapfan', 'fan', 'one', 'two', 'fresh'];

// Distinguishes "no entry written" from "entry written without a stamp" --
// which the first version of this file could not, and that is exactly how a
// 401 read as a missing stamp.
const stored = () => {
  const e = (STORE.get(BOARD)?.users || {})['overlapfan'];
  if (!e) throw new Error('no board entry was written — the submit was rejected, not unstamped');
  return e;
};
const sinceOf = (e, type, name) => (e?.linkedAccounts || [])
  .find(a => a.type === type && a.username === name)?.since;

const lfm = { type: 'lastfm', username: 'fan' };
const sfm = { type: 'statsfm', username: 'fan' };

// ── 1. A FIRST SUBMIT STAMPS IT ─────────────────────────────────────────────
console.log('--- a newly linked account is stamped on first submit');
{
  reset();
  const before = Date.now();
  await submit([lfm]);
  const after = Date.now();
  const s = sinceOf(stored(), 'lastfm', 'fan');
  check(Number.isFinite(s), 'the account carries a numeric `since`', `since=${s}`);
  check(s >= before && s <= after,
        'and it is stamped server-side, now — not taken from the client',
        `${before} <= ${s} <= ${after}`);
}

// ── 2. A LATER SUBMIT MUST NOT MOVE IT. THE WHOLE POINT. ────────────────────
console.log('--- a later visit does NOT reset it');
{
  reset();
  await submit([lfm]);
  const first = sinceOf(stored(), 'lastfm', 'fan');
  // Make the second submit land at a provably later millisecond, or "unchanged"
  // and "re-stamped" would be indistinguishable and this check would pass
  // against the bug.
  await new Promise(r => setTimeout(r, 25));
  const mid = Date.now();
  await submit([lfm]);
  const second = sinceOf(stored(), 'lastfm', 'fan');
  check(mid > first, 'time really moved between the two submits', `${first} -> mid ${mid}`);
  check(second === first,
        'the original connect time survives the fan re-opening the site',
        `${first} then ${second}`);
}

// ── 3. A SECOND SOURCE IS STAMPED AT ITS OWN MOMENT ─────────────────────────
// This is the case the policy is actually about: Last.fm linked long ago,
// Stats.fm added today, and they must NOT share an anchor.
console.log('--- a source added later gets its own, later anchor');
{
  reset();
  await submit([lfm]);
  const lfmSince = sinceOf(stored(), 'lastfm', 'fan');
  await new Promise(r => setTimeout(r, 25));
  await submit([lfm, sfm]);
  const e = stored();
  const lfmAfter = sinceOf(e, 'lastfm', 'fan');
  const sfmSince = sinceOf(e, 'statsfm', 'fan');
  check(lfmAfter === lfmSince, 'the old source keeps its original anchor',
        `${lfmSince} -> ${lfmAfter}`);
  check(Number.isFinite(sfmSince) && sfmSince > lfmSince,
        'and the new source is anchored LATER, not back-dated to the old one',
        `lastfm ${lfmSince} < statsfm ${sfmSince}`);
}

// ── 4. KEYED ON TYPE *AND* USERNAME ─────────────────────────────────────────
// A fan can hold two handles on one service, and two services can use the same
// handle. Keying on either half alone would hand one account the other's date.
console.log('--- two handles on one service, and one handle on two services');
{
  reset();
  await submit([{ type: 'lastfm', username: 'one' }, { type: 'statsfm', username: 'one' }]);
  const e1 = stored();
  const a = sinceOf(e1, 'lastfm', 'one');
  const b = sinceOf(e1, 'statsfm', 'one');
  check(Number.isFinite(a) && Number.isFinite(b),
        'the same handle on two services is stamped on both', `${a} / ${b}`);
  await new Promise(r => setTimeout(r, 25));
  await submit([
    { type: 'lastfm', username: 'one' },
    { type: 'statsfm', username: 'one' },
    { type: 'lastfm', username: 'two' },
  ]);
  const e2 = stored();
  check(sinceOf(e2, 'lastfm', 'one') === a && sinceOf(e2, 'statsfm', 'one') === b,
        'adding a second handle on a service leaves both originals alone',
        `${sinceOf(e2, 'lastfm', 'one')} / ${sinceOf(e2, 'statsfm', 'one')}`);
  check(sinceOf(e2, 'lastfm', 'two') > a,
        'and the second handle gets its own later anchor',
        `one=${a} two=${sinceOf(e2, 'lastfm', 'two')}`);
}

// ── 5. A CLIENT-SUPPLIED `since` MUST NOT WIN ───────────────────────────────
// index.html cannot know the real moment, so anything it sends is at best
// today's date. A stored anchor always beats it; with nothing stored, the
// server's own clock is used rather than a figure from the request body, so a
// submit cannot back-date itself to harvest a wider window.
console.log('--- a `since` in the request body cannot back-date an anchor');
{
  reset();
  await submit([lfm]);
  const real = sinceOf(stored(), 'lastfm', 'fan');
  await submit([{ ...lfm, since: 1 }]);
  check(sinceOf(stored(), 'lastfm', 'fan') === real,
        'a stored anchor beats a `since` sent by the client',
        `kept ${real}`);
  reset();
  const before = Date.now();
  await submit([{ type: 'statsfm', username: 'fresh', since: 1 }]);
  const s = sinceOf(stored(), 'statsfm', 'fresh');
  check(s >= before,
        'and with nothing stored the server clock wins, not the body',
        `since=${s}, body said 1`);
}

// ── 6. A JUNK STORED VALUE IS NOT PRESERVED AS IF IT WERE REAL ──────────────
// Rows written before this shipped have no `since` at all; a 0, a null or a
// string must be replaced rather than carried, or the window would start at
// the epoch and sweep in the fan's whole history — the double count again.
console.log('--- a null/0/string anchor is replaced, not carried');
{
  for (const junk of [null, 0, 'yesterday', NaN]) {
    reset();
    const b = STORE.get(BOARD);
    b.users['overlapfan'] = {
      username: 'overlapfan', displayName: 'overlapfan',
      linkedAccounts: [{ ...lfm, since: junk }], scores: {},
    };
    STORE.set(BOARD, b);
    const before = Date.now();
    await submit([lfm]);
    const s = sinceOf(stored(), 'lastfm', 'fan');
    check(Number.isFinite(s) && s >= before,
          `a stored since of ${JSON.stringify(junk)} is replaced with now`,
          `since=${s}`);
  }
}

// ── 7. THE REAL LINK DATE WINS OVER "NOW" ───────────────────────────────────
//
// linked_accounts.created_at has recorded the actual moment a fan linked a
// scrobbler since that table existed, and nothing was using it. It is what
// makes the anchor right for accounts linked BEFORE any of this shipped --
// the case that matters, because a fan who connected a scrobbler yesterday
// should get their Last.fm all-time plus what they streamed since yesterday,
// not since whenever their next submit happened to land.
console.log('--- the link date Supabase already holds beats "now"');
{
  reset();
  const yesterday = Date.now() - 24 * 3600 * 1000;
  globalThis.__linked = [
    { source: 'statsfm', username: 'fan', created_at: new Date(yesterday).toISOString() },
  ];
  const before = Date.now();
  await submit([{ type: 'statsfm', username: 'fan' }]);
  const s = sinceOf(stored(), 'statsfm', 'fan');
  check(Math.abs(s - yesterday) < 2000,
        'a first stamp uses the recorded link date, not the clock',
        `since=${s}, created_at=${yesterday}, now=${before}`);
  check(s < before - 3600 * 1000,
        'and it really is back-dated, so the window reaches yesterday',
        `${before - s}ms earlier`);
}

// 7b. BUT AN EXISTING ANCHOR IS NEVER REVISED. The figures have been summed
// against it; moving it earlier would widen the window while the row's
// baseline stays put, which inflates. Stability beats a truer date arriving
// afterwards, and this is the direction that silently flatters.
console.log('--- a stored anchor is not revised by a truer date arriving later');
{
  reset();
  globalThis.__linked = ['fan'];                 // no created_at on the first pass
  await submit([{ type: 'statsfm', username: 'fan' }]);
  const first = sinceOf(stored(), 'statsfm', 'fan');
  globalThis.__linked = [                        // now a much earlier date appears
    { source: 'statsfm', username: 'fan', created_at: new Date(Date.now() - 90 * 86400000).toISOString() },
  ];
  await submit([{ type: 'statsfm', username: 'fan' }]);
  const second = sinceOf(stored(), 'statsfm', 'fan');
  check(second === first,
        'the anchor stays where it was set, even against an earlier created_at',
        `${first} kept, not moved to ${new Date(Date.now() - 90 * 86400000).getTime()}`);
  globalThis.__linked = ['overlapfan', 'fan', 'one', 'two', 'fresh'];
}

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
