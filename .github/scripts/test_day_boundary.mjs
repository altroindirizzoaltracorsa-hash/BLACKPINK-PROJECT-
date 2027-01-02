// The day turns over at 00:00 UTC, in every month of the year.
//
// Run: node .github/scripts/test_day_boundary.mjs
//
// Reported on 2026-10-25, the morning Italy came off summer time: the board
// said "resets 2:00 AM GMT+1 · 17h 37m left" at 08:23 local. Both halves were
// faithful renderings of a boundary that had moved. It was computed as 2 AM
// Rome —
//
//     Date.UTC(y, m, d, 2 - offset)     // offset 2 in summer, 1 in winter
//
// — which equals 00:00 UTC only while Italy is on summer time. With the offset
// back to 1 the boundary slid to 01:00 UTC, an hour after the rollover Spotify
// and the rest of the site use. An hour of plays lands on the wrong date, twice
// a year, in opposite directions.
//
// Six files carried their own copy of that arithmetic, which is why this checks
// all six rather than one. They are copies by necessity — each Vercel function
// is standalone and the repo has no shared module — so the guard is that they
// agree with each other and with 00:00 UTC, not that there is only one of them.
//
// The display layer was never the bug and is not changed: localResetLabel()
// formats the real instant in the reader's own clock, so the same boundary
// reads 1 AM in Rome through winter, 2 AM through summer, and the right hour in
// Manila. Nothing names an hour; that is the point.
import { readFileSync } from 'node:fs';

const root = new URL('../..', import.meta.url).pathname;
let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

// Each file, the boundary function in it, and how to read a day-start in ms
// out of whatever that function returns.
const SOURCES = [
  ['index.html',             'getDayBounds',          r => r.from * 1000],
  ['api/leaderboard.js',     'bpDayBounds',           r => r.from * 1000],
  ['api/cron-scrobbles.js',  'getDayBounds',          r => r.from * 1000],
  ['api/control-ranking.js', 'getTimeBounds',         r => r.dayFrom * 1000],
  ['api/playlist.js',        'currentItalyDayStart',  r => r],
  ['api/sync-playlist.js',   'currentItalyDayStart',  r => r],
  // A SEVENTH copy, found only after the other six were fixed: it expressed the
  // same boundary as dayBoundaryUTC('Europe/Rome', 2) — a correct conversion of
  // a wrong hour — so searching for the `2 - offset` arithmetic never saw it.
  // Listed here because the next one will be written differently too.
  ['api/statsfm.js',         'siteDayStartISO',       r => Date.parse(r)],
  // An EIGHTH copy, found 2026-12-05 and live when found: the 2-AM-Rome rule in
  // millisecond form (`? 7200000 : 3600000` with a local lastSun()), returning
  // YESTERDAY for the 00:00–01:00 UTC hour all winter.
  //
  // THE REASON IT SURVIVED IS IN THIS LIST'S OWN SHAPE, AND THAT IS THE LESSON.
  // api/leaderboard.js was already covered — by bpDayBounds, one line above —
  // and nothing anywhere said a file may hold a SECOND boundary function. One
  // entry per file read as one boundary per file. The two scans at the bottom
  // missed it independently: no named zone appears because the DST rule is
  // computed inline, and no `2 - offset` appears because the same rule written
  // in milliseconds shares none of that spelling. Three guards, three different
  // blind spots, one bug. The per-file census added below is what closes the
  // structural half; a longer list of spellings would not have.
  ['api/leaderboard.js',     'serverStreamDayKey',    r => Date.parse(r + 'T00:00:00Z')],
  // The Wrapped's window end. Pinned the day the file was written rather than
  // after a ninth copy: a year-in-review buckets by day more than anything else
  // on the site, so a local hour here would mislabel the whole page at once.
  ['api/wrapped.js',         'wrappedDayKey',         r => Date.parse(r + 'T00:00:00Z')],
];

// Instants chosen to straddle both changeovers and both sides of the old
// boundary. 00:30 UTC is the hour the bug moved: under 2-AM-Rome-in-winter it
// belonged to the PREVIOUS day.
const MOMENTS = [
  ['2026-06-15T12:00:00Z', 'mid-summer, midday'],
  ['2026-06-15T00:30:00Z', 'mid-summer, just after rollover'],
  ['2026-10-25T08:23:00Z', 'the morning DST ended — the reported case'],
  ['2026-10-25T00:30:00Z', 'that same day, inside the disputed hour'],
  ['2026-12-01T01:30:00Z', 'deep winter, past the old 2-AM-Rome boundary'],
  ['2027-03-28T02:30:00Z', 'the spring changeover'],
  ['2026-01-01T00:00:00Z', 'exactly on a rollover, new year'],
];

// Pull one function (plus anything it calls) out of a source file and run it
// with Date.now() pinned. Extracting rather than restating keeps the test
// measuring the shipped code.
function extract(file, fn) {
  const src = readFileSync(root + file, 'utf8');
  // `export ` is optional: api/wrapped.js exports its boundary function for its
  // own test, and anchoring on a bare `^function` would have made this throw
  // "could not find function" — which reads as a broken test rather than as the
  // uncovered boundary it actually is.
  const re = new RegExp(`^(?:export )?function ${fn}\\([\\s\\S]*?^\\}`, 'm');
  const m = src.match(re);
  if (!m) throw new Error(`${file}: could not find function ${fn}`);
  // Any helper the boundary code is known to lean on, in either the current
  // shape or the 2-AM-Rome one. Without the old names, reverting the bug makes
  // this throw ReferenceError instead of reporting the hour it is off by — red
  // either way, but only one of those tells you what broke.
  const HELPERS = ['utcDayStart', 'lastSunday', '_lastSunday', 'bpLastSunday',
                   'getItalyOffset', '_italyOffset', 'bpItalyOffset', 'italyNow'];
  const found = HELPERS
    .map(h => (src.match(new RegExp(`^(?:export )?function ${h}\\([\\s\\S]*?^\\}`, 'm')) || [])[0])
    .filter(Boolean);
  // Strip the `export ` keyword: the extracted text is run inside new Function(),
  // where an export declaration is a syntax error. Found by it being one — the
  // check reported "Unexpected token 'export'", which is a harness fault wearing
  // the costume of a boundary failure.
  return found.concat(m[0]).map(f => f.replace(/^export /m, '')).join('\n');
}

for (const [iso, why] of MOMENTS) {
  const at = Date.parse(iso);
  const expected = Date.UTC(
    new Date(at).getUTCFullYear(), new Date(at).getUTCMonth(), new Date(at).getUTCDate());
  console.log(`\n--- ${iso}  (${why})`);
  console.log(`    expecting day to start at ${new Date(expected).toISOString()}`);
  for (const [file, fn, read] of SOURCES) {
    let got;
    try {
      const body = extract(file, fn);
      // Date.now() is pinned; everything else is the real Date.
      // The real Date comes in as a parameter: declaring `const Date` and then
      // reading the outer `Date` to wrap it puts the read inside its own
      // temporal dead zone, which is what the first version of this did.
      const run = new Function('__now', '__Date', `
        const Date = new Proxy(__Date, {
          apply: (t, s, a) => a.length ? __Date(...a) : new __Date(__now).toString(),
          construct: (t, a) => a.length ? new __Date(...a) : new __Date(__now),
          get: (t, p) => p === 'now' ? () => __now : __Date[p],
        });
        ${body}
        return ${fn}();
      `);
      got = read(run(at, Date));
    } catch (e) {
      check(false, `${file} → ${fn}()`, e.message);
      continue;
    }
    if (!Number.isFinite(got)) {
      // Not a boundary failure — the test read the wrong field out of this
      // file's return shape, and saying so beats crashing on toISOString().
      check(false, `${file} → ${fn}()`, `unreadable result: ${JSON.stringify(got)}`);
      continue;
    }
    const diffH = (got - expected) / 3600000;
    check(got === expected, `${file} → ${fn}()`,
          got === expected ? '' : `${new Date(got).toISOString()} — off by ${diffH}h`);
  }
}

console.log('\n--- nothing schedules or buckets off a local wall clock');
// The rule, stated once: UTC is the reference, local time is for DISPLAY only.
// Every instance of this bug so far has been a local hour reached by a different
// route — hand-rolled DST arithmetic in six files, an accurate Intl conversion of
// "2 AM Rome" in a seventh, and a watch window reading the Rome clock to decide
// when to poll (which slid an hour on 2026-10-25 and stopped matching
// fetch-catalog.yml's slots). So the check is on the INPUT, not the arithmetic:
// server-side timing must not consult a named zone at all.
{
  const SERVER = ['api/streams.js', 'api/statsfm.js', 'api/leaderboard.js',
                  'api/cron-scrobbles.js', 'api/control-ranking.js',
                  'api/playlist.js', 'api/sync-playlist.js'];
  for (const file of SERVER) {
    const src = readFileSync(root + file, 'utf8');
    const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    const hits = code.match(/timeZone:\s*['"`]Europe\/|dayBoundaryUTC\s*\(/g) || [];
    check(hits.length === 0, `${file} does not read a named timezone`,
          [...new Set(hits)].join(', '));
  }
}

console.log('\n--- no file still carries the DST arithmetic');
// The specific expression, and the helpers that only ever fed it. A comment
// quoting it for explanation is fine; a live `2 - offset` is not.
//
// The last two patterns were added with the eighth copy, and they are matched on
// the MECHANISM rather than on a name, because every copy so far has been the
// same rule under a different spelling:
//   · a condition selecting between a one-hour and a two-hour offset — the DST
//     rule itself, in whatever units. `? 7200000 : 3600000` is what the eighth
//     copy used, and it shares no substring with any earlier spelling.
//   · the last-Sunday-of-month trick: `Date.UTC(y, m + 1, 0)` AND a getUTCDay()
//     subtraction close behind it. Both halves are required, and each half alone
//     was tried first and rejected by measurement: getUTCDay() alone fails the
//     three honest week-boundary uses (which find Monday from a day they already
//     hold), and the month-end alone fails index.html's BreakTudo calendar grid,
//     which has every right to ask how long a month is. A tripwire that fails
//     correct code gets itself deleted, so it has to name the combination that
//     only the DST rule needs: month-end, then step back to a Sunday.
for (const [file] of SOURCES) {
  const src = readFileSync(root + file, 'utf8');
  const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const hits = code.match(
    /2 - (offset|_italyOffset\(\)|bpItalyOffset\(\))|getItalyOffset|bpItalyOffset|_italyOffset|italyNow\(/g) || [];
  // An offset PAIR: 1h and 2h as the two arms of one choice, in ms or seconds.
  const pair = code.match(/\b(7200000|7200)\b[^\n;]{0,60}\b(3600000|3600)\b|\b(3600000|3600)\b[^\n;]{0,60}\b(7200000|7200)\b/g) || [];
  const lastSun = code.match(/Date\.UTC\([^)]*?\+\s*1\s*,\s*0\s*\)[\s\S]{0,160}?getUTCDay\(\s*\)/g) || [];
  check(hits.length === 0, `${file} has no live DST offset code`, [...new Set(hits)].join(', '));
  check(pair.length === 0, `${file} does not pick between a 1h and a 2h offset`,
        [...new Set(pair)].join(' | '));
  check(lastSun.length === 0, `${file} does not compute a last-Sunday-of-month`,
        [...new Set(lastSun)].join(' | '));
}

console.log('\n--- every day-deriving function in a covered server file is pinned above');
// THE STRUCTURAL GUARD, and the one that would have caught the eighth copy on
// the day it was written. SOURCES is a list of functions somebody remembered; a
// file is allowed more than one, and the eighth copy lived next to a pinned
// sibling for weeks because nothing counted them.
//
// So census each server file instead of trusting the list: a function that reads
// the CURRENT time and derives a calendar day from it is a boundary, and must be
// either pinned in SOURCES or exempt here WITH ITS REASON. New one appearing in
// either state? This fails, which is the whole point — it fails closed.
//
// A formatter taking its instant as an argument (cron-scrobbles' dayKey, say) is
// not a boundary and is correctly not matched: it cannot be wrong about which day
// it is, only about how to print one.
{
  const SERVER = ['api/streams.js', 'api/statsfm.js', 'api/leaderboard.js',
                  'api/cron-scrobbles.js', 'api/control-ranking.js',
                  'api/playlist.js', 'api/sync-playlist.js', 'api/wrapped.js'];
  // Each exemption states a property that can be re-checked from the source, not
  // a promise. Verified by reading all five on 2026-12-05.
  const EXEMPT = {
    'api/statsfm.js dayWindow':
      'takes its boundary from siteDayStartISO(), which IS pinned above; its own ' +
      'Date.UTC comes from an explicit day parameter and Date.now() is only a ' +
      'moving upper bound',
    'api/streams.js parseDateLabel':
      'reads the current time only for the YEAR to complete a DD/MM label; the ' +
      'day and month come from the label itself',
    'api/streams.js parsePastDateLabel':
      'same as parseDateLabel — the current time supplies only the YEAR, chosen ' +
      'as the latest occurrence at or before it; day and month come from the ' +
      'label, and every component is read and built with Date.UTC, so no local ' +
      'hour can enter',
    'api/streams.js addDaysToLabel': 'same as parseDateLabel — current time supplies the year only',
    'api/streams.js histDayKey':
      'delegates entirely to parsePastDateLabel, so the current time supplies ' +
      'only the YEAR and only for a label that carries none — a DD/MM/YYYY ' +
      'label never reads the clock at all. The YYYY-MM-DD it returns is built ' +
      'from getUTCFullYear/getUTCMonth/getUTCDate, so no local hour can enter',
    'api/streams.js yesterdayLabel':
      'new Date() then getUTCDate() - 1; every part read is a getUTC* accessor ' +
      'and no offset is applied, so it cannot land on a local hour',
  };
  const pinned = new Set(SOURCES.map(([f, fn]) => `${f} ${fn}`));
  for (const file of SERVER) {
    const code = readFileSync(root + file, 'utf8')
      .split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    // `export ` optional for the same reason, and it matters more here: a
    // boundary written as `export function` would have slipped the census
    // silently, which is the precise shape of how the eighth copy survived.
    for (const m of code.matchAll(/^(?:export )?function (\w+)\(([\s\S]*?)^\}/gm)) {
      const body = m[0], key = `${file} ${m[1]}`;
      const readsNow    = /new Date\(\s*\)|Date\.now\(\s*\)/.test(body);
      const derivesDay  = /Date\.UTC\(|getUTCDate\(\)/.test(body);
      if (!readsNow || !derivesDay) continue;
      check(pinned.has(key) || key in EXEMPT,
            `${key} is pinned or exempt`,
            pinned.has(key) || key in EXEMPT ? '' : 'derives a day from the current time, unlisted');
    }
  }
  // An exemption for a function that no longer exists is a stale claim about code
  // nobody has read lately, so it fails too.
  for (const key of Object.keys(EXEMPT)) {
    const [file, fn] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
    const present = new RegExp(`^(?:export )?function ${fn}\\(`, 'm').test(readFileSync(root + file, 'utf8'));
    check(present, `exemption for ${key} still describes a real function`);
  }
}

console.log(`\nFAILURES: ${fails.length}`);
for (const f of fails) console.log('  - ' + f);
process.exit(fails.length ? 1 : 0);
