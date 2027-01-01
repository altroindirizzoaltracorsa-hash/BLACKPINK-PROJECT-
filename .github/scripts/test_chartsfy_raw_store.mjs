// The raw Chartsfy play store, against the real module.
//
// Run: node .github/scripts/test_chartsfy_raw_store.mjs
//
// WHY THIS TABLE EXISTS. countCfyByTrack increments one counter per TRACKS id
// and discards the play, so a Chartsfy fan's non-campaign listening — the only
// thing an artist or album chart can be built from — was read and binned. No
// backfill can supply it: Chartsfy's import measured ~5 days deep, so anything
// from before the table exists is gone.
//
// WHAT THIS FILE IS GUARDING, in order of how expensive the mistake is:
//
//   1. STORED BEFORE THE DEDUP. dropExtensionTwins is right for counting and
//      wrong for a permanent record — its tolerance knowingly misses ~9% of
//      twins. Moving the write after it bakes today's figure into stored rows,
//      and NOTHING about the published numbers changes, so nobody notices.
//   2. OCCURRENCE. Two plays of one song on one second are real (Last.fm stamps
//      are second-granular; an import or re-scrobble produces them) and the
//      counting path keeps both. A unique key without `occurrence` silently
//      drops the second, making this table disagree with the campaign counters
//      about the same fan's same day. That is the bug test_chartsfy_cron §7
//      already caught once, on the counting side.
//   3. THE CONFLICT TARGET MATCHING THE CONSTRAINT. These are two files. A
//      column list that drifts from the SQL throws at runtime (42P10) on a
//      table that looks perfectly configured — the chartsfy_tokens fault.
//   4. A FAILED WRITE REPORTING. A silent catch leaves the table empty while
//      every published figure looks right, and it would surface a year later
//      as an empty recap.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
const sql = readFileSync(root + 'supabase/chartsfy_scrobbles.sql', 'utf8');

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
];
let built = src, stripped = 0;
// The staged copy lives in /tmp, so './artist_credit.js' would resolve to
// /tmp/artist_credit.js. Repointed at the real module rather than stubbed: it
// is the project's one artist-credit rule and a stub would make this harness
// assert against a copy of it.
{
  const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!built.includes(__ac)) {
    console.log('FAIL harness: api/cron-scrobbles.js no longer imports artist_credit.js that way.');
    console.log('     Fix this staging rather than letting the file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(__ac, __ac.replace("'./artist_credit.js'", "\"/home/user/BLACKPINK-PROJECT-/api/artist_credit.js\""));
}
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
// A harness that throws on load prints ZERO FAIL lines, which to anything
// counting failures is indistinguishable from a clean run. Five harnesses in
// this repo went a month that way. Count what was asserted, not what failed.
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  process.exit(1);
}

const prelude = `
const fetchChartsfyPlays = async (args) => globalThis.__cfy(args);
const chartsfyCountingEnabled = () => true;
const Redis = { fromEnv: () => ({
  get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del: async k => { globalThis.__store.delete(k); return 1; },
}) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
`;
built = prelude + built + `
export { storeChartsfyRawPlays, chartsfyWindowCounts, cfyStoreEnabled,
         CFY_WINDOW_KEY, CFY_DEDUP_TOL_MS };
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-cfy-raw-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);
delete process.env.CRON_SECRET;
globalThis.__store = new Map();
const mod = await import('file://' + modPath);
check(typeof mod.storeChartsfyRawPlays === 'function', 'harness built the real module');
if (typeof mod.storeChartsfyRawPlays !== 'function') process.exit(1);

// A supabase stub that records what it was ASKED, not only what it returned.
// The §4 check compares the conflict target against the SQL, so the call has to
// be inspectable rather than merely successful.
function makeSb({ extensionRows = [], failInsert = false } = {}) {
  const upserts = [];
  return {
    upserts,
    from(table) {
      if (table === 'chartsfy_scrobbles') {
        return { upsert: async (rows, opts) => {
          upserts.push({ rows, opts });
          return failInsert ? { error: { message: 'permission denied for table chartsfy_scrobbles' } }
                            : { error: null };
        } };
      }
      // extension_scrobbles: the paged read extensionTimesByTrack does.
      const q = {
        select: () => q, eq: () => q, gte: () => q, lt: () => q, order: () => q,
        range: async (off) => ({ data: off === 0 ? extensionRows : [], error: null }),
      };
      return q;
    },
  };
}

const play = (track, at, artist = 'BLACKPINK') => ({ track, artist, playedAt: at });
const T0 = '2026-12-28T12:00:00.000Z';

console.log('\n--- 1. the raw strings are stored, and the track id is only a cache');
{
  const sb = makeSb();
  const r = await mod.storeChartsfyRawPlays(sb, 'uid-1', 'blinkfan', [
    play('JUMP', T0),
    // Untracked: cfyTrackIdFor returns null. THE POPULATION THE TABLE EXISTS
    // FOR, so a null track_id must be stored, not skipped.
    play('Pink Venom', T0),
  ]);
  check(r.stored === true && r.rows === 2, 'both plays are written', `rows=${r.rows}`);
  const rows = sb.upserts[0]?.rows || [];
  const jump = rows.find(x => x.track === 'JUMP');
  const pv   = rows.find(x => x.track === 'Pink Venom');
  check(jump?.track_id === 'jump', 'a tracked play caches its id', `track_id=${jump?.track_id}`);
  check(pv !== undefined, 'AN UNTRACKED PLAY IS STORED — the whole point of the table');
  check(pv?.track_id === null, 'and its id is null, not a skip', `track_id=${JSON.stringify(pv?.track_id)}`);
  check(jump?.artist === 'BLACKPINK' && jump?.track === 'JUMP',
        'the strings are stored as sent, not normalised');
  check(jump?.app_user_id === 'uid-1' && jump?.chartsfy_username === 'blinkfan',
        'keyed to the fan AND the Chartsfy account');
}

console.log('\n--- 2. occurrence: two plays of one song on one second both survive');
{
  const sb = makeSb();
  await mod.storeChartsfyRawPlays(sb, 'uid-1', 'blinkfan', [
    play('JUMP', T0),
    play('JUMP', T0),          // the import/re-scrobble case
    play('Shut Down', T0),     // same instant, DIFFERENT song
  ]);
  const rows = sb.upserts[0].rows;
  const jumps = rows.filter(x => x.track === 'JUMP').map(x => x.occurrence).sort();
  check(rows.length === 3, 'all three rows are written — none collapsed', `rows=${rows.length}`);
  check(JSON.stringify(jumps) === '[0,1]', 'the duplicate pair gets 0 and 1', `occ=${jumps}`);
  // Different tracks never collide: the constraint includes `track`, so a
  // second song at the same instant must NOT be pushed to occurrence 1.
  check(rows.find(x => x.track === 'Shut Down')?.occurrence === 0,
        'a different song at the same instant stays at 0',
        `occ=${rows.find(x => x.track === 'Shut Down')?.occurrence}`);
}

console.log('\n--- 3. the 3h re-read is a no-op, because occurrences recompute identically');
{
  const batch = [play('JUMP', T0), play('JUMP', T0), play('Shut Down', T0)];
  const a = makeSb(); await mod.storeChartsfyRawPlays(a, 'uid-1', 'blinkfan', batch);
  const b = makeSb(); await mod.storeChartsfyRawPlays(b, 'uid-1', 'blinkfan', [...batch].reverse());
  const key = r => `${r.played_at}|${r.artist}|${r.track}|${r.occurrence}`;
  const ka = a.upserts[0].rows.map(key).sort().join(',');
  const kb = b.upserts[0].rows.map(key).sort().join(',');
  // BATCH ORDER MUST NOT MOVE AN OCCURRENCE. Chartsfy does not promise an
  // order, so if the Nth-ness were assigned by position in the response the
  // re-read would insert a second copy instead of conflicting.
  check(ka === kb, 'the same plays produce the same keys whatever order they arrive in');
  // And a run that sees ONE play, then a later run that sees TWO, adds only the
  // new one — occurrence 0 conflicts, occurrence 1 is new.
  const c = makeSb(); await mod.storeChartsfyRawPlays(c, 'uid-1', 'blinkfan', [play('JUMP', T0)]);
  check(c.upserts[0].rows[0].occurrence === 0, 'a single play is occurrence 0, so a later pair adds only occurrence 1');
}

console.log('\n--- 4. the conflict target matches the SQL constraint exactly');
{
  const sb = makeSb();
  await mod.storeChartsfyRawPlays(sb, 'uid-1', 'blinkfan', [play('JUMP', T0)]);
  const opts = sb.upserts[0].opts || {};
  check(opts.ignoreDuplicates === true,
        'ignoreDuplicates is set — ON CONFLICT DO NOTHING is what makes the re-read free');
  // Read the constraint out of the migration rather than restating it here: two
  // hand-written lists are the drift this check exists to catch.
  const m = sql.match(/unique\s*\(([^)]*)\)/i);
  check(!!m, 'the migration declares a unique constraint');
  const sqlCols = (m?.[1] || '').split(',').map(s => s.trim()).filter(Boolean);
  const jsCols  = String(opts.onConflict || '').split(',').map(s => s.trim()).filter(Boolean);
  check(sqlCols.length >= 5, 'and it names the full key', `${sqlCols.length} columns`);
  check(JSON.stringify(jsCols) === JSON.stringify(sqlCols),
        'onConflict names the same columns in the same order as the SQL',
        `js=[${jsCols}] sql=[${sqlCols}]`);
  check(sqlCols.includes('occurrence'),
        'and `occurrence` is IN the key — without it the duplicate pair collapses');
}

console.log('\n--- 5. rows that cannot satisfy the NOT NULL columns are skipped, not sent');
{
  const sb = makeSb();
  const r = await mod.storeChartsfyRawPlays(sb, 'uid-1', 'blinkfan', [
    play('JUMP', T0),
    play('JUMP', 'not-a-date'),
    play('', T0),
    { artist: 'BLACKPINK', playedAt: T0 },   // no track at all
  ]);
  check(r.rows === 1, 'only the well-formed play is written', `rows=${r.rows}`);
  const rows = sb.upserts[0].rows;
  check(rows.every(x => x.artist && x.track && x.played_at),
        'and every row sent has all three NOT NULL values');
}

console.log('\n--- 6. STORED BEFORE THE DEDUP — a play the dedup drops is still kept');
{
  // One Chartsfy play of JUMP, with an extension twin 1s away: the dedup will
  // drop it from the count. The raw store must still hold it.
  const extensionRows = [{ listened_at: new Date(Date.parse(T0) + 1000).toISOString(), track_id: 'jump' }];
  const sb = makeSb({ extensionRows });
  globalThis.__cfy = async () => [play('JUMP', T0)];
  for (const k of [...globalThis.__store.keys()]) {
    if (String(k).startsWith(mod.CFY_WINDOW_KEY)) globalThis.__store.delete(k);
  }
  const redis = {
    get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
    set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  };
  const nowMs = Date.parse(T0) + 60_000;
  const dayFrom = Math.floor(Date.UTC(2026, 11, 28) / 1000);
  const w = await mod.chartsfyWindowCounts({
    sb, redis, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
    dayFrom, weekFrom: dayFrom - 3 * 86400, nowMs,
  });
  check(w?.deduped === 1, 'the dedup really fired on this fixture', `deduped=${w?.deduped}`);
  const stored = sb.upserts.flatMap(u => u.rows);
  check(stored.length === 1 && stored[0].track === 'JUMP',
        'AND THE DROPPED PLAY IS IN THE RAW STORE — write happens before the dedup',
        `stored=${stored.length}`);
  check(w?.rawStored === true && w?.rawRows === 1,
        'the window reports what it stored', `rawStored=${w?.rawStored} rawRows=${w?.rawRows}`);
}

console.log('\n--- 7. a failed write is reported, never thrown, and never costs a count');
{
  const sb = makeSb({ failInsert: true });
  globalThis.__cfy = async () => [play('JUMP', T0)];
  for (const k of [...globalThis.__store.keys()]) {
    if (String(k).startsWith(mod.CFY_WINDOW_KEY)) globalThis.__store.delete(k);
  }
  const redis = {
    get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
    set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  };
  const nowMs = Date.parse(T0) + 60_000;
  const dayFrom = Math.floor(Date.UTC(2026, 11, 28) / 1000);
  let threw = null, w = null;
  try {
    w = await mod.chartsfyWindowCounts({
      sb, redis, appUserId: 'uid-1', chartsfyUsername: 'blinkfan',
      dayFrom, weekFrom: dayFrom - 3 * 86400, nowMs,
    });
  } catch (e) { threw = e; }
  check(threw === null, 'a refused insert does not throw out of the window read');
  check(w?.counted === 1, 'and the play is still COUNTED — the store cannot cost a figure',
        `counted=${w?.counted}`);
  check(w?.rawStored === false, 'the failure is reported', `rawStored=${w?.rawStored}`);
  check(typeof w?.rawReason === 'string' && w.rawReason.length > 0,
        'with a reason, not a bare false', `rawReason=${w?.rawReason}`);
}

console.log('\n--- 8. the kill switch is an allowlist, so a typo fails to STORING');
{
  check(mod.cfyStoreEnabled({}) === true, 'unset stores');
  check(mod.cfyStoreEnabled({ CFY_STORE: 'off' }) === false, '"off" stops it');
  check(mod.cfyStoreEnabled({ CFY_STORE: 'false' }) === false, '"false" stops it');
  // `disabled` is truthy in JS and is a plausible thing to type into a box with
  // this name. It must NOT read as off-by-accident; it must fail to the decided
  // state, which is storing.
  check(mod.cfyStoreEnabled({ CFY_STORE: 'disabled' }) === true,
        'an unrecognised word fails to storing, not to silently dropping plays');
  const sb = makeSb();
  const r = await mod.storeChartsfyRawPlays(sb, 'uid-1', 'blinkfan', [play('JUMP', T0)]);
  check(r.stored === true && sb.upserts.length === 1, 'and with it unset the write happens');
}

console.log('\n--- 9. the migration says who may reach the table');
{
  // test_sql_grants.mjs enforces this generally; pinned here too because the
  // chartsfy_tokens miss was RLS configured correctly with the grant absent,
  // and the whole read path would have been refused by Postgres.
  check(/grant[^;]*\bto\s+service_role\s*;/i.test(sql),
        'service_role is granted — it bypasses RLS but NOT table grants');
  check(/enable\s+row\s+level\s+security/i.test(sql), 'RLS is on');
  check(/drop\s+policy\s+if\s+exists/i.test(sql),
        're-runnable: a bare create policy stops a second apply BEFORE the grants');
  check(/track_id\s+text\s*,/.test(sql) && !/track_id\s+text\s+not\s+null/i.test(sql),
        'track_id is NULLABLE — an untracked play is the point, not a failure');
}

console.log('\n--- 10. CHARTSFY_ENABLED gates the arithmetic, NOT the read or the store');
{
  // WHY THIS IS A SOURCE CHECK AND NOT A BEHAVIOURAL ONE. The split lives in
  // the caller's branch inside the request handler, not in
  // storeChartsfyRawPlays, so there is nothing to import and drive. That is
  // also exactly the case CLAUDE.md says needs an anchor: "a mirrored test
  // cannot detect the removal of the branch it mirrors".
  //
  // WHAT GOES WRONG IF THIS REGRESSES. Counting is reversible — switch it back
  // on and the next run recomputes every figure from source. Retention is not:
  // Chartsfy holds ~5 days, so with the read back inside the gate, a week with
  // counting off is a week of plays gone for good, no backfill reaches them,
  // and nothing reports it because no published number changes.
  //
  // WHAT THIS SECTION CANNOT SEE, measured rather than reasoned. These checks
  // are about WHERE the statements sit, so they all pass against an early
  // return that skips the branch before the read — `if (!chartsfyCounting ||
  // !appUserId)` restores the old behaviour exactly and fails nothing here.
  // test_chartsfy_cron.mjs §5 is the half that catches it, by driving
  // refreshUser with the gate closed and requiring the reader to be called.
  // Neither test is a superset of the other; run both.

  // Comments are stripped first: this file quotes `if (chartsfyCounting)` and
  // `chartsfyWindowCounts` in prose explaining why they sit where they do, and
  // an anchor that matches a comment is the trap test_today_server_floor hit.
  const blanked = src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/gm, (m, p) => p + ' '.repeat(m.length - p.length));
  check(blanked.length === src.length, 'comment strip preserved offsets');

  const from = blanked.indexOf('const chartsfyCounting = chartsfyCountingEnabled();');
  const to   = blanked.indexOf("} else if (acct.type === 'statsfm')", from);
  check(from > 0 && to > from, 'the Chartsfy branch was located in source',
        from > 0 && to > from ? `${to - from} chars` : 'ANCHOR DID NOT MATCH');

  const branch = blanked.slice(from, to);
  const one = (re, what) => {
    const hits = [...branch.matchAll(re)];
    check(hits.length === 1, `${what} appears exactly once in the branch`,
          `${hits.length} hit(s)`);
    return hits.length === 1 ? hits[0] : null;
  };

  // Depth counting is safe here: the branch's template literals interpolate
  // with balanced ${...}, so they cannot unbalance the scan.
  const blockEnd = (s, open) => {
    let d = 0;
    for (let i = open; i < s.length; i++) {
      if (s[i] === '{') d++;
      else if (s[i] === '}' && --d === 0) return i;
    }
    return -1;
  };

  // Anchored to the whole assignment, not just the call: `const w =
  // chartsfyCounting ? await chartsfyWindowCounts({…}) : null` would sit before
  // the gate block and pass a position check while gating the read all the
  // same. It must be an unconditional statement.
  const read  = one(/const w = await chartsfyWindowCounts\(\{/g, 'the Chartsfy read');
  const gate  = one(/if \(chartsfyCounting\) \{/g, 'the counting gate block');
  const week  = one(/weekCounts\[t\.id\]\s*\+=\s*w\.week/g, 'the week accumulator');
  const day   = one(/chartsfyToday\[t\.id\]\s*\+=/g, 'the day-repair baseline');
  const push  = one(/chartsfyWindowLog\.push\(\{/g, 'the window log');

  if (read && gate && week && day && push) {
    const open  = gate.index + gate[0].length - 1;
    const close = blockEnd(branch, open);
    check(close > open, 'the counting block closes', `${close - open} chars`);

    // THE DECOUPLING ITSELF.
    check(read.index < open,
          'the READ runs before the counting gate opens — so it runs while closed');
    check(week.index > open && week.index < close,
          'the week/today counts ARE inside the gate');
    check(day.index > open && day.index < close,
          'the day-repair baseline is inside the gate (it WRITES chartsfy_counts)');
    check(push.index > close,
          'the window log is OUTSIDE the gate — a store failing while gated is still reported');
  }

  // `counted` means "matched a tracked song", not "reached the board", so a log
  // line showing 40 under a closed gate must say which it is.
  check(/counting: chartsfyCounting,/.test(branch),
        'the log carries `counting`, so a matched count cannot read as published');
  check(/if \(!chartsfyCounting\) chartsfyGated\+\+;/.test(branch),
        'gated accounts are still counted into chartsfyGated');

  // An unread account blocks a baseline only when we were counting it. With the
  // gate closed it contributes nothing either way, and marking the run
  // incomplete would freeze every both-linked fan's source baseline for as long
  // as the gate stayed shut — the trap the original gate was written to avoid.
  const guarded = [...branch.matchAll(/if \(chartsfyCounting\) sourcesComplete = false;/g)];
  check(guarded.length === 2,
        'both sourcesComplete blockers are gated on counting', `${guarded.length} of 2`);
  check(!/^\s*sourcesComplete = false;/m.test(branch.replace(/if \(chartsfyCounting\) /g, 'X')),
        'no ungated sourcesComplete blocker is left in the branch');

  // The workflow has to show it, or a closed gate is invisible in the one place
  // anyone looks at these runs.
  const wf = readFileSync(root + '.github/workflows/refresh-scrobbles.yml', 'utf8');
  check(/\.counting == false/.test(wf) && /NOT COUNTED/.test(wf),
        'refresh-scrobbles prints a closed gate per account');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
