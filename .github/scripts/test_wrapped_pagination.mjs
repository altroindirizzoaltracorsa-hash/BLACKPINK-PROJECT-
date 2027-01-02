// A PAGINATED READ WHOSE SORT KEY IS NOT UNIQUE RETURNS A DIFFERENT ANSWER
// EVERY TIME YOU ASK IT.
//
// Run: node .github/scripts/test_wrapped_pagination.mjs
//
// Measured 2026-12-31, after the owner asked why their Recap said their share
// was 6.08% when the table said 6.12%. One quantity -- the community's total
// campaign plays -- asked for four times:
//
//     SQL over the same rows (twice)   2,614,742   2,614,742
//     the cached API payload                       2,628,403
//     /api/wrapped?fresh=1                         2,618,230
//     /api/wrapped?fresh=1 again                   2,636,548
//
// A spread of 21,806 plays, always ABOVE the truth. The cause was `allRows`
// paging user_daily_counts with `.order('day_key')` and nothing else. Every
// fan has a row for the same day, so a single day is 200+ tied rows that
// Postgres may order any way it likes, and `OFFSET n LIMIT 1000` re-sorts on
// every page: a row at index 999 on one pass sits at 1000 on the next, comes
// back in both pages, and is counted twice.
//
// WHY NOTHING CAUGHT IT. Each reading is individually plausible, nothing
// compared two of them, and the PERSONAL panel was never affected -- one fan
// is ~185 rows, so the scoped read never reaches a second page. Only the three
// community figures nobody can check by eye were wrong.
//
// So this file does two different jobs, and the second matters more:
//
//   * drive allRows against a fake that reproduces Postgres's freedom to
//     reorder tied rows, and require a stable, correct answer;
//   * walk EVERY paginated read in the API and require a unique sort order,
//     so the next one written is covered without an edit here.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// A CRASH MUST PRINT A FAIL LINE. Node exits non-zero on an uncaught throw but
// prints a stack and no `FAIL`, so a runner counting FAIL lines -- which is how
// this repo mutation-tests -- scores a crash as a clean pass.
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (e) => {
    console.log(`  FAIL harness: the run CRASHED (${ev}), so everything after asserted nothing.`);
    console.log(`     ${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join('\n     ') : e}`);
    console.log('\nFAILURES: 1 (crash)');
    process.exit(1);
  });
}

// ── stage api/wrapped.js ───────────────────────────────────────────────────
let wrappedSrc = readFileSync(root + 'api/wrapped.js', 'utf8');
// THE STAGED COPY LIVES IN /tmp, so its '../lib/' import would resolve to
// /tmp/lib and the harness would die on load -- which is exactly how five
// harnesses went quiet for a day when api/cron-scrobbles.js gained a sibling
// import (CLAUDE.md). Point it at the REAL module instead of stubbing it: the
// attribution rule is the thing under test in several sections here, and a
// stub would have them asserting against a copy.
wrappedSrc = wrappedSrc.replace(
  "'./artist_credit.js'", JSON.stringify(root + 'api/artist_credit.js'));
if (!wrappedSrc.includes('artist_credit.js')) {
  console.log('FAIL harness: api/wrapped.js no longer imports api/artist_credit.js.');
  console.log('     If the rule moved again, repoint this rewrite rather than deleting it.');
  process.exit(1);
}

const cronSrc    = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
const WRAPPED_IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { OG_CUTOFF } from './beta.js';`,
  `import { createClient } from '@supabase/supabase-js';`,
];
const CRON_IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
];
// A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING while printing no FAIL
// line. Five harnesses in this repo sat in that state for a month.
function strip(src, imports, label) {
  let built = src, n = 0;
  for (const line of imports) {
    if (built.includes(line)) { built = built.replace(line, ''); n++; }
  }
  if (n !== imports.length) {
    console.log(`FAIL harness: expected to strip ${imports.length} imports from ${label}, stripped ${n}.`);
    console.log('\nFAILURES: 1 (harness)');
    process.exit(1);
  }
  return built;
}
const dir = mkdtempSync(join(tmpdir(), 'bu-wrpage-'));
const stubs = `
const Redis = { fromEnv: () => ({ get: async () => null, set: async () => 'OK' }) };
const createClient = () => null;
const OG_CUTOFF = '2026-07-01';
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => false;
`;
writeFileSync(join(dir, 'cron-scrobbles.js'),
  stubs + strip(cronSrc, CRON_IMPORTS, 'api/cron-scrobbles.js'));
writeFileSync(join(dir, 'wrapped.mjs'),
  stubs + strip(wrappedSrc, WRAPPED_IMPORTS, 'api/wrapped.js'));

const mod = await import(join(dir, 'wrapped.mjs'));
const { allRows, aggregate } = mod;
check(typeof allRows === 'function' && typeof aggregate === 'function',
      'harness: allRows and aggregate are reachable');
if (typeof allRows !== 'function') { console.log(`\nFAILURES: ${fails}`); process.exit(1); }

// ── a fake PostgREST that is allowed to reorder tied rows ──────────────────
//
// THIS IS THE WHOLE POINT OF THE FILE. A fake that always returns rows in
// insertion order cannot reproduce the bug, so it would pass against the
// broken code -- which is exactly how the real thing went unnoticed. Ties are
// rotated by a per-request counter, which is a faithful stand-in for "Postgres
// gives no stability guarantee for tied rows across separate queries".
function makeSb(rows, { rotateTies = true, insertAfterPage = null } = {}) {
  let live = rows.slice();
  let requests = 0;
  const sb = { from: () => {
    const st = { orders: [], eqs: [], gte: null, lte: null };
    const run = () => {
      const n = requests++;
      if (insertAfterPage !== null && n === insertAfterPage) live = [insertAfterPage_row, ...live];
      // BOTH BOUNDS ARE APPLIED, not merely accepted. This stub had `gte` and
      // no `lte` at all, so the day the Recap's window gained an upper bound
      // the whole file died on "q.lte is not a function" -- and a stub that
      // swallowed the call instead would have been worse, because it could
      // never see the bound go missing again. The fixture's days all sit
      // inside the window, so applying it changes no count here.
      let out = live.filter(r =>
        (!st.gte || r[st.gte[0]] >= st.gte[1]) &&
        (!st.lte || r[st.lte[0]] <= st.lte[1]) &&
        st.eqs.every(([c, v]) => r[c] === v));
      // group by the ordered key, then rotate within each tie group
      const keyOf = (r) => st.orders.map(([c]) => String(r[c])).join('\u001f');
      out.sort((a, b) => {
        for (const [c, asc] of st.orders) {
          if (a[c] === b[c]) continue;
          return (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      if (rotateTies) {
        const groups = new Map();
        for (const r of out) {
          const k = keyOf(r);
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(r);
        }
        out = [];
        for (const g of groups.values()) {
          const s = g.length > 1 ? (n % g.length) : 0;
          out.push(...g.slice(s), ...g.slice(0, s));
        }
      }
      return out.slice(st.range[0], st.range[1] + 1);
    };
    const q = {
      select: () => q,
      gte: (c, v) => { st.gte = [c, v]; return q; },
      lte: (c, v) => { st.lte = [c, v]; return q; },
      eq:  (c, v) => { st.eqs.push([c, v]); return q; },
      order: (c, o) => { st.orders.push([c, o?.ascending !== false]); return q; },
      range: (a, b) => { st.range = [a, b]; return q; },
      // Thenable, because allRows may call .eq() AFTER .range() and then await
      // the builder itself.
      then: (res) => res({ data: run(), error: null }),
    };
    return q;
  } };
  return sb;
}
let insertAfterPage_row = null;

// 2,717 rows: 11 days x 247 fans. The row count per day MUST NOT divide the
// page size. At 250 fans the tie groups ended exactly on 1000 and 2000, so the
// page boundaries fell between groups and rotating a group could never push a
// row across one -- the fixture removed the very case it exists to test, and
// the mutation that drops the tiebreaker passed §1 and §2 clean. 247 puts
// every boundary inside a tie group, which is where the live table's are.
const DAYS = 11, FANS = 247;
const rows = [];
for (let d = 0; d < DAYS; d++) {
  for (let f = 0; f < FANS; f++) {
    rows.push({
      app_user_id: `fan-${String(f).padStart(4, '0')}`,
      day_key: `2026-12-${String(d + 1).padStart(2, '0')}`,
      jump: f + 1, shutdown: d + 1,
    });
  }
}
const TRUE_TOTAL = rows.reduce((s, r) => s + r.jump + r.shutdown, 0);
const TRUE_ROWS  = rows.length;

console.log('\n§1  the read is stable when the database reorders tied rows');
{
  let dupes = -1;
  const got = await allRows(makeSb(rows, { rotateTies: true }), { onDupes: (n) => { dupes = n; } });
  const agg = aggregate(got, '2026-12-31');
  check(got.length === TRUE_ROWS, 'every row is read exactly once',
        `${got.length} of ${TRUE_ROWS}`);
  check(agg.totalPlays === TRUE_TOTAL, 'the total is the true total',
        `${agg.totalPlays} vs ${TRUE_TOTAL}`);
  // THE DUPE COUNTER IS THE CHECK THAT BITES. The dedupe inside allRows keeps
  // the TOTAL right even with a non-unique order, so a test asserting only the
  // total passes against half the fix. dupes === 0 is what says the ORDER is
  // unique, which is the half that also stops rows being skipped.
  check(dupes === 0, 'and no page handed back a row twice', `dupes=${dupes}`);
}

console.log('\n§2  ten reads of one quantity agree');
{
  // The live symptom was four different answers, so the regression test is
  // repetition. A single read cannot tell a stable answer from a lucky one.
  const seen = new Set();
  for (let i = 0; i < 10; i++) {
    const got = await allRows(makeSb(rows, { rotateTies: true }));
    seen.add(aggregate(got, '2026-12-31').totalPlays);
  }
  check(seen.size === 1 && seen.has(TRUE_TOTAL),
        'ten independent reads return one number, and it is the right one',
        [...seen].join(' / '));
}

console.log('\n§3  a row inserted mid-read cannot be counted twice');
{
  // OFFSET pagination against a LIVE table: a row inserted before the current
  // offset shifts every later row right, so page 2 starts on the row page 1
  // ended with. This is not hypothetical here -- the hourly cron writes while
  // the page is being read. The unique ORDER BY does not help; the dedupe does.
  insertAfterPage_row = { app_user_id: 'fan-0000', day_key: '2026-11-01', jump: 7, shutdown: 0 };
  let dupes = -1;
  const got = await allRows(makeSb(rows, { rotateTies: false, insertAfterPage: 1 }),
                            { onDupes: (n) => { dupes = n; } });
  const agg = aggregate(got, '2026-12-31');
  const uniq = new Set(got.map(r => `${r.app_user_id}|${r.day_key}`));
  check(uniq.size === got.length, 'no row appears twice in the result',
        `${got.length} rows, ${uniq.size} distinct`);
  check(agg.totalPlays <= TRUE_TOTAL + 7, 'and the total is not inflated',
        `${agg.totalPlays} vs <= ${TRUE_TOTAL + 7}`);
  check(dupes > 0, 'the duplicate is REPORTED, not silently swallowed',
        `dupes=${dupes}`);
}

console.log('\n§4  the scoped personal read still works');
{
  const got = await allRows(makeSb(rows, { rotateTies: true }), { appUserId: 'fan-0007' });
  check(got.length === DAYS, 'one fan, one row per day', `${got.length} of ${DAYS}`);
  check(got.every(r => r.app_user_id === 'fan-0007'), 'and only that fan');
}

console.log('\n§5  EVERY paginated read in the API orders by a unique key');
{
  // THE GENERAL RULE, not a list of today's four call sites. A `.range()` is
  // PostgREST pagination; without a total order the pages overlap. Comments are
  // stripped first because this file and api/wrapped.js both DISCUSS `.order(`
  // in prose, and an anchor that matches prose is an anchor that passes on
  // nothing -- a trap CLAUDE.md records more than once.
  const FILES = ['api/wrapped.js', 'api/leaderboard.js', 'api/cron-scrobbles.js',
                 'api/chartsfy-auth.js', 'api/ingest-scrobble.js',
                 // Added 2027-01-02 with the Daily Five's two paged reads. THE
                 // FILE LIST IS THE SILENT HALF OF THIS CHECK: a section headed
                 // "EVERY paginated read in the API" reports on the files it was
                 // given, and a new endpoint's reads are absent rather than
                 // failing. The run's count went 12 -> 14 on this line alone,
                 // and before it the two new reads were "all classified" only
                 // because nobody had looked at them.
                 'api/daily-todo.js'];
  // A unique key per table, so "is this a total order?" is answered from the
  // schema rather than by counting .order() calls. Counting was the first
  // version and it was wrong in BOTH directions: it passed a two-column order
  // that is still not unique, and it failed the archive repair, which pins
  // day_key with .eq() and needs only app_user_id after that.
  const UNIQUE_KEYS = {
    user_daily_counts:              [['app_user_id', 'day_key']],
    leaderboard_archive:            [['id'], ['period', 'period_key']],
    extension_scrobbles:            [['id']],
    chartsfy_scrobbles:             [['id']],
    artist_tracks:                  [['id'], ['artist_id', 'name']],
    wrapped_scrobble_charts:        [['app_user_id', 'source', 'handle', 'kind',
                                      'artist', 'album', 'track']],
    wrapped_scrobble_charts_pooled: [['kind', 'artist', 'album', 'track']],
    // supabase/2027_01_user_artist_days.sql: primary key (app_user_id, day_key,
    // source). app_user_id is pinned by .eq() on this read, so day_key + source
    // is the rest of the total order.
    user_artist_days: [['app_user_id', 'day_key', 'source']],
    // AN RPC IS PAGED THE SAME WAY AND WAS INVISIBLE HERE. supabase-js returns a
    // builder from .rpc() too, so `.order().range()` pages a function's result
    // exactly as it pages a table's -- and a section headed "EVERY paginated
    // read in the API" that only ever matched `sb.from(` was reporting a class
    // it had not looked at, which is the shape CLAUDE.md records costing the
    // four title matchers a month. A function has no primary key, so its unique
    // key is its own GROUP BY; these columns are the grouping in
    // supabase/2027_01_todo_raw_artist_days.sql. Note an RPC's filter is an
    // ARGUMENT (p_uid), not an .eq(), so nothing is pinned and the ordering has
    // to carry the whole key by itself.
    todo_raw_artist_days: [['source', 'day_key', 'label']],
  };
  let sites = 0; const bare = []; const unknown = []; const seen = new Set();
  for (const f of FILES) {
    const src = readFileSync(root + f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map(l => l.replace(/(^|[^:'"\\])\/\/.*$/, '$1')).join('\n');
    // Every query chain, from `sb.from('table')` or `sb.rpc('fn')` to the start
    // of the next one.
    // That covers a `.range()` on the chain itself AND a chain handed to
    // readPaged, whose own `.range()` lives in the helper while the ordering
    // is supplied by the caller -- checking the helper would report the helper.
    const starts = [...src.matchAll(/\bsb\s*\.?\s*\n?\s*\.?(?:from|rpc)\s*\(\s*['"]([a-z_]+)['"]/g)];
    for (let i = 0; i < starts.length; i++) {
      const table = starts[i][1];
      // A query chain is usually ONE expression ending at its semicolon --
      // but not always. Two reads here build the query in one statement and
      // page it in another:
      //
      //     let sel = sb.from('extension_scrobbles').select(...).eq(...);
      //     ...
      //     const { data } = await sel.order('listened_at').range(off, ...);
      //
      // Stopping at the first `;` makes that read INVISIBLE: no `.range()` in
      // the window, so it is not even counted, and the mutation that strips
      // its tiebreaker was caught by nothing. Taking everything up to the next
      // `sb.from(` instead is too greedy the other way -- it swallowed an
      // unrelated later statement's `.range()` and flagged a six-row select of
      // an aggregate view. So: the chain's own statement, PLUS any later
      // statement in the region that mentions the variable it was assigned to.
      const region = src.slice(starts[i].index,
        i + 1 < starts.length ? starts[i + 1].index : src.length);
      const semi = region.indexOf(';');
      const head = semi === -1 ? region : region.slice(0, semi + 1);
      const lineStart = src.lastIndexOf('\n', starts[i].index) + 1;
      const varName = (src.slice(lineStart, starts[i].index)
        .match(/(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/) || [])[1];
      let chain = head;
      if (varName) {
        const rest = semi === -1 ? '' : region.slice(semi + 1);
        for (const stmt of rest.split(';')) {
          if (new RegExp(`\\b${varName}\\b`).test(stmt)) chain += ';' + stmt;
        }
      }
      const paged = /\.range\s*\(/.test(chain)
        || /readPaged\s*\(/.test(src.slice(Math.max(0, starts[i].index - 120), starts[i].index));
      if (!paged) continue;
      sites++;
      const line = src.slice(0, starts[i].index).split('\n').length;
      // A column pinned by .eq() is constant for the whole read, so it does not
      // need to appear in the ORDER BY to be part of a total order.
      const pinned = [...chain.matchAll(/\.eq\s*\(\s*['"]([a-z_]+)['"]/g)].map(x => x[1]);
      const ordered = [...chain.matchAll(/\.order\s*\(\s*['"]([a-z_]+)['"]/g)].map(x => x[1]);
      const have = new Set([...pinned, ...ordered]);
      seen.add(table);
      const keys = UNIQUE_KEYS[table];
      if (!keys) { unknown.push(`${f}:${line} ${table}`); continue; }
      if (!keys.some(k => k.every(c => have.has(c)))) {
        bare.push(`${f}:${line} ${table} [order: ${ordered.join(',') || 'none'}]`);
      }
    }
  }
  check(sites >= 8, `harness: found ${sites} paginated reads to check`);
  /*
   * AND THAT IT REALLY LOOKED AT THE SHAPES IT CLAIMS TO COVER. `sites >= 8` is
   * satisfied while a whole file is missing from FILES and while `sb.rpc()`
   * chains are invisible -- both of which were true until 2027-01-02, when the
   * Daily Five's two paged reads were "all classified" purely because nothing
   * had looked at them. The two named here are the ones that were missed, one
   * per cause: an endpoint absent from the list, and a paged FUNCTION result.
   * A read this section never sees is not reported as unclassified; it is
   * reported as nothing at all, which reads as a pass.
   */
  for (const must of ['todo_raw_artist_days', 'user_artist_days']) {
    check(seen.has(must), `and it really reached ${must}`,
          seen.has(must) ? '' : `not among: ${[...seen].join(' · ')}`);
  }
  // An unrecognised table is NOT a pass. A new table added to the map is one
  // line; a paginated read nobody could classify is the next instance of this
  // bug, and reporting it as fine is how the first version would have aged.
  check(unknown.length === 0, 'every paged table has a known unique key',
        unknown.join(' · ') || 'all classified');
  check(bare.length === 0, 'none of them pages on a non-unique sort key',
        bare.join(' · ') || 'all ordered by a total key');
}

console.log('\n§6  the poisoned cache entry cannot be served');
{
  // The v18 payload holds the inflated totalPlays. Without a key bump it is
  // served for the rest of its TTL and the fix reads exactly like a deploy that
  // never happened -- a failure this repo has already paid for twice.
  const src = readFileSync(root + 'api/wrapped.js', 'utf8');
  const m = src.match(/const CACHE_SHAPE = 'v(\d+)'/);
  check(!!m, 'CACHE_SHAPE is declared');
  check(m && Number(m[1]) >= 19, 'and was bumped past the poisoned v18',
        m ? `v${m[1]}` : 'absent');
  check(/pageDupes/.test(src), 'the payload carries pageDupes so a relapse is visible');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
