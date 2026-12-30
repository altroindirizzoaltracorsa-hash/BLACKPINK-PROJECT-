// THE WRAPPED CAPTURE: two rows can share one chart key.
//
// Run: node .github/scripts/test_wrapped_capture.mjs
//
// wrapped_scrobble_charts is keyed (app_user_id, source, handle, kind, artist,
// album, track). Nothing upstream guarantees a source returns one row per key:
// Stats.fm keeps SEVERAL ARTIST RECORDS WITH THE SAME NAME (CLAUDE.md records
// id 164843 and id 29679207 both called `LISA`), so two rows arrive reading
// (artist, 'LISA', '', ''). Live, 2026-12-30, with WRITE=1: 17 of 47 Stats.fm
// accounts failed with "ON CONFLICT DO UPDATE command cannot affect row a
// second time" and stored nothing at all.
//
// What this file guards is the part that is silent when broken:
//
//   * THE LOUD HALF HEALS ITSELF ONCE AND THEN HIDES. A duplicate inside one
//     500-row chunk is one INSERT and Postgres rejects it outright. A duplicate
//     that STRADDLES the chunk boundary is two statements, and the second simply
//     overwrites the first -- the fan's plays are lost with nothing anywhere to
//     say so. So the collapse has to happen before the chunking, not be caught
//     by the error path.
//   * SUMMING IS RIGHT FOR ONE CASE AND WRONG FOR THE OTHER. Two records
//     sharing a name is two real sets of plays under a string our chart treats
//     as one artist, and the READ side sums them anyway. The SAME record twice
//     is a response artefact, and summing that invents plays nobody made -- the
//     failure CLAUDE.md records for streams/recent, where a pager re-counted
//     one page ~10x and turned a real 19 into 110.
//   * A COUNT TAKEN BEFORE THE COLLAPSE DESCRIBES A PAYLOAD NOBODY STORES, and
//     the run that found this reported "rows written: 5843" for a source where
//     17 accounts wrote nothing.
//
// None of those throws. Each produces a capture that reads as complete.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// ── stage the capture script ───────────────────────────────────────────────
// It builds a Supabase client at module scope and calls main() on import, so it
// cannot be imported as it stands. A HARNESS THAT CANNOT LOAD THE MODULE
// ASSERTS NOTHING and prints no FAIL line while doing it, so each removal is
// checked and a miss exits 1 rather than testing a module it never built.
const SRC_PATH = '.github/scripts/capture_wrapped_charts.mjs';
const src = readFileSync(root + SRC_PATH, 'utf8');

const CUTS = [
  [`import { createClient } from '@supabase/supabase-js';`, ''],
  [`const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });`,
   `const sb = null;`],
  [`main().then(c => process.exit(c)).catch(err => {`, `const _unused = (() => {`],
];
let built = src;
for (const [from, to] of CUTS) {
  if (!built.includes(from)) {
    console.log(`FAIL harness: ${SRC_PATH} no longer contains:`);
    console.log(`     ${from}`);
    console.log('     Fix the cut list above rather than letting this file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(from, to);
}
built += `\nexport { collapseRows };\n`;

const dir = mkdtempSync(join(tmpdir(), 'wrcap-'));
const file = join(dir, 'capture.mjs');
writeFileSync(file, built);

// The module refuses to load without these and there is no client to build --
// `sb` is cut to null above. Dummies, never real credentials: this harness
// touches no network and no database.
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY ||= 'test-only-not-a-key';

let collapseRows;
try {
  ({ collapseRows } = await import(file));
} catch (err) {
  console.log(`FAIL harness: could not load the staged capture script: ${err?.message || err}`);
  process.exit(1);
}
check(typeof collapseRows === 'function', 'precondition: collapseRows loaded from the real module');

const r = (kind, artist, album, track, plays, srcId, mbid) => {
  const row = { kind, artist, album, track, plays, mbid: mbid ?? null };
  if (srcId !== undefined) row.srcId = srcId;
  return row;
};
const find = (rows, kind, artist, album = '', track = '') =>
  rows.find(x => x.kind === kind && x.artist === artist && x.album === album && x.track === track);

// ── 1. the live failure: two records, one name ─────────────────────────────
console.log('\n1. two Stats.fm artist records sharing a name');
{
  // The real pair, from CLAUDE.md: 164843 'LISA' (hers) and 29679207 'LISA',
  // which is counted as hers on the strength of the name alone.
  const out = collapseRows([
    r('artist', 'LISA', '', '', 15986, 164843),
    r('artist', 'LISA', '', '', 281, 29679207),
    r('artist', 'BLACKPINK', '', '', 198465, 124584),
  ]);
  const keys = out.rows.map(x => `${x.kind}|${x.artist}|${x.album}|${x.track}`);
  check(new Set(keys).size === keys.length,
    'no two rows share a chart key, so the upsert has nothing to reject',
    `${keys.length} rows`);
  check(find(out.rows, 'artist', 'LISA')?.plays === 16267,
    'their plays are SUMMED, because the read side keys on names and sums them anyway',
    String(find(out.rows, 'artist', 'LISA')?.plays));
  check(out.mergedNames === 1 && out.repeatedRecords === 0,
    'reported as a name merge, not as a repeated record',
    `merged ${out.mergedNames}, repeated ${out.repeatedRecords}`);
  check(find(out.rows, 'artist', 'BLACKPINK')?.plays === 198465,
    'an unaffected row is untouched');
}

// ── 2. the same record twice is DROPPED, never summed ──────────────────────
console.log('\n2. the same record returned twice');
{
  const out = collapseRows([
    r('artist', 'LISA', '', '', 15986, 164843),
    r('artist', 'LISA', '', '', 15986, 164843),
  ]);
  check(find(out.rows, 'artist', 'LISA')?.plays === 15986,
    'the figure is NOT doubled -- summing a repeated record invents plays nobody made',
    String(find(out.rows, 'artist', 'LISA')?.plays));
  check(out.repeatedRecords === 1 && out.mergedNames === 0,
    'reported as a repeated record, which is a different fact with a different fix',
    `merged ${out.mergedNames}, repeated ${out.repeatedRecords}`);
}

// ── 3. the two cases together, which is the only way to tell them apart ────
console.log('\n3. a repeated record AND a shared name in one payload');
{
  const out = collapseRows([
    r('artist', 'LISA', '', '', 15986, 164843),
    r('artist', 'LISA', '', '', 15986, 164843),   // same record again -> drop
    r('artist', 'LISA', '', '', 281, 29679207),   // different record -> sum
  ]);
  check(find(out.rows, 'artist', 'LISA')?.plays === 16267,
    'the repeat is dropped and the distinct record is added',
    String(find(out.rows, 'artist', 'LISA')?.plays));
  check(out.repeatedRecords === 1 && out.mergedNames === 1,
    'both are counted, each under its own name',
    `merged ${out.mergedNames}, repeated ${out.repeatedRecords}`);
}

// ── 4. an id seen under another KIND is not the same record ────────────────
console.log('\n4. ids are scoped to their kind');
{
  // Stats.fm numbers artists, albums and tracks in their own spaces, so album
  // 164843 and artist 164843 are unrelated. Deduping on a bare id would drop a
  // real album because an artist happened to carry the same number.
  const out = collapseRows([
    r('artist', 'LISA', '', '', 100, 164843),
    r('album', 'LISA', 'Alter Ego', '', 52394, 164843),
  ]);
  check(out.rows.length === 2 && out.repeatedRecords === 0,
    'an album keeps its row when an artist shares its id number',
    `${out.rows.length} rows`);
}

// ── 5. a source with no ids still cannot emit a duplicate key ──────────────
console.log('\n5. a source that carries no record id');
{
  // Last.fm chart rows and the raw-play RPCs carry no source id. They returned
  // no duplicates in the run that found this -- but "no duplicates in the one
  // run somebody looked at" is not a property of a source, and the
  // chunk-straddling case loses plays silently.
  const out = collapseRows([
    r('album', 'BLACKPINK', 'BORN PINK', '', 1000, undefined, 'mb-1'),
    r('album', 'BLACKPINK', 'BORN PINK', '', 250, undefined, null),
  ]);
  check(out.rows.length === 1 && find(out.rows, 'album', 'BLACKPINK', 'BORN PINK')?.plays === 1250,
    'rows with no id are merged by key, so every source is safe to write',
    String(find(out.rows, 'album', 'BLACKPINK', 'BORN PINK')?.plays));
  check(find(out.rows, 'album', 'BLACKPINK', 'BORN PINK')?.mbid === 'mb-1',
    'the mbid survives: a null arriving second must not erase one the first row carried');
}

// ── 6. case is NOT folded here ─────────────────────────────────────────────
console.log('\n6. `LiSA` is not `LISA`');
{
  // Folding case would merge BLACKPINK's LISA with the Japanese singer, which
  // this repo shipped and reverted once on the Stats.fm side. Attribution is
  // api/wrapped.js's job (wrCreditedTo + WR_NOT_OURS); the capture stores the
  // credit string exactly as the source sent it.
  const out = collapseRows([
    r('artist', 'LISA', '', '', 15986, 164843),
    r('artist', 'LiSA', '', '', 3253, 93565),
  ]);
  check(out.rows.length === 2 && out.mergedNames === 0,
    'two spellings stay two rows, so attribution can still tell two people apart',
    `${out.rows.length} rows`);
}

// ── 7. the collapse happens before the write AND before the counters ───────
console.log('\n7. where it sits in captureSource');
{
  // Behavioural checks above cannot see WHERE this runs, and the position is
  // the whole fix: after the chunking it is useless, and after the counters the
  // report describes a payload nobody stores.
  const body = src.slice(src.indexOf('async function captureSource'));
  const iCollapse = body.indexOf('collapseRows(rows)');
  const iCount    = body.indexOf('st.rows += rows.length');
  const iPayload  = body.indexOf('const payload = rows.map');
  // Called at all, as its own check: every behavioural section above drives
  // collapseRows directly, so a module that never calls it passes all of them.
  // That is the state this fix replaced, and it must not read as a harness
  // problem.
  check(iCollapse > 0,
    'captureSource CALLS collapseRows -- the sections above drive it directly and cannot see this');
  check(iCount > 0 && iPayload > 0,
    'precondition: the counter and payload anchors are still in captureSource',
    `${iCount} ${iPayload}`);
  check(iCollapse > 0 && iCollapse < iCount,
    'the collapse runs BEFORE the per-kind counters');
  check(iCollapse > 0 && iCollapse < iPayload,
    'the collapse runs BEFORE the payload is built and chunked');
  const sfm = src.slice(src.indexOf('async function statsfmChartsFor'),
                        src.indexOf('// ── THE RAW-PLAY TABLES'));
  const ids = (sfm.match(/srcId:/g) || []).length;
  check(ids === 3,
    'Stats.fm attaches its own record id to all three kinds, or the two cases cannot be told apart',
    `${ids} of 3`);
}

// ── 8. a failed write is not reported as stored, and fails the run ─────────
console.log('\n8. the write accounting');
{
  check(/st\.wrote \+= wroteHere/.test(src),
    'rows are counted as stored only after the upsert returned no error');
  check(/rows read: \$\{st\.rows\}/.test(src) && /rows STORED: \$\{st\.wrote\}/.test(src),
    'read and stored are printed as two numbers, not one');
  check(/if \(WRITE && failed\)/.test(src) && /return 4;/.test(src),
    'a write failure fails the run: a partial capture of data that stops existing must not go green');
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
