// The Chartsfy branch of refreshUser, against the real module.
//
// Every other cron harness stubs fetchChartsfyPlays to null, so none of them
// ever enters this branch. This one scripts it instead, because the branch
// carries a decision that is invisible from the outside and easy to undo:
//
//   CHARTSFY CONTRIBUTES TO THE DAY AND THE WEEK, AND NEVER TO ALL-TIME.
//
// The 2026-12-03 rule is that a newly linked source counts only from the
// moment it was linked, so a Chartsfy lifetime figure added on top of
// Last.fm's frozen one would double count. Adding a line that sums its plays
// into totalPlays is three obvious-looking characters and produces a
// completely reasonable-looking number, which is exactly the shape of change
// this file exists to fail.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays } from './chartsfy-auth.js';`,
];
let built = src;
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     api/cron-scrobbles.js changed its imports; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}

// SCRIPTABLE, unlike the null stub the other harnesses use — the whole point
// here is to get inside the branch.
const STORE = new Map();
const prelude = `
const fetchChartsfyPlays = async (args) => globalThis.__cfy(args);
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
const dir = mkdtempSync(join(tmpdir(), 'bu-cfy-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

delete process.env.CRON_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
globalThis.__store = STORE;

const mod = await import('file://' + modPath);
check(typeof mod.refreshUser === 'function', 'harness built the real module');

const JUMP = 'jump';
const entry = (plays) => {
  globalThis.__cfy = async () => plays;
  return { username: 'cfyfan', displayName: 'cfyfan', appUserId: 'uid-1',
           linkedAccounts: [{ type: 'chartsfy', username: 'blinkfan' }], scores: {} };
};

// A play right now is inside today's window whatever hour the test runs at;
// one stamped 23:00 UTC YESTERDAY never is. The week bucket counts everything
// the fetch returned, because the fetch is the thing given the week's bounds —
// so these two are deterministic on any weekday, which a "three days ago"
// fixture would not be (on a Monday it falls out of the week entirely).
const now = new Date();
const yesterday2300 = new Date(Date.UTC(
  now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 23, 0, 0)).toISOString();

const play = (track, at, artist = 'BLACKPINK') => ({ track, artist, playedAt: at });

console.log('\n--- 1. plays land in the day and the week');
{
  const e = entry([
    play('JUMP', now.toISOString()),
    play('JUMP', yesterday2300),
  ]);
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test');
  check(r?.scores?.[`daily_${JUMP}`] === 1, 'the play from today counts once today',
        `daily_${JUMP}=${r?.scores?.[`daily_${JUMP}`]}`);
  check(r?.scores?.[`weekly_${JUMP}`] === 2, 'and both count toward the week',
        `weekly_${JUMP}=${r?.scores?.[`weekly_${JUMP}`]}`);
  // THE TRIPWIRE. If this ever fails, somebody has summed Chartsfy into the
  // all-time figure — read the header before "fixing" it.
  check(!r?.scores?.[`overall_${JUMP}`], 'and NOTHING reaches all-time',
        `overall_${JUMP}=${r?.scores?.[`overall_${JUMP}`]}`);
}

console.log('\n--- 2. it goes through the same matcher as every other path');
{
  const e = entry([
    play('JUMP', now.toISOString()),
    // Excluded everywhere else since 2026-11-29. A Chartsfy fan counting it
    // would mean the same number meaning two different things depending on
    // how a fan listens, which is the fault test_artist_credit_parity exists
    // to prevent.
    play('DDU-DU DDU-DU (Remix)', now.toISOString()),
    // A release suffix is the SAME recording and must still count — the rule
    // that the remix exclusion is easy to over-apply and break.
    play('Power Trip (from GTAVI: The Album)', now.toISOString(), 'JENNIE'),
  ]);
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test');
  check(r?.scores?.[`daily_${JUMP}`] === 1, 'the tracked song counts');
  check(!r?.scores?.daily_ddududu, 'the remix does not', `daily_ddududu=${r?.scores?.daily_ddududu}`);
  check(r?.scores?.daily_powertrip === 1, 'and a release suffix still does',
        `daily_powertrip=${r?.scores?.daily_powertrip}`);
}

// `sourcesComplete` never leaves refreshUser, so these two assert its only
// OBSERVABLE consequence instead: a baseline is banked on a clean run and
// withheld on an incomplete one. The first attempt read `r.sourcesComplete`,
// which is undefined either way — §4 passed vacuously while §3 failed, which
// is how a check that cannot distinguish the two cases announces itself.
console.log('\n--- 3. an unread fan is not a quiet fan');
{
  // null is what fetchChartsfyPlays returns for an expired link, a failed
  // page or a partial walk. Counted as zero it would publish an under-count
  // as though it had been measured, and bank that zero as permanent credit.
  const e = entry(null);
  const baseCache = {};
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test', baseCache);
  check(!r?.scores?.[`daily_${JUMP}`], 'nothing is counted',
        `daily_${JUMP}=${r?.scores?.[`daily_${JUMP}`]}`);
  check(!baseCache.cfyfan, 'and NO baseline is banked from an incomplete run',
        `baseCache=${JSON.stringify(baseCache)}`);
}

console.log('\n--- 4. an empty week IS an answer');
{
  // The other half of the same rule: [] means "played nothing", which is a
  // measurement, and must NOT hold the run back.
  const e = entry([]);
  const baseCache = {};
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test', baseCache);
  check(!r?.scores?.[`daily_${JUMP}`], 'still nothing counted');
  check(!!baseCache.cfyfan, 'and the baseline IS banked — [] is not a failure',
        `baseCache=${JSON.stringify(Object.keys(baseCache))}`);
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
