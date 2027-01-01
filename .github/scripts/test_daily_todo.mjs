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
        limit: () => {
          if (rows === null) {
            check(false, `harness: the endpoint read an unexpected table`, table);
            return Promise.resolve({ data: [], error: { message: 'unexpected table' } });
          }
          return Promise.resolve({ data: rows, error: null });
        },
      };
      return q;
    },
    rpc(name, args) {
      calls.rpc++; calls.rpcName = name; calls.rpcArgs = args;
      return Promise.resolve({ data: rpc, error: null });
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

console.log(`\nchecks: ${checks}`);
console.log(`FAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
