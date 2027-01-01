// DO TWO SCROBBLERS COUNT THE SAME PLAYS TWICE?
//
// Run: node .github/scripts/test_source_overlap.mjs
//
// WHY THIS EXISTS, TODAY. Last.fm went Pro-only on 2026-12-01 and we asked the
// board to add a second scrobbler. 157 of 213 rows were Last.fm ONLY
// (probe-source-overlap.yml, 2026-12-03), so the population holding two
// sources is about to grow from 15 toward most of the board. If two sources
// are added together, every one of those fans' all-time figures inflates the
// day they switch -- and an inflated number FLATTERS, which this repo has
// learned is the direction nobody reports.
//
// WHY A TEST RATHER THAN A PROBE. probe-source-overlap.yml can count the
// exposure but cannot read the split: /api/redis-report?account= returns only
// timestamps, so getting Last.fm's per-track contribution out of production
// would mean widening a diagnostic to print fans' play counts into a public
// log. The behaviour is deterministic, so asking the module directly is both
// exact and private: feed one fan two sources that each report the same plays
// and read what comes out.
//
// WHAT WOULD BE RIGHT IS NOT OBVIOUS, AND THIS FILE DOES NOT DECIDE IT.
// Which source wins is a campaign-rules question. The test pins what the code
// ACTUALLY does, so the behaviour is written down and a change to it has to be
// deliberate rather than accidental.
//
// Built against the real module with only its npm imports stubbed.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = '.github/../api/cron-scrobbles.js';
const src = readFileSync(SRC, 'utf8');

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

// Same harness shape as test_dead_account_isolation: strip the two npm imports
// and assert they were really found, so a renamed import cannot leave us
// silently testing a module that was never built.
const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
];
let built = src;
// The staged copy lives in /tmp, so './artist_credit.js' would resolve to
// /tmp/artist_credit.js. Repointed at the real module rather than stubbed:
// it is the project's one artist-credit rule and a stub would make this
// harness assert against a copy of it.
{
  const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!built.includes(__ac)) {
    console.log('FAIL harness: api/cron-scrobbles.js no longer imports artist_credit.js that way.');
    console.log('     Fix this staging rather than letting the file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(__ac, __ac.replace("'./artist_credit.js'", "\"/home/user/BLACKPINK-PROJECT-/api/artist_credit.js\""));
}
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     The import lines in api/cron-scrobbles.js have changed; fix IMPORTS above');
  console.log('     rather than letting this file test a module it never built.');
  process.exit(1);
}

const STORE = new Map();
const prelude = `
// Chartsfy is a sibling MODULE, not an npm package, so it is stubbed like the
// other two or the staged copy cannot resolve it. null means "unread", which
// marks a run incomplete rather than publishing a silent zero.
const fetchChartsfyPlays = async () => null;
// THE COUNTING GATE IS STUBBED OPEN HERE ON PURPOSE. Production defaults it
// closed, and a closed gate skips the Chartsfy branch entirely -- so stubbing
// it closed would let every assertion in this file about that branch pass by
// never reaching it. A gate must never be the reason a test is green.
const chartsfyCountingEnabled = () => true;
const Redis = { fromEnv: () => ({
  get:  async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set:  async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del:  async k => { globalThis.__store.delete(k); return 1; },
}) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
`;
built = prelude + built + `
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
export { refreshUser };
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-overlap-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

process.env.LASTFM_RATE_PER_SEC = '200';
process.env.SCROBBLE_RUN_BUDGET_MS = '600000';
delete process.env.CRON_SECRET;
globalThis.__store = STORE;

const mod = await import('file://' + modPath);
check(typeof mod.refreshUser === 'function', 'harness built the real module');

const TRACKS = mod.TRACKS;
const JUMP = 'jump';
// The SAME number from both services, which is the whole design of the test:
// one fan, one Spotify account, both scrobblers having seen the identical
// plays. Whatever the right answer is, it is not 2N.
const PLAYS = 1000;

// Last.fm answers PLAYS for every track; /api/statsfm answers PLAYS too.
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/api/statsfm')) {
    const tracks = {};
    for (const t of TRACKS) tracks[t.id] = PLAYS;
    // Shape per api/statsfm.js: `tracks` is top/tracks?range=lifetime.
    return { ok: true, json: async () => ({
      ok: true, tracks, today: {}, week: {}, artistPlays: PLAYS, playcount: PLAYS,
    }) };
  }
  const q = new URL(u).searchParams;
  const method = q.get('method');
  const body =
    method === 'user.getInfo'   ? { user: { playcount: '50000' } } :
    method === 'artist.getInfo' ? { artist: { stats: { userplaycount: String(PLAYS) } } } :
    method === 'track.getInfo'  ? { track: { userplaycount: String(PLAYS) } } :
    method === 'user.getRecentTracks' ? { recenttracks: { track: [], '@attr': { totalPages: '1' } } } :
    {};
  return { ok: true, json: async () => body };
};

const entryWith = accts => ({
  username: 'overlapfan', displayName: 'overlapfan', linkedAccounts: accts, scores: {},
});
const lfm = u => ({ type: 'lastfm',  username: u });
const sfm = u => ({ type: 'statsfm', username: u });
const fresh = () => { STORE.clear(); };

// ── 1. EACH SOURCE ALONE, so there is a baseline to compare against ─────────
// Without these two the figure in section 2 could not be interpreted: 2000
// only means "doubled" if one source alone gives 1000.
console.log('--- each source on its own reports the plays once');
let lfmOnly, sfmOnly;
{
  fresh();
  const r = await mod.refreshUser(entryWith([lfm('fan')]), null, null, null, {}, 'example.test');
  lfmOnly = r?.scores?.[`overall_${JUMP}`];
  check(lfmOnly === PLAYS, 'Last.fm alone gives exactly the plays it reported',
        `overall_${JUMP}=${lfmOnly}, reported ${PLAYS}`);
}
{
  fresh();
  const r = await mod.refreshUser(entryWith([sfm('fan')]), null, null, null, {}, 'example.test');
  sfmOnly = r?.scores?.[`overall_${JUMP}`];
  check(sfmOnly === PLAYS, 'Stats.fm alone gives exactly the plays it reported',
        `overall_${JUMP}=${sfmOnly}, reported ${PLAYS}`);
}

// ── 2. THE QUESTION ─────────────────────────────────────────────────────────
console.log('--- one fan, one Spotify account, both scrobblers linked');
{
  fresh();
  const r = await mod.refreshUser(
    entryWith([lfm('fan'), sfm('fan')]), null, null, null, {}, 'example.test');
  const both = r?.scores?.[`overall_${JUMP}`];
  const doubled = both === PLAYS * 2;
  console.log(`       Last.fm alone: ${lfmOnly}`);
  console.log(`       Stats.fm alone: ${sfmOnly}`);
  console.log(`       both linked:    ${both}`);
  // THIS IS THE DOCUMENTED BEHAVIOUR, NOT AN ENDORSEMENT OF IT. The assertion
  // is written to the measured answer so that a future change has to be
  // deliberate; if somebody adds a dedup, this is the line that will tell them
  // they changed fans' visible numbers, and it should be updated on purpose.
  check(both === PLAYS * 2,
        'the two lifetime figures are ADDED — the same plays count twice',
        `${lfmOnly} + ${sfmOnly} = ${both}`);
  if (doubled) {
    console.log('');
    console.log('       So a fan who adds Stats.fm to a Spotify account that already');
    console.log('       scrobbles to Last.fm has their all-time inflated by whatever');
    console.log('       the two services both saw. In practice the overlap is partial,');
    console.log('       because Stats.fm lifetime covers only what it has imported —');
    console.log('       so expect somewhere between no change and a doubling, not a');
    console.log('       clean 2x. WHICH SOURCE SHOULD WIN IS A CAMPAIGN DECISION and');
    console.log('       is deliberately not made here.');
  }
}

// ── 3. THE EXTENSION IS THE CASE THAT IS *MEANT* TO ADD ─────────────────────
// Its plays are sent to blinksunited precisely because Last.fm filtered them
// out, so they are not also on the Last.fm account. The source says so, and it
// is the one combination where summing is correct — pinned here so a future
// dedup cannot be applied indiscriminately to every source pair.
console.log('--- the extension is a different case and SHOULD add');
{
  const note = src.includes('they are not also on the linked Last.fm account');
  check(note,
        'the extension\'s non-overlap is still reasoned about in the source',
        note ? 'comment present' : 'the justifying comment has gone — re-check before deduping');
  // The companion assertion here used to be "and no such claim is made for
  // Stats.fm", a tripwire reading: if this starts failing, somebody has
  // justified the Stats.fm sum, go and read it. It fired when windowing
  // landed, which is the tripwire working. It is replaced by §4, which tests
  // the justification instead of asserting its absence.
}

// ── 4. WINDOWING: THE SECOND SOURCE COUNTS ONLY FROM WHEN IT WAS CONNECTED ──
//
// The fix for §2. With an anchor, Stats.fm is asked for "plays since this fan
// connected" instead of "plays ever", so it cannot re-count what Last.fm's
// frozen all-time already holds.
console.log('--- with a connect anchor, Stats.fm is asked for a window');
{
  fresh();
  let askedSince = null;
  const base = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/statsfm')) {
      askedSince = new URL(u, 'https://x.test').searchParams.get('since');
      const lifetime = {}, windowed = {};
      for (const t of TRACKS) { lifetime[t.id] = PLAYS; windowed[t.id] = 7; }
      // The endpoint answers BOTH, as the real one does. If the caller used
      // the lifetime figure the total would come out at PLAYS, not 7 — which
      // is what makes this check able to fail.
      return { ok: true, json: async () => ({ ok: true, tracks: lifetime, since: windowed, today: {}, week: {} }) };
    }
    return base(url);
  };
  const connectedAt = Date.now() - 30 * 86400000;
  const r = await mod.refreshUser(
    entryWith([lfm('fan'), { ...sfm('fan'), since: connectedAt }]),
    null, null, null, {}, 'example.test');
  const both = r?.scores?.[`overall_${JUMP}`];
  check(askedSince !== null, 'the endpoint is asked for a since window', `since=${askedSince}`);
  check(Math.abs(Number(askedSince) - connectedAt) < 2000,
        'and it is the fan\'s own connect time', `asked ${askedSince}, connected ${connectedAt}`);
  check(both === PLAYS + 7,
        'the total is Last.fm all-time + ONLY the windowed plays',
        `${PLAYS} + 7 expected, got ${both}`);
  check(both !== PLAYS * 2, 'and not the doubled figure §2 measured', `got ${both}`);
  globalThis.fetch = base;
}

// 4b. THE DANGEROUS CASE: the window was asked for and NOT answered. Falling
// back to the lifetime figure would silently restore the double count, on a
// throttled call, with nothing in any log. It must contribute nothing instead.
console.log('--- an unanswered window must NOT fall back to the lifetime figure');
{
  fresh();
  const base = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/statsfm')) {
      const lifetime = {};
      for (const t of TRACKS) lifetime[t.id] = PLAYS;
      // tracks present, `since` missing — exactly what a throttled window call
      // produces.
      return { ok: true, json: async () => ({ ok: true, tracks: lifetime, since: null, today: {}, week: {} }) };
    }
    return base(url);
  };
  const r = await mod.refreshUser(
    entryWith([lfm('fan'), { ...sfm('fan'), since: Date.now() - 30 * 86400000 }]),
    null, null, null, {}, 'example.test');
  const both = r?.scores?.[`overall_${JUMP}`];
  check(both === PLAYS,
        'Stats.fm contributes nothing when its window went unanswered',
        `expected ${PLAYS} (Last.fm alone), got ${both}`);
  check(both !== PLAYS * 2,
        'and specifically does not quietly use "plays ever" instead',
        `got ${both}`);
  globalThis.fetch = base;
}

// ── 5. NOBODY'S ALL-TIME DROPS BECAUSE THE RULE CHANGED ─────────────────────
//
// Windowing is right going forward and would shorten the badge of every fan
// who already had a second scrobbler linked: their Stats.fm goes from "plays
// ever" to "plays since you connected". The baseline holds the difference.
// This is the half that was chosen deliberately — nothing a fan already
// earned is taken away — so it is pinned rather than left to the comment.
console.log('--- an existing fan keeps the total they already had');
{
  fresh();
  const base0 = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/statsfm')) {
      const lifetime = {}, windowed = {};
      for (const t of TRACKS) { lifetime[t.id] = PLAYS; windowed[t.id] = 0; }
      return { ok: true, json: async () => ({ ok: true, tracks: lifetime, since: windowed, today: {}, week: {} }) };
    }
    return base0(url);
  };
  // What the board shows today: Last.fm 1,000 + Stats.fm lifetime 1,000, the
  // double-counted figure from §2.
  const published = {}; for (const t of TRACKS) published[`overall_${t.id}`] = PLAYS * 2;
  const accounts = [lfm('fan'), { ...sfm('fan'), since: Date.now() - 30 * 86400000 }];
  const entry = { ...entryWith(accounts), scores: published };
  const baseCache = {};

  const first = await mod.refreshUser(entry, null, null, null, {}, 'example.test', baseCache);
  check(first?.scores?.[`overall_${JUMP}`] === PLAYS * 2,
        'the first windowed refresh keeps the published figure exactly',
        `expected ${PLAYS * 2}, got ${first?.scores?.[`overall_${JUMP}`]}`);
  const key = Object.keys(baseCache)[0];
  check(!!key, 'and a baseline was recorded for the row', `keys=${Object.keys(baseCache)}`);
  check(baseCache[key]?.[JUMP] === PLAYS,
        'holding exactly the difference the rule change would have cost',
        `baseline=${baseCache[key]?.[JUMP]}, expected ${PLAYS}`);

  // NEW PLAYS STILL SHOW UP. A floor would have frozen this fan until their
  // real plays overtook the inflated number — months, for a heavy listener.
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/statsfm')) {
      const lifetime = {}, windowed = {};
      for (const t of TRACKS) { lifetime[t.id] = PLAYS; windowed[t.id] = 25; }
      return { ok: true, json: async () => ({ ok: true, tracks: lifetime, since: windowed, today: {}, week: {} }) };
    }
    return base0(url);
  };
  const second = await mod.refreshUser(entry, null, null, null, {}, 'example.test', baseCache);
  check(second?.scores?.[`overall_${JUMP}`] === PLAYS * 2 + 25,
        'and 25 new plays are added on top the very next run',
        `expected ${PLAYS * 2 + 25}, got ${second?.scores?.[`overall_${JUMP}`]}`);
  check(baseCache[key]?.[JUMP] === PLAYS,
        'the baseline is measured once and never re-measured',
        `baseline now ${baseCache[key]?.[JUMP]}`);
  globalThis.fetch = base0;
}

// 5b. A BASELINE MUST NOT BE BANKED FROM AN INCOMPLETE RUN. If Stats.fm did
// not answer, this run's total is short by whatever that account holds, and
// freezing the shortfall as credit would hand the fan a permanent bonus.
console.log('--- no baseline is taken from a run where a source went unanswered');
{
  fresh();
  const base0 = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/statsfm')) return { ok: false, status: 429, json: async () => ({}) };
    return base0(url);
  };
  const published = {}; for (const t of TRACKS) published[`overall_${t.id}`] = PLAYS * 2;
  const entry = {
    ...entryWith([lfm('fan'), { ...sfm('fan'), since: Date.now() - 30 * 86400000 }]),
    scores: published,
  };
  const baseCache = {};
  await mod.refreshUser(entry, null, null, null, {}, 'example.test', baseCache);
  check(Object.keys(baseCache).length === 0,
        'nothing is recorded, so the baseline waits for a clean run',
        `baseCache=${JSON.stringify(baseCache)}`);
  globalThis.fetch = base0;
}

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
