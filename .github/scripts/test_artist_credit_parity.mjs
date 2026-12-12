// THE FOUR COUNTING PATHS MUST AGREE ABOUT WHO AN ARTIST STRING IS.
//
// Run: node .github/scripts/test_artist_credit_parity.mjs
//
// WHAT WENT WRONG, found 2026-11-21 while probing Power Trip. One fan's plays
// carried TWO artist strings for the same song:
//
//     ARTISTS  {'Jennie': 20, 'JENNIE, Grand Theft Auto VI': 20}
//
// Three of the four paths compare the artist with `includes` and counted both.
// The CLIENT'S LISTENBRAINZ path used an exact map lookup (_lbMemberKey) and
// dropped the GTA-credited half. So a fan with a ListenBrainz account linked
// saw half their Power Trip plays on the badges page while the cron counted
// all of them — and the two then disagreed about the same fan depending on
// which wrote last. Same shape as the *_all sums that stopped at `lwm`: not a
// crash, not a log line, just two numbers that are each wrong somewhere else.
//
// THE CHECK IS PARITY, NOT A SPELLING LIST. Pinning "this function returns
// jennie for this string" would pass while the other side disagreed, which is
// precisely the failure. So this drives the CLIENT matcher in a real browser
// and the SERVER matcher in Node over the same credits, and requires the same
// answer from both.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { readFile as readFileP } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d) => (c ? ok(m, d) : bad(m, d));

// ── The credits to test, and why each one is here ──────────────────────────
// Every entry is either a string seen on a real scrobble or a near-miss that
// a substring fallback could plausibly get wrong.
const CREDITS = [
  // Seen on real scrobbles. The second is the one that was being dropped.
  ['Jennie',                      'jennie', 'the plain credit'],
  ['JENNIE, Grand Theft Auto VI', 'jennie', 'THE BUG: a multi-artist credit'],
  ['JISOO',                       'jisoo',  'plain, from the Sun Showers scrobbles'],
  ['ROSÉ',                        'rose',   'accented'],
  ['Rose',                        'rose',   'unaccented — scrobblers send both'],
  ['LISA',                        'lisa',   'plain'],
  ['LALISA MANOBAL',              'lisa',   'the full name, already in the map'],
  // Near-misses a raw substring fallback would get wrong.
  ['Rosenberg',                   null,     'rose inside a longer word must NOT match'],
  ['Primrose',                    null,     'nor at the end of one'],
  ['Lisandro',                    null,     'nor lisa inside another name'],
  // Degenerate input.
  ['',                            null,     'empty'],
];

// ── The server matcher, from the real module ───────────────────────────────
const src = readFileSync(ROOT + '/api/cron-scrobbles.js', 'utf8');
// ALL THREE IMPORTS, not two. chartsfy-auth.js is a sibling MODULE rather than
// an npm package, so the staged copy in a temp directory cannot resolve it and
// the harness CRASHED on load -- which reads as a broken test run, not as a
// failing check, and so does not show up as a red assertion anywhere.
const CFY_IMPORT = "import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';";
for (const line of ["import { Redis } from '@upstash/redis';",
                    "import { createClient } from '@supabase/supabase-js';",
                    CFY_IMPORT]) {
  if (!src.includes(line)) {
    console.log(`  FAIL harness: expected import not found: ${line}`);
    process.exit(1);
  }
}
let built = src
  .replace("import { Redis } from '@upstash/redis';", '')
  .replace("import { createClient } from '@supabase/supabase-js';", '')
  .replace(CFY_IMPORT, '');
built = `const Redis = { fromEnv: () => ({}) };\nconst createClient = () => ({});\n`
      + `const fetchChartsfyPlays = async () => null;\n`
      // Stubbed OPEN: this file only exercises countByTrack, but a gate stubbed
      // closed is a gate that can silently become the reason a test is green.
      + `const chartsfyCountingEnabled = () => true;\n` + built
      + `\nexport { countByTrack, TRACKS };\n`;
const dir = mkdtempSync(join(tmpdir(), 'bu-parity-'));
const modPath = join(dir, 'cron.mjs');
writeFileSync(modPath, built);
const mod = await import('file://' + modPath);
check(typeof mod.countByTrack === 'function', 'harness built the server matcher');

// ── The client matcher, in a real browser ──────────────────────────────────
const SPA = /^\/(countdowns|voting|vote|streams|charts|badges|leaderboard|account|feedback)(\/|$)/;
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = p === '/' ? '/index.html' : SPA.test(p) ? '/index.html' : p;
  try {
    const b = await readFileP(ROOT + file);
    const e = file.split('.').pop();
    res.writeHead(200, { 'content-type': { html: 'text/html', js: 'text/javascript', css: 'text/css',
      json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
      webp: 'image/webp', mp4: 'video/mp4' }[e] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
// serviceWorkers blocked: its controllerchange reload destroys the execution
// context mid-evaluate, which is a documented flake in this suite.
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 950 }, serviceWorkers: 'block' });
const page = await ctx.newPage();
await page.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
await page.goto(base + '/badges', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

// The track each credit is tested with: the member's own campaign track, so
// the title gate the matcher is always paired with is satisfied.
const TRACK_FOR = { jennie: 'Power Trip', jisoo: 'Sun Showers', rose: 'new trick', lisa: 'SaWaDiKa' };

const clientSays = await page.evaluate(({ credits, trackFor }) => {
  const out = {};
  for (const [credit, want] of credits) {
    // The member key itself …
    const key = _lbMemberKey(credit);
    // … and, more importantly, whether a LISTEN with this credit actually
    // lands on a track. The key is an implementation detail; the count is
    // what a fan sees.
    const title = trackFor[want] || 'Power Trip';
    const counts = countLbByTrack([{ track_metadata: { track_name: title, artist_name: credit } }]);
    const landed = Object.entries(counts).filter(([, n]) => n > 0).map(([id]) => id);
    out[credit] = { key, landed };
  }
  return out;
}, { credits: CREDITS.map(([c, w]) => [c, w]), trackFor: TRACK_FOR });

// ── 1. the client agrees with what each credit should mean ─────────────────
console.log('--- the browser matcher reads each credit');
for (const [credit, want, why] of CREDITS) {
  const got = clientSays[credit].key;
  check(got === want, `${JSON.stringify(credit)} → ${JSON.stringify(got)}`, why);
}

// ── 2. and a listen with that credit actually lands on the track ───────────
// The key being right is not the point; the play being counted is.
console.log('--- and a listen carrying it is counted');
for (const [credit, want] of CREDITS) {
  if (!want) continue;
  const landed = clientSays[credit].landed;
  check(landed.length === 1, `${JSON.stringify(credit)} lands on exactly one track`,
        landed.join(', ') || 'NOTHING — this play would be invisible');
}

// ── 3. THE PARITY CHECK ────────────────────────────────────────────────────
// The server counts the same listens. Where the two disagree, a fan's number
// depends on which side wrote last — which is the bug, not a detail.
console.log('--- and the server counts the same credits the same way');
for (const [credit, want] of CREDITS) {
  const title = TRACK_FOR[want] || 'Power Trip';
  const serverCounts = mod.countByTrack([{ name: title, artist: { '#text': credit } }]);
  const serverLanded = Object.entries(serverCounts).filter(([, n]) => n > 0).map(([id]) => id);
  const clientLanded = clientSays[credit].landed;
  check(JSON.stringify(serverLanded) === JSON.stringify(clientLanded),
        `${JSON.stringify(credit)}: client and server agree`,
        `client [${clientLanded}] vs server [${serverLanded}]`);
}

// ── 4. TITLE PARITY: A DIFFERENT RECORDING IS EXCLUDED ON EVERY PATH ────────
// Added 2026-11-29 with the rule "don't count the remixes or live versions
// unless they are merged by spotify itself".
//
// THIS SECTION SAID "BOTH MATCHERS" AND THAT WAS THE BUG IN IT. It drove the
// cron and the badges page, required them to agree, passed — and two whole
// paths were never asked. A play reaches the board down FIVE paths carrying
// FOUR title matchers, which test_scrobbler_track_lists.mjs lists at the top
// of its own file:
//
//   Last.fm / Libre.fm   api/cron-scrobbles.js   countByTrack      <- was here
//   ListenBrainz         (same matcher)                            <- was here
//   BU browser extension api/ingest-scrobble.js  matchTrack        <- MISSED
//   Musicat / Stats.fm   api/statsfm.js          countTracks       <- MISSED
//   the badges page      index.html              _scrobbleKey      <- was here
//
// So for a month a fan on the extension, or listening on Spotify with
// Stats.fm linked, kept counting DDU-DU DDU-DU (Remix) toward the campaign
// track while a Last.fm fan did not — one number meaning two different things
// depending on how the fan listens. A test that checks two of four paths and
// calls the result parity is worse than no test, because it reports the
// absence of the thing it did not look at.
//
// Two of the four expose a callable matcher and are driven end to end. The
// Stats.fm one does not — countTracks is declared INSIDE its request handler
// and cannot be imported — so its rule is driven directly and its WIRING is
// asserted in source, because a rule that is present but never called passes
// every behavioural check while counting remixes.
//
// The release-suffix cases are here for the opposite reason — trackKey() must
// GO ON stripping brackets so a longer release name still matches. A fix that
// excluded those would silently undo the Power Trip and Sun Showers work.
const TITLES = [
  // [title, artist, should it count?, why]
  ['DDU-DU DDU-DU',                        'BLACKPINK', true,  'the plain title'],
  ['DDU-DU DDU-DU (Remix)',                'BLACKPINK', false, 'a remix is a different recording'],
  ['DDU-DU DDU-DU (Live)',                 'BLACKPINK', false, 'so is a live cut'],
  ['DDU-DU DDU-DU (Remix Version) [Live]', 'BLACKPINK', false, 'marker in either bracket'],
  ['DDU-DU DDU-DU (JP Ver.)',              'BLACKPINK', false, '"Ver." is a different recording'],
  ['DDU-DU DDU-DU (뚜두뚜두)',                'BLACKPINK', true,  'the Korean title is the same recording'],
  ['SaWaDiKa (Official Music Video)',      'LISA',      false, 'a video scrobble'],
  ['SaWaDiKa (Dance Performance Video)',   'LISA',      false, 'and a performance video'],
  ['SaWaDiKa',                             'LISA',      true,  'the plain title'],
  // THESE MUST KEEP COUNTING — same recording, longer release name.
  ['Power Trip (from GTAVI: The Album)',   'Jennie',    true,  'a release suffix, not a version'],
  ['Leave With Me (Featured in Always Lalisa)', 'LISA', true,  'likewise'],
  ['new trick',                            'ROSÉ',      true,  'no bracket at all'],
];

// ── The two matchers this section used to skip ──────────────────────────────
// Built the same way as the cron one above: strip the imports, append an
// export, import from a temp file. For Stats.fm only the RULE can be reached;
// countTracks lives inside the handler.
async function buildModule(relPath, dropImports, exportLine, name) {
  const s = readFileSync(ROOT + relPath, 'utf8');
  let b = s;
  for (const line of dropImports) {
    if (!s.includes(line)) {
      bad(`harness: expected import not found in ${relPath}`, line);
      return null;
    }
    b = b.replace(line, '');
  }
  b = `const createClient = () => ({});\n` + b + `\n${exportLine}\n`;
  const p = join(mkdtempSync(join(tmpdir(), 'bu-parity-')), name);
  writeFileSync(p, b);
  return import('file://' + p);
}

const ingest = await buildModule('/api/ingest-scrobble.js',
  ["import { createClient } from '@supabase/supabase-js';"],
  'export { matchTrack, isDifferentRecording };', 'ingest.mjs');
const sfm = await buildModule('/api/statsfm.js', [],
  'export { isDifferentRecording };', 'sfm.mjs');
check(typeof ingest?.matchTrack === 'function', 'harness built the extension matcher');
check(typeof sfm?.isDifferentRecording === 'function', 'harness built the Stats.fm rule');

// THE STATS.FM RULE MUST BE WIRED INTO THE FILTER, not merely defined. Its
// countTracks cannot be imported, so without this a file that declares
// isDifferentRecording and never calls it would pass section 4 outright —
// which is exactly the state this file failed to notice for a month.
const sfmSrc = readFileSync(ROOT + '/api/statsfm.js', 'utf8');
const sfmFilter = sfmSrc.slice(sfmSrc.indexOf('function countTracks'),
                               sfmSrc.indexOf('return result;', sfmSrc.indexOf('function countTracks')));
check(/!isDifferentRecording\(name\)/.test(sfmFilter),
      'Stats.fm countTracks actually calls the rule',
      'present-but-unwired passes every behavioural check');
check(/name\.startsWith\(t\.prefix\)/.test(sfmFilter),
      'Stats.fm still prefix-matches, so release suffixes keep counting');

console.log('--- a different recording is excluded by ALL FOUR matchers, identically');
const clientTitles = await page.evaluate(({ titles }) => {
  const out = {};
  for (const [title, artist] of titles) {
    const counts = countLbByTrack([{ track_metadata: { track_name: title, artist_name: artist } }]);
    out[title] = Object.entries(counts).filter(([, n]) => n > 0).map(([id]) => id);
  }
  return out;
}, { titles: TITLES.map(([t, a]) => [t, a]) });

for (const [title, artist, shouldCount, why] of TITLES) {
  const serverCounts = mod.countByTrack([{ name: title, artist: { '#text': artist } }]);
  const serverLanded = Object.entries(serverCounts).filter(([, n]) => n > 0).map(([id]) => id);
  const clientLanded = clientTitles[title] || [];
  // The extension path answers with an id or null rather than a count map.
  const ingestLanded = ingest.matchTrack(artist, title);
  check(JSON.stringify(serverLanded) === JSON.stringify(clientLanded),
        `${JSON.stringify(title)}: client and server agree`,
        `client [${clientLanded}] vs server [${serverLanded}]`);
  check((ingestLanded !== null) === (serverLanded.length > 0),
        `${JSON.stringify(title)}: the extension agrees`,
        `extension ${ingestLanded === null ? 'excluded' : `-> ${ingestLanded}`} vs server [${serverLanded}]`);
  // Stats.fm matches by prefix, so it cannot be compared id-for-id — what has
  // to agree is the VERDICT its rule reaches about the title.
  check(sfm.isDifferentRecording(title.toLowerCase()) === !shouldCount,
        `${JSON.stringify(title)}: Stats.fm agrees`,
        `Stats.fm says ${sfm.isDifferentRecording(title.toLowerCase()) ? 'different recording' : 'same recording'}`);
  check(ingest.isDifferentRecording(title) === !shouldCount,
        `${JSON.stringify(title)}: the extension rule agrees`);
  check((serverLanded.length > 0) === shouldCount,
        `${JSON.stringify(title)} ${shouldCount ? 'counts' : 'is excluded'}`, why);
}

// ── The dash form, which only ONE of the four could ever have counted ───────
// keyName/trackKey keep a ' - Remix' suffix's letters, so the three
// title-equality matchers always refused it. api/statsfm.js matches by PREFIX,
// where it matched outright — so it was counting variants the others never
// saw, and the rule's dash half exists for it. Checked separately because
// "all four agree" above would be satisfied by all four refusing for
// different reasons, which would hide the prefix matcher regressing.
console.log('--- the Spotify dash form');
for (const [title, shouldBeVariant] of [
  ['ddu-du ddu-du - remix', true],
  ['ddu-du ddu-du - live', true],
  ['ddu-du ddu-du', false],
  ['power trip - from gtavi: the album', false],  // a release name, not a version
]) {
  check(sfm.isDifferentRecording(title) === shouldBeVariant,
        `Stats.fm: ${JSON.stringify(title)} ${shouldBeVariant ? 'is a different recording' : 'still counts'}`);
  check(ingest.isDifferentRecording(title) === shouldBeVariant,
        `extension: ${JSON.stringify(title)} agrees`);
}
// And the hyphen inside the song's own name must survive the dash split.
check(sfm.isDifferentRecording('ddu-du ddu-du') === false,
      "'DDU-DU DDU-DU' is not split on its own hyphens");

await browser.close();
server.close();
console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
