/*
 * test_source_backfill.mjs -- backfill_source_daily.mjs (ListenBrainz + Stats.fm)
 *
 *   node .github/scripts/test_source_backfill.mjs
 *
 * WHAT IS AT STAKE. This script writes user_daily_counts, whose daily figures
 * are HIGH-WATER MARKS: a day written too high can never be lowered. The merge
 * itself is lib/daily_merge.mjs and is covered by test_lastfm_backfill.mjs, so
 * what is tested here is everything the two new READERS decide before the merge
 * sees it -- which day a play lands in, whether it is a campaign play at all,
 * and whether a short read can pass itself off as a complete one.
 *
 * NO STAGING. backfill_lastfm_daily.mjs has to be copied into a temp directory
 * with its main() cut out before a test can touch it; this module is guarded by
 * BACKFILL_NO_MAIN instead, so the test drives THE REAL FILE. Each section
 * re-imports it with a cache-busting query so the module-scope window constants
 * can differ, and `globalThis.fetch` is replaced per section.
 */
import { readFileSync } from 'node:fs';

let fails = 0;
const ok  = (m, d = '') => console.log(`  ok   ${m}${d ? `  (${d})` : ''}`);
const bad = (m, d = '') => { fails++; console.log(`  FAIL ${m}${d ? `  (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

process.env.BACKFILL_NO_MAIN      = '1';
process.env.SUPABASE_URL          = 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY  = 'test-only-not-a-key';
process.env.UPSTASH_REDIS_REST_URL   = 'https://example.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-only-not-a-key';
// Nothing in a test should sleep for a shared API's sake: there is no shared
// API here. CLAUDE.md records a suite taking 70 seconds purely on pacing, which
// read as a hang and cost a real investigation.
process.env.LB_RATE_PER_SEC       = '100000';
process.env.STATSFM_RATE_PER_SEC  = '100000';

let gen = 0;
async function load(env = {}) {
  for (const [k, v] of Object.entries(env)) {
    if (v === null) delete process.env[k]; else process.env[k] = String(v);
  }
  return import(`./backfill_source_daily.mjs?v=${++gen}`);
}

// ── fake transports ─────────────────────────────────────────────────────────
let calls = [];
function serve(routes) {
  calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    for (const [re, fn] of routes) {
      const m = u.match(re);
      if (m) {
        const r = await fn(m, u);
        // `headers` is part of the contract: lbGet reads ListenBrainz's own
        // rate-limit headers off a successful response, and a fake without them
        // throws rather than failing a check -- a crash prints no FAIL line and
        // scores as a pass to anything counting them.
        const headers = { get: (k) => (r && r.__headers ? r.__headers[String(k).toLowerCase()] ?? null : null) };
        if (r && r.__status) return { ok: false, status: r.__status, headers, text: async () => r.body || '' };
        return { ok: true, status: 200, headers, text: async () => JSON.stringify(r), json: async () => r };
      }
    }
    throw new Error(`test fetch: nothing serves ${u}`);
  };
}
const qp = (u, k) => Number(new URL(u).searchParams.get(k));

const lbListen = (iso, track, artist = 'BLACKPINK') =>
  ({ listened_at: Math.floor(Date.parse(iso) / 1000),
     track_metadata: { track_name: track, artist_name: artist } });

// A FAITHFUL ListenBrainz, and the faithfulness is the whole point of it.
// Measured 2026-12-31 (probe-listenbrainz-paging.yml, run 52897478300):
//
//     no bounds   -> the NEWEST `count`
//     min_ts only -> the OLDEST `count` in range
//     max_ts only -> the newest `count` below the bound
//     BOTH        -> the OLDEST `count` in range   <- min_ts decides
//
// and a page is ordered newest-first within itself. A fake that simply handed
// back whatever was convenient would pass a backwards walk and a forward walk
// alike, which is how the shipped bug -- one page per account, no error --
// survived a suite of 33 green checks.
function lbServer(listens) {
  return (_m, u) => {
    const sp = new URL(u).searchParams;
    const min = sp.get('min_ts'), max = sp.get('max_ts');
    const n = Number(sp.get('count') || 100);
    const inRange = listens
      .filter(l => (min == null || l.listened_at >= Number(min))
                && (max == null || l.listened_at <= Number(max)))
      .sort((a, b) => a.listened_at - b.listened_at);
    const pick = (min != null ? inRange.slice(0, n) : inRange.slice(-n))
      .sort((a, b) => b.listened_at - a.listened_at);
    return { payload: { listens: pick } };
  };
}

// ───────────────────────────────────────────────────────────────────────────
console.log('--- 1. the module loads and exports what the backfill needs');
{
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05' });
  // A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING and prints no FAIL
  // line while doing it -- the trap CLAUDE.md records five harnesses falling
  // into, where a crash scored as a pass to anything counting failures.
  check(typeof m.lbDailyCountsFor === 'function', 'lbDailyCountsFor is exported');
  check(typeof m.sfmDailyCountsFor === 'function', 'sfmDailyCountsFor is exported');
  check(typeof m.sfmPlayStartMs === 'function', 'sfmPlayStartMs is exported');
}

console.log('\n--- 2. ListenBrainz: a listen lands in the UTC day it happened in');
{
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', LB_PAGE: '1000' });
  serve([[/listens/, lbServer([
    lbListen('2026-12-02T10:00:00Z', 'JUMP'),
    lbListen('2026-12-02T23:59:30Z', 'JUMP'),
    lbListen('2026-12-03T00:00:30Z', 'Shut Down'),
    // Read but not counted: not a campaign song, and a live cut of one.
    lbListen('2026-12-03T01:00:00Z', 'Pink Venom'),
    lbListen('2026-12-03T02:00:00Z', 'DDU-DU DDU-DU (Live)'),
    // Outside the window entirely.
    lbListen('2026-11-30T12:00:00Z', 'JUMP'),
    lbListen('2026-12-06T12:00:00Z', 'JUMP'),
  ])]]);
  const r = await m.lbDailyCountsFor('someone');
  const days = [...r.byDay.keys()].sort();
  check(days.join(',') === '2026-12-02,2026-12-03', 'only in-window days exist', days.join(','));
  check((r.byDay.get('2026-12-02') || {}).jump === 2, 'both of that day\'s plays counted');
  check((r.byDay.get('2026-12-03') || {}).shutdown === 1,
        'a play 30 seconds after midnight is the NEXT day');
  check(r.byDay.get('2026-12-03').jump === undefined, 'and nothing leaks between days');
  // THE REAL MATCHER, not a stub: a live cut and a non-campaign song are the
  // two things that must be read and not counted, and a stubbed matcher would
  // make this a test of the stub.
  check(r.read === 5 && r.tracked === 3,
        'an untracked song and a live cut are read but not counted',
        JSON.stringify({ read: r.read, tracked: r.tracked }));
}

{
  // A SERVER THAT IGNORES ITS BOUNDS MUST NOT BE ABLE TO INJECT A DAY, and this
  // needs its own fixture: lbServer above is FAITHFUL, so it never returns an
  // out-of-window listen and the local filter has nothing to drop. Making the
  // fake faithful (to catch the paging bug) silently removed the only case that
  // covered the filter -- the mutation that deletes it went from 2 failures to
  // 0. A fixture that removes the case is worse than no fixture.
  //
  // Not hypothetical, either: CLAUDE.md records as UNSETTLED whether these
  // endpoints honour an epoch bound or snap to the fan's local day, and the
  // Stats.fm reader filters locally for exactly this reason.
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', LB_PAGE: '1000' });
  const all = [
    lbListen('2026-11-28T12:00:00Z', 'JUMP'),   // before the window
    lbListen('2026-12-02T10:00:00Z', 'JUMP'),   // inside
    lbListen('2026-12-09T12:00:00Z', 'JUMP'),   // after
  ];
  serve([[/listens/, () => ({ payload: { listens: all } })]]);   // bounds IGNORED
  const r = await m.lbDailyCountsFor('wideserver');
  const days = [...r.byDay.keys()].sort();
  check(days.join(',') === '2026-12-02', 'a bound-ignoring server injects no day', days.join(','));
  check(r.tracked === 1, 'and only the in-window listen is counted', `tracked=${r.tracked}`);
}

console.log('\n--- 3. ListenBrainz: it pages FORWARD, and the page size is a discriminator');
{
  // 120 listens across the window; whatever the page size, the total must be
  // 120. A walk that reads one page reads the page size instead -- which is
  // exactly what shipped, and what the first dry run showed as "exactly 5000
  // plays across five accounts at count=1000, exactly 1000 at count=200".
  const many = [];
  for (let i = 0; i < 120; i++) {
    many.push(lbListen(new Date(Date.parse('2026-12-01T00:05:00Z') + i * 1800_000).toISOString(), 'JUMP'));
  }
  let totals = [];
  for (const page of [50, 10, 1000]) {
    const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', LB_PAGE: String(page), LB_MAX_PAGES: '400' });
    serve([[/listens/, lbServer(many)]]);
    const r = await m.lbDailyCountsFor('someone');
    totals.push(`${page}:${r.tracked}`);
    if (page === 50) {
      const mins = calls.map(u => Number(new URL(u).searchParams.get('min_ts')));
      check(mins.length > 1 && mins.every((v, i) => i === 0 || v > mins[i - 1]),
            'min_ts strictly INCREASES, so the walk really goes forward', mins.join(' '));
      check(calls.every(u => new URL(u).searchParams.get('max_ts') !== null),
            'and max_ts stays pinned to the end of the window');
    }
  }
  check(totals.every(t => t.endsWith(':120')),
        'every page size reads the same 120 listens', totals.join('  '));
}
{
  // A SHORT READ MERGES AS A SMALLER FIGURE AND greatest() HIDES IT FOR EVER,
  // so running out of pages has to throw rather than return what it managed.
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', LB_PAGE: '2', LB_MAX_PAGES: '3' });
  const many = [];
  for (let i = 0; i < 50; i++) {
    many.push(lbListen(new Date(Date.parse('2026-12-01T00:05:00Z') + i * 3600_000).toISOString(), 'JUMP'));
  }
  serve([[/listens/, lbServer(many)]]);
  let msg = '';
  try { await m.lbDailyCountsFor('endless'); } catch (e) { msg = e.message; }
  check(/more than 3 pages/.test(msg) && /refusing to store a partial window/.test(msg),
        'a handle deeper than the page cap throws instead of returning short', msg.slice(0, 60));
}
{
  // THE CURSOR LANDS ON THE PAGE'S NEWEST, so an INCLUSIVE min_ts returns that
  // listen again. Counting it twice would inflate a day permanently, since
  // daily figures are high-water marks. This server is deliberately inclusive.
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', LB_PAGE: '3', LB_MAX_PAGES: '400' });
  const many = [];
  for (let i = 0; i < 9; i++) {
    many.push(lbListen(new Date(Date.parse('2026-12-01T00:05:00Z') + i * 3600_000).toISOString(), 'JUMP'));
  }
  serve([[/listens/, lbServer(many)]]);
  const r = await m.lbDailyCountsFor('boundary');
  check(r.tracked === 9, 'a boundary listen returned twice is counted ONCE', `tracked=${r.tracked}`);
}

console.log('\n--- 4. Stats.fm: endTime is a play END, so the start is what buckets it');
{
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05' });
  const S = m.sfmPlayStartMs;
  const end = Date.parse('2026-12-02T12:00:00Z');
  check(S({ endTime: '2026-12-02T12:00:00Z', playedMs: 180000 }) === end - 180000,
        'a number is subtracted from the end time');
  check(S({ endTime: '2026-12-02T12:00:00Z', playedMs: '180000' }) === end - 180000,
        'and a numeric string is parsed');
  // Number(null) is 0, and so are Number(''), Number([]) and Number(false).
  // Every one passes a finite check, gives `start = end - 0`, and stamps the
  // play with its END -- the quiet fallback the function exists to refuse.
  for (const [label, v] of [['null', null], ["''", ''], ['[]', []], ['false', false],
                            ['undefined', undefined], ['NaN-ish', 'abc']]) {
    check(S({ endTime: '2026-12-02T12:00:00Z', playedMs: v }) === null,
          `playedMs ${label} DROPS the play rather than using the end time`);
  }
  check(S({ endTime: 'not a date', playedMs: 180000 }) === null, 'an unparsable endTime drops it');
  check(S({ endTime: '2026-12-02T12:00:00Z', playedMs: 9e9 }) === null,
        'and an absurd duration drops it rather than landing in 1970');
}

console.log('\n--- 5. Stats.fm: the day bucket is the START, resolved through trackId');
{
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05', STATSFM_CHUNK_DAYS: '30' });
  const plays = [
    // STRADDLES MIDNIGHT: ends 00:01:00 on the 3rd, played 3 minutes, so it
    // BEGAN at 23:58 on the 2nd and belongs to the 2nd -- as it would for every
    // other source, all of which stamp the start.
    { trackId: 't-jump', endTime: '2026-12-03T00:01:00Z', playedMs: 180000 },
    { trackId: 't-jump', endTime: '2026-12-03T10:00:00Z', playedMs: 180000 },
    // The prefix matcher's own case: a non-bracketed title suffix, and LiSA's
    // casing. trackKey (the Last.fm rule) would miss both.
    { trackId: 't-ccety', endTime: '2026-12-03T11:00:00Z', playedMs: 200000 },
    // Resolved, and deliberately not a campaign song.
    { trackId: 't-pv', endTime: '2026-12-03T12:00:00Z', playedMs: 180000 },
    // Not in any top/tracks list -> UNRESOLVED, which is its own number.
    { trackId: 't-ghost', endTime: '2026-12-03T13:00:00Z', playedMs: 180000 },
    // Outside the window on its own clock.
    { trackId: 't-jump', endTime: '2026-11-20T10:00:00Z', playedMs: 180000 },
  ];
  serve([
    [/\/users\/handle$/, () => ({ item: { customId: 'cid' } })],
    [/\/top\/tracks/,  () => ({ items: [
      { track: { id: 't-jump',  name: 'JUMP',       artists: [{ name: 'BLACKPINK' }] }, streams: 2 },
      { track: { id: 't-ccety', name: 'Christmas Came Early This Year', artists: [{ name: 'LiSA' }] }, streams: 1 },
      { track: { id: 't-pv',    name: 'Pink Venom', artists: [{ name: 'BLACKPINK' }] }, streams: 1 },
    ] })],
    [/\/streams/, (_x, u) => ({ items: plays.filter(p => {
      const t = Date.parse(p.endTime);
      return t >= qp(u, 'after') && t < qp(u, 'before');
    }) })],
  ]);
  const r = await m.sfmDailyCountsFor('handle');
  const days = [...r.byDay.keys()].sort();
  check(days.join(',') === '2026-12-02,2026-12-03', 'two days, from the START times', days.join(','));
  check((r.byDay.get('2026-12-02') || {}).jump === 1,
        'the play that ENDED on the 3rd is counted on the 2nd');
  check((r.byDay.get('2026-12-03') || {}).jump === 1, 'and the 3rd keeps only its own');
  check((r.byDay.get('2026-12-03') || {}).ccety === 1,
        'a suffixed title under LiSA resolves via the PRODUCTION prefix matcher');
  check(r.untracked === 1 && r.unresolved === 1,
        '"not a campaign song" and "could not be identified" are separate numbers',
        JSON.stringify({ untracked: r.untracked, unresolved: r.unresolved }));
  check(r.tracked === 3, 'three tracked plays in all', `tracked=${r.tracked}`);
}

console.log('\n--- 6. Stats.fm: a chunk at its limit is SPLIT, never trusted');
{
  // offset and page are IGNORED upstream, so halving the DATE range is the only
  // way to see past the limit. A chunk returning exactly `limit` items is
  // indistinguishable from a complete one -- which is the failure that looks
  // like an answer.
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-05',
                         STATSFM_CHUNK_DAYS: '30', STATSFM_PLAYS_LIMIT: '100' });
  const all = [];
  for (let i = 0; i < 150; i++) {
    all.push({ trackId: 't-jump',
               endTime: new Date(Date.parse('2026-12-01T00:10:00Z') + i * 1800_000).toISOString(),
               playedMs: 180000 });
  }
  serve([
    [/\/users\/handle$/, () => ({ item: { customId: 'cid' } })],
    [/\/top\/tracks/, () => ({ items: [
      { track: { id: 't-jump', name: 'JUMP', artists: [{ name: 'BLACKPINK' }] }, streams: 1 },
    ] })],
    [/\/streams/, (_x, u) => {
      const hit = all.filter(p => {
        const t = Date.parse(p.endTime);
        return t >= qp(u, 'after') && t < qp(u, 'before');
      });
      return { items: hit.slice(0, qp(u, 'limit')) };
    }],
  ]);
  const r = await m.sfmDailyCountsFor('handle');
  check(r.splits > 0, 'the truncated chunk was split and re-asked', `splits=${r.splits}`);
  check(r.tracked === 150, 'and every play is recovered, not just the first limit',
        `tracked=${r.tracked}`);
}
{
  // A SINGLE DAY THAT STILL TRUNCATES IS REFUSED rather than stored short:
  // there is nothing left to split.
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-02',
                         STATSFM_CHUNK_DAYS: '1', STATSFM_PLAYS_LIMIT: '5' });
  serve([
    [/\/users\/handle$/, () => ({ item: { customId: 'cid' } })],
    [/\/top\/tracks/, () => ({ items: [] })],
    [/\/streams/, (_x, u) => ({ items: Array.from({ length: qp(u, 'limit') }, (_v, i) => (
      { trackId: 't', endTime: `2026-12-01T0${i}:00:00Z`, playedMs: 1000 })) }),
    ],
  ]);
  let msg = '';
  try { await m.sfmDailyCountsFor('handle'); } catch (e) { msg = e.message; }
  check(/refusing to store a partial window/.test(msg),
        'an unsplittable truncated chunk throws', msg.slice(0, 70));
}

console.log('\n--- 7. Stats.fm: the vanity handle is resolved to its customId');
{
  const m = await load({ FROM: '2026-12-01', TO: '2026-12-02', STATSFM_CHUNK_DAYS: '30' });
  serve([
    [/\/users\/vanity$/, () => ({ item: { customId: 'real-id-42' } })],
    [/\/top\/tracks/, () => ({ items: [] })],
    [/\/streams/, () => ({ items: [] })],
  ]);
  await m.sfmDailyCountsFor('vanity');
  // Skipping this hop 404s a perfectly good account and reads as "this fan
  // deleted their Stats.fm" -- a cause nobody checked.
  check(calls.some(u => u.includes('/users/real-id-42/streams')),
        'the plays are asked of the customId, not of the stored handle',
        calls.filter(u => u.includes('streams')).map(u => new URL(u).pathname).join(' '));
}

console.log('\n--- 8. the source, and what the file must keep saying');
{
  const src = readFileSync('.github/scripts/backfill_source_daily.mjs', 'utf8');
  // ONE MERGE, SHARED. A local copy would drift from the Last.fm backfill's, and
  // the drift would be invisible because both only ever raise a figure.
  check(/import \{ trackColumns, readExisting, mergeRows, writeRows \} from '\.\/lib\/daily_merge\.mjs'/.test(src),
        'the merge is imported from lib/daily_merge.mjs');
  check(!/^export function mergeRows/m.test(src), 'and this file carries no copy of it');
  // TWO SOURCES, TWO PRODUCTION MATCHERS. One rule for both would disagree with
  // the hourly cron about whether a play is a campaign play.
  check(/import \{ lfmTrackIdFor \} from '\.\.\/\.\.\/api\/cron-scrobbles\.js'/.test(src),
        'ListenBrainz uses the cron\'s own matcher');
  check(/import \{ sfmTrackIdOf \} from '\.\.\/\.\.\/api\/statsfm\.js'/.test(src),
        'and Stats.fm uses api/statsfm.js\' own, imported rather than copied');
  check(/if \(TO_DAY > TODAY_UTC\) \{/.test(src) && /must not reach past today/.test(src),
        'today is refused, because every row is written whole');
  check(/hourly cron/.test(src), 'and the source says why, where the guard is');
  check(/const WRITE    = process\.env\.WRITE === '1';/.test(src),
        'and it is dry unless WRITE=1 exactly');
}

console.log('\n--- 9. readExisting PAGES, because PostgREST caps a select at 1000 rows');
{
  // THIS IS THE BUG THAT COST 259,622 PLAYS ON 2026-12-31. readExisting batched
  // 50 fans across a 184-day window -- up to ~9,200 rows -- with no .range(),
  // and PostgREST silently returned 1000. Every row past the cap came back
  // INVISIBLE, so mergeRows saw prev=null, Math.max(0, n) returned the
  // backfilling source's own count, and the upsert OVERWROTE a combined
  // all-sources figure with a single-source one. One fan's Recap went
  // 159,906 -> 80,814.
  //
  // It is the same 1000-row cap api/wrapped.js was fixed for the same morning.
  const { readExisting } = await import('./lib/daily_merge.mjs');
  const CAP = 1000;
  const rows = [];
  for (let f = 0; f < 30; f++) {
    for (let d = 0; d < 100; d++) {
      rows.push({ app_user_id: `fan${f}`, day_key: `2026-07-${String((d % 28) + 1).padStart(2, '0')}-${d}`, jump: 1 });
    }
  }
  // A SUPABASE THAT CAPS, exactly as the real one does. A fake that returns
  // everything cannot see this bug -- which is why nothing caught it.
  let requests = 0;
  const sb = {
    from: () => {
      let fromIdx = 0, toIdx = CAP - 1;
      const q = {
        select: () => q, in: () => q, gte: () => q, lt: () => q, order: () => q,
        range: (a, b) => { fromIdx = a; toIdx = Math.min(b, a + CAP - 1); return q; },
        then: (res) => { requests++; res({ data: rows.slice(fromIdx, toIdx + 1), error: null }); },
      };
      return q;
    },
  };
  const got = await readExisting(sb, [...new Set(rows.map(r => r.app_user_id))], '2026-06-30', '2026-12-31');
  check(got.size === rows.length, 'every stored row is read, not just the first 1000',
        `${got.size} of ${rows.length}`);
  check(requests > 1, 'which takes more than one request', `requests=${requests}`);
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
