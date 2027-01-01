// THE WRAPPED MUST NOT LIE ABOUT ITS OWN WINDOW.
//
// Run: node .github/scripts/test_wrapped.mjs
//
// A year-in-review is the one page on this site whose whole content is a claim
// about time, and this repo's history is mostly claims about time going wrong:
// eight copies of a day boundary that read a local hour, a goal history that
// sums four tracks while the live bar sums twenty, `*_all` sums that stopped at
// `lwm`, a per-track Last.fm list that had to be edited in lockstep on every
// release. Every one of those was invisible from the page. A Wrapped inherits
// all of them at once and adds its own: it is read by fans, once, as a statement
// about what they did, and nobody cross-checks a number that flatters.
//
// So the four things pinned here are the four that cannot be seen by looking:
//   1. the song list is DERIVED, not written out, so a new release joins by
//      itself and cannot be silently omitted;
//   2. a song's anchor is the first day it had a PLAY, not the first row that
//      mentions it - a column added in December carries a defaulted 0 back to
//      August, and min(day_key) would date every song to the table's birth;
//   3. ranking is available BOTH ways, because a flat total hands the crown to
//      JUMP for everyone for ever;
//   4. the window and the all-time figures are different measurements and are
//      never added.
//
// Built against the real module with only its npm imports stubbed, the same
// harness shape as test_source_overlap and test_dead_account_isolation.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = '.github/../api/wrapped.js';
const src = readFileSync(SRC, 'utf8');

let fails = 0;
const _f = (n) => (n === undefined ? '(none)' : Number(n).toLocaleString());
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
];
let built = src;
// THE STAGED MODULE IS WRITTEN INTO /tmp, so its '../lib/' import would resolve
// to /tmp/lib and this harness would die on LOAD -- printing a stack and no
// FAILURES line, which anything counting failures reads as a pass. That is the
// exact shape CLAUDE.md records costing five harnesses a day of silence when
// api/cron-scrobbles.js gained a sibling import. Repointed at the real module
// rather than stubbed, so the attribution rule under test is the shipped one.
{
  const before = built;
  built = built.replace("'../lib/artist_credit.mjs'",
                        JSON.stringify(resolve(SRC, '../../lib/artist_credit.mjs')));
  if (built === before) {
    console.log('FAIL harness: api/wrapped.js no longer imports lib/artist_credit.mjs.');
    console.log('     If the attribution rule moved again, repoint this rather than deleting it.');
    process.exit(1);
  }
}
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     The import lines in api/wrapped.js have changed; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}

const prelude = `
const Redis = { fromEnv: () => ({
  get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
}) };
// A Supabase stub that answers a small, real page of rows. Needed so a request
// that gets PAST the gate runs all the way to the response that sets the cache
// header — with the stub throwing, the owner's call ended at a 503 and the
// header assertion was reading one that had never been set. That is how the
// "a gated response gets a public s-maxage" mutation passed against broken
// code on its first run.
const createClient = () => ({
  from: (table) => {
    (globalThis.__sbReads ||= []).push(table);
    // THE BUILDER MUST STAY A BUILDER AFTER range(), AND IT DID NOT.
    //
    // allRows() calls .range(...) and THEN .eq('app_user_id', ...), which is
    // valid supabase-js — range returns the builder. This stub made range
    // terminal, so every personal request died on "q.eq is not a function",
    // answered 500, and no test noticed: the personal checks all asserted
    // the ABSENCE of something (no extra archive read, no id in the body),
    // which a 500 satisfies perfectly. Three mutations passed against
    // knowingly broken code before this was found.
    //
    // So q is thenable instead, and awaiting it is what runs the query.
    let page = 0;
    const rows = () => {
      if (page > 0) return [];                 // one page, then the end
      if (table === 'leaderboard_archive') {
        // Driven by the test: a read that fails must not become a zero.
        if (globalThis.__archiveFails) throw Object.assign(new Error('boom'), { __stub: 1 });
        // One daily standing in which u1 tops the overall board and u2 tops
        // a track board, so a personal request has a real win to count and
        // "nobody won" is distinguishable from "the walk never happened".
        return [{
          period: 'daily', period_key: '2026-12-01',
          users: {
            // daily_quiet is on nil for everyone: a board that existed that
            // day and nobody played. Without the topScore > 0 guard the first
            // entry walked gets crowned on it.
            a: { appUserId: 'u1', scores: { daily_all: 900, daily_jump: 10, daily_quiet: 0 } },
            b: { appUserId: 'u2', scores: { daily_all: 100, daily_jump: 50, daily_quiet: 0 } },
          },
        }];
      }
      // Driven by the test so the OG section can set up duplicate handles.
      // Empty by default, which is what every other section wants: no OG
      // rows means no OG tile and no rank, and nothing else changes.
      if (table === 'beta_testers') return globalThis.__betaRows || [];
      if (table === 'linked_accounts') return globalThis.__linkRows || [];
      return [{
        app_user_id: 'u1', day_key: '2026-12-01', updated_at: null,
        by_source: null, jump: 5, ccety: 0,
      }];
    };
    const q = {
      select: () => q, gte: () => q, lte: () => q, eq: () => q, in: () => q,
      order: () => q, limit: () => q, lt: () => q,
      range: (from) => { page = from; return q; },
      then: (ok, no) => Promise.resolve()
        .then(() => (table === 'leaderboard_archive' && globalThis.__archiveFails)
          ? { data: null, error: { message: 'stub: archive unreadable' } }
          : { data: rows(), error: null })
        .then(ok, no),
    };
    return q;
  },
});
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-wrapped-'));

// api/wrapped.js imports OG_CUTOFF from api/beta.js, and the module is built
// in a temp dir so that relative import has nothing to resolve. beta.js
// cannot simply be copied either — it pulls in the same npm packages this
// harness exists to stub.
//
// So a shim is written beside it exporting ONLY that constant, with the
// value READ OUT OF THE REAL FILE. Hardcoding the date here would recreate
// exactly the drift the export was added to prevent: the test would keep
// passing while the Wrapped and the badge disagreed about who is OG.
const betaSrc = readFileSync(SRC.replace('wrapped.js', 'beta.js'), 'utf8');
const cutoff = betaSrc.match(/export const OG_CUTOFF = new Date\('([^']+)'\)/);
if (!cutoff) {
  console.log('FAIL harness: OG_CUTOFF is no longer exported from api/beta.js in the');
  console.log('     expected form. Fix this read rather than inventing a date here.');
  process.exit(1);
}
writeFileSync(join(dir, 'beta.js'), `export const OG_CUTOFF = new Date('${cutoff[1]}');\n`);

const modPath = join(dir, 'wrapped.mjs');
writeFileSync(modPath, prelude + built);
globalThis.__store = new Map();

const m = await import('file://' + modPath);
check(typeof m.aggregate === 'function' && typeof m.default === 'function',
      'harness built the real module');

const row = (day, user, counts) => ({
  app_user_id: user, day_key: day, updated_at: '2026-12-05T00:00:00Z',
  by_source: null, jump: 0, shutdown: 0, ccety: 0, ...counts,
});

// ── 1. the song list is derived from the row ─────────────────────────────
console.log('\n--- 1. the song list is derived from the data, not written out here');
{
  const ids = m.trackIdsOf(row('2026-12-01', 'a', { jump: 3 }));
  check(ids.includes('jump') && ids.includes('ccety'), 'real columns are songs');
  check(!ids.includes('app_user_id') && !ids.includes('day_key')
        && !ids.includes('updated_at') && !ids.includes('by_source'),
        'bookkeeping columns are not songs', ids.filter(i => i.includes('_')).join(',') || 'none');

  // THE POINT OF DERIVING IT. A release six months from now gets a migration and
  // a column; nothing in api/wrapped.js is edited, and the song still appears.
  // If this ever fails, somebody has replaced the derivation with a list and the
  // next single will be missing from the Wrapped with nothing in any log.
  const future = m.trackIdsOf(row('2027-06-01', 'a', { someFutureSingle: 12 }));
  check(future.includes('someFutureSingle'),
        'a column that did not exist when this file was written is counted anyway');

  const agg = m.aggregate([row('2027-06-01', 'a', { someFutureSingle: 12 })], '2027-06-01');
  check(agg.totalPlays === 12, 'and its plays reach the total', `got ${agg.totalPlays}`);
}

// ── 2. a song's anchor is its first PLAY, not its first row ──────────────
console.log('\n--- 2. a song is dated from its first play, not from the table\'s birth');
{
  // ccety's column exists on every row back to August, defaulted to 0. Its real
  // first play is in December. min(day_key) would say August and the per-day rate
  // would be divided by 115 days instead of 2 - understating the newest release
  // by ~60x, in the direction that makes a new single look like a flop.
  const rows = [
    row('2026-08-13', 'a', { jump: 5 }),
    row('2026-10-01', 'a', { jump: 5 }),
    row('2026-12-04', 'a', { jump: 5, ccety: 40 }),
    row('2026-12-05', 'a', { jump: 5, ccety: 40 }),
  ];
  const agg = m.aggregate(rows, '2026-12-05');
  check(agg.firstDays.ccety === '2026-12-04',
        'ccety is anchored to its first play', `got ${agg.firstDays.ccety}`);
  check(agg.firstDays.jump === '2026-08-13',
        'jump is anchored to ITS first play', `got ${agg.firstDays.jump}`);
  const c = agg.songs.find(s => s.id === 'ccety');
  check(c.daysAvailable === 2, 'so ccety is credited 2 days, not 115', `got ${c.daysAvailable}`);
}

// ── 3. both rankings, because the flat one is a trap ─────────────────────
console.log('\n--- 3. a two-day-old song can out-rank JUMP, by the measure that says so');
{
  const rows = [];
  for (let i = 0; i < 100; i++) {
    const d = new Date(Date.UTC(2026, 7, 13) + i * 86400000).toISOString().slice(0, 10);
    rows.push(row(d, 'a', { jump: 10 }));
  }
  rows.push(row('2026-12-04', 'a', { ccety: 300 }));
  rows.push(row('2026-12-05', 'a', { ccety: 300 }));
  const agg = m.aggregate(rows, '2026-12-05');

  const byPlays = agg.songs.filter(s => s.plays > 0);
  check(byPlays[0].id === 'jump',
        'by total plays JUMP leads, as it always will', `${byPlays[0].id} ${byPlays[0].plays}`);

  const byRate = [...byPlays].sort((a, b) => b.perDay - a.perDay);
  check(byRate[0].id === 'ccety',
        'by plays-per-day-available the new single leads',
        `${byRate[0].id} ${byRate[0].perDay}/day vs jump ${byPlays[0].perDay}/day`);
  // Assert the VALUE, not that the key exists: a perDay that silently came back
  // null or equal to plays would satisfy "has a perDay" and reorder nothing.
  //
  // THE DENOMINATOR IS DAYS AVAILABLE, NOT DAYS PLAYED, and getting that wrong
  // is what the first version of this assertion did - it expected 1000/100 and
  // read 1000/115. JUMP's 100 rows span 115 calendar days from 13 Aug to 5 Dec,
  // so 8.7 is correct and 10 was the mistake.
  //
  // Dividing by days PLAYED would measure how hard a fan goes when they play a
  // song at all, and would rank a song played once at 300 plays level with one
  // played 300 times a day for a year. Days available measures what the page
  // actually claims: most played since it came out.
  check(byRate[0].perDay === 300 && byPlays[0].perDay === 8.7,
        'and both rates divide by days AVAILABLE',
        `ccety ${byRate[0].perDay}, jump ${byPlays[0].perDay} (1000 plays / 115 days available)`);
}

// ── 4. streaks are calendar adjacency ────────────────────────────────────
console.log('\n--- 4. a streak is consecutive DAYS, not consecutive rows');
{
  // A fan with a gap simply has no row for the missing day, so neighbouring
  // entries in the list can be a month apart. Counting list neighbours would
  // report this as a 5-day streak.
  const gappy = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-12-01', '2026-12-02'];
  check(m.longestStreak(gappy) === 3, 'a gap breaks the run', `got ${m.longestStreak(gappy)}`);
  check(m.longestStreak(['2026-11-01']) === 1, 'one day is a streak of 1');
  check(m.longestStreak([]) === 0, 'no days is 0');
  // Duplicates must not inflate it: two rows for one day is one day.
  check(m.longestStreak(['2026-11-01', '2026-11-01', '2026-11-02']) === 2,
        'the same day twice is still one day', `got ${m.longestStreak(['2026-11-01','2026-11-01','2026-11-02'])}`);
  // Across a month end, where naive date arithmetic breaks.
  check(m.longestStreak(['2026-11-29', '2026-11-30', '2026-12-01']) === 3,
        'a run crossing a month end is unbroken');
}

// ── 5. pagination ───────────────────────────────────────────────────────
console.log('\n--- 5. a full page is not mistaken for the whole table');
{
  // The client caps a select at 1000 and returns exactly that many without
  // complaint - a limit that looks like an answer. The table holds ~15.5k rows,
  // so a single unpaginated read would report a community total 15x short and
  // nothing anywhere would say so.
  let calls = 0;
  // THE STUB RECORDS THE BOUNDS RATHER THAN SWALLOWING THEM. It had `gte` and
  // no `lte` at all, so the day the window gained an upper bound this section
  // died on "q.lte is not a function" -- and a stub that answers whatever is
  // asked of it cannot see a bound that went missing either. Both are the same
  // fault: a stand-in more forgiving than the service it stands in for.
  const filters = [];
  const fake = {
    from: () => {
      const q = {
        select: () => q, order: () => q, eq: () => q,
        gte: (c, v) => { filters.push(['gte', c, v]); return q; },
        lte: (c, v) => { filters.push(['lte', c, v]); return q; },
        range: (from, to) => {
          calls++;
          const n = Math.max(0, Math.min(2500, to + 1) - from);
          return Promise.resolve({
            data: Array.from({ length: n }, (_, i) => row('2026-12-01', 'u' + (from + i), { jump: 1 })),
            error: null,
          });
        },
      };
      return q;
    },
  };
  const rows = await m.allRows(fake);
  check(rows.length === 2500, 'all 2500 rows are read', `got ${rows.length} in ${calls} pages`);
  check(calls === 3, 'in three pages', `got ${calls}`);
  // ── AND IT IS BOUNDED AT BOTH ENDS ────────────────────────────────────
  //
  // The lower bound had always been here; the upper one was missing, and a
  // missing upper bound on a ROLLING window is invisible until the day it is
  // the only thing doing anything. `windowTo` was today's UTC date, so at
  // 00:00 UTC on 1 January, January's plays would have flowed into the "2026
  // Recap" and every figure would have gone on climbing, plausibly, for ever.
  // Found because a countdown was asked for on 2026-12-31: a card promising
  // that counting stops tonight, above a server that never stopped counting.
  const lo = filters.find(f => f[0] === 'gte' && f[1] === 'day_key');
  const hi = filters.find(f => f[0] === 'lte' && f[1] === 'day_key');
  check(lo && lo[2] === m.WINDOW_FROM, 'and the read starts at the window',
        lo ? String(lo[2]) : 'no lower bound');
  check(hi && hi[2] === m.WINDOW_TO, 'and ENDS at it, rather than running on past the year',
        hi ? String(hi[2]) : 'no upper bound -- the Recap keeps growing into next year');
}

// ── 6. the day boundary ─────────────────────────────────────────────────
console.log('\n--- 6. the window end is a UTC day, in every month');
{
  // An eighth copy of the 2-AM-Rome boundary was found live in api/leaderboard.js
  // on the day this file was written, so this is not hypothetical. A Wrapped
  // buckets by day more than anything else on the site.
  const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check(!/timeZone:\s*['"`]/.test(code), 'no named timezone is read');
  check(!/\b(7200000|7200)\b[^\n;]{0,60}\b(3600000|3600)\b|\b(3600000|3600)\b[^\n;]{0,60}\b(7200000|7200)\b/.test(code),
        'no 1h/2h offset pair');
  check(!/getUTCHours\(\s*\)/.test(code), 'no hour-of-day is consulted to pick a date');
  // And the real function, at the instants that caught the eighth copy.
  for (const iso of ['2026-12-05T00:30:00Z', '2026-10-25T00:30:00Z', '2026-06-15T00:30:00Z']) {
    const real = Date;
    globalThis.Date = new Proxy(real, {
      construct: (t, a) => a.length ? new real(...a) : new real(Date.parse(iso)),
      get: (t, p) => p === 'now' ? () => Date.parse(iso) : real[p],
      apply: (t, s, a) => a.length ? real(...a) : new real(Date.parse(iso)).toString(),
    });
    let got;
    try { got = m.wrappedDayKey(0); } finally { globalThis.Date = real; }
    check(got === iso.slice(0, 10), `${iso} is day ${iso.slice(0, 10)}`, `got ${got}`);
  }
}

// ── 7. the two depths are never added ───────────────────────────────────
console.log('\n--- 7. the window and the all-time totals stay separate measurements');
{
  const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // An all-time figure is one integer from Last.fm/Stats.fm with NO DATES INSIDE
  // IT, covering a fan's whole listening life - years before this project for
  // many of them. The window figure is ours and starts 2026-06-30. Adding them
  // produces a number that describes nothing, and it would be larger, which is
  // the direction nobody reports.
  check(/allTime:/.test(code) && /you:\s*\{/.test(code),
        'the response carries them under separate keys');
  check(!/allTime[\s\S]{0,80}\+[\s\S]{0,20}(mine\.totalPlays|you\.plays)/.test(code)
        && !/(mine\.totalPlays|you\.plays)[\s\S]{0,40}\+[\s\S]{0,40}allTime/.test(code),
        'and nothing adds one to the other');
  check(/no dates inside/i.test(src),
        'and the payload says so in words a page can print');
}

// ── 8. what is missing is reported, not hidden ──────────────────────────
console.log('\n--- 8. the songs with no daily history are named in the payload');
{
  // THE LIST IS EMPTY SINCE 2026-12-30, AND THIS SECTION IS WHAT EMPTIED IT.
  // It held the five PRESS PLAY EP tracks; their migration landed 2026-12-29 and
  // the check below went red the same day, exactly as its comment promised. The
  // section is INVERTED rather than deleted: the hazard is permanent, because the
  // next release shipped ahead of its migration belongs on this list and then has
  // to come off it again.
  //
  // A page that ranked songs from the daily table without saying this would show
  // a fan an EP they played as if they had not touched it. So an entry is still
  // required to be honest in both directions:
  //   * whatever is on the list really has no column (below), and
  //   * nothing is on it that does (below, same check).
  check(Array.isArray(m.NO_DAILY_HISTORY),
        'the list exists', `${m.NO_DAILY_HISTORY.length} entr(y|ies)`);
  // Pin it against the schema rather than against my memory: an id here whose
  // column now exists is a line nobody deleted, and the Wrapped goes on
  // apologising for data it has.
  const schema = readFileSync('.github/../supabase/user_daily_counts.sql', 'utf8');
  let migrationText = '';
  try {
    const { readdirSync } = await import('node:fs');
    for (const f of readdirSync('.github/../supabase/migrations')) {
      const t = readFileSync('.github/../supabase/migrations/' + f, 'utf8');
      if (/user_daily_counts/.test(t)) migrationText += '\n' + t;
    }
  } catch {}
  const hasColumn = (id) =>
    new RegExp(`add column if not exists\\s+${id}\\b`, 'i').test(migrationText)
    || new RegExp(`^\\s+${id}\\s`, 'm').test(schema);

  // THE DETECTOR IS SELF-TESTED, because with the list empty the verdict below
  // is vacuously true and would pass against a detector that answers `false` to
  // everything -- a check that passes on nothing, which is how this repo loses a
  // tripwire. `v12` is a column (its migration landed 2026-12-29, which is what
  // emptied the list); the second name is one no migration can ever add.
  check(hasColumn('v12') === true,
        'precondition: the column detector finds a column that exists');
  check(hasColumn('bu_no_such_column_ever') === false,
        'precondition: and does not find one that cannot');

  const stale = m.NO_DAILY_HISTORY.filter(hasColumn);
  check(stale.length === 0,
        'and nothing on the list actually has a column',
        stale.join(',') || 'none');
}

// ── 9. the window start ─────────────────────────────────────────────────
console.log('\n--- 9. the window starts where the project did');
{
  check(m.WINDOW_FROM === '2026-06-30',
        'at the earliest linked account, not 1 January', m.WINDOW_FROM);
  // Calling it "2026" would promise six months that do not exist. The owner
  // chose this date; the test is here so a later tidy-up cannot quietly widen
  // the claim.
  check(/earliest linked account/i.test(src),
        'and the file says why, so the next reader does not "fix" it to January');
  // THE OTHER END, which had no constant at all until 2026-12-31. The owner's
  // rule, recorded in CLAUDE.md: "for the wrapped only from june (when the
  // first account was connected) till December 31st."
  check(m.WINDOW_TO === '2026-12-31',
        'and ends on the last day of the year it is named after', m.WINDOW_TO);
  // THE CARD HOLDS THE SAME DATE and cannot read it from the payload -- the
  // two teaser cards are drawn for a signed-out visitor who has no payload at
  // all, so `window.to` is exactly the field they cannot see. index.html's
  // WR_WINDOW_END is the instant AFTER this day, and test_wrapped_page.mjs
  // compares the two from the other side.
  const page9 = readFileSync('.github/../index.html', 'utf8');
  const html = page9;
  check(/WR_WINDOW_END/.test(html) &&
        new Date(html.match(/const WR_WINDOW_END = Date\.UTC\(([^)]*)\)/)
          ? Date.UTC(...html.match(/const WR_WINDOW_END = Date\.UTC\(([^)]*)\)/)[1]
              .split(',').map(v => Number(v.trim())))
          : NaN).toISOString().slice(0, 10) === '2027-01-01',
        'and the card counts down to the instant that day ends',
        (html.match(/const WR_WINDOW_END = Date\.UTC\([^)]*\)/) || ['not found'])[0]);
}

// ── 10. it answers without a key ────────────────────────────────────────
console.log('\n--- 10. the endpoint is open; the page is simply not advertised');
{
  // There is no gate. "Not published yet" here means nothing links to the
  // page — no nav entry, no sitemap, and a noindex on the route — not that
  // the data is protected. Pinned so the distinction stays deliberate: if
  // this page is ever meant to hold something private, THIS is the test that
  // has to change first.
  const mkRes = () => {
    const h = {};
    const r = {
      statusCode: null, body: null, headers: h,
      setHeader: (k, v) => { h[k.toLowerCase()] = v; },
      status(c) { r.statusCode = c; return r; },
      json(b) { r.body = b; return r; },
      end() { return r; },
    };
    return r;
  };
  const env0 = { ...process.env };
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';

  const res = mkRes();
  await m.default({ method: 'GET', query: {}, headers: {} }, res);
  check(res.statusCode === 200, 'a plain GET answers 200', `HTTP ${res.statusCode}`);
  check(res.body?.scope === 'community', 'with the community payload', res.body?.scope);
  check(/s-maxage/.test(res.headers['cache-control'] || ''),
        'and the edge may hold it', res.headers['cache-control'] || '(unset)');

  // ── the cache is actually USED ─────────────────────────────────────
  //
  // THIS CHECK USED TO READ `check(/'artists' in c/.test(src), ...)`, and it
  // is why the cache was dead for weeks. The guard required a field named in
  // the source; the scrobbles-only pivot removed `artists` from the payload;
  // the guard then rejected every entry it was handed, and this test went on
  // passing because the STRING it looked for was still in the file. A source
  // assertion on a hand-named field is exactly as fragile as the guard it is
  // checking, and here it protected the bug instead of catching it.
  //
  // Nothing was visibly broken: a cache that never hits looks like a cold
  // one. What it cost was 28 seconds per request — measured against the live
  // endpoint for a fan with NO rows at all, the cheapest case there is — and
  // the personal panel sat on "loading" because it waits for this first.
  //
  // So the check is behavioural: write, tamper with what was written, and see
  // whether the tampered value comes back.
  check(/const CACHE_SHAPE\s*=/.test(src), 'the cache key carries a shape version');
  check(/bu_wrapped_community_\$\{CACHE_SHAPE\}/.test(src),
        'and the version is actually in the key, not just declared');

  const ckey = [...globalThis.__store.keys()].find(k => k.startsWith('bu_wrapped_community_'));
  check(!!ckey, 'the community payload is written to the cache', ckey || '(nothing was cached)');
  if (ckey) {
    const SENTINEL = 123456789;
    const held = globalThis.__store.get(ckey);
    held.totalPlays = SENTINEL;
    globalThis.__store.set(ckey, held);

    const r2 = mkRes();
    await m.default({ method: 'GET', query: {}, headers: {} }, r2);
    check(r2.body?.totalPlays === SENTINEL,
          'and the NEXT call is served out of it rather than recomputed',
          `totalPlays ${_f(r2.body?.totalPlays)} (sentinel ${_f(SENTINEL)})`);

    const r3 = mkRes();
    await m.default({ method: 'GET', query: { fresh: '1' }, headers: {} }, r3);
    check(r3.body?.totalPlays !== SENTINEL, 'while ?fresh=1 still bypasses it',
          `totalPlays ${_f(r3.body?.totalPlays)}`);

    // The marker has to be written BY the payload, so it cannot drift away
    // from the shape the way a field name did.
    check(/shape:\s*CACHE_SHAPE/.test(src),
          'the payload carries the shape marker the guard compares against');
    check(/c\.shape === CACHE_SHAPE/.test(src),
          'and the guard compares that marker, not a field it hopes still exists');
  }

  process.env = env0;
}

// ── 10b. fans are named the way the rest of the site names them ─────────
console.log('\n--- 10b. a ranking of fans uses their board name, not a legacy one');
{
  // REPORTED AS: "i am _demibandwout idk where you got the_aly_96 from."
  //
  // namesFor read `profiles`, on the strength of a comment of mine claiming
  // profiles.id IS the app_user_id. supabase/profiles.sql says the opposite in
  // its own header — it is the LEGACY account table, `id` is TEXT, and the
  // current system is Supabase auth. Enough ids collided to return names, so
  // it looked like it worked and showed fans a stranger's handle from a
  // retired account system.
  const mkRes = () => {
    const h = {};
    const r = {
      statusCode: null, body: null, headers: h,
      setHeader: (k, v) => { h[k.toLowerCase()] = v; },
      status(c) { r.statusCode = c; return r; },
      json(b) { r.body = b; return r; },
      end() { return r; },
    };
    return r;
  };
  const env0 = { ...process.env };
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';

  // The stub's single row belongs to u1. displayName and username differ on
  // purpose: the site shows displayName everywhere, so a build that reached
  // for username would pass a looser check.
  globalThis.__store.set('bu_leaderboard_v1', { users: {
    somekey: { appUserId: 'u1', username: 'board-key-not-shown', displayName: '_demibandwout' },
  }});
  const rn = mkRes();
  await m.default({ method: 'GET', query: { fresh: '1' }, headers: {} }, rn);
  check(rn.body?.topStreamers?.[0]?.name === '_demibandwout',
        'the top streamer is named from the board entry',
        rn.body?.topStreamers?.[0]?.name ?? '(nobody named)');

  // A fan with no board entry is dropped, not shown as a uuid — and the drop
  // is counted, because a ranking that quietly shrinks looks the same as a
  // quiet week.
  globalThis.__store.set('bu_leaderboard_v1', { users: {} });
  const rg = mkRes();
  await m.default({ method: 'GET', query: { fresh: '1' }, headers: {} }, rg);
  check((rg.body?.topStreamers || []).length === 0,
        'a fan with no board entry is left out rather than shown as an id');
  check(rg.body?.totalPlays > 0,
        'and the totals are unaffected by that', _f(rg.body?.totalPlays));
  check(rg.body?.namesMissing?.streamers === 1,
        'the shortfall is reported as a count',
        String(rg.body?.namesMissing?.streamers));
  check(!JSON.stringify(rg.body).includes('u1'),
        'and no raw app_user_id reaches the response');

  // The legacy table must stay unread, and the name expression must be the
  // same one api/leaderboard.js uses, or the Wrapped can name somebody
  // differently from the page they arrived from.
  check(!/from\('profiles'\)/.test(src), 'the legacy profiles table is not read');
  check(/displayName \|\| u\.username/.test(src),
        'and the name is displayName || username, as on the board itself');
  const lb = readFileSync('.github/../api/leaderboard.js', 'utf8');
  check(/displayName \|\| entry\.username/.test(lb) || /displayName \|\| u\.username/.test(lb),
        'which is still what api/leaderboard.js does');

  process.env = env0;
}

// ── 10c. the archive is walked once, not once per fan ───────────────────
console.log('\n--- 10c. who won is the same answer for everyone, so it is read once');
{
  // MEASURED, NOT SUSPECTED. Against the live endpoint, for a fan with no
  // rows at all: wins 8,811ms of a 9,566ms response — 92% of it. Reading
  // `users` for every archived standing pulls each period's whole standing,
  // every fan and every score, and it happened on every personal request.
  // That is what the YOU panel's spinner was waiting on.
  const mkRes = () => {
    const h = {};
    const r = {
      statusCode: null, body: null, headers: h,
      setHeader: (k, v) => { h[k.toLowerCase()] = v; },
      status(c) { r.statusCode = c; return r; },
      json(b) { r.body = b; return r; },
      end() { return r; },
    };
    return r;
  };
  const env0 = { ...process.env };
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';

  const archiveReads = () =>
    (globalThis.__sbReads || []).filter(t => t === 'leaderboard_archive').length;

  globalThis.__sbReads = [];
  await m.default({ method: 'GET', query: { fresh: '1' }, headers: {} }, mkRes());
  const afterCommunity = archiveReads();
  check(afterCommunity >= 1, 'the community pass walks the archive', String(afterCommunity));

  // Assert the personal request SUCCEEDED and found a real win before
  // asserting it did not re-read anything. Checking only the absence is what
  // let three mutations pass: a 500 reads no archive either.
  const rp1 = mkRes();
  await m.default({ method: 'GET', query: { appUserId: 'u1' }, headers: {} }, rp1);
  check(rp1.statusCode === 200 && rp1.body?.scope === 'personal',
        'a fan\'s own request answers', `HTTP ${rp1.statusCode}`);
  check(rp1.body?.leaderboard?.daily === 1 &&
        rp1.body?.leaderboard?.byBoard?.[0]?.id === 'all',
        'and counts the board they actually topped, out of the shared index',
        JSON.stringify(rp1.body?.leaderboard));
  check(!(rp1.body?.leaderboard?.byBoard || []).some(r => r.id === 'quiet'),
        'a board nobody scored on crowns nobody',
        JSON.stringify((rp1.body?.leaderboard?.byBoard || []).map(r => r.id)));
  check(archiveReads() === afterCommunity,
        'and a fan\'s own request does not walk it again',
        `${archiveReads()} reads after a personal call, was ${afterCommunity}`);

  // A second fan must be free too, or the saving disappears on the one day
  // the page is actually busy.
  await m.default({ method: 'GET', query: { appUserId: 'u2' }, headers: {} }, mkRes());
  check(archiveReads() === afterCommunity, 'nor does the next fan\'s',
        String(archiveReads()));

  // AN INDEX BUILT FOR ANOTHER DAY MUST BE REBUILT, not reused. The window
  // end moves every midnight UTC, and a December page answering with
  // November's winners would be wrong in the one way nobody checks: it looks
  // like a perfectly ordinary answer.
  globalThis.__store.set('bu_wrapped_wins_v1',
    { from: '2026-06-30', to: '2020-01-01', periods: 999, rows: [] });
  const rStale = mkRes();
  await m.default({ method: 'GET', query: { appUserId: 'u1' }, headers: {} }, rStale);
  check(rStale.body?.leaderboard?.periods === 1,
        'an index stamped with another day is discarded, not served',
        `periods ${rStale.body?.leaderboard?.periods} (the stale one says 999)`);

  // AN UNREADABLE ARCHIVE IS NOT A ZERO. This is the whole of the reported
  // bug: "boards you topped says 0 for me but i'm pretty sure i topped it
  // yesterday". The read failed, `if (error || !data) return {daily: 0,
  // weekly: 0, periods: 0}` turned that into an answer, and a zero is a
  // perfectly plausible answer to this question — so nothing looked wrong.
  globalThis.__archiveFails = true;
  globalThis.__store.delete('bu_wrapped_wins_v1');
  const rFail = mkRes();
  await m.default({ method: 'GET', query: { appUserId: 'u1' }, headers: {} }, rFail);
  check(rFail.body?.leaderboard?.ok === false,
        'a failed archive read is reported as unreadable',
        JSON.stringify(rFail.body?.leaderboard));
  check(rFail.body?.leaderboard?.daily === null && rFail.body?.leaderboard?.weekly === null,
        'with the counts null rather than 0');
  check(!globalThis.__store.has('bu_wrapped_wins_v1'),
        'and a failed read is never cached as an answer');

  // Once it reads again, the fan's wins come back without a deploy.
  globalThis.__archiveFails = false;
  const rBack = mkRes();
  await m.default({ method: 'GET', query: { appUserId: 'u1' }, headers: {} }, rBack);
  check(rBack.body?.leaderboard?.ok === true && rBack.body?.leaderboard?.daily === 1,
        'and it heals by itself on the next request',
        JSON.stringify(rBack.body?.leaderboard));

  // The page must SAY unknown, not print the dash and leave it ambiguous.
  const page = readFileSync('.github/../index.html', 'utf8');
  check(/leaderboard\?\.ok !== false/.test(page),
        'the page branches on that flag');
  check(/unknown, not zero/.test(page),
        'and says so where the figure would be');

  // The index is private. It holds app_user_ids and must never travel.
  const rp = mkRes();
  await m.default({ method: 'GET', query: { appUserId: 'u1' }, headers: {} }, rp);
  check(!JSON.stringify(rp.body).includes('bu_wrapped_wins'),
        'and the winners index is not in the response');
  check(rp.headers['cache-control'] === 'no-store',
        'which is no-store anyway', rp.headers['cache-control']);

  process.env = env0;
}

// ── 11. no Spotify catalogue figures ────────────────────────────────────
console.log('\n--- 11. the Wrapped reports scrobbles, not Spotify');
{
  // Sections 11 and 12 used to drive albumSpans() against fixtures shaped
  // like the real catalogue data — a tiny genuine baseline, two tracks
  // ending on an identical figure after a merge. That function is gone.
  //
  // Decided 2026-12-05: "everything should be based on scrobbles, not on
  // spotify data. that's the whole point of it being a blinks united
  // wrapped, not a spotify wrapped: is what we did." Plus the better second
  // reason — scoped to six months a catalogue total reads as WRONG rather
  // than partial, because BORN PINK gained 102M against a lifetime 3.58B.
  //
  // THE MERGE ARITHMETIC THOSE TESTS PROTECTED IS NOT LOST. It is written up
  // in CLAUDE.md under the 2026-08-17 heading, because it still applies to
  // /streams, which has not been checked. Deleting the tests without moving
  // the finding would have discarded the only record of it.
  check(typeof m.albumSpans === 'undefined', 'albumSpans is gone');
  check(typeof m.artistSpans === 'undefined', 'artistSpans is gone');
  // Comments stripped: the removal note names the tables it is describing,
  // and a check that fails on its own explanation is a check that gets the
  // explanation deleted.
  const live = readFileSync(SRC, 'utf8')
    .split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check(!/artist_daily_stats|track_daily_stats/.test(live),
        'and no catalogue table is read in live code');
  check(/2026-08-17/.test(readFileSync('.github/../CLAUDE.md', 'utf8')),
        'the merge finding survives in CLAUDE.md, where /streams still needs it');
}

// ── 10d. the OG club is counted in people, and ranked by arrival ────────
console.log('\n--- 10d. "one of N" counts entries, not handles');
{
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';
  const mkRes = () => {
    const h = {};
    const r = {
      statusCode: null, body: null, headers: h,
      setHeader: (k, v) => { h[k.toLowerCase()] = v; },
      status(c) { r.statusCode = c; return r; },
      json(b) { r.body = b; return r; },
      end() { return r; },
    };
    return r;
  };

  // THE WHOLE POINT, IN FIXTURE FORM. Three board entries, FIVE OG rows:
  // `ana` relinked twice and so holds three handles, all of them OG. Counting
  // rows gives 5, counting people gives 3 — and live that difference is 222
  // against 121, so a page that says "you're one of 222" nearly doubles the
  // club. ana's earliest row is also NOT the one matching her board key, so a
  // build that takes the first row it finds dates her from the relink.
  //
  // ORDER IS ADVERSARIAL THROUGHOUT, and it had to be: the first version of
  // this fixture let a "take the first match, not the earliest" mutation pass,
  // because ana's displayName was 'Ana', which lowercases onto her own
  // earliest handle and made first-match and earliest the same answer. Her
  // display name is now nobody's handle, her LATEST handle is listed first,
  // and `bea` holds two rows under ONE handle with the later one first — so
  // both halves of "earliest wins" (across handles, and within a handle) fail
  // when they are dropped.
  //
  // THREE OF THE SIX FANS ARE NOT ON THE BOARD, which is the case the owner
  // asked for: the club is everyone who signed up, and leaving the board does
  // not undo that. `dot` and `dot-alt` are one person reachable through
  // linked_accounts; `eve` is an orphan handle reachable nowhere.
  globalThis.__betaRows = [
    { lfm_username: 'ana-relinked-again', created_at: '2026-08-20T00:00:00Z' },
    { lfm_username: 'ana',                created_at: '2026-07-01T00:00:00Z' },
    { lfm_username: 'ana-relinked',       created_at: '2026-08-01T00:00:00Z' },
    { lfm_username: 'bea',                created_at: '2026-08-05T00:00:00Z' },
    { lfm_username: 'bea',                created_at: '2026-06-15T00:00:00Z' },
    { lfm_username: 'cal',                created_at: '2026-07-20T00:00:00Z' },
    { lfm_username: 'dot',                created_at: '2026-06-20T00:00:00Z' },
    { lfm_username: 'dot-alt',            created_at: '2026-08-10T00:00:00Z' },
    { lfm_username: 'eve',                created_at: '2026-07-05T00:00:00Z' },
  ];
  // Both of dot's handles point at ONE account, so she is one OG, not two.
  // eve appears here under no account at all and stands as her own person.
  globalThis.__linkRows = [
    { source_username: 'dot',     app_user_id: 'u9' },
    { source_username: 'DOT-ALT', app_user_id: 'u9' },   // case differs on purpose
    // ana's THIRD handle, which her board entry does not list. Step 2 has to
    // reach it even for a fan who is on the board, or she splits in two --
    // which is what the first run of this fixture did, and it is the real
    // shape: the board carries the accounts a fan currently has linked, and
    // beta_testers carries every name they ever signed up under.
    { source_username: 'ana-relinked', app_user_id: 'u1' },
  ];
  globalThis.__store.set('bu_leaderboard_v1', { users: {
    // ana is reachable only through a LINKED HANDLE, which is the case the
    // badge fix was built for; her board key is OG under none of these names.
    k1: { appUserId: 'u1', username: 'ana-board-key', displayName: 'Ana K',
          linkedAccounts: [{ type: 'lastfm', username: 'ana-relinked-again' },
                           { type: 'lastfm', username: 'ana' }] },
    k2: { appUserId: 'u2', username: 'bea' },
    k3: { appUserId: 'u3', username: 'cal' },
    k4: { appUserId: 'u4', username: 'newcomer' },   // not OG at all
  }});

  const rc = mkRes();
  await m.default({ method: 'GET', query: { fresh: '1' }, headers: {} }, rc);
  // 9 rows -> 5 people: ana (3 handles, one board entry), bea (2 rows, one
  // handle), cal, dot (2 handles, one account, no board entry), eve (orphan).
  check(rc.body?.og?.members === 5,
        `${globalThis.__betaRows.length} OG rows over five people count as five`,
        `members ${rc.body?.og?.members}`);
  // AND THE OFF-BOARD TWO ARE IN IT. 3 would mean the count is still
  // board-scoped; 6 would mean dot was counted under each of her handles.
  check(rc.body?.og?.onBoard === 3, 'three of the five are still on the board',
        `onBoard ${rc.body?.og?.onBoard}`);
  check(rc.body?.og?.of === 4, 'and the board itself is four rows', `of ${rc.body?.og?.of}`);

  // RANKED BY ARRIVAL. bea 15 Jun, ana 1 Jul, cal 20 Jul -> 1, 2, 3.
  const rankOf = async (uid) => {
    const r = mkRes();
    await m.default({ method: 'GET', query: { appUserId: uid, fresh: '1' }, headers: {} }, r);
    return r.body?.og;
  };
  // bea 15 Jun, dot 20 Jun, ana 1 Jul, eve 5 Jul, cal 20 Jul.
  const bea = await rankOf('u2'), ana = await rankOf('u1'), cal = await rankOf('u3');
  const dot = await rankOf('u9');
  check(bea?.rank === 1 && ana?.rank === 3 && cal?.rank === 5,
        'the queue is ordered by when each fan signed up',
        `bea ${bea?.rank}, ana ${ana?.rank}, cal ${cal?.rank}`);
  // THE OFF-BOARD FANS TAKE THEIR PLACES IN THE QUEUE rather than being
  // skipped over: dot signed up before ana and comes before her.
  check(dot?.rank === 2, 'a fan with no board entry still holds their place',
        `dot ${dot?.rank}`);
  check(ana?.total === 5, 'and the total a fan is told matches the tile',
        `total ${ana?.total}`);
  // Her EARLIEST row, not the one her board key happens to reach: a fan who
  // relinked keeps the date they actually arrived.
  check((ana?.signedUpAt || '').startsWith('2026-07-01'),
        'a relinked fan is dated from their first signup, not their latest',
        ana?.signedUpAt);

  // NULL, NOT ZERO, NOT A RANK. A fan who is not OG has no place in the
  // queue, and "#0 of 3" or "one of 3" would both be false.
  const nobody = await rankOf('u4');
  check(nobody == null, 'a fan who is not OG gets no rank at all', JSON.stringify(nobody));

  globalThis.__betaRows = [];
  globalThis.__linkRows = [];
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
