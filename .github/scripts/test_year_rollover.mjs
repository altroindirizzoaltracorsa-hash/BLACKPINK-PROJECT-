// A dd/mm history label resolves to the RIGHT YEAR, on both sides of New Year,
// on the server and in the browser. Two rules, on purpose: nearest-occurrence
// for "is this day finished yet", past-only for "which day is this entry".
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
const serverSrc = lift('api/streams.js', ['labelParts', 'parseDateLabel', 'parsePastDateLabel', 'daysBetween', 'getDateLabel', 'getDateLabelY', 'histDayKey', 'addDaysToLabel']);
const server = new Function(`${serverSrc}; return { labelParts, parseDateLabel, parsePastDateLabel, daysBetween, getDateLabel, getDateLabelY, histDayKey, addDaysToLabel };`)();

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
// AND A LABEL A DAY AHEAD MUST STAY A DAY AHEAD. This is the check that stops
// parseDateLabel being "tidied" into the past-only rule its neighbour uses: a
// tomorrow label clamped backwards reads as ~364 days in the past, which says
// the day is long finished and records it before it has ended.
check(server.daysBetween('02/01', '03/01', AT_JAN2) === 1,
      'a label one day ahead is +1, not clamped into last year',
      String(server.daysBetween('02/01', '03/01', AT_JAN2)));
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
const clientSrc = lift('index.html', ['histLabelTime', 'histMonthKey', 'histMonthLabel', 'histDayText']);
const client = new Function(
  `const HIST_MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
   ${clientSrc}; return { histLabelTime, histMonthKey, histMonthLabel, histDayText };`)();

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
//
// THE PAIR IS parsePastDateLabel AGAINST histLabelTime, never parseDateLabel.
// Those two answer "which day is this stored entry", and the server sorts its
// history with one while the browser buckets and sorts with the other.
// parseDateLabel answers a different question -- "is this day finished yet" --
// and deliberately disagrees with both beyond six months. Comparing the wrong
// two would go green today (every label below is near its reference) and report
// parity between functions that are not supposed to have any.
//
// The 5-7 month labels are the point: that is the band where nearest-occurrence
// and past-only part company, so a parity check that only ever asks about
// yesterday cannot see a drift at all.
for (const label of ['31/12', '01/01', '15/06', '29/12', '03/07', '31/07', '04/05']) {
  for (const [name, at] of [['2 Jan', AT_JAN2], ['31 Dec', AT_DEC31], ['mid-June', AT_JUN]]) {
    const s = server.parsePastDateLabel(label, at).getTime();
    const c = client.histLabelTime(label, at);
    check(s === c, `${label} resolves the same on both sides (${name})`,
          s === c ? '' : `${new Date(s).toISOString().slice(0,10)} vs ${new Date(c).toISOString().slice(0,10)}`);
  }
}

// ---------------------------------------------------------------------------
console.log('\n8. The seeded placeholder cannot head the chart');
// ---------------------------------------------------------------------------
// THE SECOND BUG, and the one nearest-occurrence caused. STREAM_HISTORY seeds
// months that are ~6 months old and is MERGED into the live history on every
// load, so under "nearest" its July entries resolved FORWARD a year, sorted
// after December and headed the card's chart "Jul 2027" over placeholder bars.
//
// The labels come out of index.html itself rather than from a fixture: the
// question is about the real seeded block, so a re-seed to different months
// must re-ask it rather than keep passing against a copy of the old one.
const seedBlock = idx.slice(idx.indexOf('const STREAM_HISTORY'));
const seeded = [...new Set(
  [...seedBlock.slice(0, seedBlock.indexOf('\n}')).matchAll(/date:\s*'(\d\d\/\d\d)'/g)].map(m => m[1])
)];
check(seeded.length > 0, 'the seeded history block was found and read',
      `${seeded.length} distinct labels`);

// Every seeded label is a past day, so none of them may resolve into the
// future -- that is the whole rule, asked of the real data.
const ahead = seeded.filter(l => client.histLabelTime(l, AT_JAN2) > AT_JAN2.getTime());
check(ahead.length === 0, 'no seeded label resolves to a future date on 2 Jan',
      ahead.slice(0, 4).join(' '));

// And the live history must still win the "current month" heading against it.
const withLive = [...seeded, '30/12', '31/12'];
const seededKeys = [...new Set(withLive.map(l => client.histMonthKey(l, AT_JAN2)))].sort();
const headed = seededKeys[seededKeys.length - 1];
check(headed === '2026-12',
      'the newest month is December 2026, not a seeded month a year ahead',
      `${headed} -> ${client.histMonthLabel(headed)}`);

// A month must not be split across two years. '31/07' sat 183 days back and
// '03/07' 182 days forward, so under "nearest" one July went to 2026 and the
// other to 2027 -- one month, two buckets, neither right.
const julys = [...new Set(['01/07', '03/07', '15/07', '31/07'].map(l => client.histMonthKey(l, AT_JAN2)))];
check(julys.length === 1, 'all of July lands in ONE month bucket', julys.join(' '));

// ---------------------------------------------------------------------------
console.log('\n9. The server sorts history with the past-only rule');
// ---------------------------------------------------------------------------
// Mirrored again: section 7 proves the two rules agree, not that the sorts use
// the right one. Both of api/streams.js's history sorts have the same exposure
// as the chart did -- the live history already spans August to December, and
// backfill-history can insert older dates still.
// The WHOLE file, not dbSrc -- that one is just the daysBetween function, and
// scanning it for sorts finds none, which `.every` then reports as all correct.
// The length check below is what caught that while writing this.
const apiSrc = readFileSync(root + 'api/streams.js', 'utf8');
const sorts = [...apiSrc.matchAll(/\.sort\(\(a, b\) =>\s*(\w+)\(a\.date\)/g)].map(m => m[1]);
check(sorts.length === 2, 'both history sorts were found', `${sorts.length}: ${sorts.join(' ')}`);
check(sorts.length === 2 && sorts.every(n => n === 'parsePastDateLabel'),
      'and both sort THROUGH parsePastDateLabel', sorts.join(' '));
// daysBetween must keep the other rule. Pinned because the two resolvers now sit
// next to each other and read like duplication worth collapsing.
check(/parseDateLabel\(labelB, ref\)/.test(dbSrc),
      'while daysBetween still uses nearest-occurrence');


// ---------------------------------------------------------------------------
console.log('\n10. A label may carry its own year, and a stated year WINS');
// ---------------------------------------------------------------------------
// ?action=backfill-history writes DD/MM/YYYY since 2027-01-02, because it is the
// one path that can build a history longer than twelve months (the 60-entry cap
// is in the live fetch path, not in it) and past a year there is nothing left
// for either inference rule to infer from. It also used to PARSE the year out
// of the Supabase row and throw it away on the next line, so two rows a year
// apart collided and the tie-break kept the bigger DELTA rather than the year
// asked for -- first collision 2027-07-16, since track_daily_stats starts
// 2026-07-16.
//
// THE DECISIVE CASE IS A STATED YEAR THAT INFERENCE WOULD GET WRONG. Checking
// '31/12/2026' on 2 Jan 2027 proves nothing: both rules already answer 2026
// there, so the year could be ignored entirely and every check would pass.
check(ymd(server.parseDateLabel('31/12/2024', AT_JAN2)) === '2024-12-31',
      'parseDateLabel uses the stated year, not the nearest one',
      ymd(server.parseDateLabel('31/12/2024', AT_JAN2)));
check(ymd(server.parsePastDateLabel('31/12/2024', AT_JAN2)) === '2024-12-31',
      'parsePastDateLabel uses it too',
      ymd(server.parsePastDateLabel('31/12/2024', AT_JAN2)));
// And the bare form is untouched, or this change would have broken every label
// already stored.
check(ymd(server.parseDateLabel('31/12', AT_JAN2)) === '2026-12-31',
      'a bare label still infers exactly as before');

// THE KEY TWO SPELLINGS MUST SHARE. Without this the first backfill run adds a
// second bar for every day a card already holds.
check(server.histDayKey('31/12', AT_JAN2) === '2026-12-31',
      'histDayKey normalises a bare label to its day',
      server.histDayKey('31/12', AT_JAN2));
check(server.histDayKey('31/12/2026', AT_JAN2) === server.histDayKey('31/12', AT_JAN2),
      'and BOTH spellings of one day give the SAME key');
check(server.histDayKey('31/12/2025', AT_JAN2) !== server.histDayKey('31/12/2026', AT_JAN2),
      'while two different years stay different days');

// addDaysToLabel derives "the day after the last recorded one", so it must hand
// back the spelling it was given -- otherwise a backfilled card's next live
// entry drops the year and the history goes permanently mixed.
check(server.addDaysToLabel('31/12/2026', 1) === '01/01/2027',
      'addDaysToLabel keeps the year when it was given one',
      server.addDaysToLabel('31/12/2026', 1));
check(server.addDaysToLabel('31/12', 1) === '01/01',
      'and stays bare when it was not',
      server.addDaysToLabel('31/12', 1));

// IT NO LONGER BORROWS THE CURRENT YEAR TO DO THE ARITHMETIC. That was hidden
// by the year being discarded again on output, but February exposes it: the day
// after 28/02 is 01/03 in a common year and 29/02 in a leap year, and the old
// code answered from whatever year it happened to be run in.
check(server.addDaysToLabel('28/02/2027', 1) === '01/03/2027',
      'the day after 28/02/2027 is 1 March (2027 is not a leap year)',
      server.addDaysToLabel('28/02/2027', 1));
check(server.addDaysToLabel('28/02/2028', 1) === '29/02/2028',
      'and after 28/02/2028 is 29 February (2028 is)',
      server.addDaysToLabel('28/02/2028', 1));

// A malformed third part must fall back to inference rather than resolve to
// year 0, which would sort before everything and never look like bad data.
// WRAPPED, because the failure mode here is a THROW, not a wrong answer: drop
// the numeric guard in labelParts and `31/12/abc` yields Date.UTC(NaN,...), an
// Invalid Date, and .toISOString() raises. An uncaught throw prints no FAIL line
// and kills every check below it -- which is this repo's own trap, a run that
// asserts nothing looking exactly like a run that passed.
const safeYmd = (fn) => { try { return ymd(fn()); } catch (e) { return `THREW: ${e.name}`; } };
check(safeYmd(() => server.parsePastDateLabel('31/12/abc', AT_JAN2)) === '2026-12-31',
      'a non-numeric third part falls back to inference',
      safeYmd(() => server.parsePastDateLabel('31/12/abc', AT_JAN2)));
check(safeYmd(() => server.parsePastDateLabel('31/12/0', AT_JAN2)) === '2026-12-31',
      'and so does a year before 1970, rather than sorting before everything',
      safeYmd(() => server.parsePastDateLabel('31/12/0', AT_JAN2)));
check(server.labelParts('31/12').yyyy === null && server.labelParts('31/12/2026').yyyy === 2026,
      'labelParts reports the year only when there is one');

// getDateLabel must stay BARE. It produces todayLabel and prev.date, which are
// a daily-update marker compared only against each other -- give it a year and
// every stored bp_live_* marker stops matching, making needsDailyUpdate true
// for every track on the first request after the deploy.
check(!/\//.test(server.getDateLabel(AT_JAN2).slice(6)),
      'getDateLabel still emits a bare DD/MM',
      server.getDateLabel(AT_JAN2));
check(server.getDateLabelY(AT_JAN2) === '02/01/2027',
      'and the year-bearing form is its own function',
      server.getDateLabelY(AT_JAN2));

// ---------------------------------------------------------------------------
console.log('\n11. The browser takes both spellings, and shows neither year');
// ---------------------------------------------------------------------------
check(client.histLabelTime('31/12/2024', AT_JAN2) === Date.UTC(2024, 11, 31),
      'histLabelTime uses a stated year',
      new Date(client.histLabelTime('31/12/2024', AT_JAN2)).toISOString().slice(0, 10));
check(client.histLabelTime('31/12', AT_JAN2) === Date.UTC(2026, 11, 31),
      'and still infers a bare one');
check(client.histMonthKey('01/01/2027', AT_JAN2) === '2027-01',
      'the month bucket follows the stated year',
      client.histMonthKey('01/01/2027', AT_JAN2));

// THE CHART CELL IS font-size:0.5rem INSIDE overflow:hidden, ~1/31st of a card.
// A year there is not extra information, it is a clipped label with nothing to
// say it was cut -- and the month heading above the bars already carries it.
check(client.histDayText('31/12/2026') === '31/12',
      'histDayText drops the year for display',
      client.histDayText('31/12/2026'));
check(client.histDayText('31/12') === '31/12',
      'and leaves a bare label alone');

// Same parity as section 7, now for the spelling the writer actually emits.
for (const l of ['31/12/2026', '01/01/2027', '16/07/2026', '16/07/2027']) {
  const a = ymd(server.parsePastDateLabel(l, AT_JAN2));
  const b = new Date(client.histLabelTime(l, AT_JAN2)).toISOString().slice(0, 10);
  check(a === b, `server and browser agree on "${l}"`, `${a} vs ${b}`);
}

// ---------------------------------------------------------------------------
console.log('\n12. The writer emits years and every reader compares by day');
// ---------------------------------------------------------------------------
// Behavioural checks cannot see these: the helpers above are correct whether or
// not the handler calls them, and a single comparison left on the raw string is
// a duplicate bar on every card.
const apiSrc2 = readFileSync(root + 'api/streams.js', 'utf8');

const emits = apiSrc2.match(/const label = `\$\{d\}\/\$\{m\}\/\$\{y\}`;/g) || [];
check(emits.length === 1, 'backfill-history writes the year into the label', `${emits.length} matches`);
check(/const key = `\$\{y\}-\$\{m\}-\$\{d\}`;/.test(apiSrc2),
      'and dedups on the real date, so two years cannot collide');

const haveSites = apiSrc2.match(/have\.has\(histDayKey\(h\.date\)\)/g) || [];
check(haveSites.length === 1, 'the "already filled" set compares by day', `${haveSites.length} matches`);
check(/new Set\(existing\.map\(h => histDayKey\(h\.date\)\)\)/.test(apiSrc2),
      'and is built from day keys, not raw strings');

// The three history-entry comparisons. prev.date is deliberately NOT here: it
// is a daily-update marker, not a history entry, and is compared only against
// todayLabel -- both bare, both from getDateLabel.
const dayCmp = apiSrc2.match(/histDayKey\(h\.date\)\s*(===|!==)/g) || [];
check(dayCmp.length === 3, 'all three history-entry comparisons go through histDayKey',
      `${dayCmp.length} of 3`);
// SCOPED TO THE CAMPAIGN-TRACK STORE (`bp_hist_*`, the `history` variable),
// which is the only one ?action=backfill-history writes. The CATALOGUE history
// (`CAT_HIST_KEY`, the `hist` variable) still compares raw strings at two sites
// and is deliberately not covered -- it is a separate store, a separate
// feature, and no year-bearing label can reach it.
//
// IT IS EXCLUDED, NOT OVERLOOKED, and it has a WORSE fault of its own that this
// change does not touch: updateCatalogHistory sorts `am - bm` then `ad - bd`,
// month number before day with no year at all, so January sorts to the FRONT of
// the array -- and `if (hist.length > 90) hist.shift()` then drops from the
// front. Past 90 entries that deletes the newest January rows. Measured
// separately; not fixed here.
check(!/history\.(?:find|filter)\(h => h\.date\s*(===|!==)/.test(apiSrc2),
      'no campaign-history comparison is left on the raw label');
check(/hist\.find\(h => h\.date === date\)/.test(apiSrc2),
      'the catalogue store is knowingly still string-compared (see comment)');

const idxSrc2 = readFileSync(root + 'index.html', 'utf8');
const shown = idxSrc2.match(/\$\{histDayText\((?:h|last|latest)\.date\)\}/g) || [];
check(shown.length === 6, 'every rendered day label goes through histDayText', `${shown.length} of 6`);
check(!/\$\{(?:h|last|latest)\.date\}/.test(idxSrc2),
      'and none is rendered raw');

console.log(`\nchecks: ${fails.length ? fails.length + ' FAILED' : 'all passed'}`);
if (fails.length) { console.log('FAILURES:\n - ' + fails.join('\n - ')); process.exit(1); }
console.log('FAILURES: 0');
