// DOES A TRACK IN `TRACKS` ACTUALLY COME OUT THE OTHER END?
//
// Run: node .github/scripts/test_published_score_fields.mjs
//
// WHAT WENT WRONG, 2026-12-16. FLOWER / SOLO / toxic till the end / Rockstar
// were added to TRACKS in api/cron-scrobbles.js and to the matchers, and the
// board still showed ZERO for all 213 fans on All Time and This Week, and
// zero on Today for everyone except the one fan who happened to have opened
// the site. Two separate faults, both silent:
//
//   1. THE ACCUMULATORS WERE HAND-WRITTEN AND STOPPED AT `ccety`.
//      Every source does `todayCounts[t.id] += n` over TRACKS. A key the
//      literal is missing makes that `undefined + n` = NaN, NaN survives
//      every later `+=`, and the publish line's `|| 0` turns it into a clean
//      ZERO. No throw. No log. No missing field. Just a song reading "nobody
//      played this" while the scrobbler reported real plays.
//
//   2. `overall_*` AND `weekly_*` WERE NEVER PUBLISHED FOR THOSE FOUR.
//      Three ~24-line hand-written field lists; only the `daily_` one was
//      updated. A field that is absent reads as 0 at every consumer.
//
// WHY NOTHING CAUGHT IT. Every existing check compares LISTS to LISTS --
// test_scrobbler_track_lists.mjs (five matchers), test_community_goal_ids.mjs
// (the goal sum), test_daily_count_columns.mjs (the Supabase columns). All of
// them passed, because every list did contain the four. Nothing asked the
// question this file asks: feed the module a fan who played the song and read
// what it publishes. A zero is indistinguishable from "never played it",
// which is why it took a fan reporting it from three accounts.
//
// So this is deliberately an END-TO-END check on the published object, not
// another list comparison. Built against the real module with only its npm
// imports and one sibling module stubbed.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = '.github/../api/cron-scrobbles.js';
const src = readFileSync(SRC, 'utf8');

let fails = [];
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); fails.push(label); }
};

// Assert the imports were really found. A renamed import that silently fails
// to strip leaves the staged copy unable to resolve, the module throws on
// load, and a harness that prints no FAIL lines reads exactly like a pass --
// which is how five harnesses tested nothing for a month (see CLAUDE.md).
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
  console.log('     Fix IMPORTS above rather than letting this file test a module it never built.');
  process.exit(1);
}

const STORE = new Map();
const prelude = `
const fetchChartsfyPlays = async () => null;
// Stubbed OPEN on purpose: production defaults this closed, and a closed gate
// would skip the Chartsfy branch entirely. A gate must never be why a test is green.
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
const dir = mkdtempSync(join(tmpdir(), 'bu-scorefields-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

process.env.LASTFM_RATE_PER_SEC = '200';
process.env.SCROBBLE_RUN_BUDGET_MS = '600000';
delete process.env.CRON_SECRET;
globalThis.__store = STORE;

const mod = await import('file://' + modPath);
check(typeof mod.refreshUser === 'function', 'harness built the real module');
const TRACKS = mod.TRACKS;
check(TRACKS.length > 0, `TRACKS carries ${TRACKS.length} songs`);

// One source that reports the SAME plays for every tracked song, on all three
// windows. Any song that comes back 0 is therefore the pipeline dropping it,
// never the fixture being thin -- which is the property that makes a zero
// here mean something.
const PLAYS = 777;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/api/statsfm')) {
    const per = {};
    for (const t of TRACKS) per[t.id] = PLAYS;
    return { ok: true, json: async () => ({
      ok: true,
      tracks: { ...per }, today: { ...per }, week: { ...per },
      artistPlays: PLAYS, playcount: PLAYS,
    }) };
  }
  return { ok: true, json: async () => ({}) };
};

const entry = {
  username: 'fieldfan', displayName: 'fieldfan',
  linkedAccounts: [{ type: 'statsfm', username: 'fieldfan' }],
  scores: {},
};

STORE.clear();
const res = await mod.refreshUser(entry, null, null, null, {}, 'example.test');
const scores = res?.scores || {};
check(res && typeof scores === 'object', 'refreshUser published a scores object');

// ── 1. EVERY TRACK HAS ALL THREE FIELDS ─────────────────────────────────────
// The half that caught `overall_*` and `weekly_*` being absent for four
// songs. An ABSENT field is not visibly different from a zero one at any
// consumer -- /leaderboard, the badges grid, the share card all read
// `s.overall_x || 0` -- so nothing downstream can report this for us.
console.log('\n--- every track is published on all three windows');
for (const prefix of ['overall', 'daily', 'weekly']) {
  const missing = TRACKS.map(t => t.id).filter(id => !(`${prefix}_${id}` in scores));
  check(missing.length === 0,
        `every track has a ${prefix}_* field`,
        missing.length ? `missing: ${missing.join(', ')}` : `${TRACKS.length} fields`);
}

// ── 2. AND THE FIELD CARRIES THE PLAYS, NOT A ZERO ──────────────────────────
// The half that catches the NaN. A hand-written accumulator missing a key
// publishes the field perfectly and fills it with 0, so section 1 alone would
// have passed against the broken code for `daily_*`.
console.log('\n--- and each one carries the plays the source reported');
for (const prefix of ['overall', 'daily', 'weekly']) {
  const zero = TRACKS.map(t => t.id).filter(id => !(Number(scores[`${prefix}_${id}`]) > 0));
  check(zero.length === 0,
        `no track publishes 0 on ${prefix}_* when the source reported ${PLAYS}`,
        zero.length ? `zero/absent: ${zero.join(', ')}` : `all ${TRACKS.length} non-zero`);
}

// ── 3. NaN NEVER REACHES THE BOARD ──────────────────────────────────────────
// Stated separately from "is it zero", because the two have different fixes
// and only this one says WHY. `|| 0` launders NaN into a plausible number, so
// by the time a human sees the board the evidence is gone.
console.log('\n--- no published figure is NaN');
{
  const bad = Object.entries(scores)
    .filter(([, v]) => typeof v === 'number' && Number.isNaN(v))
    .map(([k]) => k);
  check(bad.length === 0, 'every numeric score is a real number', bad.join(', '));
}

// ── 4. THE ACCUMULATORS ARE DERIVED, NOT WRITTEN OUT ────────────────────────
// A source assertion next to the behavioural one, because section 2 can only
// fail once a track is ALREADY broken in production. This fails the moment
// someone writes a literal back, which is one release earlier.
console.log('\n--- the counting objects are derived from TRACKS');
{
  check(/const zeroCounts = \(\) => Object\.fromEntries\(TRACKS\.map/.test(src),
        'zeroCounts() builds its keys from TRACKS');
  for (const name of ['totalPlays', 'todayCounts', 'weekCounts']) {
    check(new RegExp(`const ${name}\\s*=\\s*zeroCounts\\(\\);`).test(src),
          `${name} comes from zeroCounts()`);
  }
  // The literal that was wrong, caught by its SHAPE rather than its name: a
  // brace literal holding `jump: 0` together with one of the late tracks is
  // a hand-written copy of the whole list, whatever it is called.
  //
  // `srcZero()` is deliberately NOT caught and that is the point of matching
  // on a late track. It holds five keys on purpose -- the per-scrobbler split
  // for the personal history calendar -- and five is a subset somebody chose,
  // not a list that fell behind. It is also safe from the NaN: its two
  // fill sites ASSIGN (`row[k] = …`) rather than `+=`, so a missing key
  // cannot poison anything. (It IS inconsistent -- the Stats.fm row gets five
  // keys while the extension row gets all of TRACKS, because that site
  // assigns over TRACKS. That is a display question for the calendar, not
  // this bug, and it is written down here so the next reader knows it was
  // looked at rather than missed.)
  const m = src.match(/\{[^{}]*\bjump:\s*0\b[^{}]*\b(?:sunshowers|ccety|powertrip|lwm|sth):\s*0\b[^{}]*\}/);
  check(!m, 'no hand-written full-list zero literal survives in this file',
        m ? `found ${m[0].slice(0, 60)}… -- derive it from TRACKS instead` : '');
}

// ── 5. AND SO ARE THE PUBLISHED FIELDS ──────────────────────────────────────
console.log('\n--- the published score fields are derived from TRACKS');
for (const prefix of ['overall', 'daily', 'weekly']) {
  check(new RegExp(`\\.\\.\\.Object\\.fromEntries\\(TRACKS\\.map\\(t => \\[\\\`${prefix}_\\$\\{t\\.id\\}\\\``).test(src),
        `${prefix}_* is spread from TRACKS, not listed by hand`);
}

console.log(`\nFAILURES: ${fails.length}`);
for (const f of fails) console.log('  - ' + f);
process.exit(fails.length ? 1 : 0);
