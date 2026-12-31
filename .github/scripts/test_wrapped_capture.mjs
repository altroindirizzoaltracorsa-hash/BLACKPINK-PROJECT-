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
built += `\nexport { collapseRows, listenbrainzChartsFor, READERS };\n`;

const dir = mkdtempSync(join(tmpdir(), 'wrcap-'));
const file = join(dir, 'capture.mjs');
writeFileSync(file, built);

// The module refuses to load without these and there is no client to build --
// `sb` is cut to null above. Dummies, never real credentials: this harness
// touches no network and no database.
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY ||= 'test-only-not-a-key';

let collapseRows, listenbrainzChartsFor, READERS;
try {
  ({ collapseRows, listenbrainzChartsFor, READERS } = await import(file));
} catch (err) {
  console.log(`FAIL harness: could not load the staged capture script: ${err?.message || err}`);
  process.exit(1);
}
check(typeof collapseRows === 'function', 'precondition: collapseRows loaded from the real module');
check(typeof listenbrainzChartsFor === 'function',
      'precondition: listenbrainzChartsFor loaded from the real module');

const r = (kind, artist, album, track, plays, srcId, mbid) => {
  const row = { kind, artist, album, track, plays, mbid: mbid ?? null };
  if (srcId !== undefined) row.srcId = srcId;
  return row;
};
const find = (rows, kind, artist, album = '', track = '') =>
  rows.find(x => x.kind === kind && x.artist === artist && x.album === album && x.track === track);

// ── 1. the live failure: two records, one name ─────────────────────────────
// A RESPONSE SHAPED LIKE A REAL ONE. lbGet reads r.text() (so an HTML refusal
// can be reported by its STATUS rather than as "Unexpected token '<'") and
// r.headers.get() (ListenBrainz publishes its own rate-limit budget). A fake
// offering only json() throws out of the harness, and a crash prints no FAIL
// line -- it scores as a pass to anything counting them.
const lbRes = (payload) => ({
  ok: true, status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify(payload),
  json: async () => payload,
});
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

// ── 6. LISTENBRAINZ: the source the capture was not reading ────────────────
//
// Added 2026-12-30 on the owner's "you need to sum scrobbles from
// lastfm+musicat+listenbrainz+chartsfy+extension". Nine fans carry it, and a
// fan whose only scrobbler was listenbrainz had no personal Wrapped at all.
//
// TWO THINGS ARE PINNED HERE AND BOTH FAIL SILENTLY. A short read is
// indistinguishable from a quiet fan, and the upsert OVERWRITES -- so a
// truncated page walk replaces a good capture with a smaller one, for good.
// And an album row written for a listen that carried no release_name puts
// every such play on one nameless record, which looks like a real album.
{
  console.log('\n--- 6. the ListenBrainz reader');
  const realFetch = globalThis.fetch;
  // Three pages, the last one short -- so the walk really pages rather than
  // stopping at the first response, which a single-page fixture cannot tell
  // apart. LB_PAGE is 1000, so a page shorter than that ends the walk; the
  // cap is reached here by handing back a FULL page forever, below.
  const listen = (ts, artist, track, release) => ({
    listened_at: ts,
    track_metadata: { artist_name: artist, track_name: track,
                      ...(release === undefined ? {} : { release_name: release }) },
  });
  const PAGES = [
    [listen(2000, 'BLACKPINK', 'JUMP', 'DEADLINE'),
     listen(1999, 'BLACKPINK', 'JUMP', 'DEADLINE')],
    [listen(1500, 'ROSÉ', 'toxic till the end', 'rosie'),
     // NO release_name at all: the shape a scrobbler that does not report one
     // produces, and the one that must not become an album row.
     listen(1400, 'ROSÉ', 'toxic till the end')],
    [listen(1000, 'LISA', 'Rockstar', '')],
  ];
  let calls = 0; const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const page = PAGES[calls++] || [];
    return lbRes({ payload: { listens: page } });
  };
  let out = null, err = null;
  try { out = await listenbrainzChartsFor('somefan', 1); } catch (e) { err = e; }
  globalThis.fetch = realFetch;

  check(!err && out, 'it reads without throwing', err ? String(err.message) : '');
  const pick = (kind, artist, album = '', track = '') => (out?.rows || []).find(
    x => x.kind === kind && x.artist === artist && x.album === album && x.track === track);

  // A SHORT PAGE ENDS THE WALK, so only the first page is read here -- which
  // is correct, and is why the fixture's first page is the one every figure
  // below is asserted against. A reader that stopped before even that would
  // still return rows and look entirely reasonable.
  check(calls === 1 && asked.length === 1,
        'a short page ends the walk rather than asking again', String(calls));
  check(out && out.listens === 2, 'and it reports what it read',
        String(out && out.listens));
  // THE WINDOW REALLY TRAVELS. A reader that drops min_ts returns the fan's
  // whole history and every figure still looks plausible.
  check(asked[0] && asked[0].includes('min_ts=1'), 'and the window is sent',
        asked[0] ? asked[0].slice(asked[0].indexOf('?')) : '');

  const jump = pick('track', 'BLACKPINK', '', 'JUMP');
  check(jump && jump.plays === 2, 'repeats of one track are counted, not deduped',
        String(jump && jump.plays));
  const dl = pick('album', 'BLACKPINK', 'DEADLINE');
  check(dl && dl.plays === 2, 'and the album row carries the same plays',
        String(dl && dl.plays));
  const bp = pick('artist', 'BLACKPINK');
  check(bp && bp.plays === 2, 'an artist row counts every listen of theirs',
        String(bp && bp.plays));

  // AN ALBUM ONLY WHERE THE LISTEN CARRIED ONE. Driven over all three pages
  // by handing them back as one full page below is not possible, so the two
  // album-less shapes (missing, and present-but-empty) are fed directly.
  const noAlbum = [listen(9, 'ROSÉ', 'toxic till the end'),
                   listen(8, 'LISA', 'Rockstar', '')];
  globalThis.fetch = async () => lbRes({ payload: { listens: noAlbum } });
  let bare = null;
  try { bare = await listenbrainzChartsFor('somefan', 1); } catch { bare = null; }
  globalThis.fetch = realFetch;
  const bareAlbums = (bare?.rows || []).filter(x => x.kind === 'album');
  check(bareAlbums.length === 0,
        'a listen with no release_name, or an empty one, makes NO album row',
        JSON.stringify(bareAlbums));
  check((bare?.rows || []).some(x => x.kind === 'track' && x.track === 'Rockstar'),
        'while its track and artist rows are still counted');

  // IT REFUSES RATHER THAN RETURNING SHORT. The upsert overwrites, so storing
  // what it managed would replace a good capture with a smaller one.
  // A FULL page every time is what makes the walk never end, which is exactly
  // the shape of a fan with more listens than the cap allows.
  // THE CAP IS LOWERED FOR THIS CHECK, and the reader reads it at call time
  // for exactly that reason: at the real 300 this walks 300,000 fixture
  // listens and the whole suite takes a minute per run.
  const prev = process.env.LB_MAX_PAGES;
  process.env.LB_MAX_PAGES = '3';
  const full = Array.from({ length: 1000 }, (_, i) => listen(100000 - i, 'BLACKPINK', 'JUMP', 'DEADLINE'));
  globalThis.fetch = async () => lbRes({ payload: { listens: full } });
  let overran = null;
  try { await listenbrainzChartsFor('somefan', 1); } catch (e) { overran = e; }
  globalThis.fetch = realFetch;
  if (prev === undefined) delete process.env.LB_MAX_PAGES; else process.env.LB_MAX_PAGES = prev;
  check(overran && /ran out of pages/i.test(String(overran.message)),
        'running out of pages throws rather than storing a short read',
        overran ? String(overran.message).slice(0, 64) : 'no throw');

  // AND IT IS WIRED IN. A reader nobody can select is a reader nobody runs,
  // and every behavioural check above passes either way.
  check(READERS && READERS.listenbrainz
        && typeof READERS.listenbrainz.read === 'function',
        'listenbrainz is a registered reader');
  check(READERS && READERS.listenbrainz
        && JSON.stringify(READERS.listenbrainz.kinds) === JSON.stringify(['artist', 'album', 'track']),
        'declaring all three kinds, so a missing album chart reads as missing',
        JSON.stringify(READERS?.listenbrainz?.kinds));
  check(/const ALL_SOURCES\s*=\s*\[[^\]]*'listenbrainz'/.test(src),
        'and selectable: it is in ALL_SOURCES, which is an allowlist');
  const wf = readFileSync(root + '.github/workflows/capture-wrapped-charts.yml', 'utf8');
  check(/default:\s*'lastfm,statsfm,extension,chartsfy,listenbrainz'/.test(wf),
        'and the workflow asks for it by default, or nobody would run it');
}

// ── 7. EVERY READER'S NAME IS IN THE DATABASE'S ALLOWLIST ──────────────────
//
// wrapped_scrobble_charts.source carries a CHECK constraint, and adding the
// ListenBrainz reader without widening it made the first write run fail every
// single account with `rows STORED: 0`. That is this repo's own recorded fault
// arriving a second time -- CLAUDE.md: "linked_accounts.source carries a CHECK
// constraint and 'chartsfy' was not in it ... in a separate file, in SQL, that
// nothing in the JS half references".
//
// A DRY RUN CANNOT CATCH IT, which is what makes a test the only guard: with
// WRITE=0 nothing is written, so the constraint is never consulted and the run
// reports every row read and looks perfectly healthy.
{
  console.log('\n--- 7. every reader is in the source CHECK constraint');
  const sql = readFileSync(root + 'supabase/2026_12_wrapped_charts_source.sql', 'utf8');
  const m = sql.match(/check \(source in \(([^)]*)\)\)/);
  const allowed = m ? m[1].split(',').map(x => x.trim().replace(/^'|'$/g, '')) : [];
  check(allowed.length > 0, 'the allowlist was found in the migration',
        allowed.join(', '));
  const readers = Object.keys(READERS || {});
  check(readers.length >= 5, 'and the readers were loaded from the real module',
        readers.join(', '));
  const missing = readers.filter(r => !allowed.includes(r));
  check(missing.length === 0,
        'every source the capture writes is one the table will accept',
        missing.length ? `NOT ALLOWED: ${missing.join(', ')}` : '');
  // THE OTHER DIRECTION IS NOT AN ERROR AND IS NOT CHECKED. A name in the
  // allowlist with no reader behind it is a widening somebody applied ahead of
  // the code, which is the safe order; failing on it would make that order
  // impossible.
}

console.log('\n--- the ListenBrainz walk goes FORWARD, against a faithful server');
{
  // THE FIXTURE ABOVE CANNOT TELL FORWARD FROM BACKWARD. It hands back pages by
  // a CALL COUNTER and ignores min_ts/max_ts entirely, so it passed against the
  // broken walk -- the one that read a single page per account and silently
  // truncated every ListenBrainz chart in the Recap.
  //
  // This server has the measured semantics instead (probe-listenbrainz-paging,
  // run 52897478300): min_ts anchors the page to the OLDEST end of the range,
  // min_ts wins when both bounds are given, and a page is newest-first within
  // itself. Under it a backwards walk reads one page and a forward walk reads
  // everything, so the two are finally distinguishable.
  const realFetch = globalThis.fetch;
  // 2500 listens against LB_PAGE, which that module reads at MODULE SCOPE and
  // therefore cannot be lowered from here -- setting process.env.LB_PAGE after
  // the staged import does nothing, and lowering it for the whole file would
  // break the short-page fixture above. So the fixture is sized past the page
  // instead: three pages of 1000, where a one-page walk reports 1000.
  const all = [];
  for (let i = 0; i < 2500; i++) {
    all.push({ listened_at: 1000 + i * 10,
               track_metadata: { artist_name: 'BLACKPINK', track_name: 'JUMP', release_name: 'DEADLINE' } });
  }
  const asked = [];
  globalThis.fetch = async (url) => {
    const sp = new URL(String(url)).searchParams;
    asked.push(sp.get('min_ts'));
    const min = sp.get('min_ts'), max = sp.get('max_ts');
    const n = Number(sp.get('count') || 100);
    const inRange = all
      .filter(l => (min == null || l.listened_at >= Number(min))
                && (max == null || l.listened_at <= Number(max)))
      .sort((a, b) => a.listened_at - b.listened_at);
    const pick = (min != null ? inRange.slice(0, n) : inRange.slice(-n))
      .sort((a, b) => b.listened_at - a.listened_at);
    return lbRes({ payload: { listens: pick } });
  };
  let out = null, err = null;
  try { out = await listenbrainzChartsFor('somefan', 1); } catch (e) { err = e; }
  globalThis.fetch = realFetch;

  check(!err, 'it reads without throwing', err ? String(err.message) : '');
  const art = (out?.rows || []).find(r => r.kind === 'artist' && r.artist === 'BLACKPINK');
  // A walk that stops after one page reports 1000.
  check(art?.plays === 2500, 'all 2500 listens are counted, not just the first page',
        `plays=${art?.plays}`);
  const mins = asked.map(Number);
  check(mins.length > 1 && mins.every((v, i) => i === 0 || v > mins[i - 1]),
        'and min_ts strictly INCREASES across the walk', asked.join(' '));
}

// ── 8. EVERY READER RAISES "NO SUCH HANDLE" THE SAME WAY ────────────────────
// A handle the source does not have is its own outcome, not a failure of ours,
// and main() tells the two apart by err.code === 6. The ListenBrainz reader
// threw a plain Error, so on 2026-12-31 five dead handles were counted as
// FAILURES: the run exited 4 and a capture that had stored everything it could
// read as partial -- while its own failure text said "no such ListenBrainz
// user" and the "no such handle" column read 0. A red run that is really fine
// is how a red run stops being read at all.
//
// Checked in SOURCE, across every reader at once, because the behavioural half
// needs a live 404 from each service and the property being pinned is "no
// reader is the odd one out", which a test of one reader cannot state.
{
  console.log('\n--- 8. every reader marks a missing handle with code 6');
  // KEYED ON THE 404 ITSELF, not on the message. The first version of this
  // counted 'HTTP 404 no such <service> user' strings and demanded three of
  // them -- which failed on correct code, because Last.fm's reader detects its
  // own 404 alongside the API's error=6 and words the message differently. The
  // property is "every place that sees a 404 from a source raises something
  // main() counts as a missing handle", so that is what is asked.
  // COMMENTS STRIPPED FIRST. A source-shape check that scans a window reads
  // the prose in it too, and the explanation sitting above one of these throws
  // is nine lines long -- enough to push `e.code = 6` out of the window and
  // report correct code as unmarked, which is exactly what the first run of
  // this check did. CLAUDE.md records the same trap costing test_today_server_floor
  // a red run against correct code.
  const bare = src.replace(/^\s*\/\/.*$/gm, '');
  const fourOhFours = [...bare.matchAll(/r\.status === 404/g)];
  check(fourOhFours.length >= 3,
        'every reader detects a 404 from its source',
        `${fourOhFours.length} sites`);
  const unmarked = [];
  for (const m of fourOhFours) {
    // The marker may sit either side of the throw, so the window spans both.
    const win = bare.slice(m.index, m.index + 420);
    if (!/\.code\s*=\s*6/.test(win)) {
      unmarked.push(bare.slice(m.index, m.index + 90).split('\n')[0].trim());
    }
  }
  check(unmarked.length === 0,
        'and each is marked code 6, so it counts as a missing handle and not a failure',
        unmarked.length ? `UNMARKED: ${unmarked.join(' | ')}` : '');
}

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
