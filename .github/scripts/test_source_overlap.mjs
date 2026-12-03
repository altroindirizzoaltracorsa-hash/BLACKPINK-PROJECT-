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
];
let built = src;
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
const Redis = { fromEnv: () => ({
  get:  async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set:  async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del:  async k => { globalThis.__store.delete(k); return 1; },
}) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
`;
built = prelude + built + `
export { refreshUser, TRACKS };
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
  const sfmNote = /statsfm[\s\S]{0,4000}?not also on|overlap[\s\S]{0,200}statsfm/i.test(src);
  check(!sfmNote,
        'and no such claim is made for Stats.fm, which is why section 2 matters',
        'if this starts failing somebody has justified the Stats.fm sum — read it');
}

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
