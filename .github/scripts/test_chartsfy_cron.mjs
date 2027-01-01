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
// The staged copy lives in /tmp, so './artist_credit.js' would resolve to
// /tmp/artist_credit.js and crash the module on load -- printing NO FAIL LINE
// while it does it. Repointed at the real module rather than stubbed: it is the
// project's one artist-credit rule and a stub would assert against a copy.
{
  const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!built.includes(__ac)) {
    console.log('FAIL harness: api/cron-scrobbles.js no longer imports artist_credit.js that way.');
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
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
export { refreshUser, repairYesterdayChartsfy, storeChartsfyBaseline, CFY_REPAIR_WINDOW_S, chartsfyWindowCounts, CFY_MAX_LOOKBACK_H, CFY_WINDOW_KEY };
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
  // THE WATERMARK MADE refreshUser STATEFUL ACROSS CALLS and this harness was
  // not built for that: one STORE is shared by every section, so §4's empty read
  // ("played nothing") was answered out of §1's day buckets and failed against
  // correct code. Only the watermark's own keys are cleared -- the repair
  // sections keep whatever they set up.
  for (const k of [...globalThis.__store.keys()]) {
    if (String(k).startsWith('bu_cfy_window_v1')) globalThis.__store.delete(k);
  }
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

// ON A MONDAY, YESTERDAY IS SUNDAY AND FALLS OUTSIDE THE WEEK. `weekFrom` is
// Monday 00:00 UTC, so a yesterday play lands in the YESTERDAY bucket and
// contributes nothing to the week -- and the comment above, which claimed this
// fixture was "deterministic on any weekday", was wrong in exactly the way it
// warns about one sentence earlier. The file went red every Monday, 2026-12-28
// included, which is how a real failure gets carried as known.
//
// The yesterday-bucket assertions are unaffected and stay exact; only the week
// expectation is derived, because the week window genuinely does not contain
// yesterday one day in seven.
const yesterdayInWeek = now.getUTCDay() !== 1;

const play = (track, at, artist = 'BLACKPINK') => ({ track, artist, playedAt: at });

// The same store the module's own Redis stub is backed by, so a section can
// seed or read the watermark cache directly. Deep-copied on both sides exactly
// as the stub does -- a shared object reference would let a test mutate the
// module's cache after the fact and prove nothing.
const redisStub = {
  get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
};

console.log('\n--- 1. plays land in the day and the week');
{
  const e = entry([
    play('JUMP', now.toISOString()),
    play('JUMP', yesterday2300),
  ]);
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test');
  check(r?.scores?.[`daily_${JUMP}`] === 1, 'the play from today counts once today',
        `daily_${JUMP}=${r?.scores?.[`daily_${JUMP}`]}`);
  check(r?.scores?.[`weekly_${JUMP}`] === (yesterdayInWeek ? 2 : 1),
        'and both count toward the week (on a Monday, only today\'s)',
        `weekly_${JUMP}=${r?.scores?.[`weekly_${JUMP}`]} yesterdayInWeek=${yesterdayInWeek}`);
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
  // CHARTSFY_ENABLED defaults ON since 2026-12-27 -- the double count it used
  // to hold back is handled by `dropExtensionTwins()` now, not by the gate. The
  // switch still has to behave when somebody turns it off, which is what this
  // drives. Three things have to hold at once:
  //   - no plays are counted;
  //   - the reader IS still called, because the raw play store rides inside it;
  //   - the run is NOT marked incomplete. "We chose not to read this" is not
  //     "we tried and failed", and treating it as a failure would withhold
  //     every both-linked fan's source baseline for as long as the gate stayed
  //     off -- a switch meant to change nothing silently freezing the
  //     bookkeeping the dedup will be built on.
  //
  // THE SECOND ONE IS INVERTED FROM WHAT IT SAID BEFORE 2026-12-28, and the old
  // assertion was right for the code it was written against: the gate used to
  // decide whether Chartsfy was READ, and the raw store sits inside the read,
  // so one switch governed retention too. Counting is reversible -- flip it
  // back and the next run recomputes every figure from source. Retention is
  // not: Chartsfy holds ~5 days, so a week with the gate off was a week of
  // plays gone for good, unreported, because no published number moved. So the
  // read is now unconditional and only the arithmetic is gated. Do not "fix"
  // this back to `cfyCalls.length === 0`; test_chartsfy_raw_store.mjs §10
  // anchors the same split in source.
  const e = entry([play('JUMP', now.toISOString())]);
  globalThis.__cfyGate = false;
  const baseCache = {};
  const r = await mod.refreshUser(e, null, null, null, {}, 'example.test', baseCache);
  check(!r?.scores?.[`daily_${JUMP}`], 'gated off: nothing is counted',
        `daily_${JUMP}=${r?.scores?.[`daily_${JUMP}`]}`);
  check(cfyCalls.length === 1, 'but the reader IS called -- the raw store runs while gated',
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
//
// IT REFUSES A COLUMN THE ROWS DO NOT HAVE, EXACTLY AS POSTGREST DOES, and
// that is not decoration -- without it this harness passed against the real
// production bug. Until 2026-12-30 the repair named all 25 TRACKS ids in its
// SELECT and `column user_daily_counts.v12 does not exist` killed it on every
// pass that had work to do. Reinstating that select as a mutation failed
// NOTHING here, because the old stand-in recorded the column list and then
// handed back the fixture rows whatever had been asked for. A fake more
// forgiving than the service it stands in for cannot see the one failure the
// code is written to survive.
//
// Modelled narrowly on purpose: only a TRACKS id missing from the fixture row
// is refused. A select naming some other column stays permissive, so this
// cannot start failing sections that are about something else.
function fakeSb(existingRows, trackIds) {
  const calls = { selected: null, upserts: [] };
  const known = existingRows && existingRows[0] ? new Set(Object.keys(existingRows[0])) : null;
  return {
    calls,
    from() {
      let missing = null;
      const q = {
        select(cols) {
          calls.selected = cols;
          if (known && trackIds && cols !== '*') {
            const asked = String(cols).split(',').map(c => c.trim());
            missing = asked.find(c => trackIds.includes(c) && !known.has(c)) || null;
          }
          return q;
        },
        eq()  { return q; },
        in()  {
          // PostgREST rejects the whole request, naming one column; it does
          // not return a partial row.
          if (missing) return Promise.resolve({ data: null,
            error: { message: `column user_daily_counts.${missing} does not exist` } });
          return Promise.resolve({ data: existingRows, error: null });
        },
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
  check(r?.scores?.[`weekly_${JUMP}`] === (yesterdayInWeek ? 3 : 1),
        'and the week still counts all three (on a Monday, only today\'s)',
        `weekly_${JUMP}=${r?.scores?.[`weekly_${JUMP}`]}`);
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
  // THE MECHANISM CHANGED AND THE GUARANTEE DID NOT. This used to assert the
  // implementation verbatim -- `fromISO: min(weekFrom, dayFrom - 86400)` -- and
  // that read is gone: it is the whole-window request that overflowed Chartsfy's
  // 50-per-page walk and counted heavy fans zero. What still has to hold is the
  // PROPERTY it protected: yesterday is covered on any day of the week, and a
  // pre-week day never leaks into the week figure.
  //
  // The lookback is what carries the first half now, and 48 is not a taste
  // call: at 23:59 today, yesterday 00:00 is exactly 48 hours back, so a
  // smaller ceiling leaves a cold start holding a partial yesterday depending
  // on the hour it happened to run -- wrong only sometimes, which is the
  // hardest kind to notice. Asserted as an inequality rather than pinned to 50,
  // so the number can be raised without editing a test.
  check(Number(mod.CFY_MAX_LOOKBACK_H) >= 48,
        'the read can always reach back over yesterday',
        `CFY_MAX_LOOKBACK_H=${mod.CFY_MAX_LOOKBACK_H}`);
  const e = entry([play('JUMP', now.toISOString())]);
  await mod.refreshUser(e, null, null, null, {}, 'example.test');
  const from = Date.parse(cfyCalls[0]?.fromISO);
  const d = new Date();
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  check(from <= dayStart - 86400000,
        'and a cold read really does reach back that far today',
        `fromISO=${cfyCalls[0]?.fromISO}`);

  // The over-count half, now driven directly instead of by a source regex. A
  // seeded cache holds a bucket for a day BEFORE this week; the week figure must
  // not contain it. A regex could only say the filter is spelled a certain way;
  // this says the arithmetic is right, which is the thing that mattered.
  {
    const mondayUTC = (() => {
      const t = new Date();
      const base = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) / 1000;
      const dow = new Date(base * 1000).getUTCDay();
      return base - (dow === 0 ? 6 : dow - 1) * 86400;
    })();
    const dayFrom = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(),
                             new Date().getUTCDate()) / 1000;
    const dk = s => {
      const x = new Date(s * 1000);
      return `${x.getUTCFullYear()}-${String(x.getUTCMonth()+1).padStart(2,'0')}-${String(x.getUTCDate()).padStart(2,'0')}`;
    };
    globalThis.__store.set(`${mod.CFY_WINDOW_KEY}:uid-1:blinkfan`, {
      v: 1, upTo: Date.now(), newest: null, seen: {},
      days: {
        [dk(dayFrom)]:          { [JUMP]: 5 },   // today
        [dk(mondayUTC - 86400)]: { [JUMP]: 99 }, // the Sunday BEFORE this week
      },
    });
    globalThis.__cfy = async () => [];
    const w = await mod.chartsfyWindowCounts({
      sb: null, redis: redisStub, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
      dayFrom, weekFrom: mondayUTC,
    });
    check(w?.week?.[JUMP] === 5,
          'a day before this week stays out of the week figure',
          `week=${w?.week?.[JUMP]} (99 would mean the pre-week bucket leaked in)`);
    check(w?.today?.[JUMP] === 5, 'while today still reads from its own bucket',
          `today=${w?.today?.[JUMP]}`);
  }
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
  // RE-ANCHORED 2026-12-30, and the claim did not change. This used to match
  // the repair's literal column list, `select(['app_user_id', ...cols,
  // 'chartsfy_counts']`. That select now reads `*` — because naming all 25
  // TRACKS ids meant one unmigrated column (`v12`) threw the entire repair
  // away — so the old anchor stopped matching while the thing it asserts
  // stayed true. Anchored on the two statements that ARE the claim: the share
  // is read off `stored`, which is a row of `user_daily_counts` for the day
  // being rewritten, and written back into that same row.
  //   Each is counted, not merely tested, so an anchor that silently stops
  // matching reads as a failure rather than as a pass.
  const readsShareOffRow  = (cron.match(/const base = stored\.chartsfy_counts;/g) || []).length;
  const writesShareToRow  = (cron.match(/day_key: yKey, chartsfy_counts: merged/g) || []).length;
  check(readsShareOffRow === 1 && writesShareToRow === 1,
        'the repair reads the share from the day row it is about to rewrite',
        `read=${readsShareOffRow} write=${writesShareToRow}`);
}

// ── THE WATERMARK ITSELF ────────────────────────────────────────
//
// Everything above drives ONE read. The watermark only exists across calls, so
// none of it can see the behaviour that replaced the whole-window request --
// which is also why the original 600-play ceiling survived: every test here
// passed while heavy accounts counted zero on every run of the real thing.
// A FIXED INSTANT, NOT Date.now(). These sections step time forward an hour to
// reach the second run, and with a real clock that crosses UTC midnight for
// anyone running the suite after 23:00 -- "today" becomes a different bucket and
// two checks fail against correct code. It happened: the first version failed at
// 23:33 UTC with today=0 while `skipped` proved the dedup had worked perfectly.
// Noon, so nothing an hour either side of it can roll the day.
const WM_T0 = Date.UTC(2026, 11, 24, 12, 0, 0);
const CKEY = () => `${mod.CFY_WINDOW_KEY}:uid-1:blinkfan`;
const runWm = async (plays, nowMs = Date.now()) => {
  cfyCalls = [];
  globalThis.__cfy = async (args) => {
    cfyCalls.push(args);
    const list = typeof plays === 'function' ? plays(args) : plays;
    if (list === null) return null;
    // THE STUB HONOURS from/to, and it has to. The first version returned the
    // scripted list whatever was asked for, so the mutation that DELETES THE
    // OVERLAP -- reading from the watermark exactly, which loses every late
    // arrival -- passed all of §18: the play came back regardless, got deduped,
    // and `skipped` looked healthy. A stub that ignores the window cannot test
    // window behaviour, it can only appear to.
    const lo = Date.parse(args.fromISO), hi = Date.parse(args.toISO);
    return list.filter(p => {
      const ms = Date.parse(p.playedAt);
      return !Number.isFinite(ms) || (ms >= lo && ms <= hi);
    });
  };
  const d = new Date(nowMs);
  const dayFrom = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000);
  const dow = new Date(dayFrom * 1000).getUTCDay();
  const weekFrom = dayFrom - (dow === 0 ? 6 : dow - 1) * 86400;
  return mod.chartsfyWindowCounts({
    sb: null, redis: redisStub, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
    dayFrom, weekFrom, nowMs,
  });
};

console.log('\n--- 17. the second run asks only for what is new');
{
  globalThis.__store.delete(CKEY());
  const t0 = WM_T0;
  await runWm([play('JUMP', new Date(t0 - 3600_000).toISOString())], t0);
  const coldFrom = Date.parse(cfyCalls[0].fromISO);
  check(t0 - coldFrom > 40 * 3600_000,
        'a cold start reaches back over yesterday',
        `${Math.round((t0 - coldFrom) / 3600_000)}h`);

  const t1 = t0 + 3600_000;
  await runWm([], t1);
  const warmFrom = Date.parse(cfyCalls[0].fromISO);
  // THE WHOLE POINT: the second request is a few hours wide, not a week. At
  // ~400 plays a day that is the difference between one page and fifty-six,
  // which is the difference between counting and counting zero.
  check(t1 - warmFrom < 6 * 3600_000,
        'the next run asks for hours, not days',
        `${Math.round((t1 - warmFrom) / 3600_000)}h`);
  check(warmFrom > coldFrom, 'and the watermark moved forward');
}

console.log('\n--- 18. re-reading the overlap does not double count');
{
  globalThis.__store.delete(CKEY());
  const t0 = WM_T0;
  const p = [play('JUMP', new Date(t0 - 600_000).toISOString())];
  const a = await runWm(p, t0);
  // The same play comes back again an hour later because the read deliberately
  // starts BEHIND the watermark to catch late arrivals. Without the dedup this
  // is where it would be counted twice -- the inflating direction, which this
  // repo is explicit nobody ever reports.
  const b = await runWm(p, t0 + 3600_000);
  check(a?.today?.[JUMP] === 1, 'counted once on the first run', `today=${a?.today?.[JUMP]}`);
  check(b?.today?.[JUMP] === 1, 'and still once after the overlap re-read',
        `today=${b?.today?.[JUMP]}`);
  check(b?.skipped >= 1, 'the dedup is what did it, not an empty read',
        `skipped=${b?.skipped}`);

  // A THIRD RUN, because the INFLATING failure takes two hops to show up: a
  // dedup window pruned tighter than the read window still holds the key on the
  // first re-read and has dropped it by the second. Without this the only thing
  // between us and a silent double count is a regex in §22 -- and a source
  // pattern can be satisfied while the arithmetic is wrong, which is the trap
  // this repo keeps paying for from the other direction.
  const c = await runWm(p, WM_T0 + 7200_000);
  check(c?.today?.[JUMP] === 1, 'and still once two runs later',
        `today=${c?.today?.[JUMP]}`);
}

console.log('\n--- 19. two real plays on the same second BOTH count');
{
  // The first dedup keyed on existence (`if (seen[k]) skip`), which threw away
  // a genuine play whenever two shared a timestamp and a track. §7 caught it;
  // this pins it directly, because §7 would also pass on a dedup that was
  // merely generous.
  globalThis.__store.delete(CKEY());
  const t0 = WM_T0;
  const at = new Date(t0 - 600_000).toISOString();
  const r = await runWm([play('JUMP', at), play('JUMP', at)], t0);
  check(r?.today?.[JUMP] === 2, 'both are counted', `today=${r?.today?.[JUMP]}`);

  // And a re-read of that same pair still totals two, not four: the dedup has
  // to hold a COUNT, so "I have seen two of these" is expressible at all.
  const again = await runWm([play('JUMP', at), play('JUMP', at)], t0 + 3600_000);
  check(again?.today?.[JUMP] === 2, 'and re-reading the pair keeps it at two',
        `today=${again?.today?.[JUMP]}`);
}

console.log('\n--- 20. an unread run leaves the watermark alone');
{
  globalThis.__store.delete(CKEY());
  const t0 = WM_T0;
  await runWm([play('JUMP', new Date(t0 - 600_000).toISOString())], t0);
  const before = globalThis.__store.get(CKEY())?.upTo;

  globalThis.__cfy = async () => null;
  const r = await mod.chartsfyWindowCounts({
    sb: null, redis: redisStub, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
    dayFrom: Math.floor(t0 / 1000), weekFrom: Math.floor(t0 / 1000), nowMs: t0 + 7200_000,
  });
  const after = globalThis.__store.get(CKEY())?.upTo;
  check(r === null, 'the caller is told it was unread, not given zeros');
  // ADVANCING PAST A SPAN WE FAILED TO READ WOULD SKIP IT FOR EVER, and the
  // cache would look healthy while being permanently short.
  check(after === before, 'and the watermark did not move past the failed span',
        `before=${before} after=${after}`);
}

console.log('\n--- 21. a cold start that overflows still initialises');
{
  // The bug being replaced, in miniature: an account heavy enough to overflow
  // the budget read null every run and counted zero PERMANENTLY. If the cold
  // read is the only attempt, that is still true for heavy enough fans -- so it
  // falls back to the smallest useful window rather than giving up.
  globalThis.__store.delete(CKEY());
  const t0 = WM_T0;
  const r = await runWm(
    args => (args.maxPages > 12 ? null : [play('JUMP', new Date(t0 - 600_000).toISOString())]),
    t0);
  check(r !== null, 'it does not give up when the wide read overflows');
  check(r?.coldTruncated === true, 'and it says so rather than looking like a normal start',
        `coldTruncated=${r?.coldTruncated}`);
  check(r?.today?.[JUMP] === 1, 'and the fan starts counting from this run',
        `today=${r?.today?.[JUMP]}`);
  check(cfyCalls.length === 2, 'two attempts, the second one narrow',
        `calls=${cfyCalls.length}, maxPages=${cfyCalls.map(c => c.maxPages).join('/')}`);
}

console.log('\n--- 22. the read can never outrun the dedup window');
{
  // The one failure mode here that INFLATES. If a read may return a play whose
  // dedup key has already been pruned, the next overlap counts it again. Both
  // the read floor and the prune use CFY_MAX_LOOKBACK_H for exactly that
  // reason, and widening one alone is a silent double count -- so this asserts
  // they are still the same constant, which behaviour cannot show.
  const cron = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  const floorUses = (cron.match(/floorMs\s*=\s*nowMs\s*-\s*CFY_MAX_LOOKBACK_H/g) || []).length;
  check(floorUses === 1, 'the read floor is derived from the lookback',
        `matched ${floorUses}x`);
  const pruneUses = (cron.match(/if \(!Number\.isFinite\(t\) \|\| t < floorMs\) delete seen\[k\]/g) || []).length;
  check(pruneUses === 1, 'and the dedup prunes against that same floor',
        `matched ${pruneUses}x`);
}

// ── ONE UNMIGRATED COLUMN MUST NOT TAKE THE WHOLE REPAIR DOWN ──────────────
//
// THIS RAN BROKEN IN PRODUCTION AND REPORTED SUCCESS. The repair named all 25
// TRACKS ids in one SELECT, so `column user_daily_counts.v12 does not exist`
// rejected it outright -- every fan, every song -- and the handler caught that
// into `chartsfyRepair.error` with the run still green. Found 2026-12-30, and
// it had never once worked: the passes that look clean are the ones OUTSIDE
// the 6h window, which return before querying at all (`atHours: null`), so
// three runs in four read as healthy while the ones with work to do failed
// 1 for 1.
//
// `sweat` is the absent column in this fixture. It is a real TRACKS id, but
// which one does not matter -- the fixture row decides what the table has, by
// carrying the keys it carries, exactly as PostgREST would.
console.log('\n--- 23. a missing column skips its own song and nothing else');
{
  // EVERY TRACKED COLUMN BUT ONE -- the real shape, where 20 of 25 exist.
  // A row carrying only `jump` also "works": the filter skips 24 songs and
  // every check below still passes, including a filter broken so badly it
  // skips everything. Then `skippedTracks` can be asserted as EXACTLY
  // ['sweat'], which is the claim -- one missing column costs its own song
  // and no other.
  const allButSweat = {};
  for (const t of mod.TRACKS) if (t.id !== 'sweat') allButSweat[t.id] = 0;
  // The second argument arms the stand-in's PostgREST behaviour: ask for a
  // TRACKS column this row does not have and the whole request is refused,
  // which is what the repair has to survive.
  const sb = fakeSb([{
    ...allButSweat,
    app_user_id: 'uid-1',
    [JUMP]: 26,
    // no `sweat` key: this table does not have that column
    chartsfy_counts: { [JUMP]: 4, sweat: 0 },
  }], mod.TRACKS.map(t => t.id));
  const map = new Map([['uid-1', {
    today:     { [JUMP]: 0,  sweat: 0 },
    yesterday: { [JUMP]: 7,  sweat: 50 },
  }]]);
  let threw = null;
  let out = null;
  try { out = await mod.repairYesterdayChartsfy(sb, map, dayFromInWindow); }
  catch (e) { threw = e; }
  check(!threw, 'the repair does not throw on a column the table lacks',
        threw ? String(threw.message || threw) : 'returned');
  const row = sb.calls.upserts[0]?.[0];
  // The repairable song still gets repaired: others(26-4=22) + max(4,7)=7.
  check(row?.[JUMP] === 29, 'the songs that DO have columns are still repaired',
        `jump=${row?.[JUMP]}`);
  // And the absent one is not named in the write, which is what made PostgREST
  // reject the batch.
  check(row && !('sweat' in row), 'and the absent column is never named in the write',
        row ? `keys=${Object.keys(row).length} written, sweat=${'sweat' in row}` : 'no row written');
  // The other 24 are all still written. Without this, a filter that kept only
  // `jump` would pass every check above.
  const wrote = mod.TRACKS.filter(t => row && (t.id in row)).length;
  check(wrote === mod.TRACKS.length - 1,
        'and every other tracked column IS written',
        `wrote ${wrote} of ${mod.TRACKS.length - 1}`);
  // REPORTED, NOT SILENT. A song that cannot be repaired is a day of its
  // Chartsfy plays gone for good, and `repaired: 1` with no mention of what
  // was skipped reads as a complete job.
  check(Array.isArray(out?.skippedTracks)
          && out.skippedTracks.length === 1 && out.skippedTracks[0] === 'sweat',
        'exactly the one missing song is named in the report -- no others',
        `skippedTracks=${JSON.stringify(out?.skippedTracks)}`);
  // `out.plays` must not claim the 50 it could not write. Counting them would
  // report plays this pass did not recover -- a figure that reads as success.
  check(out?.plays === 3, 'and its plays are NOT counted as recovered',
        `plays=${out?.plays} (3 = jump only, 53 would include sweat)`);
}

console.log('\n--- 23b. [] and null are different answers');
{
  // ABSENT IS NOT ZERO, the rule the baseline itself is built on. An empty
  // array means "checked, every tracked song has a column"; null means the
  // check never ran. A single value for both would make a repair that
  // returned early indistinguishable from one that found nothing wrong.
  const every = {};
  for (const t of mod.TRACKS) every[t.id] = 0;
  const sbAll = fakeSb([{ app_user_id: 'uid-1', ...every, chartsfy_counts: { [JUMP]: 1 } }]);
  const mapAll = new Map([['uid-1', { today: {}, yesterday: { [JUMP]: 9 } }]]);
  const outAll = await mod.repairYesterdayChartsfy(sbAll, mapAll, dayFromInWindow);
  check(Array.isArray(outAll?.skippedTracks) && outAll.skippedTracks.length === 0,
        'every column present -> [] (checked, nothing skipped)',
        `skippedTracks=${JSON.stringify(outAll?.skippedTracks)}`);

  const sbLate = fakeSb([{ app_user_id: 'uid-1', [JUMP]: 1, chartsfy_counts: { [JUMP]: 0 } }]);
  const mapLate = new Map([['uid-1', { today: {}, yesterday: { [JUMP]: 9 } }]]);
  const outLate = await mod.repairYesterdayChartsfy(sbLate, mapLate, dayFromTooLate);
  check(outLate?.skippedTracks === null,
        'outside the window -> null (the check never ran)',
        `skippedTracks=${JSON.stringify(outLate?.skippedTracks)}`);
}

console.log('\n--- 23c. the select cannot go back to naming its columns');
{
  // Behaviour cannot catch this. A select that names the 20 columns which
  // happen to exist today passes every check in 17 and 17b, and breaks on the
  // next song that ships ahead of its migration -- which is this bug, again,
  // on a date nobody is watching. So the source says the column set comes from
  // the data.
  const cron = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  const fromRow = (cron.match(/const present = new Set\(existing && existing\[0\] \? Object\.keys\(existing\[0\]\) : \[\]\);/g) || []).length;
  check(fromRow === 1, 'the repair reads its column set off the returned row',
        `matched ${fromRow}x`);
  const filtered = (cron.match(/const repairable = TRACKS\.filter\(t => present\.has\(t\.id\)\);/g) || []).length;
  check(filtered === 1, 'and both of its loops run over that, not over TRACKS',
        `matched ${filtered}x`);
  // The two writers had the same disease by a different route: their chains of
  // per-song guarded upserts simply stopped at `ccety`, so nine tracked songs
  // were persisted by nothing at all. Measured 2026-12-30: flower, solo, ttte
  // and rockstar had columns since 2026-12-16 and read 0 plays on 0 rows over
  // 1,162 rows and 15 days, while ccety -- newer, same shape -- read 13,705
  // across 135. Both now ask the table which per-track columns it HAS, which
  // is also what stops the next release needing an edit in either file.
  const lb = readFileSync(root + 'api/leaderboard.js', 'utf8');
  const cronFilter = (cron.match(/const writable = TRACKS\.filter\(t => sample\.has\(t\.id\)\);/g) || []).length;
  check(cronFilter === 1, 'the cron writes every tracked column the table has',
        `matched ${cronFilter}x`);
  const lbFilter = (lb.match(/for \(const id of rankTids\(\)\) if \(id in ae\)/g) || []).length;
  check(lbFilter === 1, 'and so does the live submit', `matched ${lbFilter}x`);
  // AND THAT IT ACTUALLY WRITES. The two checks above only say the column set
  // is filtered; they hold just as well for a block that computes `writable`
  // and then upserts nothing, which is how this bug looked for the four
  // targets -- a column, a reader, a sum, and no writer. Mutation-tested:
  // emptying the row list alone failed nothing until these three existed.
  //   Nothing here can be driven behaviourally: this write sits deep inside
  // the cron handler, past a Last.fm refresh of a whole board, and no harness
  // in this repo reaches it. Source assertions are what is available, and
  // saying so beats implying the behaviour is covered.
  const builtFromIds = (cron.match(/const allRows = ids\.map\(id => \{/g) || []).length;
  check(builtFromIds === 1, 'from a row per fan this run touched',
        `matched ${builtFromIds}x`);
  const assigns = (cron.match(/for \(const t of writable\) row\[t\.id\] = Math\.max\(n\[t\.id\] \|\| 0, e\[t\.id\] \|\| 0\);/g) || []).length;
  check(assigns === 1, 'carrying each of those columns, max-merged against what is stored',
        `matched ${assigns}x`);
  const upserts = (cron.match(/\.upsert\(allRows, \{ onConflict: 'app_user_id,day_key' \}\)/g) || []).length;
  check(upserts === 1, 'and upserted', `matched ${upserts}x`);
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
