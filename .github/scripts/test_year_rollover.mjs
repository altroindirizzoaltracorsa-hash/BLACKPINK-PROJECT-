// A dd/mm history label resolves to the year that makes it NEAREST, on both
// sides of New Year, on the server and in the browser.
//
// Run: node .github/scripts/test_year_rollover.mjs
//
// REPORTED 2027-01-02 as "the campaign tracks haven't updated", and the report
// was right about the symptom and could not have guessed the cause: the cards
// were showing 31 December's real play counts under a 30/12 label, because the
// 31 December history row had been REFUSED rather than lost. Both halves of the
// site assumed a dd/mm label belonged to the current year.
//
//   api/streams.js  parseDateLabel("31/12")  on 2 Jan 2027  ->  31 Dec 2027
//   so daysBetween("02/01", "31/12")  ->  +362, not -2
//   so notFinalizedYet (>= 0) read a finished day as one still to come
//
// NOTHING REPORTED IT, which is the part worth testing against. The live total
// advanced to the true 31/12 figure and `prev` advanced with it, so every probe
// of the numbers agreed with Spotify to the digit and the only evidence was a
// missing bar. It does not clear by itself either: `yLabel` is the day after
// the last recorded one, so with 31/12 refused it stays "31/12" all year and
// every following day is refused the same way, each day looking like the last.
//
// THE BROWSER HAD THE SAME FAULT THREE TIMES OVER and that is the half a fan
// sees: month buckets keyed on a bare MM sort January before November, so the
// newest entries moved to the FRONT of the series and "the current month"
// stayed December for the rest of the year; and the heading's year was a
// literal ' 2026'. A fix to the server alone would have written the 31/12 row
// and still drawn it in the wrong place.
//
// EVERY CHECK PINS AN INSTANT. These functions read the clock, so a test that
// just called them would pass for 363 days a year and only fail on the two days
// the bug is live -- which is to say, it would have passed every day up to the
// morning this was reported.
import { readFileSync } from 'node:fs';

const root = new URL('../..', import.meta.url).pathname;
let fails = [];
const check = (c, m, d) => {
  console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : ''));
  if (!c) fails.push(m);
};

// Lift a function out of a file by name and run it in isolation. Same approach
// as test_day_boundary.mjs: these are module-scope helpers in a Vercel handler
// and an inline <script>, so neither can be imported.
function lift(file, names) {
  const src = readFileSync(root + file, 'utf8');
  const parts = names.map(fn => {
    const re = new RegExp(`^(?:export )?function ${fn}\\([\\s\\S]*?^\\}`, 'm');
    const m = src.match(re);
    if (!m) throw new Error(`${file}: could not find function ${fn}`);
    return m[0].replace(/^export /m, '');
  });
  return parts.join('\n');
}

const AT_JAN2 = new Date('2027-01-02T06:00:00Z');
const AT_DEC31 = new Date('2026-12-31T23:00:00Z');
const AT_JUN = new Date('2027-06-15T12:00:00Z');

// ---------------------------------------------------------------------------
console.log('\n1. api/streams.js resolves a label across the year boundary');
// ---------------------------------------------------------------------------
const serverSrc = lift('api/streams.js', ['parseDateLabel', 'daysBetween', 'getDateLabel', 'addDaysToLabel']);
const server = new Function(`${serverSrc}; return { parseDateLabel, daysBetween, getDateLabel, addDaysToLabel };`)();

const ymd = d => d.toISOString().slice(0, 10);

check(ymd(server.parseDateLabel('31/12', AT_JAN2)) === '2026-12-31',
      'on 2 Jan 2027, "31/12" is LAST December',
      ymd(server.parseDateLabel('31/12', AT_JAN2)));
check(ymd(server.parseDateLabel('02/01', AT_JAN2)) === '2027-01-02',
      'and "02/01" is today',
      ymd(server.parseDateLabel('02/01', AT_JAN2)));
// The mirror case: looking forward from the last hours of December.
check(ymd(server.parseDateLabel('01/01', AT_DEC31)) === '2027-01-01',
      'on 31 Dec 2026, "01/01" is NEXT January',
      ymd(server.parseDateLabel('01/01', AT_DEC31)));
// Mid-year, nothing may move: the nearest occurrence is the current year's.
check(ymd(server.parseDateLabel('15/06', AT_JUN)) === '2027-06-15',
      'mid-year a label still resolves to the current year',
      ymd(server.parseDateLabel('15/06', AT_JUN)));

// ---------------------------------------------------------------------------
console.log('\n2. THE BUG ITSELF: the finalized-day guard lets 31/12 through');
// ---------------------------------------------------------------------------
// This is the exact comparison at the history push. +362 is what it returned
// on the morning this was reported; -2 is the answer.
const gap = server.daysBetween('02/01', '31/12', AT_JAN2);
check(gap === -2, 'daysBetween("02/01","31/12") on 2 Jan is -2, not +362', String(gap));
check(!(gap >= 0), 'so notFinalizedYet is FALSE and the day is recorded');

// A day that really has not finished must still be refused, or the fix trades
// a missing bar for a bar invented from an intraday reading.
check(server.daysBetween('02/01', '02/01', AT_JAN2) >= 0,
      'today itself is still refused as not finalized');
check(server.daysBetween('02/01', '03/01', AT_JAN2) >= 0,
      'and so is a future label');

// The label the push actually writes has to roll the year too.
check(server.addDaysToLabel('31/12', 1) === '01/01',
      'addDaysToLabel("31/12", 1) rolls to "01/01"',
      server.addDaysToLabel('31/12', 1));
// ...and the day after that is accepted, which is what unblocks the rest of
// the year rather than only the one missing row.
check(server.daysBetween('02/01', '01/01', AT_JAN2) === -1,
      'and 01/01 is then accepted on 2 Jan', String(server.daysBetween('02/01', '01/01', AT_JAN2)));

// ---------------------------------------------------------------------------
console.log('\n3. Both labels resolve against ONE reference');
// ---------------------------------------------------------------------------
// daysBetween taking its own `new Date()` per label would let a call that
// straddles midnight put the two in different years and return ~365.
const dbSrc = readFileSync(root + 'api/streams.js', 'utf8')
  .match(/^function daysBetween\([\s\S]*?^\}/m)[0];
check(/parseDateLabel\(labelB, ref\)/.test(dbSrc) && /parseDateLabel\(labelA, ref\)/.test(dbSrc),
      'daysBetween passes its ref down to both labels');

// ---------------------------------------------------------------------------
console.log('\n4. The chart orders a series that crosses New Year');
// ---------------------------------------------------------------------------
const clientSrc = lift('index.html', ['histLabelTime', 'histMonthKey', 'histMonthLabel']);
const client = new Function(
  `const HIST_MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
   ${clientSrc}; return { histLabelTime, histMonthKey, histMonthLabel };`)();

// A realistic series: the tail of December and the first days of January.
const series = [
  { date: '29/12', streams: 400000 },
  { date: '30/12', streams: 488061 },
  { date: '31/12', streams: 597994 },
  { date: '01/01', streams: 510000 },
  { date: '02/01', streams: 505000 },
];
const shuffled = [series[3], series[0], series[4], series[2], series[1]];
const sorted = [...shuffled].sort((a, b) =>
  client.histLabelTime(a.date, AT_JAN2) - client.histLabelTime(b.date, AT_JAN2));
check(sorted.map(h => h.date).join(' ') === '29/12 30/12 31/12 01/01 02/01',
      'December sorts BEFORE January, not after',
      sorted.map(h => h.date).join(' '));
// The consequence that reaches the card: the headline daily reads the last
// entry, so a mis-sort showed a days-old figure as the latest one.
check(sorted[sorted.length - 1].date === '02/01',
      'so the newest day is last, and the headline daily is the newest',
      sorted[sorted.length - 1].date);

// ---------------------------------------------------------------------------
console.log('\n5. The month buckets carry their year');
// ---------------------------------------------------------------------------
const keys = [...new Set(series.map(h => client.histMonthKey(h.date, AT_JAN2)))].sort();
check(keys.join(' ') === '2026-12 2027-01',
      'two buckets, ordered December then January',
      keys.join(' '));
check(keys[keys.length - 1] === '2027-01',
      'so the CURRENT month is January, not December');
check(client.histMonthLabel('2027-01') === 'Jan 2027',
      'and its heading says the real year',
      client.histMonthLabel('2027-01'));
check(client.histMonthLabel('2026-12') === 'Dec 2026',
      'while December still reads 2026',
      client.histMonthLabel('2026-12'));

// ---------------------------------------------------------------------------
console.log('\n6. The call sites really use the helpers');
// ---------------------------------------------------------------------------
// SECTIONS 4 AND 5 MIRROR THE RULE RATHER THAN DRIVING IT. They apply
// histLabelTime/histMonthKey to a fixture and check the answer -- which stays
// green if the chart's own sort and grouping quietly go back to comparing
// month-then-day, because a mirrored check cannot detect the removal of the
// branch it mirrors. These are the checks that bite for that, and they are the
// reason reverting either call site is a failing mutation rather than a no-op.
const idx = readFileSync(root + 'index.html', 'utf8');
check(/merged\.sort\(\(a, b\) => histLabelTime\(a\.date\) - histLabelTime\(b\.date\)\)/.test(idx),
      'the chart series is sorted THROUGH histLabelTime');
check(/const mm = histMonthKey\(h\.date\)/.test(idx),
      'and month buckets are keyed THROUGH histMonthKey');
// The comparator that caused it, in the shape it had. Anything equivalent is
// caught by the two positive checks above; this names the original so a revert
// is reported as a revert.
check(!/am !== bm \? am - bm : ad - bd/.test(idx),
      'no month-then-day comparator remains');
// The heading used to be built as HIST_MONTH_LABELS[...] + ' 2026', twice. A
// behavioural check cannot see that either: histMonthLabel can be perfect while
// both call sites go on appending a literal.
const hardcoded = [...idx.matchAll(/HIST_MONTH_LABELS\[[^\]]*\]\s*\+\s*['"]\s*\d{4}/g)];
check(hardcoded.length === 0,
      'no month heading appends a literal year',
      hardcoded.length ? hardcoded[0][0] : '');
// And both call sites really go through the helper.
const usesHelper = (idx.match(/histMonthLabel\(/g) || []).length;
check(usesHelper >= 3, 'both headings call histMonthLabel (plus its declaration)',
      `${usesHelper} references`);

// ---------------------------------------------------------------------------
console.log('\n7. The server and the browser agree on the same label');
// ---------------------------------------------------------------------------
// Two copies of one rule, in two languages of the same codebase. If they drift,
// the stored row and the drawn bar disagree about which day it is -- which is
// exactly the class of fault this whole file exists for.
for (const label of ['31/12', '01/01', '15/06', '29/12']) {
  for (const [name, at] of [['2 Jan', AT_JAN2], ['31 Dec', AT_DEC31], ['mid-June', AT_JUN]]) {
    const s = server.parseDateLabel(label, at).getTime();
    const c = client.histLabelTime(label, at);
    check(s === c, `${label} resolves the same on both sides (${name})`,
          s === c ? '' : `${new Date(s).toISOString().slice(0,10)} vs ${new Date(c).toISOString().slice(0,10)}`);
  }
}

console.log(`\nchecks: ${fails.length ? fails.length + ' FAILED' : 'all passed'}`);
if (fails.length) { console.log('FAILURES:\n - ' + fails.join('\n - ')); process.exit(1); }
console.log('FAILURES: 0');
