// THE LAST.FM DAY-BY-DAY BACKFILL: the merge, and the read that feeds it.
//
// Run: node .github/scripts/test_lastfm_backfill.mjs
//
// This script writes into user_daily_counts, whose daily figures are HIGH-WATER
// MARKS -- a day written too high can never be lowered. So the properties below
// are not style preferences, they are the difference between a repair and a
// permanent error:
//
//   * greatest(), never a sum, against what is already stored.
//   * a fan's own handles ARE summed with each other (a fan runs several
//     precisely to get past Last.fm's daily scrobble cap).
//   * a column the table does not have is skipped AND NAMED -- PostgREST
//     rejects a whole request over one unknown column, which is how the
//     Chartsfy day-end repair did nothing for its entire life.
//   * a now-playing track carries no date and is not a scrobble yet; counting
//     it would put a play on whichever day the backfill happened to run.
//   * a window bound that is not enforced quietly drags in neighbouring days.
//   * running out of pages REFUSES rather than storing a partial window.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// ── stage the script ───────────────────────────────────────────────────────
// It builds a Supabase client at module scope and calls main() on import, and
// it imports the REAL matcher from api/cron-scrobbles.js, which opens with an
// unguarded Redis.fromEnv(). A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS
// NOTHING and prints no FAIL line while doing it, so each cut is checked and a
// miss exits 1 rather than testing a module it never built.
const SRC_PATH = '.github/scripts/backfill_lastfm_daily.mjs';
const src = readFileSync(root + SRC_PATH, 'utf8');
const CUTS = [
  [`import { createClient } from '@supabase/supabase-js';`, ''],
  // THE MATCHER IMPORT IS REPOINTED, NOT STUBBED. The staged copy lives in a
  // temp directory, so the relative path no longer resolves -- but the whole
  // value of this test is that it drives the REAL lfmTrackIdFor, so it is
  // rewritten to an absolute path rather than replaced with a fake. A stubbed
  // matcher would make §6's "a live cut is not counted" a test of the stub.
  [`import { lfmTrackIdFor } from '../../api/cron-scrobbles.js';`,
   `import { lfmTrackIdFor } from '${root}api/cron-scrobbles.js';`],
  // SAME REASONING FOR THE SHARED MERGE, which moved into lib/daily_merge.mjs on
  // 2026-12-31 so the ListenBrainz/Stats.fm backfill uses one copy of it. It is
  // repointed rather than stubbed because mergeRows IS the thing under test
  // here; a stub would make every section below a test of the stub.
  [`import { trackColumns, readExisting, mergeRows, writeRows } from './lib/daily_merge.mjs';`,
   `import { trackColumns, readExisting, mergeRows, writeRows } from '${root}.github/scripts/lib/daily_merge.mjs';`],
  [`const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });`,
   `const sb = null;`],
  [`main().then(c => process.exit(c)).catch(err => {`, `const _unused = (() => {`],
];
let built = src;
for (const [from, to] of CUTS) {
  if (!built.includes(from)) {
    console.log(`FAIL harness: ${SRC_PATH} no longer contains:`);
    console.log(`     ${from}`);
    console.log('     Fix the cut list rather than letting this file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(from, to);
}
const dir = mkdtempSync(join(tmpdir(), 'lfmbf-'));
const file = join(dir, 'backfill.mjs');
writeFileSync(file, built);

process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY ||= 'test-only-not-a-key';
// cron-scrobbles.js constructs a Redis client at module scope. Dummies, never
// real credentials: this harness touches no network and no database.
process.env.UPSTASH_REDIS_REST_URL ||= 'https://example.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN ||= 'test-only-not-a-key';
process.env.FROM ||= '2026-12-02';
// THE WINDOW END IS IN THE FUTURE ON PURPOSE, and this is not a detail.
// §6 feeds a now-playing track, which carries no date; the realistic bug is
// stamping it with "now" instead of skipping it. With a window that ENDS
// BEFORE TODAY that bug is invisible -- the fabricated timestamp falls outside
// the window and the window filter drops it, so the mutation that introduces
// it passes every check. Measured: it did, fails=0, until this line moved.
// A fixture that removes the case is worse than no fixture.
process.env.TO   ||= '2027-06-01';

let mergeRows, dailyCountsFor;
try {
  ({ mergeRows, dailyCountsFor } = await import(file));
} catch (err) {
  console.log(`FAIL harness: could not load the staged backfill script: ${err?.message || err}`);
  process.exit(1);
}
check(typeof mergeRows === 'function', 'precondition: mergeRows loaded from the real module');
check(typeof dailyCountsFor === 'function', 'precondition: dailyCountsFor loaded from the real module');

const COLS = new Set(['jump', 'shutdown', 'flower', 'ttte', 'solo']);
const fanMap = (o) => new Map(Object.entries(o).map(([u, days]) => [u, new Map(Object.entries(days))]));

// ── 1. greatest(), never a sum ─────────────────────────────────────────────
//
// THE ONE THAT CANNOT BE UNDONE. The live pipeline sums its sources; summing
// here would inflate a day that already held the same plays from another route,
// and a high-water mark keeps its floor for ever.
{
  console.log('\n--- 1. the merge takes the greater, it does not add');
  const existing = new Map([['u1\u00002026-12-10', { app_user_id: 'u1', day_key: '2026-12-10', jump: 100, shutdown: 5 }]]);
  const r = mergeRows(fanMap({ u1: { '2026-12-10': { jump: 40, shutdown: 60 } } }), existing, COLS, 'T');
  const row = r.writes[0];
  check(r.writes.length === 1, 'one row to write', String(r.writes.length));
  check(row && row.jump === 100, 'a stored figure higher than Last.fm is KEPT', String(row && row.jump));
  check(row && row.shutdown === 60, 'and a lower one is raised', String(row && row.shutdown));
  check(r.playsGained === 55, 'the gain is the rise, not the Last.fm total',
        String(r.playsGained));
  check(r.rowsRaised === 1 && r.rowsNew === 0, 'and it is counted as a raise, not a new row',
        JSON.stringify({ raised: r.rowsRaised, created: r.rowsNew }));
}

// ── 1b. every row carries every column ─────────────────────────────────────
//
// THE ONE THAT COST A WHOLE RUN. PostgREST builds one insert from the batch using
// the UNION of the payload's keys, fills a key a row lacks with NULL rather than
// with the column's DEFAULT, and writes that NULL back through
// `DO UPDATE SET col = excluded.col`. A row carrying only the songs its fan
// played therefore (a) was rejected outright -- `null value in column "jump"`,
// which failed a 185,417-play write at batch 0 -- and (b) would have ZEROED every
// song that fan did not play that day on any row that did insert. The second is
// the dangerous one: it looks like a successful write.
//
// AND A DRY RUN CANNOT SEE EITHER OF THEM. Nothing is sent, so no constraint is
// consulted and no column is overwritten; the dry run before this reported 23
// rows and looked perfect. The same shape as the ListenBrainz CHECK constraint
// the day before.
{
  console.log('\n--- 1b. an unplayed column is written as the STORED figure, never 0');
  const existing = new Map([['u1\u00002026-12-10',
    { app_user_id: 'u1', day_key: '2026-12-10', jump: 100, shutdown: 40, flower: 7 }]]);
  const r = mergeRows(fanMap({
    u1: { '2026-12-10': { jump: 150 } },          // only one song played
    u2: { '2026-12-10': { flower: 3 } },          // a different song, new row
  }), existing, COLS, 'T');

  check(r.writes.length === 2, 'both rows are written', String(r.writes.length));
  const want = new Set([...COLS, 'app_user_id', 'day_key', 'updated_at']);
  const keySets = r.writes.map(w => Object.keys(w).sort().join(','));
  const wantKeys = [...want].sort().join(',');
  const wrongRows = r.writes.filter(w => Object.keys(w).sort().join(',') !== wantKeys);
  // REPORTED AS A COUNT AND A DIFF, never as the key strings themselves: at 25
  // real columns two full key sets run past any sensible slice, and a truncated
  // one reads exactly like a short row.
  check(wrongRows.length === 0,
        `every row carries the identical, complete key set (${want.size} keys)`,
        wrongRows.length
          ? `${wrongRows.length} row(s) wrong, first missing: `
            + [...want].filter(k => !(k in wrongRows[0])).join(',')
          : 'all match');

  const u1 = r.writes.find(w => w.app_user_id === 'u1');
  check(u1 && u1.jump === 150, 'the played song is raised', String(u1 && u1.jump));
  check(u1 && u1.shutdown === 40 && u1.flower === 7,
        'and the songs NOT played keep their stored figures rather than going to 0',
        JSON.stringify({ shutdown: u1 && u1.shutdown, flower: u1 && u1.flower }));
  const u2 = r.writes.find(w => w.app_user_id === 'u2');
  check(u2 && u2.flower === 3 && u2.jump === 0 && u2.ttte === 0,
        'and on a brand-new row the unplayed songs are 0, which is the truth',
        JSON.stringify({ flower: u2 && u2.flower, jump: u2 && u2.jump }));
  check(r.playsGained === 53, 'the gain counts only the real rises',
        String(r.playsGained));
}

// ── 1c. today is refused outright ──────────────────────────────────────────
{
  console.log('\n--- 1c. a window reaching today is refused');
  check(/if \(TO_DAY > TODAY_UTC\) \{/.test(src),
        'the guard is in the source');
  check(/must not reach past today/.test(src) && /process\.exit\(1\)/.test(src),
        'and it refuses before reading anything');
  // WHY: every row is now written WHOLE, and a whole-row write is safe only
  // where nothing else writes that row. Nothing writes a PAST day; today's row
  // is the hourly cron's, which recomputes it from every source -- so between
  // this script's read and its write the cron could raise a figure that the
  // write would then hand back.
  check(/hourly cron/.test(src), 'and the source says why, where the guard is');
}

// ── 2. a day with no row at all ────────────────────────────────────────────
// The whole point: ~113 fans have NO row for 27 days, so most of the work is
// creating rows rather than raising them.
{
  console.log('\n--- 2. a day the store never had');
  const r = mergeRows(fanMap({ u1: { '2026-12-10': { jump: 7 } } }), new Map(), COLS, 'T');
  check(r.rowsNew === 1 && r.rowsRaised === 0, 'counted as created', JSON.stringify({ created: r.rowsNew }));
  check(r.writes[0] && r.writes[0].jump === 7 && r.playsGained === 7,
        'and the whole figure is the gain', String(r.playsGained));
  check(r.writes[0] && r.writes[0].app_user_id === 'u1' && r.writes[0].day_key === '2026-12-10',
        'keyed on the fan and the day');
}

// ── 3. re-running is a genuine no-op ───────────────────────────────────────
// Not a no-op-shaped UPDATE: a row whose every column is already >= ours must
// not be written at all, or a second run rewrites the whole table.
{
  console.log('\n--- 3. a second run writes nothing');
  const existing = new Map([['u1\u00002026-12-10', { jump: 7, shutdown: 3 }]]);
  const r = mergeRows(fanMap({ u1: { '2026-12-10': { jump: 7, shutdown: 2 } } }), existing, COLS, 'T');
  check(r.writes.length === 0, 'nothing to write', JSON.stringify(r.writes));
  check(r.playsGained === 0 && r.rowsNew === 0 && r.rowsRaised === 0,
        'and nothing reported as changed');
}

// ── 4. a column the table does not have ────────────────────────────────────
// PostgREST rejects the ENTIRE request over one unknown column, so writing it
// would lose every other song on that row too. Skipped AND named: a song with
// no column is a day of its plays gone, which `rowsNew` alone cannot say.
{
  console.log('\n--- 4. a song with no column yet');
  const r = mergeRows(fanMap({ u1: { '2026-12-10': { jump: 5, notacolumn: 99 } } }), new Map(), COLS, 'T');
  const row = r.writes[0];
  check(row && !('notacolumn' in row), 'the unknown column is not written',
        JSON.stringify(row));
  check(row && row.jump === 5, 'while the rest of the row still is');
  check(r.skippedCols.has('notacolumn') && r.skippedCols.size === 1,
        'and it is NAMED, not folded into a total', [...r.skippedCols].join(','));
  check(r.playsGained === 5, 'its plays are not counted as gained either', String(r.playsGained));
}

// ── 5. a fan's own handles are summed with each other ──────────────────────
// A fan runs several Last.fm accounts precisely because Last.fm refuses
// scrobbles past a daily cap. Taking the max across their OWN handles would
// throw away everything but their busiest account.
{
  console.log('\n--- 5. a fan with two handles');
  // This is what main() builds before merging: both handles' counts added into
  // one per-fan map. Driven here as the merge's input contract.
  const fan = new Map([['2026-12-10', { jump: 0 }]]);
  for (const n of [30, 45]) fan.get('2026-12-10').jump += n;
  const r = mergeRows(new Map([['u1', fan]]), new Map(), COLS, 'T');
  check(r.writes[0] && r.writes[0].jump === 75,
        'their handles add up rather than competing', String(r.writes[0] && r.writes[0].jump));
}

// ── 6. the read: dates, windows and now-playing ────────────────────────────
{
  console.log('\n--- 6. reading a handle');
  const realFetch = globalThis.fetch;
  const FROM = Math.floor(Date.parse('2026-12-02T00:00:00Z') / 1000);
  const play = (day, hhmm, name, artist) => ({
    name, artist: { '#text': artist },
    date: { uts: String(Math.floor(Date.parse(`${day}T${hhmm}:00Z`) / 1000)) },
  });
  const PAGES = {
    1: {
      '@attr': { totalPages: '2' },
      track: [
        // A NOW-PLAYING TRACK HAS NO `date` AT ALL.
        { name: 'JUMP', artist: { '#text': 'BLACKPINK' }, '@attr': { nowplaying: 'true' } },
        play('2026-12-10', '23:30', 'JUMP', 'BLACKPINK'),
        play('2026-12-10', '23:45', 'JUMP', 'BLACKPINK'),
        play('2026-12-10', '12:00', 'FLOWER', 'JISOO'),
        // NOT A TRACKED SONG: counted as a scrobble, not as a play of anything.
        play('2026-12-10', '12:05', 'Pink Venom', 'BLACKPINK'),
        // A DIFFERENT RECORDING: the shared matcher refuses it.
        play('2026-12-10', '12:10', 'JUMP (Live)', 'BLACKPINK'),
      ],
    },
    2: {
      '@attr': { totalPages: '2' },
      track: [
        play('2026-12-09', '08:00', 'toxic till the end', 'ROSÉ'),
        // OUTSIDE THE WINDOW: Last.fm's own from/to are inclusive at the edges
        // in ways the docs do not pin down, so the bucket is filtered here too.
        play('2026-12-01', '23:59', 'JUMP', 'BLACKPINK'),
      ],
    },
  };
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const page = new URL(String(url)).searchParams.get('page');
    return { ok: true, status: 200, text: async () => JSON.stringify({ recenttracks: PAGES[page] || { track: [] } }) };
  };
  let out = null, err = null;
  try { out = await dailyCountsFor('somefan'); } catch (e) { err = e; }
  globalThis.fetch = realFetch;

  check(!err, 'it reads without throwing', err ? String(err.message) : '');
  check(asked.length === 2, 'it follows totalPages rather than stopping at page 1',
        String(asked.length));
  check(asked[0] && asked[0].includes(`from=${FROM}`), 'and sends the window',
        asked[0] ? decodeURIComponent(asked[0]).replace(/^.*\?/, '').slice(0, 60) : '');

  const d10 = out?.byDay.get('2026-12-10') || {};
  const d09 = out?.byDay.get('2026-12-09') || {};
  check(d10.jump === 2, 'two plays on one day are counted twice', String(d10.jump));
  check(d10.flower === 1, 'and a second song lands on its own key', String(d10.flower));
  check(d09.ttte === 1, 'a play on another day lands on that day', String(d09.ttte));
  check(!('jump' in d09), 'and nothing leaks between days');
  check(!out?.byDay.has('2026-12-01'), 'a play before the window is dropped',
        [...(out?.byDay.keys() || [])].join(','));
  // THE MATCHER IS THE CRON'S OWN. These two assertions are what say so: a
  // local copy that forgot the different-recording rule would count JUMP (Live).
  check(out && out.scrobbles === 6 && out.tracked === 4,
        'an untracked song and a live cut are read but not counted',
        JSON.stringify({ scrobbles: out && out.scrobbles, tracked: out && out.tracked }));
  // THE NOW-PLAYING TRACK, ASSERTED BY ITS ABSENCE RATHER THAN BY A COUNT.
  // Stamping it with "now" puts a play the fan has not finished on whichever
  // day the backfill happened to run -- so the check is that NO day outside
  // the fixture's own two exists, which says it plainly.
  const days = [...(out?.byDay.keys() || [])].sort();
  check(days.length === 2 && days[0] === '2026-12-09' && days[1] === '2026-12-10',
        'a now-playing track creates no day of its own', days.join(','));
}

// ── 7. it refuses rather than storing a partial window ─────────────────────
{
  console.log('\n--- 7. a handle deeper than the page cap');
  const realFetch = globalThis.fetch;
  const prev = process.env.MAX_PAGES;
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () =>
    JSON.stringify({ recenttracks: { '@attr': { totalPages: '99999' },
      track: [{ name: 'JUMP', artist: { '#text': 'BLACKPINK' },
                date: { uts: String(Math.floor(Date.parse('2026-12-10T10:00:00Z') / 1000)) } }] } }) });
  let thrown = null;
  try { await dailyCountsFor('deepfan'); } catch (e) { thrown = e; }
  globalThis.fetch = realFetch;
  if (prev === undefined) delete process.env.MAX_PAGES; else process.env.MAX_PAGES = prev;
  check(thrown && /refusing to store a partial window/i.test(String(thrown.message)),
        'it throws instead of returning what it managed',
        thrown ? String(thrown.message).slice(0, 70) : 'no throw');
}

// ── 8. error 33 is a fact about the KEY, not about the handle ──────────────
// 356 handles each reported as a failure is how a real finding goes unread, and
// the cron already learned this: one flag, per run, never persisted.
{
  console.log('\n--- 8. the Pro gate');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 403, text: async () =>
    JSON.stringify({ error: 33, message: 'Pro Required' }) });
  let thrown = null;
  try { await dailyCountsFor('anyfan'); } catch (e) { thrown = e; }
  globalThis.fetch = realFetch;
  check(thrown && /error 33/i.test(String(thrown.message)),
        'it surfaces the key refusal by its number', thrown ? String(thrown.message).slice(0, 50) : 'no throw');
  // And the per-run flag short-circuits the next call without a request.
  let called = 0;
  globalThis.fetch = async () => { called++; return { ok: true, status: 200, text: async () => '{}' }; };
  let second = null;
  try { await dailyCountsFor('anotherfan'); } catch (e) { second = e; }
  globalThis.fetch = realFetch;
  check(called === 0 && second, 'and the next handle costs no request at all',
        `calls=${called}`);
}

// ── 9. the window defaults are the measured hole ───────────────────────────
{
  console.log('\n--- 9. the default window');
  check(/const FROM_DAY = process\.env\.FROM \|\| '2026-12-02'/.test(src),
        'defaults to the first day the Pro gate bit');
  check(/const TO_DAY   = process\.env\.TO   \|\| '2026-12-29'/.test(src),
        'and stops before the day it lifted');
  check(/const WRITE = process\.env\.WRITE === '1';/.test(src),
        'and it is dry unless WRITE=1 exactly');
  // THE MATCHER IS IMPORTED. A copy here would drift from the board's within a
  // release, which CLAUDE.md records costing a month.
  check(/import \{ lfmTrackIdFor \} from '\.\.\/\.\.\/api\/cron-scrobbles\.js';/.test(src),
        'and the matcher is the cron\'s own, imported rather than copied');
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
