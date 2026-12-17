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
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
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
// Scriptable too, and DEFAULTING OPEN. Production defaults it closed, so a
// stub that mirrored production would skip this branch and every assertion in
// this file would pass without the branch ever running.
const chartsfyCountingEnabled = () => globalThis.__cfyGate !== false;
const Redis = { fromEnv: () => ({
  get:  async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set:  async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del:  async k => { globalThis.__store.delete(k); return 1; },
}) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
`;
built = prelude + built + `
export { refreshUser, TRACKS, repairYesterdayChartsfy, storeChartsfyBaseline, CFY_REPAIR_WINDOW_S };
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
// Every call the branch made this section, so §6 can read what it was asked
// for rather than only what came back.
let cfyCalls = [];
const entry = (plays) => {
  globalThis.__cfyGate = true;
  cfyCalls = [];
  globalThis.__cfy = async (args) => { cfyCalls.push(args); return plays; };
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

console.log('\n--- 5. the counting gate: off means NOTHING, not INCOMPLETE');
{
  // CHARTSFY_ENABLED defaults off, because counting Chartsfy wakes the dormant
  // extension/Last.fm double count (CLAUDE.md). Two things have to hold at
  // once, and the second is the one that is easy to get wrong:
  //   - no plays are counted, and the reader is never even called;
  //   - the run is NOT marked incomplete. "We chose not to read this" is not
  //     "we tried and failed", and treating it as a failure would withhold
  //     every both-linked fan's source baseline for as long as the gate stayed
  //     off -- a switch meant to change nothing silently freezing the
  //     bookkeeping the dedup will be built on.
  const e = entry([play('JUMP', now.toISOString())]);
  globalThis.__cfyGate = false;
  const baseCache = {};
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test', baseCache);
  check(!r?.scores?.[`daily_${JUMP}`], 'gated off: nothing is counted',
        `daily_${JUMP}=${r?.scores?.[`daily_${JUMP}`]}`);
  check(cfyCalls.length === 0, 'and the reader is not called at all',
        `calls=${cfyCalls.length}`);
  check(!!baseCache.cfyfan, 'and the baseline IS banked -- a gate is not a failure',
        `baseCache=${JSON.stringify(Object.keys(baseCache))}`);
}

console.log('\n--- 6. the read names WHICH Chartsfy account');
{
  // One Chartsfy account carries one Last.fm (or Apple) account, so a fan with
  // two handles links two rows. Omitting the username here would read "the
  // first row for this fan" -- answering plausibly, under the wrong account,
  // with nothing anywhere to show which one it was.
  const e = entry([play('JUMP', now.toISOString())]);
  await mod.refreshUser(e, null, null, null, {}, 'example.test');
  check(cfyCalls.length === 1, 'the reader was called once', `calls=${cfyCalls.length}`);
  check(cfyCalls[0]?.chartsfyUsername === 'blinkfan',
        'and it was told the linked account name',
        `chartsfyUsername=${JSON.stringify(cfyCalls[0]?.chartsfyUsername)}`);
  check(cfyCalls[0]?.appUserId === 'uid-1', 'alongside the fan it belongs to',
        `appUserId=${JSON.stringify(cfyCalls[0]?.appUserId)}`);
}


// ── THE DAY REPAIR ────────────────────────────────────────────────────────
//
// Chartsfy re-checks Last.fm on its own hourly cycle, so a play from the last
// hour of a UTC day normally reaches us AFTER midnight. Every user_daily_counts
// write is pinned to todayKey and nothing ever re-opens a closed day (measured:
// 465 day rows over 7 days, 0 written after their own day ended), so that play
// landed in weekCounts and in no day at all.
//
// §1 of this file has encoded that the whole time -- `weekly_JUMP === 2` with
// `daily_JUMP === 1`, the yesterday play in the week and in no day -- and read
// as correct, because for TODAY'S row it is. What was missing was anything
// asking where the other play went.
//
// THE REPAIR MUST ADD, NOT MAX-MERGE. A fan's Chartsfy account and their
// extension are different accounts carrying different listening, so the stored
// total is not an upper bound on the truth; `max(stored, chartsfy)` keeps the
// stored figure and recovers nothing. These sections are mostly about the ways
// adding can go wrong.

const SEC = () => Math.floor(Date.now() / 1000);
// A fabricated "midnight" an hour ago puts us inside the repair window without
// mocking the clock, and makes the window itself testable by moving it.
const dayFromInWindow  = SEC() - 3600;
const dayFromTooLate   = SEC() - (7 * 3600);

// Minimal Supabase stand-in: records what was asked for and what was written.
function fakeSb(existingRows) {
  const calls = { selected: null, upserts: [] };
  return {
    calls,
    from() {
      const q = {
        select(cols) { calls.selected = cols; return q; },
        eq()  { return q; },
        in()  { return Promise.resolve({ data: existingRows, error: null }); },
        upsert(rows) { calls.upserts.push(rows); return Promise.resolve({ error: null }); },
      };
      return q;
    },
  };
}
const yKeyFor = (dayFrom) => {
  const d = new Date((dayFrom - 86400) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
};

console.log('\n--- 7. yesterday\'s plays leave refreshUser at all');
{
  const e = entry([
    play('JUMP', now.toISOString()),
    play('JUMP', yesterday2300),
    play('JUMP', yesterday2300),
  ]);
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test');
  check(r?.chartsfyYesterday?.[JUMP] === 2,
        'the two plays from yesterday are carried out separately',
        `chartsfyYesterday.jump=${r?.chartsfyYesterday?.[JUMP]}`);
  check(r?.chartsfyToday?.[JUMP] === 1, 'and today\'s is not folded in with them',
        `chartsfyToday.jump=${r?.chartsfyToday?.[JUMP]}`);
  // Nothing may have changed about the published figures; this is extra
  // bookkeeping, not a new contribution.
  check(r?.scores?.[`daily_${JUMP}`] === 1, 'today\'s published figure is unchanged');
  check(r?.scores?.[`weekly_${JUMP}`] === 3, 'and the week still counts all three');
}

console.log('\n--- 8. a fan with NO chartsfy says nothing, rather than zero');
{
  const e = { username: 'nofan', displayName: 'nofan', appUserId: 'uid-2',
              linkedAccounts: [], scores: {} };
  globalThis.__cfy = async () => { throw new Error('must not be called'); };
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test');
  // A zero here would be a CLAIM that Chartsfy contributed nothing, and
  // banking it as a baseline would make the next run's delta the fan's entire
  // Chartsfy day -- out of nothing, for a fan who has no Chartsfy at all.
  check(r?.chartsfyYesterday === null, 'chartsfyYesterday is null, not a zeroed object',
        `got ${JSON.stringify(r?.chartsfyYesterday)}`);
}

console.log('\n--- 9. the repair adds the delta onto the stored row');
{
  const yKey = yKeyFor(dayFromInWindow);
  // The stored day row: 10 plays, of which 4 were Chartsfy's. The share lives
  // in the ROW now, not in Redis -- one store, so the repair is one write.
  const sb = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 10, chartsfy_counts: { [JUMP]: 4 } }]);
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 7 } }]]);

  const out = await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow);
  const row = sb.calls.upserts[0]?.[0];
  check(row?.[JUMP] === 13, 'others(10-4) + max(4,7) = 13',
        `jump=${row?.[JUMP]}`);
  // The share must move WITH the total, in the same write. Separating them is
  // the two-store hazard this design exists to remove.
  check(row?.chartsfy_counts?.[JUMP] === 7,
        'and the new share rides along in the same upsert',
        `chartsfy_counts.jump=${row?.chartsfy_counts?.[JUMP]}`);
  check(out.plays === 3, 'and it reports the three plays it recovered',
        `plays=${out.plays}`);
  check(row?.day_key === yKey, 'written against YESTERDAY, not today',
        `day_key=${row?.day_key}`);

  // IDEMPOTENT. The repair runs on every slot in the window -- nothing
  // guarantees it runs exactly once -- so a second pass must be a no-op.
  const sb2 = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 13, chartsfy_counts: { [JUMP]: 7 } }]);
  const out2 = await mod.repairYesterdayChartsfy(sb2, map, dayFromInWindow);
  check(sb2.calls.upserts.length === 0, 'a second run writes nothing at all',
        `upserts=${sb2.calls.upserts.length}`);
  check(out2.plays === 0, 'and recovers nothing further', `plays=${out2.plays}`);
}

console.log('\n--- 10. a missing baseline SKIPS the fan, it does not assume zero');
{
  // The row exists but its share was never recorded.
  const sb = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 10, chartsfy_counts: null }]);
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 7 } }]]);
  const out = await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow);
  // Absent means "we never recorded what Chartsfy had contributed by then".
  // Reading it as 0 would add the fan's whole Chartsfy day onto a row that
  // already contains most of it -- inventing plays nobody made, which this
  // repo is explicit is the worse failure because nobody reports it.
  check(sb.calls.upserts.length === 0, 'nothing is written',
        `upserts=${sb.calls.upserts.length}`);
  check(out.noBaseline === 1, 'and the skip is reported rather than silent',
        `noBaseline=${out.noBaseline}`);
}

console.log('\n--- 11. outside the window it does not even read');
{
  const sb = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 10, chartsfy_counts: { [JUMP]: 4 } }]);
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 7 } }]]);
  const out = await mod.repairYesterdayChartsfy(sb, map, dayFromTooLate);
  check(sb.calls.selected === null, 'no Supabase read is spent', `selected=${sb.calls.selected}`);
  check(out.considered === 0 && out.repaired === 0, 'and nothing is repaired');
}

console.log('\n--- 12. a day the fan was never counted on is not invented');
{
  const sb = fakeSb([]);                             // no row for that day
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 7 } }]]);
  await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow);
  // Building a row from one source alone would publish a day that never
  // existed, with every other source reading zero.
  check(sb.calls.upserts.length === 0, 'no row is conjured for a day with none');
}

console.log('\n--- 13. a lower re-read never subtracts');
{
  const sb = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 10, chartsfy_counts: { [JUMP]: 9 } }]);
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 4 } }]]);
  await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow);
  // Chartsfy reading lower than before is not a retraction to act on, and
  // subtracting would take away plays another source contributed.
  check(sb.calls.upserts.length === 0, 'a smaller figure is ignored, not applied',
        `upserts=${sb.calls.upserts.length}`);
}

console.log('\n--- 14. the fetch reaches yesterday EVEN ON A MONDAY');
{
  // `weekFrom` is MONDAY 00:00 UTC, so a window starting there excludes Sunday
  // and the repair would silently do nothing one day in seven.
  //
  // THE BEHAVIOURAL CHECK BELOW CANNOT CARRY THIS ON ITS OWN, and that was
  // found by mutation rather than by reasoning: reverting the widening fails
  // NOTHING from Tuesday to Sunday, because on those days `weekFrom` is
  // already further back than yesterday. A check that only bites on a Monday
  // is the same shape as the bug -- fine except on the day it matters -- so
  // the source assertion is what actually holds this, every day of the week.
  check(/fromISO: new Date\(Math\.min\(weekFrom, dayFrom - 86400\) \* 1000\)/.test(src),
        'the fetch start is min(weekFrom, yesterday) in source',
        'Math.min(weekFrom, dayFrom - 86400)');
  const e = entry([play('JUMP', now.toISOString())]);
  await mod.refreshUser(e, null, null, null, {}, 'example.test');
  const from = Date.parse(cfyCalls[0]?.fromISO);
  const d = new Date();
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  check(from <= dayStart - 86400000,
        'and the window really does reach back that far today',
        `fromISO=${cfyCalls[0]?.fromISO}`);
  // The other half of widening it: the WEEK bucket must still be filtered to
  // the week, or the extra day is added to the week figure -- a repair turning
  // into an over-count, the one direction nobody reports.
  check(/countCfyByTrack\(plays\.filter\(pl => inWindow\(pl, weekFrom, dayTo\)\)\)/.test(src),
        'and the week bucket is filtered rather than counting the whole fetch');
}

console.log('\n--- 15. the other scrobblers\' finished work is carried through');
{
  // The owner's framing, and the reason `others` is DERIVED rather than
  // stored: "the calculation of the extension and the other scrobblers are
  // already finished and should not be touched: they just need to be summed up
  // to the finalised chartsfy number."
  //
  // So: the row read 20 when the day closed, of which 4 were Chartsfy's. Some
  // OTHER source then raised it to 26 -- a client submit, a later extension
  // read -- while Chartsfy caught up from 4 to 7. The repair must keep all 22
  // of the non-Chartsfy part and re-add Chartsfy's own best figure.
  const sb = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 26, chartsfy_counts: { [JUMP]: 4 } }]);
  const map = new Map([['uid-1', { today: { [JUMP]: 0 }, yesterday: { [JUMP]: 7 } }]]);
  await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow);
  const row = sb.calls.upserts[0]?.[0];
  check(row?.[JUMP] === 29, 'others(26-4=22) + max(4,7)=7 -> 29, the other sources intact',
        `jump=${row?.[JUMP]}`);
  // ONE WRITE, carrying both. Two writes is the hazard this design removed:
  // the share and the total in separate stores, with no transaction between
  // them, so a half-failure either loses the repair or repeats it.
  check(sb.calls.upserts.length === 1 && sb.calls.upserts[0].length === 1,
        'in a single upsert carrying the total AND the share',
        `writes=${sb.calls.upserts.length}`);
}

console.log('\n--- 16. the share is kept in the row, not in a second store');
{
  // Behaviour cannot tell these apart -- `stored + max(0, now-base)` and
  // `(stored-base) + max(base,now)` are the same arithmetic. The difference is
  // entirely WHERE the share lives, so only the source can assert it.
  const cron = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  check(!/bu_cfy_day_v1/.test(cron),
        'no Redis baseline key survives',
        'bu_cfy_day_v1 absent');
  check(/chartsfy_counts/.test(cron) && /select\(\[\x27app_user_id\x27, \.\.\.cols, \x27chartsfy_counts\x27\]/.test(cron),
        'the repair reads the share from the day row it is about to rewrite');
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
