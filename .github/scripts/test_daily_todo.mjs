/*
 * TEST: api/daily-todo.js -- the daily five-artist to-do list.
 *
 *   node .github/scripts/test_daily_todo.mjs
 *
 * WHAT IS WORTH TESTING is what fails QUIETLY and plausibly: a tier computed
 * from the total instead of the weakest artist (every heavy fan looks finished),
 * a streak that breaks because today is not over yet (every fan reads 0 every
 * morning), and a campaign play counted twice (a box ticks that should not).
 * None of those throws, and all three look like working software.
 */
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-only-not-a-key';
process.env.UPSTASH_REDIS_REST_URL = process.env.UPSTASH_REDIS_REST_URL || 'https://example.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || 'test-only-not-a-key';

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// Declared at the top, not beside `answer()`: the test bodies below run as
// they are defined, which is BEFORE a `const` further down the file has left
// its temporal dead zone -- and the ReferenceError lands inside the handler's
// own try/catch, so every figure comes back blank with nothing naming why.
const PG_CAP = 1000;

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC  = resolve(HERE, '../../api/daily-todo.js');
const src  = readFileSync(SRC, 'utf8');

/*
 * STAGED WITH ITS SUPABASE CLIENT STUBBED, and its two sibling imports
 * repointed at the REAL files.
 *
 * The endpoint builds its own client from env vars, so there is no seam to
 * inject through -- and adding a test-only hook to a production handler is
 * worse than staging it. The staged copy lives in /tmp, so '../lib/...' would
 * resolve to /tmp/lib and './cron-scrobbles.js' to /tmp/cron-scrobbles.js:
 * both are repointed at the real modules rather than stubbed, because the
 * credit rule and the TRACKS list are the things under test here and a stub
 * would have this file asserting against copies of them. That is the exact
 * failure CLAUDE.md records costing five harnesses a day of silence.
 */
const dir = mkdtempSync(join(tmpdir(), 'bu-todo-'));
let built = src;
for (const [needle, replacement] of [
  [`import { createClient } from '@supabase/supabase-js';`, ''],
  [`'./artist_credit.js'`, JSON.stringify(resolve(HERE, '../../api/artist_credit.js'))],
  [`'./cron-scrobbles.js'`,      JSON.stringify(resolve(HERE, '../../api/cron-scrobbles.js'))],
]) {
  if (!built.includes(needle)) {
    console.log(`FAIL harness: api/daily-todo.js no longer contains ${needle}.`);
    console.log('     Fix this staging rather than letting the file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(needle, replacement);
}
const STAGE = join(dir, 'daily-todo.mjs');
writeFileSync(STAGE, `let __sb = null;
export function __setSb(s) { __sb = s; }
const createClient = () => __sb;
` + built);

let fails = 0, checks = 0;
const check = (cond, label, detail = '') => {
  checks++;
  if (cond) console.log(`ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};
// A HARNESS THAT CANNOT LOAD PRINTS NO `FAIL` LINE, and anything counting
// failures scores that as a pass -- the shape CLAUDE.md records costing five
// harnesses a day of silence. So a throw is a failed check, not a dead run.
const run = async (label, fn) => {
  try { await fn(); }
  catch (e) { checks++; fails++; console.log(`FAIL ${label} threw: ${e.message}`); }
};

let mod;
try { mod = await import(STAGE); }
catch (e) {
  console.log(`FAIL could not import api/daily-todo.js: ${e.message}`);
  console.log('\nFAILURES: 1');
  process.exit(1);
}
const { todoTierOf, todoStreak, todoDayKey, TODO_MEMBERS, TODO_TIERS } = mod;
check(typeof todoTierOf === 'function' && typeof todoStreak === 'function',
      'the module exports its two rules for driving directly');

// ── §1 the tier is the WEAKEST artist, never the total ───────────────────
await run('§1', () => {
  const allJump = { BLACKPINK: 300, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 };
  const t = todoTierOf(allJump);
  check(t.tier === 0 && t.min === 0,
        '300 plays of one artist clears NO rung -- the list is five boxes',
        `tier ${t.tier}, min ${t.min}`);

  const one = Object.fromEntries(TODO_MEMBERS.map(m => [m, 1]));
  check(todoTierOf(one).tier === 1, 'one of each clears rung 1');

  const four = Object.fromEntries(TODO_MEMBERS.map(m => [m, 4]));
  check(todoTierOf(four).tier === 1,
        'four of each is still rung 1 -- rungs are reached, not rounded up',
        `tier ${todoTierOf(four).tier}`);

  // The rung is decided by ROSÉ here even though the day totals 204 plays.
  const lopsided = { BLACKPINK: 60, JISOO: 60, JENNIE: 60, 'ROSÉ': 4, LISA: 20 };
  check(todoTierOf(lopsided).tier === 1,
        'and one weak artist holds the whole day at rung 1',
        `min ${todoTierOf(lopsided).min} of 204 plays`);

  const sixty = Object.fromEntries(TODO_MEMBERS.map(m => [m, 60]));
  check(todoTierOf(sixty).tier === 60, 'sixty of each clears the top rung');
  check(TODO_TIERS.join(',') === '1,5,10,20,40,60',
        'the ladder is the measured one', TODO_TIERS.join('/'));
});

// ── §2 the streak must not break because today is unfinished ─────────────
await run('§2', () => {
  // THE FAILURE THIS GUARDS is the one every fan would see: open the site at
  // 9am before playing anything and find a 12-day streak reading 0.
  const done = { '2027-01-01': true, '2027-01-02': true, '2027-01-03': true };
  const midMorning = todoStreak({ ...done, '2027-01-04': false }, '2027-01-04');
  check(midMorning.current === 3,
        'an unfinished TODAY leaves the run intact, counted to yesterday',
        `current ${midMorning.current}`);

  const finished = todoStreak({ ...done, '2027-01-04': true }, '2027-01-04');
  check(finished.current === 4, 'and finishing today extends it',
        `current ${finished.current}`);

  // An unfinished YESTERDAY is a real break -- that day is over.
  const broken = todoStreak(
    { '2027-01-01': true, '2027-01-02': true, '2027-01-03': false, '2027-01-04': false },
    '2027-01-04');
  check(broken.current === 0, 'an unfinished YESTERDAY does break it',
        `current ${broken.current}`);
});

// ── §3 the best streak is the longest run, not the current one ───────────
await run('§3', () => {
  const h = {
    '2027-01-01': true, '2027-01-02': true, '2027-01-03': true, '2027-01-04': true,
    '2027-01-05': false,
    '2027-01-06': true, '2027-01-07': true,
  };
  const s = todoStreak(h, '2027-01-07');
  check(s.best === 4, 'the best run is found anywhere in the window', `best ${s.best}`);
  check(s.current === 2, 'while the current one is only the latest run',
        `current ${s.current}`);
  check(s.best >= s.current, 'and best is never below current');
});

// ── §4 the day is the UTC day ────────────────────────────────────────────
await run('§4', () => {
  // 23:30 in Rome on 1 January is 22:30 UTC, still 1 January. But 00:30 Rome on
  // 2 January is 23:30 UTC on the 1st -- the site's day has NOT rolled yet, and
  // a local-hour boundary is the bug CLAUDE.md records six copies of.
  check(todoDayKey(new Date('2027-01-01T23:30:00Z')) === '2027-01-01',
        '23:30 UTC is still the same UTC day');
  check(todoDayKey(new Date('2027-01-02T00:30:00Z')) === '2027-01-02',
        'and 00:30 UTC is the next one');
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check(!/Europe\/|America\/|Asia\/|timeZone:/.test(bare),
        'and no named timezone appears anywhere in the file');
});

// ── §5 the two halves sum, and cannot double count ───────────────────────
await run('§5', async () => {
  const today = todoDayKey();
  const calls = {};
  const fake = fakeSb({
    calls,
    // ONE campaign play each, from user_daily_counts.
    daily: [{ day_key: today, jump: 1, click: 1, solo: 1, newtrick: 1, rockstar: 1 }],
    rpc: [
      // extension buckets -> members
      { source: 'extension', day_key: today, label: 'solo_rose',  plays: 9 },
      { source: 'extension', day_key: today, label: 'bp_group',   plays: 2 },
      // chartsfy raw credits -> through the SHARED rule
      { source: 'chartsfy',  day_key: today, label: 'JENNIE, Grand Theft Auto VI', plays: 4 },
      { source: 'chartsfy',  day_key: today, label: 'LiSA',       plays: 99 },
      { source: 'chartsfy',  day_key: today, label: 'Tame Impala', plays: 50 },
    ],
  });
  const out = await drive(fake);
  check(out.counts['BLACKPINK'] === 3, 'campaign + extension sum for BLACKPINK (1+2)',
        `${out.counts['BLACKPINK']}`);
  check(out.counts['ROSÉ'] === 10, 'and for ROSÉ (1 campaign + 9 extension)',
        `${out.counts['ROSÉ']}`);
  check(out.counts['JENNIE'] === 5, 'a suffixed credit still credits JENNIE (1+4)',
        `${out.counts['JENNIE']}`);
  // THE LOOK-ALIKE GUARD, which is the dangerous one: LiSA is a different
  // person and 99 of her plays must not land in LISA's box.
  check(out.counts['LISA'] === 1, 'LiSA credits NOBODY -- 99 plays stay out of LISA',
        `${out.counts['LISA']}`);
  check(calls.rpcName === 'todo_raw_artist_days',
        'the non-campaign half is GROUPED IN POSTGRES, not paged into JS',
        calls.rpcName);
  check(out.tier === 1 && out.min === 1, 'and the day reaches rung 1', `tier ${out.tier}`);
});

// ── §6 a campaign track id is never read as an artist bucket ─────────────
await run('§6', async () => {
  const today = todoDayKey();
  // `solo` IS a campaign track id (JENNIE's SOLO). A prefix match on 'solo%'
  // in the SQL or here would pull it into the non-campaign half and count it
  // twice. The row below is what that bug would send.
  const out = await drive(fakeSb({
    daily: [{ day_key: today, solo: 7 }],
    rpc: [{ source: 'extension', day_key: today, label: 'solo', plays: 7 }],
  }));
  check(out.counts['JENNIE'] === 7,
        "a 'solo' row is not a bucket, so JENNIE counts 7 and not 14",
        `${out.counts['JENNIE']}`);
});

// ── §7 an empty box says WHY it is empty ─────────────────────────────────
await run('§7', async () => {
  const today = todoDayKey();
  const out = await drive(fakeSb({ daily: [{ day_key: today, jump: 5 }] }));
  check(out.coverage.campaign === true && out.coverage.partial === true,
        'a fan with no raw-play source is reported as PARTIAL, not as inactive',
        JSON.stringify(out.coverage));
  check(Array.isArray(out.coverage.nonCampaign) && out.coverage.nonCampaign.length === 0,
        'and the sources that could not answer are named by their absence');
});

// ── §8 source shape: no Last.fm, one rule ────────────────────────────────
await run('§8', () => {
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // OWNER INSTRUCTION, 2027-01-01: "stop asking lastfm". This endpoint adds no
  // Last.fm call of its own. Comments are stripped first because the reasoning
  // above mentions Last.fm by name -- the same trap that made an earlier probe
  // match its own explanation.
  check(!/lastfm|last\.fm|audioscrobbler/i.test(bare),
        'the endpoint makes no Last.fm call of its own');
  check(/from '\.\/artist_credit\.js'/.test(bare),
        'the credit rule is IMPORTED from the shared module, never re-written here');
  const copies = (bare.match(/wrCreditedTo/g) || []).length;
  check(copies >= 2 && !/function wrCreditedTo/.test(bare),
        'and it is called, not redefined', `${copies} references, 0 definitions`);
  check(/await import\('\.\/cron-scrobbles\.js'\)/.test(bare),
        'TRACKS is imported LAZILY -- a static import would carry the cron\'s unguarded Redis init');
});

// ── §9 ListenBrainz and Stats.fm count, and are NAMED ────────────────────
//
// The whole point of user_artist_days. Before 2027-01-01 a fan on either source
// could only ever tick a box they had filled with a campaign track, because the
// cron read their full play list, matched it against TRACKS and discarded the
// rest.
await run('§9', async () => {
  const today = todoDayKey();
  const calls = {};
  const out = await drive(fakeSb({
    calls,
    daily: [{ day_key: today, jump: 1 }],          // one campaign play for BLACKPINK
    rpc: [],                                       // no extension, no chartsfy
    artistDays: [
      { day_key: today, source: 'listenbrainz', bp: 2, jisoo: 3, jennie: 0, rose: 0, lisa: 0, truncated: false },
      { day_key: today, source: 'statsfm',      bp: 0, jisoo: 0, jennie: 4, rose: 5, lisa: 6, truncated: false },
    ],
  }));
  check(out.counts['BLACKPINK'] === 3, 'campaign + ListenBrainz sum for BLACKPINK (1+2)',
        `${out.counts['BLACKPINK']}`);
  check(out.counts['JISOO'] === 3, 'ListenBrainz alone carries JISOO', `${out.counts['JISOO']}`);
  check(out.counts['LISA'] === 6, 'and Stats.fm alone carries LISA', `${out.counts['LISA']}`);
  // SUMMED ACROSS SOURCES, since a fan may run both and they cover different
  // listening; the store's key is (fan, day, source) precisely so one cannot
  // overwrite the other.
  check(out.counts['ROSÉ'] === 5, 'the two sources add rather than replace', `${out.counts['ROSÉ']}`);
  check(out.coverage.partial === false,
        'such a fan is NOT reported as campaign-only any more', JSON.stringify(out.coverage));
  check(out.coverage.nonCampaign.includes('listenbrainz') && out.coverage.nonCampaign.includes('statsfm'),
        'and both sources are named', `[${out.coverage.nonCampaign}]`);
  check(calls.tables.includes('user_artist_days'),
        'the store really is read', `[${calls.tables}]`);
});

// ── §10 a source that answered and found nothing still counts as COVERAGE ──
await run('§10', async () => {
  const today = todoDayKey();
  const out = await drive(fakeSb({
    daily: [{ day_key: today, jump: 1 }],
    artistDays: [
      { day_key: today, source: 'listenbrainz', bp: 0, jisoo: 0, jennie: 0, rose: 0, lisa: 0, truncated: false },
    ],
  }));
  // THE ROW'S EXISTENCE IS THE FACT. A fan whose ListenBrainz answered and held
  // nothing but campaign tracks must not be told we cannot see their
  // ListenBrainz -- that is the confident-wrong-label fault `coverage` exists to
  // avoid, and counting only non-zero sources would reintroduce it.
  check(out.coverage.partial === false && out.coverage.nonCampaign.includes('listenbrainz'),
        'an all-zero row still names its source', JSON.stringify(out.coverage));
});

// ── §11 a cut-short window says so ───────────────────────────────────────
await run('§11', async () => {
  const today = todoDayKey();
  const out = await drive(fakeSb({
    daily: [{ day_key: today, jump: 1 }],
    artistDays: [
      { day_key: today, source: 'statsfm', bp: 9, jisoo: 0, jennie: 0, rose: 0, lisa: 0, truncated: true },
    ],
  }));
  // Stats.fm's top/tracks is capped at 100 DISTINCT songs a window. A figure
  // that cannot admit it is short gets read as a count -- and on this list that
  // means telling a fan they did not play ROSÉ when she fell off the end.
  check(out.coverage.truncated === true, 'the cap is reported, not hidden',
        JSON.stringify(out.coverage));

  const clean = await drive(fakeSb({
    daily: [{ day_key: today, jump: 1 }],
    artistDays: [
      { day_key: today, source: 'statsfm', bp: 9, jisoo: 0, jennie: 0, rose: 0, lisa: 0, truncated: false },
    ],
  }));
  // ...and NOT reported otherwise. A caveat that is always there says nothing.
  check(clean.coverage.truncated === false, 'and a complete window says nothing',
        JSON.stringify(clean.coverage));
});

// ── A TABLE-AWARE SUPABASE STAND-IN ────────────────────────────────────────
//
// The first version of this fake answered EVERY `from(table)` with the same
// rows, which is the shape CLAUDE.md warns about twice: "a stand-in more
// forgiving than the service it stands in for cannot see the one failure the
// code exists to survive". With two tables read in one request it is worse than
// forgiving -- it is wrong in a way that passes: user_daily_counts rows handed
// back for user_artist_days have no artist columns and no `source`, so they
// contribute 0 and name nothing, and a read pointed at the wrong table entirely
// would look exactly like a fan with no non-campaign plays.
//
// A TABLE NOT LISTED IS A FAILED CHECK, not an empty result, for the same
// reason: a read of a table this file has never heard of is the next instance
// of that bug, and returning [] for it hides it.
/*
 * POSTGREST CAPS A RESULT AT 1000 ROWS AND IGNORES .limit() ABOVE IT, for an
 * RPC exactly as for a select. The fake enforces that, because a stand-in more
 * forgiving than the service it stands in for cannot see the one failure the
 * code exists to survive -- which in this project has now cost a Chartsfy probe
 * a false "largely disjoint", the Wrapped panel its totals, and a backfill
 * 259,622 plays. With the cap here, dropping the paging really does return a
 * short read.
 */
function answer(rows, what, from, to) {
  if (rows === null) {
    check(false, `harness: the endpoint read an unexpected table`, what);
    return Promise.resolve({ data: [], error: { message: 'unexpected table' } });
  }
  const want = Math.min(to - from + 1, PG_CAP);
  return Promise.resolve({ data: rows.slice(from, from + want), error: null });
}

function fakeSb({ daily = [], rpc = [], artistDays = [], calls = {} } = {}) {
  calls.tables = calls.tables || [];
  calls.rpc = calls.rpc || 0;
  return {
    from(table) {
      calls.tables.push(table);
      const rows = table === 'user_daily_counts' ? daily
                 : table === 'user_artist_days'  ? artistDays
                 : null;
      const q = {
        select: () => q, eq: () => q, gte: () => q, lte: () => q, order: () => q,
        limit: n => answer(rows, table, 0, (n || PG_CAP) - 1),
        range: (a, b) => answer(rows, table, a, b),
      };
      return q;
    },
    rpc(name, args) {
      calls.rpc++; calls.rpcName = name; calls.rpcArgs = args;
      calls.rpcPages = (calls.rpcPages || 0) + 1;
      // CHAINABLE AND THENABLE, because the endpoint pages the RPC the same way
      // it pages a select: supabase-js returns a builder from .rpc() and a
      // caller may await it directly or go on chaining.
      const r = {
        order: () => r,
        range: (a, b) => answer(rpc, name, a, b),
        then: (res, rej) => answer(rpc, name, 0, PG_CAP - 1).then(res, rej),
      };
      return r;
    },
  };
}

// Drive the handler with a stubbed Supabase, returning the parsed body.
async function drive(fakeSb) {
  mod.__setSb(fakeSb);
  let body = null;
  const res = {
    setHeader() {}, status() { return res; },
    json(j) { body = j; return res; }, end() { return res; },
  };
  await mod.default({ method: 'GET', query: { appUserId: '00000000-0000-4000-8000-000000000001' } }, res);
  mod.__setSb(null);
  return body;
}

// ── §12 per-artist streaks ───────────────────────────────────────────────
//
// Asked for 2027-01-01: "by tapping on each row you can see them". What fails
// QUIETLY here is a per-artist run computed from the wrong thing -- the five of
// five rule, a different rung, or the day's total -- because each of those
// produces five perfectly plausible numbers.
await run('§12', async () => {
  const today = todoDayKey();
  const d = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000)
    .toISOString().slice(0, 10);
  // Four days. JISOO is missed on the middle one and nobody else is, so the
  // five-of-five run is 2 while four of the five have run 4.
  const daily = [
    { day_key: d(3), jump: 1, flower: 1, solo: 1, ttte: 1, rockstar: 1 },
    { day_key: d(2), jump: 1, flower: 0, solo: 1, ttte: 1, rockstar: 1 },
    { day_key: d(1), jump: 1, flower: 1, solo: 1, ttte: 1, rockstar: 1 },
    { day_key: d(0), jump: 1, flower: 1, solo: 1, ttte: 1, rockstar: 1 },
  ];
  const out = await drive(fakeSb({ daily }));

  check(out.streak.current === 2,
        'one artist missed ends the FIVE-OF-FIVE run there', `current ${out.streak.current}`);
  check(out.streaks?.['JISOO']?.current === 2,
        "and that artist's own run is the same length", `${out.streaks?.['JISOO']?.current}`);
  // THE POINT OF THE FEATURE. The other four kept playing through the gap, and
  // a per-artist run that copied the list's answer would read 2 for all five --
  // five plausible numbers, every one of them the headline figure restated.
  check(out.streaks?.['BLACKPINK']?.current === 4,
        'while the four who did not miss keep a run of their own (4)',
        `${out.streaks?.['BLACKPINK']?.current}`);
  check(['JENNIE', 'ROSÉ', 'LISA'].every(m => out.streaks?.[m]?.current === 4),
        'for every one of them, not just the first');

  // A TICK AND A STREAK CANNOT DISAGREE. Both come off the same perDay, so a
  // row reading "45 plays ✓" above "no run yet" is not a state the endpoint can
  // reach -- and a fixture that produced one is how this check was found.
  check(TODO_MEMBERS.every(m =>
          ((out.counts[m] || 0) >= 1) === (out.streaks[m].current >= 1)),
        "today's tick and today's streak agree for all five",
        TODO_MEMBERS.map(m => `${m}:${out.counts[m]}/${out.streaks[m].current}`).join(' '));
});

// ── §13 a run that reaches the edge of what we looked at is a FLOOR ──────
await run('§13', () => {
  // The window is bounded (90 days by default) and a fan's data starts when it
  // starts; either way the walk-back stops for want of evidence rather than at
  // a miss. Reporting 90 there asserts day 91 was missed, which nobody checked
  // -- and on the artist a fan plays daily it is the usual case, not an edge.
  const run4 = { '2027-01-01': true, '2026-12-31': true, '2026-12-30': true, '2026-12-29': true };
  const edge = todoStreak(run4, '2027-01-01');
  check(edge.current === 4 && edge.atEdge === true,
        'a run reaching the oldest day we hold is flagged as a floor',
        `current ${edge.current} atEdge ${edge.atEdge}`);
  check(edge.bestAtEdge === true, 'and so is a best run that starts there');

  const stopped = todoStreak({ ...run4, '2026-12-28': false }, '2027-01-01');
  check(stopped.current === 4 && stopped.atEdge === false,
        'a run that stops at a REAL miss is exact, not a floor',
        `current ${stopped.current} atEdge ${stopped.atEdge}`);
  check(stopped.bestAtEdge === false, 'and its best is exact too');

  // A FAN WITH NO RUN IS NOT AT ANY EDGE. atEdge on a zero would put a "+" on
  // nothing, which reads as a run we could not measure rather than none.
  const none = todoStreak({ '2027-01-01': false }, '2027-01-01');
  check(none.current === 0 && none.atEdge === false,
        'no run is never reported as a floor', `atEdge ${none.atEdge}`);

  // The best run is flagged SEPARATELY: a current run that stops at a real miss
  // sits beside a best that began at the edge, and one flag for both would put
  // a "+" on the exact figure.
  const mixed = todoStreak({
    '2026-12-20': true, '2026-12-21': true, '2026-12-22': true, '2026-12-23': true,
    '2026-12-24': false,
    '2026-12-25': true, '2027-01-01': false,
  }, '2027-01-01');
  check(mixed.bestAtEdge === true && mixed.atEdge === false,
        'the two flags are independent', `atEdge ${mixed.atEdge} bestAtEdge ${mixed.bestAtEdge}`);
});

// ── §14 a year-long window, and the paging widening it forced ────────────
//
// Owner, 2027-01-02: "if its 365 days, show it. Don't stop at 90, just show the
// actual number as far as we can reach". The window was 90, so a run on a row
// the fan plays daily came back as "90+" -- a figure about the window and not
// about them.
//
// WHAT FAILS QUIETLY is not the number in the clamp, it is the read underneath
// it. PostgREST caps a result at 1000 rows and IGNORES .limit() above it, for
// an RPC as for a select; the extension half of todo_raw_artist_days groups by
// the five artist buckets, so a heavy fan is ~450 rows over 90 days and ~1,825
// over a year. A truncated read UNDER-reports, and a day the read never reached
// looks exactly like a day with no play in it -- which BREAKS a streak that is
// really intact. The fake caps at PG_CAP for this reason, so "paged" and "not
// paged" give different answers here rather than both looking right.
await run('§14', async () => {
  const today = todoDayKey();
  const d = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000)
    .toISOString().slice(0, 10);

  // The window itself, read off the bounds the endpoint really sent rather than
  // off the constant -- a clamp that is 365 and a query that still asks for 90
  // is the half-wired case, and the figures would look perfectly reasonable.
  {
    const calls = {};
    await drive(fakeSb({ daily: [], rpc: [], artistDays: [], calls }));
    const from = String(calls.rpcArgs?.p_from || '').slice(0, 10);
    check(from === d(364), 'the window asked for is a YEAR, not 90 days', `${from} (want ${d(364)})`);
  }

  // 1,500 grouped rows: one page and a bit. Counted whole, or the fan's oldest
  // 500 days silently stop existing.
  {
    const rpc = [];
    for (let i = 0; i < 1500; i++) {
      rpc.push({ source: 'extension', day_key: d(i % 300), label: 'bp_group', plays: 1 });
    }
    const out = await drive(fakeSb({ daily: [], rpc, artistDays: [] }));
    const total = Object.values(out.history || {})
      .reduce((a, h) => a + (h.counts?.BLACKPINK || 0), 0);
    check(total === 1500, 'every grouped row is read, past PostgREST\'s 1000-row cap', `${total}`);
    check(out.coverage.readTruncated === false,
          'and a read that finished says so', `${out.coverage.readTruncated}`);
  }

  // The same for user_artist_days, whose bound used to be 800 on the arithmetic
  // "365 days x 2 sources = 730". Musicat would make it 1,095 (task #30), so the
  // count was a sentence with an expiry date rather than a guarantee.
  {
    const artistDays = [];
    for (let i = 0; i < 1200; i++) {
      artistDays.push({ day_key: d(i % 300), source: i % 2 ? 'statsfm' : 'listenbrainz',
                        bp: 1, jisoo: 0, jennie: 0, rose: 0, lisa: 0, truncated: false });
    }
    const out = await drive(fakeSb({ daily: [], rpc: [], artistDays }));
    const total = Object.values(out.history || {})
      .reduce((a, h) => a + (h.counts?.BLACKPINK || 0), 0);
    check(total === 1200, 'user_artist_days is paged too, not bounded at a row count', `${total}`);
  }

  // AND WHEN THE PAGING ITSELF GIVES UP IT SAYS SO. A short read that cannot
  // report being short gets read as a count -- the shape this project has read
  // as an answer twice (a Chartsfy probe's "largely disjoint" off 1000 rows, and
  // the Wrapped panel's totals off 1000 of 146,611).
  {
    const rpc = [];
    for (let i = 0; i < 8200; i++) {
      rpc.push({ source: 'extension', day_key: d(i % 300), label: 'bp_group', plays: 1 });
    }
    const out = await drive(fakeSb({ daily: [], rpc, artistDays: [] }));
    check(out.coverage.readTruncated === true,
          'a read that hit its own page stop is reported, not hidden',
          `${out.coverage.readTruncated}`);
  }
});

console.log(`\nchecks: ${checks}`);
console.log(`FAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
