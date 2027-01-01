// THE WRAPPED'S ARTIST AND ALBUM CHARTS: the attribution rule and the shape.
//
// Run: node .github/scripts/test_wrapped_charts.mjs
//
// These two charts waited on a source from 2026-12-05 and landed 2026-12-29,
// fed by wrapped_scrobble_charts. What this file guards is the part that is
// silent when broken: Last.fm credits by STRING, so attributing a play to a
// member is a RULE over strings, and every way of getting it wrong produces a
// chart that looks entirely reasonable.
//
//   * fold case and BLACKPINK's LISA merges with `LiSA`, the Japanese singer,
//     whose anime songs sit in plenty of BLINK libraries. This repo shipped
//     and reverted that exact merge on the Stats.fm side.
//   * don't fold case and the rule misses members outright, because Last.fm's
//     own canonical casing is "JISOO" but "Jennie" and "Lisa".
//   * match a substring and "Rosewood" becomes ROSÉ.
//   * sum group + solo into `complete` and every play credited to two of them
//     is counted twice.
//   * return an empty array when the capture has not run and the page draws a
//     built layout reading "no albums", which is a claim the data never made.
//
// None of those raise an error anywhere. They each produce a plausible chart.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// ── stage api/wrapped.js ───────────────────────────────────────────────────
// It imports Redis, Supabase and -- deliberately -- lfmTrackIdFor from
// api/cron-scrobbles.js, so that the campaign side of the page's toggle uses
// the SAME matcher the hourly cron counts with. cron-scrobbles.js is itself a
// 4,000-line module with its own imports, so it is staged too rather than
// stubbed: a stubbed matcher would make every campaign assertion here a test
// of the stub.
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

// A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING and prints no FAIL
// line while doing it -- five harnesses in this repo sat in that state for a
// month. Count what a harness asserted, not what it failed.
function strip(src, imports, label) {
  let built = src, n = 0;
  for (const line of imports) {
    if (built.includes(line)) { built = built.replace(line, ''); n++; }
  }
  if (n !== imports.length) {
    console.log(`FAIL harness: expected to strip ${imports.length} imports from ${label}, stripped ${n}.`);
    console.log(`     ${label} changed its imports; fix the list above rather than`);
    console.log('     letting this file test a module it never built.');
    process.exit(1);
  }
  return built;
}

const dir = mkdtempSync(join(tmpdir(), 'bu-wrcharts-'));
// A REAL in-memory Redis rather than one that always misses. The picture
// lookups cache a MISS as '' with a shorter TTL, and a stub that forgets
// everything cannot tell that apart from a stub that remembers -- so the one
// property with a real cost (re-asking iTunes for every blank card on every
// render) would be untestable.
const stubs = `
globalThis.__buFakeRedis = new Map();
const Redis = { fromEnv: () => ({
  get: async (k) => globalThis.__buFakeRedis.has(k) ? globalThis.__buFakeRedis.get(k) : null,
  set: async (k, v) => { globalThis.__buFakeRedis.set(k, v); return 'OK'; },
}) };
const createClient = () => null;
const OG_CUTOFF = '2026-07-01';
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => false;
`;
// THE SIBLING IMPORT, REPOINTED AT THE REAL FILE. The staged copy lives in
// /tmp, so './artist_credit.js' resolves to /tmp/artist_credit.js and the
// module throws on load -- and this one is loaded LAZILY, inside
// campaignMatcher(), whose `.catch(() => null)` swallows it by design. So the
// whole campaign side of §6 came back `null`, which is a real state the page
// renders as a dash, and nothing anywhere said the harness had not loaded the
// matcher it exists to test. Repointed rather than stubbed: it is the
// project's one artist-credit rule, and a stub makes this assert against a
// copy of it. (The guard is the point -- if cron-scrobbles.js ever spells
// this import differently, the harness must stop rather than go quiet.)
function repointArtistCredit(body) {
  const line = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!body.includes(line)) {
    console.error('api/cron-scrobbles.js no longer imports artist_credit.js that way; fix this staging.');
    process.exit(1);
  }
  return body.replace(line, line.replace("'./artist_credit.js'", JSON.stringify(root + 'api/artist_credit.js')));
}

writeFileSync(join(dir, 'cron-scrobbles.js'),
  stubs + repointArtistCredit(strip(cronSrc, CRON_IMPORTS, 'api/cron-scrobbles.js')));
// The reset is written HERE rather than in api/wrapped.js because appended
// code shares the module's scope and can assign to its `let`s. The two memos
// exist so the personal panel does not re-read an unchanging table once per
// fan; a test that could not clear them would measure the first section's
// fixture for the rest of the run.
writeFileSync(join(dir, 'wrapped.mjs'),
  stubs + strip(wrappedSrc, WRAPPED_IMPORTS, 'api/wrapped.js')
  + '\nexport { scrobbleCharts, attachAlbumArt, memberFaces, wrAlbumKey, wrAlbumKeyLoose, wrAlbumsOnly, wrMergeEditions, catalogShape, itunesSongHome, resolveUnplacedSingles, cachedSongHome };\n'
  + '\nexport function __resetArtMemos() { _catalogArt = null; _faces = null; _catalogShape = null; }\n');

// A CRASH MUST PRINT A FAIL LINE. Node exits non-zero on an uncaught throw,
// but it prints a stack and no `FAIL`, so a runner that counts FAIL lines --
// which is how this repo mutation-tests -- scores a crash as a clean pass.
// That is not hypothetical here: the mutation that drops unrecognised album
// names empties an earlier section's chart and throws there, and the first
// run of it reported `fails=0`. Same rule as the harness-load guard above:
// count what a run asserted, not what it failed.
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (e) => {
    console.log(`  FAIL harness: the run CRASHED (${ev}), so everything after it asserted nothing.`);
    console.log(`     ${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join('\n     ') : e}`);
    console.log('\nFAILURES: 1 (crash)');
    process.exit(1);
  });
}

const mod = await import(join(dir, 'wrapped.mjs'));
const { wrCreditedTo, scrobbleCharts, attachAlbumArt, memberFaces,
        wrAlbumKey, wrAlbumKeyLoose, __resetArtMemos,
        wrAlbumsOnly, wrMergeEditions, catalogShape,
        itunesSongHome, resolveUnplacedSingles, cachedSongHome } = mod;
check([attachAlbumArt, memberFaces, wrAlbumKey, wrAlbumKeyLoose, __resetArtMemos]
        .every(f => typeof f === 'function'),
      'harness: the picture helpers are reachable');
// REACHABILITY IS ASSERTED, NOT ASSUMED. A missing export here throws a
// ReferenceError deep in a section, which prints a Node stack and ZERO FAIL
// lines -- so a runner counting failures scores a crash as a pass. That is
// how this very section first "passed".
check([wrAlbumsOnly, wrMergeEditions, catalogShape].every(f => typeof f === 'function'),
      'harness: the album/single rule is reachable');
check(typeof wrCreditedTo === 'function' && typeof scrobbleCharts === 'function',
      'harness: the module loaded and both functions are reachable');
if (typeof wrCreditedTo !== 'function') process.exit(1);

const of = (s) => [...wrCreditedTo(s)].sort().join('+');

// ── 1. the credit strings that are really in use ───────────────────────────
// Every one of these was read off a live getWeeklyArtistChart response on
// 2026-12-29, not imagined. A rule that cannot parse its own input is the
// failure that made Power Trip 46% short.
console.log('\n--- 1. the real credit strings parse correctly');
{
  const cases = [
    ['BLACKPINK',                        'BLACKPINK'],
    ['JISOO',                            'JISOO'],
    ['Jennie',                           'JENNIE'],
    ['Lisa',                             'LISA'],
    ['Rosé',                             'ROSÉ'],
    ['Lady Gaga, BLACKPINK',             'BLACKPINK'],
    ['Dua Lipa, BLACKPINK',              'BLACKPINK'],
    ['LISA, Anitta, Rema, FIFA Sound',   'LISA'],
    ['JENNIE, Grand Theft Auto VI',      'JENNIE'],
  ];
  for (const [credit, want] of cases) {
    check(of(credit) === want, `"${credit}" -> ${want}`, of(credit) || '(nobody)');
  }
}

// ── 1b. the separators live data actually showed ───────────────────────────
// Every string here was named by chartCoverage.unparsedTop on the live
// payload, with its real play count. They are the reason the separator set
// looks as wide as it does -- it is evidence, not defensive guessing.
console.log('\n--- 1b. the separators the live data named');
{
  const cases = [
    ['BLACKPINK \u2022 Recommended for you', 'BLACKPINK', 284],
    ['LISA \u2022 Recommended for you',      'LISA',      200],
    ['JISOO X ZAYN',                        'JISOO',     160],
    ['\uc9c0\uc218(JISOO)',                  'JISOO',     152],
  ];
  for (const [credit, want, plays] of cases) {
    check(of(credit) === want, `"${credit}" -> ${want} (was costing ${plays} plays)`,
          of(credit) || '(nobody)');
  }
  // The widened set must not start catching things it should not.
  check(of('Max') === '' && of('X Japan') === '' && of('Rosewood') === '',
        'and the wider separator set still refuses unrelated artists');
}

// ── 2. credited at all = counts, and not credited = counts for nobody ──────
console.log('\n--- 2. the credited-at-all rule, in both directions');
{
  check(of('Tame Impala, JENNIE') === 'JENNIE',
        'a collaboration naming her counts for her');
  // THE OTHER HALF, and it is the one a title-based rule gets wrong. Tame
  // Impala released Dracula both with and without her; only the credited
  // version is hers, and matching on the TITLE would hand her both.
  check(of('Tame Impala') === '',
        'the same artist WITHOUT her counts for nobody',
        of('Tame Impala') || '(nobody)');
  check(of('ROSÉ, Bruno Mars') === 'ROSÉ', 'ROSÉ with a feature counts for ROSÉ');
  check(of('Bruno Mars') === '', 'and the feature on his own counts for nobody');
  check(of('') === '' && of(null) === '' && of(undefined) === '',
        'an empty or missing credit counts for nobody rather than throwing');
}

// ── 3. THE LOOK-ALIKE ──────────────────────────────────────────────────────
// The single most dangerous row in this file. Matching is case-insensitive
// because Last.fm writes "Jennie" and "Lisa" and "JISOO", so a case-sensitive
// rule misses members. But folding case alone merges `LiSA` -- a different
// artist -- into LISA, silently, and her plays are perfectly likely to be in a
// BLINK's library.
console.log('\n--- 3. LiSA the Japanese singer is not LISA');
{
  check(of('LiSA') === '', 'exact "LiSA" counts for NOBODY', of('LiSA') || '(nobody)');
  check(of('Lisa') === 'LISA', 'but "Lisa", which is what Last.fm calls her, counts');
  check(of('LISA') === 'LISA', 'and so does "LISA"');
  check(of('lisa') === 'LISA', 'and a lowercase scrobble still counts');
  // The guard must not eat a collaboration that happens to contain her name
  // as a separate segment.
  check(of('LISA, Anitta') === 'LISA', 'a collaboration segment is unaffected by the guard');
}

// ── 4. whole segments, never substrings ────────────────────────────────────
console.log('\n--- 4. a segment is matched whole');
{
  for (const s of ['Rosewood', 'Rosetta Stone', 'Blackpinkish', 'Jennifer', 'Lisandro']) {
    check(of(s) === '', `"${s}" is not one of ours`, of(s) || '(nobody)');
  }
  // ROSÉ scrobbles unaccented too, and that fold is unambiguously right: it is
  // one person under two spellings, where folding CASE can merge two people.
  check(of('Rose') === 'ROSÉ', '"Rose" unaccented is still ROSÉ');
  check(of('ROSE') === 'ROSÉ', 'and uppercase unaccented');
}

// ── 5. the aggregation ─────────────────────────────────────────────────────
// A fake Supabase that hands back a fixed row set, so the arithmetic is
// checked rather than the database.
// Mirrors the real query chain, INCLUDING .range() -- the production read is
// paged because PostgREST caps a select at 1000 rows and ignores .limit()
// above it, and a mock that answered any range with the whole set would make
// every paging assertion below vacuous.
// `opts.tables` serves a different row set per table, which the picture
// sections need: artist_tracks and tracked_artists are read alongside the
// chart and answering all three with the chart's rows would have the cover
// lookup silently find nothing while every assertion still passed.
const sbWith = (rows, opts = {}) => {
  const seen = { tables: [], ranges: [], ors: 0 };
  const api = {
    seen,
    from: (t) => { seen.tables.push(t); const tableRows = opts.tables?.[t] ?? rows; return {
      select: () => {
        const q = {
          eq: () => q,
          not: () => q,
          or: () => { seen.ors++; return q; },
          order: () => q,
          limit: () => q,
          range: (a, b) => {
            seen.ranges.push([a, b]);
            if (opts.tables?.[t]) {
              return Promise.resolve({ data: tableRows.slice(a, b + 1), error: null });
            }
            // `endless` hands back a full page forever, which is what a read
            // that cannot terminate looks like from here.
            const slice = opts.endless
              ? rows.slice(0, b - a + 1)
              : rows.slice(a, b + 1);
            return Promise.resolve({ data: slice, error: opts.error || null });
          },
          then: (res) => res({ data: tableRows, error: opts.tables?.[t] ? null : (opts.error || null) }),
        };
        return q;
      },
    }; },
  };
  return api;
};
const row = (o) => ({
  kind: 'artist', artist: 'BLACKPINK', album: '', track: '', plays: 0,
  window_from: '2026-06-01T00:00:00Z', window_to: '2027-01-01T00:00:00Z', ...o,
});

console.log('\n--- 5. complete dedupes; group and solo may exceed it');
{
  const charts = await scrobbleCharts(sbWith([
    row({ artist: 'BLACKPINK', plays: 100 }),
    row({ artist: 'Jennie', plays: 40 }),
    // Credited to the group AND to a member: ONE play in `complete`, but it
    // belongs in both group and solo. This is the row that makes the three
    // totals fail to add up, which the page explains on screen.
    row({ artist: 'BLACKPINK, JENNIE', plays: 10 }),
    row({ artist: 'Taylor Swift', plays: 999 }),
  ]));
  check(charts.ok === true, 'the read succeeded');
  const t = charts.totals.all;
  check(t.complete === 150, 'complete counts each play once (100+40+10)', String(t.complete));
  check(t.group === 110, 'group is BLACKPINK-credited only (100+10)', String(t.group));
  check(t.solo === 50, 'solo is member-credited only (40+10)', String(t.solo));
  check(t.group + t.solo > t.complete,
        'so group+solo EXCEEDS complete, which is the point of deduping it',
        `${t.group}+${t.solo} > ${t.complete}`);
  check(!JSON.stringify(charts).includes('Taylor'),
        'an unrelated artist contributes nothing and is not named');
  // A song credited to two of them appears in BOTH members rows, which is why
  // the five do not sum to `complete`.
  const byName = Object.fromEntries(charts.members.map(m => [m.name, m.streams]));
  check(byName.BLACKPINK === 110 && byName.JENNIE === 50,
        'and it appears in BOTH member rows', JSON.stringify(byName));
}

console.log('\n--- 6. the campaign side uses the cron\'s own matcher');
{
  const charts = await scrobbleCharts(sbWith([
    row({ kind: 'track', artist: 'BLACKPINK', track: 'JUMP', plays: 70 }),
    row({ kind: 'track', artist: 'Jennie', track: 'SOLO', plays: 20 }),
    // A real BLACKPINK song that is NOT a campaign track. It must count in the
    // all-songs totals and NOT in the campaign ones -- that distinction is the
    // entire reason per-track rows are captured.
    row({ kind: 'track', artist: 'BLACKPINK', track: 'Pink Venom', plays: 500 }),
  ]));
  const c = charts.totals.campaign;
  check(c.complete === 90, 'only campaign tracks count (70+20)', String(c.complete));
  check(c.group === 70, 'group side of the campaign split', String(c.group));
  check(c.solo === 20, 'solo side of the campaign split', String(c.solo));
  check(charts.tracks.some(t => t.name === 'Pink Venom'),
        'while a non-campaign song still appears in the all-songs track chart');
  // THE FORBIDDEN SHAPE. Ranking the five over the campaign tracks puts ROSÉ
  // last for having one tracked song; test_wrapped_artists.mjs is the tripwire
  // against the map that would do it, and this is the tripwire against the
  // payload key.
  check(charts.totals.campaign.members === undefined,
        'and there is NO per-member ranking on the campaign side');
}

console.log('\n--- 7. albums: the shape the page agrees to render');
{
  const charts = await scrobbleCharts(sbWith([
    row({ kind: 'album', artist: 'BLACKPINK', album: 'BORN PINK', plays: 300 }),
    row({ kind: 'album', artist: 'BLACKPINK', album: 'BORN PINK', plays: 0 }),
    row({ kind: 'album', artist: 'Rosé', album: 'rosie', plays: 120 }),
    row({ kind: 'album', artist: 'Taylor Swift', album: '1989', plays: 9999 }),
  ]));
  check(charts.albums[0].album === 'BORN PINK' && charts.albums[0].streams === 300,
        'albums are summed and ranked', JSON.stringify(charts.albums[0]));
  check(charts.albums.length === 2, 'a non-BLACKPINK album is excluded', String(charts.albums.length));
  // wrScrobbleAlbums() in index.html renders ONLY when every album has no
  // `tracks` key -- that guard is what stops the Spotify catalogue shape being
  // drawn here, and it reads as "no figures yet" if we ever add the key.
  check(charts.albums.every(a => a.tracks === undefined),
        'and carries NO `tracks` key, which is what wrScrobbleAlbums tests for');
}

console.log('\n--- 8. an absent capture is not an empty chart');
{
  const none = await scrobbleCharts(sbWith([]));
  check(none.ok === false, 'no rows -> ok:false');
  check(none.albums === undefined && none.members === undefined,
        'and no empty arrays, so the page keeps its honest waiting card');
  check(typeof none.reason === 'string' && none.reason.length > 0,
        'with a reason, so "not captured" can be told from "played nothing"',
        none.reason);

  const broke = await scrobbleCharts(
    sbWith([], { error: { message: 'relation does not exist' } }));
  check(broke.ok === false && /relation/.test(broke.reason || ''),
        'a failed read reports the error rather than a zero', broke.reason);
}

console.log('\n--- 9. a credit the rule could not parse is COUNTED, not dropped silently');
{
  // A separator nobody anticipated. The rule will miss it; what must not
  // happen is that it disappears with nothing to say so.
  const charts = await scrobbleCharts(sbWith([
    row({ artist: 'BLACKPINK', plays: 10 }),
    // A separator genuinely not in the set. This fixture WAS 'Somebody//JENNIE'
    // until the live counter named `/` as a real one and it was added -- so the
    // fixture went stale by the code getting better, which is the whole point of
    // keeping a deliberately unhandled case here rather than a realistic one.
    row({ artist: 'Somebody~JENNIE', plays: 77 }),
  ]));
  check(charts.coverage.unparsedCredits === 1,
        'it is counted as unparsed', String(charts.coverage.unparsedCredits));
  check(charts.coverage.unparsedPlays === 77,
        'with the plays it cost', String(charts.coverage.unparsedPlays));
  check(charts.totals.all.complete === 10,
        'and it does NOT quietly land in a total', String(charts.totals.all.complete));

  // AND THE COUNTER MUST NOT CRY WOLF. The SQL filter is a loose superset, so
  // Rosewood and Lisandro come back from the database and the rule correctly
  // refuses them. The first version of this counter used .includes() and
  // reported all of them as credits the rule had MISSED -- live, that read 362,
  // a number that sends the next reader after a separator bug that is not there.
  const noise = await scrobbleCharts(sbWith([
    row({ artist: 'BLACKPINK', plays: 10 }),
    row({ artist: 'Rosewood', plays: 500 }),
    row({ artist: 'Rosalia', plays: 400 }),
    row({ artist: 'Lisandro Aristimuno', plays: 300 }),
    row({ artist: 'Rosetta Stone', plays: 200 }),
  ]));
  check(noise.coverage.unparsedCredits === 0,
        'an over-match the rule rightly refused is NOT reported as unparsed',
        String(noise.coverage.unparsedCredits));
  check(noise.totals.all.complete === 10,
        'and contributes nothing', String(noise.totals.all.complete));

  // A COUNT CANNOT SAY WHAT IT MISSED, so the heaviest offenders travel with
  // it by name. Live this read 294 credits costing 1,934 plays, and without
  // the names the only way to act on that is to guess a separator -- which is
  // the "label asserting a cause nobody checked" fault one level up.
  check(charts.coverage.unparsedTop?.[0]?.artist === 'Somebody~JENNIE'
        && charts.coverage.unparsedTop[0].plays === 77,
        'and the heaviest unparsed credits are named, not just counted',
        JSON.stringify(charts.coverage.unparsedTop));
  check(noise.coverage.unparsedTop.length === 0,
        'while a clean read names none');
}

console.log('\n--- 10. a missing matcher gives a dash, never a zero');
{
  // api/cron-scrobbles.js opens with an UNGUARDED Redis.fromEnv(), which throws
  // when the Upstash variables are absent, while this endpoint guards its own
  // precisely so the page degrades instead of 500ing. The matcher is therefore
  // imported lazily and its failure contained -- and when it fails the campaign
  // totals must be NULL, because 0 says "nobody played a campaign track" and
  // that is a claim nothing checked. The page renders null as a dash.
  const staged = readFileSync(join(dir, 'wrapped.mjs'), 'utf8');
  check(/[^.\w]import\('\.\/cron-scrobbles\.js'\)/.test(staged),
        'the matcher is loaded by a DYNAMIC import() call');
  check(!/^import .*from '\.\/cron-scrobbles\.js'/m.test(staged),
        'and NOT statically at the top, which would crash the whole endpoint');

  // Drive the failure for real: a staged copy whose sibling module is absent.
  const dir2 = mkdtempSync(join(tmpdir(), 'bu-wrnomatch-'));
  writeFileSync(join(dir2, 'wrapped.mjs'),
    stubs + strip(wrappedSrc, WRAPPED_IMPORTS, 'api/wrapped.js')
    + '\nexport { scrobbleCharts };\n');
  const broken = await import(join(dir2, 'wrapped.mjs'));
  const charts = await broken.scrobbleCharts(sbWith([
    row({ kind: 'track', artist: 'BLACKPINK', track: 'JUMP', plays: 70 }),
    row({ artist: 'BLACKPINK', plays: 70 }),
  ]));
  check(charts.ok === true, 'the charts still come back -- the page does not 500');
  check(charts.totals.campaign.complete === null,
        'but the campaign total is NULL, not 0',
        JSON.stringify(charts.totals.campaign));
  check(charts.totals.all.complete === 70,
        'while the all-songs side is unaffected', String(charts.totals.all.complete));
  check(charts.coverage.campaignMatcherLoaded === false,
        'and the payload says why, so a dash can be told from a real zero');
}

console.log('\n--- 11. a truncated read is REFUSED, not served short');
{
  // POSTGREST CAPS A SELECT AT 1000 ROWS AND IGNORES .limit() ABOVE IT. The
  // first live version of scrobbleCharts asked for .limit(200000) and computed
  // the community panel from exactly 1000 of 146,611 rows -- 0.7% -- with no
  // error anywhere: BLACKPINK's pooled 1,332,443 plays rendered as a complete
  // of 23,660 and the whole fandom's campaign total came to 18. Every figure
  // looked reasonable. A short chart renders as a complete one.
  const many = [];
  for (let i = 0; i < 2500; i++) many.push(row({ artist: 'BLACKPINK', plays: 1 }));
  const paged = await scrobbleCharts(sbWith(many));
  check(paged.ok === true, 'a 2500-row read succeeds (so paging really pages)');
  check(paged.totals.all.complete === 2500,
        'and every row is counted, not the first page',
        String(paged.totals.all.complete));
  check(paged.coverage.rows === 2500 && paged.coverage.pagedComplete === true,
        'with the row count and completeness reported',
        `${paged.coverage.rows}/${paged.coverage.pagedComplete}`);

  const endless = await scrobbleCharts(sbWith(many, { endless: true }));
  check(endless.ok === false, 'a read that never runs short is REFUSED');
  check(/truncat/i.test(endless.reason || ''),
        'and says it was truncated rather than reporting a total',
        endless.reason);
}

console.log('\n--- 12. the community panel reads the POOLED view, not the table');
{
  // 146,611 rows cannot be pulled through a 1000-row window at request time,
  // so the grouping happens in Postgres. The personal panel reads the table,
  // scoped to one fan, who holds ~1,500 rows at most.
  const community = sbWith([row({ artist: 'BLACKPINK', plays: 5 })]);
  await scrobbleCharts(community);
  check(community.seen.tables.includes('wrapped_scrobble_charts_pooled'),
        'community -> wrapped_scrobble_charts_pooled', community.seen.tables.join(','));

  const personal = sbWith([row({ artist: 'BLACKPINK', plays: 5 })]);
  await scrobbleCharts(personal, 'fan-1');
  check(personal.seen.tables.includes('wrapped_scrobble_charts')
        && !personal.seen.tables.includes('wrapped_scrobble_charts_pooled'),
        'personal -> wrapped_scrobble_charts, scoped to the fan',
        personal.seen.tables.join(','));
  check(personal.seen.ors > 0 && community.seen.ors > 0,
        'and both narrow with the artist superset filter in SQL');
}

console.log('\n--- 13. the SQL superset cannot drop a row the rule would count');
{
  // The filter is deliberately loose and the JS rule is strict. What must hold
  // is that the loose half is a genuine SUPERSET: every string wrCreditedTo
  // can match contains one of the patterns, because each pattern IS a member's
  // own name. Proved over the rule's own key set rather than asserted.
  const staged = readFileSync(join(dir, 'wrapped.mjs'), 'utf8');
  const pats = (staged.match(/const WR_ARTIST_PATTERNS = \[([^\]]*)\]/) || [])[1] || '';
  const list = [...pats.matchAll(/'([^']+)'/g)].map(m => m[1]);
  check(list.length >= 5, 'the pattern list was found in source', list.join(','));
  const names = ['blackpink', 'jisoo', 'jennie', 'rose', 'lisa'];
  const uncovered = names.filter(n => !list.some(p => n.includes(p)));
  check(uncovered.length === 0,
        'every member name contains one of the SQL patterns, so none is filtered out',
        uncovered.length ? `UNCOVERED: ${uncovered.join(',')}` : 'all five covered');
  // And the looseness is intentional, not an accident to be tightened away.
  check(of('Rosewood') === '' && of('LiSA') === '',
        'while the loose matches it lets through are still refused in JS');
}

console.log('\n--- 14. the window travels with the figures');
{
  const charts = await scrobbleCharts(sbWith([
    row({ artist: 'BLACKPINK', plays: 5, window_from: '2026-11-20T00:00:00Z' }),
    row({ artist: 'Jennie', plays: 5, window_from: '2026-06-01T00:00:00Z' }),
  ]));
  // A play count with no span attached is this project's most repeated
  // failure, and here the span is not even the same between two rows.
  check(charts.coverage.windowFrom === '2026-06-01T00:00:00Z',
        'the pooled window starts at the EARLIEST fan window',
        String(charts.coverage.windowFrom));
  check(charts.coverage.windowTo === '2027-01-01T00:00:00Z',
        'and ends at the latest', String(charts.coverage.windowTo));
}

// ── THE PICTURES ───────────────────────────────────────────────────────────
// The album cards were styled for a cover and rendered `a.art` from the day
// they were built; nothing set it, so every one was text on a dark rectangle
// and NOTHING ANYWHERE SAID SO -- a card without an `<img>` is exactly what a
// card for an album with no cover looks like. These sections guard the three
// ways of filling it that each produce a page that looks fine and is wrong:
// a sleeve picked at random from two, a stranger's record off a search, and a
// face on a row that is not one of the five.
const art = (album, album_art_url) => ({ album, album_art_url });

// A controlled fetch, because tier 3 and the faces are the only parts that
// leave the building. Left to the real one it would reach for iTunes on every
// run and the result would depend on the network rather than on the rule.
const withFetch = async (impl, fn) => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return impl(String(url)); };
  try { return { out: await fn(), calls }; } finally { globalThis.fetch = real; }
};
const json = (body) => ({ ok: true, json: async () => body });
// Cleared per section, so one section's cached answer cannot satisfy the
// next section's fetch assertion by accident.
const clearCache = () => globalThis.__buFakeRedis.clear();

console.log('\n--- 15. covers come from our own catalogue, exact and loose');
{
  clearCache();
  __resetArtMemos();
  const albums = [
    { album: 'BORN PINK', artist: 'BLACKPINK', streams: 9 },
    // The chart's name is shorter than the catalogue's: the loose key is what
    // bridges `Ruby` to `Ruby (The Complete Collection)`, and it was measured
    // as buying 71 albums the exact key missed.
    { album: 'Ruby', artist: 'Jennie', streams: 8 },
  ];
  const { out, calls } = await withFetch(() => json({ results: [] }), () =>
    attachAlbumArt(sbWith([], { tables: { artist_tracks: [
      art('BORN PINK', 'https://cat/bornpink.jpg'),
      art('Ruby (The Complete Collection)', 'https://cat/ruby.jpg'),
    ] } }), albums));
  check(albums[0].art === 'https://cat/bornpink.jpg', 'an exact name resolves', String(albums[0].art));
  check(albums[1].art === 'https://cat/ruby.jpg', 'and a bracketed edition resolves loosely', String(albums[1].art));
  check(out.fromCatalogue === 2 && out.fromItunes === 0,
        'both came from the catalogue', JSON.stringify(out));
  // THE POINT OF TIER 1: no external call at all. A version that reached for
  // iTunes anyway would produce identical covers and a bill.
  check(calls.length === 0, 'and nothing left the building to get them', `${calls.length} fetches`);
}

console.log('\n--- 16. a loose key two releases share is REFUSED, not picked from');
{
  clearCache();
  __resetArtMemos();
  // `KILL THIS LOVE` and `KILL THIS LOVE (JP Ver.)` collapse onto one loose
  // key carrying two different sleeves. Choosing either is a coin toss served
  // as an answer, and a confidently wrong cover is worse than a blank one
  // because nobody reports it.
  const tables = { artist_tracks: [
    art('KILL THIS LOVE', 'https://cat/ktl.jpg'),
    art('KILL THIS LOVE (JP Ver.)', 'https://cat/ktl-jp.jpg'),
  ] };
  // THE FIXTURE HAS TO REACH THE CASE, AND THE FIRST ONE DID NOT. It said
  // `KILL THIS LOVE!`, whose LOOSE key is "kill this love!" -- it matched
  // nothing either way and fell through to the fallback whether the guard was
  // there or not, so both checks below passed for the wrong reason and the
  // mutation that removes the guard failed NOTHING. A bracketed edition is
  // what actually lands on the shared loose key with no exact match of its
  // own. Caught by mutation, not by reading it.
  const ambiguous = [{ album: 'KILL THIS LOVE (Deluxe)', artist: 'BLACKPINK', streams: 7 }];
  const r1 = await withFetch(() => json({ results: [] }), () =>
    attachAlbumArt(sbWith([], { tables }), ambiguous));
  check(ambiguous[0].art === undefined,
        'a name that only matches the shared loose key gets NO cover', String(ambiguous[0].art));
  check(r1.calls.length === 1, 'and falls through to the fallback instead', `${r1.calls.length} fetches`);

  // The exact map still answers both of them by name, so the guard costs
  // nothing for the albums that are really on the chart.
  clearCache();
  __resetArtMemos();
  const named = [
    { album: 'KILL THIS LOVE', artist: 'BLACKPINK', streams: 7 },
    { album: 'KILL THIS LOVE (JP Ver.)', artist: 'BLACKPINK', streams: 6 },
  ];
  await withFetch(() => json({ results: [] }), () =>
    attachAlbumArt(sbWith([], { tables }), named));
  check(named[0].art === 'https://cat/ktl.jpg' && named[1].art === 'https://cat/ktl-jp.jpg',
        'while both still resolve exactly, each to its own sleeve',
        `${named[0].art} | ${named[1].art}`);
}

console.log('\n--- 17. the iTunes fallback matches on BOTH names, never results[0]');
{
  // This is the real answer iTunes gives for "Rose APT.", read off the live
  // endpoint on 2026-12-29: a Minecraft cover first and a knockoff third.
  // results[0] would hand the card a stranger's sleeve that looks exactly as
  // convincing as the real one.
  const APT = { results: [
    { collectionName: 'APT. (Minecraft Note Blocks) - Single', artistName: 'Note Block Studio',
      artworkUrl100: 'https://it/minecraft/100x100bb.jpg' },
    { collectionName: 'APT. - Single', artistName: 'ROSÉ & Bruno Mars',
      artworkUrl100: 'https://it/apt/100x100bb.jpg' },
    { collectionName: 'ROSE APT - Single', artistName: 'Karaoke Crew',
      artworkUrl100: 'https://it/knockoff/100x100bb.jpg' },
  ] };
  clearCache();
  __resetArtMemos();
  const albums = [{ album: 'APT.', artist: 'Rosé', streams: 5 }];
  const { out } = await withFetch(() => json(APT), () =>
    attachAlbumArt(sbWith([], { tables: { artist_tracks: [] } }), albums));
  check(albums[0].art === 'https://it/apt/600x600bb.jpg',
        'the right single resolves, upgraded to 600px', String(albums[0].art));
  check(out.fromItunes === 1 && out.fromCatalogue === 0,
        'and is reported as coming from iTunes, not the catalogue', JSON.stringify(out));

  // The artist half, on its own. A title that matches under the WRONG artist
  // must not resolve -- `GO`, `FLOWER`, `SOLO` and `Rockstar` are our own
  // album names and half the industry's too.
  clearCache();
  __resetArtMemos();
  const wrong = [{ album: 'Rockstar', artist: 'Lisa', streams: 5 }];
  await withFetch(() => json({ results: [
    { collectionName: 'Rockstar', artistName: 'Post Malone', artworkUrl100: 'https://it/pm/100x100bb.jpg' },
  ] }), () => attachAlbumArt(sbWith([], { tables: { artist_tracks: [] } }), wrong));
  check(wrong[0].art === undefined,
        "another artist's album of the same name does NOT resolve", String(wrong[0].art));

  // And an answer with nothing usable leaves the card blank rather than
  // throwing, because the figures are the page and a cover is decoration.
  clearCache();
  __resetArtMemos();
  const none = [{ album: 'Nothing Like This', artist: 'BLACKPINK', streams: 5 }];
  const r = await withFetch(() => { throw new Error('network'); }, () =>
    attachAlbumArt(sbWith([], { tables: { artist_tracks: [] } }), none));
  check(none[0].art === undefined && r.out.resolved === 0,
        'a failed lookup leaves the card blank and does not throw', JSON.stringify(r.out));

  // A MISS IS REMEMBERED, OR EVERY BLANK CARD RE-ASKS iTUNES ON EVERY RENDER.
  // It is stored as '' with a shorter TTL than a hit, because a hit is a fact
  // about a record and a miss is a fact about one lookup on one day. A
  // truthiness test on the cached value would collapse '' into "never asked"
  // and the TTL below would do nothing -- invisibly, since the covers would
  // still be right.
  clearCache();
  __resetArtMemos();
  const twice = [{ album: 'Nothing Like This', artist: 'BLACKPINK', streams: 5 }];
  const sb2 = sbWith([], { tables: { artist_tracks: [] } });
  const miss = () => json({ results: [] });
  const first  = await withFetch(miss, () => attachAlbumArt(sb2, twice.map(a => ({ ...a }))));
  const second = await withFetch(miss, () => attachAlbumArt(sb2, twice.map(a => ({ ...a }))));
  check(first.calls.length === 1 && second.calls.length === 0,
        'and a remembered miss is not asked again',
        `first=${first.calls.length} second=${second.calls.length}`);
}

console.log('\n--- 18. only the five get a face, and only through the normaliser');
{
  clearCache();
  __resetArtMemos();
  const tracked = [
    { spotify_artist_id: 'bp', name: 'BLACKPINK' },
    { spotify_artist_id: 'ro', name: 'ROSÉ' },
    // A row this file does not recognise cannot put a face on the page. The
    // ids come from the table precisely so there is no second hand-written
    // list of the five to forget -- which also means the table is the place a
    // stray row would arrive from.
    { spotify_artist_id: 'xx', name: 'Taylor Swift' },
    // The look-alike, again. Folding case is what the member rule must NOT do
    // here either; `LiSA` is a different artist and must get no face.
    { spotify_artist_id: 'jp', name: 'LiSA' },
  ];
  const { out: faces, calls } = await withFetch(
    (url) => json({ thumbnail_url: `https://img/${url.split('%2F').pop()}` }),
    () => memberFaces(sbWith([], { tables: { tracked_artists: tracked } })));
  check(faces.get('BLACKPINK') === 'https://img/bp', 'BLACKPINK gets her face', String(faces.get('BLACKPINK')));
  check(faces.get('ROSÉ') === 'https://img/ro', 'and so does ROSÉ, accent and all', String(faces.get('ROSÉ')));
  check(faces.size === 2, 'and nobody else does', `${faces.size} faces`);
  check(!calls.some(u => u.includes('xx') || u.includes('jp')),
        'a stray row is never even looked up', calls.join(' '));
}

console.log('\n--- 19. the pictures are reported, so a blank card can be explained');
{
  clearCache();
  __resetArtMemos();
  // URL-AWARE, because this section drives both lookups at once and a stub
  // answering everything with `{results:[]}` reports "no face" for a reason
  // that is the fixture's, not the code's. It cost two red checks to learn.
  const bothSources = (url) => url.includes('oembed')
    ? json({ thumbnail_url: 'https://img/bp' })
    : json({ results: [] });
  const charts = await withFetch(bothSources, () => scrobbleCharts(sbWith([
    row({ kind: 'album', artist: 'BLACKPINK', album: 'BORN PINK', plays: 50 }),
    row({ kind: 'album', artist: 'BLACKPINK', album: 'JUMP', plays: 40 }),
    row({ kind: 'artist', artist: 'BLACKPINK', plays: 90 }),
  ], { tables: {
    artist_tracks:   [art('BORN PINK', 'https://cat/bornpink.jpg')],
    tracked_artists: [{ spotify_artist_id: 'bp', name: 'BLACKPINK' }],
  } })));
  const a = charts.out.coverage.albumArt;
  // A COVER THAT SILENTLY FAILS LOOKS LIKE AN ALBUM NOBODY ASKED ABOUT, which
  // is api/artwork.js's own lesson. The SPLIT is reported rather than a total:
  // `fromItunes` climbing is the sign that the catalogue has stopped carrying
  // a release it used to.
  check(a && a.of === 2 && a.resolved === 1 && a.fromCatalogue === 1 && a.fromItunes === 0,
        'coverage.albumArt reports resolved, of, and where each came from', JSON.stringify(a));
  check(charts.out.albums[0].art === 'https://cat/bornpink.jpg',
        'the chart row carries its cover', String(charts.out.albums[0].art));
  check(charts.out.albums[1].art === undefined,
        'and the unresolved one carries none rather than a wrong one');
  check(charts.out.members[0].art, 'the member row carries a face', String(charts.out.members[0].art));
  check(charts.out.coverage.memberFaces === 1, 'and the face count is reported',
        String(charts.out.coverage.memberFaces));
}


// ── §20. AN ALBUM CHART HOLDS ALBUMS ──────────────────────────────────────
// "Jump, new trick and click aren't albums" (owner, 2026-12-29). Last.fm
// reports whichever RELEASE a scrobble carried and a single is a release, so
// singles arrive looking exactly like albums.
//
// THE FIXTURE IS THE MEASURED CATALOGUE, not a tidy invention, because every
// wrong rule considered here passes against tidy data. It carries the two
// defects the live catalogue really has, both confirmed by the owner:
//   * `Fallen Angel` holds 2 of its 3 tracks -- the lead single `Less than a
//     Lover` kept its own name and never joined the EP, and charts separately.
//   * `Rockstar` holds four rows and all four are versions of one song.
// and the two shapes that break a naive rule: `Ruby`, which the catalogue
// does not recognise at all, and `CLICK`, which is both a song and a release.
{
  const CAT = [
    // the EP, one track short -- the shape that makes "count the tracks" wrong
    { album: 'Fallen Angel', name: 'Fallen Angel' },
    { album: 'Fallen Angel', name: 'Heaven' },
    { album: 'DEADLINE', name: 'JUMP' }, { album: 'DEADLINE', name: 'GO' },
    { album: 'BORN PINK', name: 'Shut Down' }, { album: 'BORN PINK', name: 'Typa Girl' },
    // a version pack, which is not an album however many rows it holds
    { album: 'Rockstar', name: 'Rockstar - Sped Up' },
    { album: 'Rockstar', name: 'Rockstar - Instrumental' },
    // genuine one-song releases
    { album: 'CLICK', name: 'CLICK' },
    { album: 'new trick', name: 'new trick' },
    { album: 'Less than a Lover', name: 'Less than a Lover' },
    // the edition the chart's plain `Ruby` folds into
    { album: 'Ruby (The Complete Collection)', name: 'Zen' },
    { album: 'Ruby (The Complete Collection)', name: 'ExtraLarge' },
    // a different RECORDING, which must never fold into its base
    { album: 'KILL THIS LOVE (JP Ver.)', name: 'Kill This Love - JP Ver.' },
    { album: 'KILL THIS LOVE', name: 'Kill This Love' },
    { album: 'KILL THIS LOVE', name: "Don't Know What To Do" },
    // THE OWNER'S OWN EXAMPLE: a record whose title track the fan only ever
    // played as the single, so the EP is on no chart row of its own.
    { album: 'PRESS PLAY', name: 'SaWaDiKa' },
    { album: 'PRESS PLAY', name: 'V12' },
    // ONE SONG ON TWO RECORDS. Folding onto a guess here would invent plays
    // on a release nobody played, so an ambiguous song is dropped as before.
    { album: 'THE ALBUM', name: 'Lovesick Girls' },
    { album: 'THE ALBUM', name: 'How You Like That' },
    { album: 'THE SHOW', name: 'Lovesick Girls' },
    { album: 'THE SHOW', name: 'Pretty Savage' },
  ];
  __resetArtMemos();
  const shape = await catalogShape(sbWith([], { tables: { artist_tracks: CAT } }));
  const row = (album, streams) => ({ album, artist: 'BLACKPINK', streams });
  const rows = [
    row('DEADLINE', 561013), row('JUMP', 293695), row('BORN PINK', 252434),
    row('Fallen Angel', 177970), row('CLICK', 155037), row('new trick', 87405),
    row('Less than a Lover', 87719), row('Ruby', 69746),
    row('Ruby (The Complete Collection)', 7367),
    row('KILL THIS LOVE', 12642), row('KILL THIS LOVE (JP Ver.)', 3000),
    row('Rockstar', 13069),
    // No PRESS PLAY row at all: this fan played the single.
    row('SaWaDiKa', 96195),
    row('Lovesick Girls', 5000),
  ];
  console.log('\n--- 20. an album chart holds albums, not singles');
  const r = wrAlbumsOnly(rows, shape);
  const names = r.rows.map(x => x.album);
  const has = (n) => names.includes(n);

  check(r.ran === true, 'the filter ran', JSON.stringify({ ran: r.ran }));
  // THE THREE THE OWNER NAMED. JUMP is the one that proves the ORDER matters
  // in the other direction: it is not a release in the catalogue at all, only
  // a song, so only the song check can reach it.
  check(!has('JUMP') && !has('CLICK') && !has('new trick'),
        'the singles the owner named are gone', names.join(' · '));
  check(!has('Less than a Lover'),
        'and the lead single that never joined its EP goes too');
  // THE CASE THE OWNER FLAGGED AS AMBIGUOUS, and the one that decides the
  // order of the two checks: `Fallen Angel` is a song AND a release, and only
  // asking "is it a release" FIRST keeps the EP.
  check(has('Fallen Angel'), 'the EP named after its own lead track stays');
  check(has('DEADLINE') && has('BORN PINK'), 'and the plain albums stay');
  // A VERSION PACK IS NOT AN ALBUM AND THIS RULE KEEPS IT -- recorded as a
  // KNOWN LIMIT, not as desired behaviour. `Rockstar` holds four rows and all
  // four are versions of one song, but `Rockstar` is also a song name, so the
  // release check reaches it first. Asserted POSITIVELY rather than waved at
  // with `|| true`: a check that cannot fail documents nothing. When a later
  // rule reads Spotify's own album_type this SHOULD go red, and the right
  // response is to change the expectation.
  check(has('Rockstar'),
        'KNOWN LIMIT: a version pack is still charted as an album',
        names.join(' · '));

  // UNKNOWN NAMES ARE KEPT, and this is the check that stands between this
  // rule and CLAUDE.md's record of a marker list deleting JENNIE's album of
  // the year. The catalogue carries no plain `Ruby`.
  // THE INPUT IS NOT MUTATED. The fold ADDS to a row's figure, so a caller
  // that reads its own array again -- or calls this twice -- would otherwise
  // get DEADLINE plus JUMP plus JUMP, climbing every time and plausible every
  // time.
  const again = wrAlbumsOnly(rows, shape);
  const d2 = again.rows.find(x => x.album === 'DEADLINE');
  check(d2 && d2.streams === 561013 + 293695,
        'and running it twice gives the same answer', String(d2 && d2.streams));

  check(has('Ruby'), 'a release the catalogue does not recognise is KEPT');
  const ruby = r.rows.find(x => x.album === 'Ruby');
  check(ruby && ruby.streams === 69746 + 7367,
        'and its edition folds into it rather than charting twice',
        String(ruby && ruby.streams));
  check(!has('Ruby (The Complete Collection)'),
        'so the edition is not also listed on its own');
  // THE ALLOWLIST'S WHOLE POINT. A JP version is a different recording and
  // shares a loose key with its base; CLAUDE.md flags that exact pair.
  const ktl = r.rows.find(x => x.album === 'KILL THIS LOVE');
  check(ktl && ktl.streams === 12642 && has('KILL THIS LOVE (JP Ver.)'),
        'a different RECORDING is left alone, not folded in',
        String(ktl && ktl.streams));
  // A SINGLE'S PLAYS GO ONTO ITS RECORD, THEY DO NOT LEAVE THE CHART.
  // Reported live: "Only 21k scrobbles of deadline since June? ... I wonder
  // if you included the title tracks inside the albums." The title track is
  // the most played song on a record, so dropping it took the biggest number
  // off every album while the chart still looked plausible.
  const deadline = r.rows.find(x => x.album === 'DEADLINE');
  check(deadline && deadline.streams === 561013 + 293695,
        'the single JUMP folds its plays onto DEADLINE', String(deadline && deadline.streams));
  // AND THE RECORD APPEARS EVEN WITH NO ROW OF ITS OWN, which is the common
  // case: a fan who only ever played the single has no PRESS PLAY row for the
  // plays to be added to, so there is one to create.
  const pp = r.rows.find(x => x.album === 'PRESS PLAY');
  check(pp && pp.streams === 96195, 'and a record charted only through its single appears',
        String(pp && pp.streams));
  check(!has('SaWaDiKa') && !has('JUMP'),
        'while the singles themselves are still not charted as albums');
  // FOLDED AND DROPPED ARE NEVER ONE NUMBER: one is a play re-homed, the
  // other a play with nowhere to go, and only the second is a thing to fix.
  // THE DANGEROUS DIRECTION. A record that gained plays nobody gave it is a
  // figure nobody can report as wrong, unlike one that is merely short.
  const album = r.rows.find(x => x.album === 'THE ALBUM');
  const show = r.rows.find(x => x.album === 'THE SHOW');
  check(!album && !show, 'a song on two records folds onto neither',
        JSON.stringify({ album: album && album.streams, show: show && show.streams }));
  check(r.droppedSingles === 4 && r.folded === 2 && r.foldedPlays === 293695 + 96195
        && r.merged === 1,
        'and it reports what it did rather than doing it silently',
        JSON.stringify({ dropped: r.droppedSingles, folded: r.folded,
                         foldedPlays: r.foldedPlays, merged: r.merged,
                         unknown: r.keptUnknown }));

  // A FAILED CATALOGUE READ MUST CHART EVERYTHING, never nothing. `ran:false`
  // has to be readable on its own: a chart with no singles and a chart whose
  // filter never ran are otherwise identical from outside.
  const none = wrAlbumsOnly(rows, null);
  check(none.ran === false && none.rows.length === rows.length,
        'with no catalogue it declines to run and keeps every row',
        JSON.stringify({ ran: none.ran, kept: none.rows.length }));
}

// ── 21. WHICH RELEASE IS THIS SONG ON, WHEN THE CATALOGUE CANNOT SAY ───────
//
// THE FIXTURE IS THE LIVE RESIDUAL, not a tidy invention. `artist_tracks` is
// unique on (artist_id, name) and folds a re-release into the row it already
// has, so a LEAD SINGLE KEEPS THE SINGLE'S NAME AND NEVER JOINS ITS EP: in
// production PRESS PLAY holds 5 of its 6 tracks and the missing one, SaWaDiKa,
// is the biggest. §20's catalogue has SaWaDiKa on PRESS PLAY, so it exercises
// tier 1 and can say nothing at all about tier 2 -- this one does not.
//
// The iTunes payloads below are the REAL measured responses
// (probe-itunes-tracklist.yml, 2026-12-30), including the two impostors that
// run returned for LISA's Rockstar: 'MONA LISA' by *M Lisa & Motive* and
// 'Lisa Ellis' by *Lisa Ellis*. A substring artist test passes both.
{
  console.log('\n--- 21. the iTunes tier: which release is this song on');
  const CAT = [
    // PRESS PLAY, one track short -- SaWaDiKa is its own release instead.
    { album: 'PRESS PLAY', name: 'V12' }, { album: 'PRESS PLAY', name: 'Cobra' },
    { album: 'SaWaDiKa', name: 'SaWaDiKa' },
    { album: 'DEADLINE', name: 'JUMP' }, { album: 'DEADLINE', name: 'GO' },
    { album: 'rosie', name: 'APT.' }, { album: 'rosie', name: 'number one girl' },
  ];
  __resetArtMemos();
  const shape = await catalogShape(sbWith([], { tables: { artist_tracks: CAT } }));

  const realFetch = globalThis.fetch;
  let asked = [];
  const serve = (results) => {
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      return { ok: true, json: async () => ({ results }) };
    };
  };
  const song = (trackName, artistName, collectionName) => ({ trackName, artistName, collectionName });

  try {
    // THE MEASURED ANSWER. iTunes lists the single AND the EP, and the EP is
    // the one that counts -- the single's own release is named after the song
    // and is the very thing being resolved away.
    asked = [];
    serve([
      song('SaWaDiKa', 'LISA', 'SaWaDiKa - Single'),
      song('SaWaDiKa', 'LISA', 'PRESS PLAY - EP'),
    ]);
    const home = await itunesSongHome('LISA', 'SaWaDiKa', shape.releases);
    check(home === 'press play', "SaWaDiKa resolves to PRESS PLAY, not to its own single",
          String(home));
    // THE SUFFIX STRIP IS LOAD-BEARING: iTunes says 'PRESS PLAY - EP' and the
    // catalogue says 'PRESS PLAY'. Without it nothing ever matches and the
    // whole tier silently places nobody.
    check(asked.length === 1 && asked[0].includes('entity=song'),
          'asked iTunes once, for songs', String(asked.length));

    // THE CATALOGUE ADJUDICATES. iTunes cannot introduce a release the
    // catalogue has never heard of, however confidently it answers.
    serve([song('SaWaDiKa', 'LISA', 'Some Compilation - EP')]);
    check(await itunesSongHome('LISA', 'SaWaDiKa', shape.releases) === null,
          'a collection the catalogue does not know as a release is refused');

    // THE ARTIST GUARD, ISOLATED FROM THE CATALOGUE GUARD. The impostor here
    // claims a release the catalogue DOES know, so only the artist rule can
    // refuse it -- and "lisa" is a substring of "Lisa Ellis", which is exactly
    // what the probe's own substring test let through.
    serve([song('JUMP', 'Lisa Ellis', 'DEADLINE - EP')]);
    check(await itunesSongHome('LISA', 'JUMP', shape.releases) === null,
          'an impostor whose name merely CONTAINS ours is refused');
    // And the same shape from the other side: M Lisa & Motive.
    serve([song('Rockstar', 'M Lisa & Motive', 'DEADLINE')]);
    check(await itunesSongHome('LISA', 'Rockstar', shape.releases) === null,
          'and one whose first segment merely contains ours is refused too');

    // A WIDER CREDIT IS ACCEPTED, which is the other half of the same rule:
    // ours says ROSÉ and iTunes says 'ROSÉ & Bruno Mars'. Refusing that would
    // lose APT., the second-biggest row on the real chart.
    serve([
      song('APT.', 'ROSÉ & Bruno Mars', 'APT. - Single'),
      song('APT.', 'ROSÉ & Bruno Mars', 'rosie'),
    ]);
    check(await itunesSongHome('ROSÉ', 'APT.', shape.releases) === 'rosie',
          'a credit iTunes widened still matches');

    // AMBIGUOUS MEANS DROP, NOT PICK -- a record that gained plays nobody gave
    // it is a figure nobody can report as wrong.
    serve([
      song('JUMP', 'BLACKPINK', 'DEADLINE - EP'),
      song('JUMP', 'BLACKPINK', 'PRESS PLAY'),
    ]);
    check(await itunesSongHome('BLACKPINK', 'JUMP', shape.releases) === null,
          'two of our own releases claiming one song resolves to neither');

    // A DIFFERENT SONG IN THE RESULTS IS NOT AN ANSWER. iTunes answers a term,
    // not a question, so most of what comes back is somebody else's track.
    serve([song('JUMP ROPE', 'BLACKPINK', 'DEADLINE - EP')]);
    check(await itunesSongHome('BLACKPINK', 'JUMP', shape.releases) === null,
          'a result for a different song is ignored');

    // NO CALL AT ALL when the credit names none of ours: no release of ours
    // could be the answer, so the request is not worth making.
    asked = [];
    serve([song('Whatever', 'Tame Impala', 'DEADLINE - EP')]);
    check(await itunesSongHome('Tame Impala', 'Whatever', shape.releases) === null
          && asked.length === 0,
          'a credit naming none of ours is not even asked about',
          String(asked.length));

    // THE JAPANESE LiSA STAYS OUT. CLAUDE.md records this project shipping and
    // REVERTING a case-folded merge of her into LISA; the same guard has to
    // hold here, where it decides whose album a song is filed under.
    asked = [];
    serve([song('Gurenge', 'LiSA', 'DEADLINE - EP')]);
    check(await itunesSongHome('LiSA', 'Gurenge', shape.releases) === null
          && asked.length === 0,
          'the Japanese LiSA is not treated as LISA');

    // ── resolveUnplacedSingles: WHO GETS ASKED ABOUT ──────────────────────
    // Tier 1 wins. A song the catalogue can already place must not cost a
    // request, or the lookup grows with the catalogue instead of with the gap.
    asked = [];
    serve([
      song('SaWaDiKa', 'LISA', 'SaWaDiKa - Single'),
      song('SaWaDiKa', 'LISA', 'PRESS PLAY - EP'),
    ]);
    const pool = [
      { album: 'DEADLINE', artist: 'BLACKPINK', streams: 500 },  // a release
      { album: 'JUMP', artist: 'BLACKPINK', streams: 400 },      // tier 1 places it
      { album: 'SaWaDiKa', artist: 'LISA', streams: 300 },       // tier 2's job
      { album: 'Ruby', artist: 'JENNIE', streams: 200 },         // unknown, kept
    ];
    const res = await resolveUnplacedSingles(shape, pool);
    check(res.asked === 1 && res.placed === 1 && res.homes.get('sawadika') === 'press play',
          'only the single the catalogue cannot place is asked about',
          JSON.stringify({ asked: res.asked, placed: res.placed }));

    // A THROWING LOOKUP COSTS THE TIER, NEVER THE CHART. The fold already
    // works without this; a cover-style failure must not take it down.
    globalThis.fetch = async () => { throw new Error('iTunes said no'); };
    globalThis.__buFakeRedis.clear();
    const dead = await resolveUnplacedSingles(shape, pool);
    check(dead.asked === 1 && dead.placed === 0 && dead.homes.size === 0,
          'a failing lookup reports asked>0 and placed=0 rather than throwing',
          JSON.stringify({ asked: dead.asked, placed: dead.placed }));

    // ── THE NEGATIVE CACHE ───────────────────────────────────────────────
    // '' is a remembered miss and undefined is "never asked". Collapsing them
    // re-asks iTunes for every unplaceable single on every uncached render,
    // which is the one thing the shorter TTL exists to stop.
    globalThis.__buFakeRedis.clear();
    asked = [];
    serve([]);
    await cachedSongHome('LISA', 'Nothing Here', shape.releases);
    const after = asked.length;
    await cachedSongHome('LISA', 'Nothing Here', shape.releases);
    check(after === 1 && asked.length === 1,
          'a miss is remembered, so it is not re-asked', String(asked.length));
  } finally {
    globalThis.fetch = realFetch;
  }

  // ── 22. AND IT IS WIRED INTO THE FOLD ────────────────────────────────────
  console.log('\n--- 22. the iTunes tier reaches the chart');
  const rows = [
    { album: 'DEADLINE', artist: 'BLACKPINK', streams: 561013 },
    { album: 'SaWaDiKa', artist: 'LISA', streams: 96195 },
  ];
  const plain = wrAlbumsOnly(rows, shape);
  check(!plain.rows.some(x => x.album === 'PRESS PLAY') && plain.droppedSingles === 1,
        'without the tier, PRESS PLAY is still short by its biggest song',
        JSON.stringify({ dropped: plain.droppedSingles }));

  const withTier = wrAlbumsOnly(rows, shape, new Map([['sawadika', 'press play']]));
  const pp = withTier.rows.find(x => x.album === 'PRESS PLAY');
  check(pp && pp.streams === 96195, 'with it, the plays land on PRESS PLAY',
        String(pp && pp.streams));
  check(!withTier.rows.some(x => x.album === 'SaWaDiKa'),
        'and the single itself is still not charted as an album');
  // COUNTED SEPARATELY FROM THE CATALOGUE'S OWN FOLDS. `foldedByItunes`
  // climbing is the sign the catalogue has stopped placing releases it used
  // to, and one number for both could not say so.
  check(withTier.folded === 1 && withTier.foldedByItunes === 1
        && withTier.droppedSingles === 0,
        'and it is reported as an iTunes placement, not as the catalogue\'s',
        JSON.stringify({ folded: withTier.folded, byItunes: withTier.foldedByItunes }));

  // RE-VALIDATED AT THE POINT OF USE. The map is cached for a week, so an
  // entry naming a release the catalogue has since stopped knowing must be
  // ignored rather than acted on -- acting on it creates a chart row with no
  // album name behind it.
  const stale = wrAlbumsOnly(rows, shape, new Map([['sawadika', 'a record we never had']]));
  check(stale.droppedSingles === 1 && stale.foldedByItunes === 0
        && !stale.rows.some(x => x.album === 'a record we never had'),
        'a stale cached home naming no known release is ignored',
        JSON.stringify({ dropped: stale.droppedSingles }));
}

// ── 23. ONE RECORD IS ONE ROW, AND A LONG RELEASE NAME IS STILL A SINGLE ───
//
// Both reported by the owner, 2026-12-30, from their own chart: "Deadline and
// deadline ep are the same album" and "Leave with me, goals are singles".
//
// THE FIXTURE IS THE LIVE DATA, read off wrapped_scrobble_charts and
// artist_tracks rather than invented, because the exact-name lookup these two
// rules extend passes against any tidy fixture:
//
//   chart rows   DEADLINE 562761 · DEADLINE - EP 7592 (two sources)
//                Leave With Me (Featured in Always Lalisa) 23179
//                Goals (FIFA World Cup 2026) 22724
//   catalogue    Leave With Me -> album `Leave With Me (Featured in Always
//                Lalisa)`, Goals -> album `Goals (FIFA World Cup 2026)`
//                -- one-track releases, so the SONG is short and the RELEASE
//                is long, and the chart row carries the long one.
//
// 361 distinct album strings on the board carry a " - EP" / " - Single" store
// suffix and 3,490 carry a bracket, so neither shape is a one-off.
{
  const CAT = [
    { album: 'DEADLINE', name: 'JUMP' }, { album: 'DEADLINE', name: 'GO' },
    // The two the owner named: the song is short, its only release is long.
    { album: 'Leave With Me (Featured in Always Lalisa)', name: 'Leave With Me' },
    { album: 'Goals (FIFA World Cup 2026)', name: 'Goals' },
    // A different RECORDING whose loose key IS a song. Without the marker
    // guard this rule folds the Japanese EP into the Korean one.
    { album: 'KILL THIS LOVE', name: 'Kill This Love' },
    { album: 'KILL THIS LOVE', name: "Don't Know What To Do" },
    { album: 'KILL THIS LOVE (JP Ver.)', name: 'Kill This Love - JP Ver.' },
    // A song whose own release is a bracketed single, so a bracket alone
    // cannot decide: `(with JENNIE)` is the same recording, `(Remix)` is not.
    { album: 'Dracula (with JENNIE)', name: 'Dracula' },
  ];
  __resetArtMemos();
  const shape = await catalogShape(sbWith([], { tables: { artist_tracks: CAT } }));
  const row = (album, streams) => ({ album, artist: 'BLACKPINK', streams });
  // `DEADLINE - EP` DELIBERATELY FIRST. It is the order in which a naive merge
  // keeps the wrong name, and the one a fixture listing the plain name first
  // can never reach.
  const rows = [
    row('DEADLINE - EP', 7592), row('DEADLINE', 562761),
    row('Leave With Me (Featured in Always Lalisa)', 23179),
    row('Goals (FIFA World Cup 2026)', 22724),
    row('KILL THIS LOVE', 12708), row('KILL THIS LOVE (JP Ver.)', 3000),
    row('Dracula (with JENNIE)', 14464), row('Dracula (Remix)', 9429),
  ];
  console.log('\n--- 23. the store suffix, and a single under its long release name');
  const r = wrAlbumsOnly(rows, shape);
  const names = r.rows.map(x => x.album);
  const has = (n) => names.includes(n);
  const find = (n) => r.rows.find(x => x.album === n);

  // ONE ROW, CARRYING BOTH FIGURES. Either half alone passes against a bug:
  // dropping the suffixed row entirely also removes the name, and leaving both
  // also keeps the total correct in sum.
  check(!has('DEADLINE - EP') && names.filter(n => n === 'DEADLINE').length === 1,
        'DEADLINE and DEADLINE - EP are one row', names.join(' · '));
  const dl = find('DEADLINE');
  check(dl && dl.streams === 562761 + 7592,
        'and it carries both figures', String(dl && dl.streams));

  check(!has('Leave With Me (Featured in Always Lalisa)'),
        'a single under its long release name is not an album');
  check(!has('Goals (FIFA World Cup 2026)'),
        'and so is the other one the owner named');
  check(!has('Dracula (with JENNIE)'),
        'a bracket that names a FEATURE is the same recording, so it goes too');

  // THE GUARD. `KILL THIS LOVE (JP Ver.)` cuts back to a song name exactly as
  // the three above do; what separates them is what the bracket SAYS.
  const ktl = find('KILL THIS LOVE');
  check(has('KILL THIS LOVE (JP Ver.)') && ktl && ktl.streams === 12708,
        'a bracket that names a VERSION is a different record and is left alone',
        String(ktl && ktl.streams));
  check(has('Dracula (Remix)'),
        'and so is a remix whose base name is a song');

  // THREE FACTS, THREE COUNTERS. A single total could not say which rule moved.
  //
  // `dedupedPlays` IS THE ROW THAT ARRIVED SECOND, so it is 562,761 and not
  // 7,592: this fixture deliberately feeds `DEADLINE - EP` first, so the plain
  // `DEADLINE` is the one that merges in. Order-dependent by construction --
  // what is not order-dependent is the row's final figure, asserted above.
  check(r.deduped === 1 && r.dedupedPlays === 562761 && r.longNames === 3
        && r.droppedSingles === 3,
        'and it reports each rule separately',
        JSON.stringify({ deduped: r.deduped, dedupedPlays: r.dedupedPlays,
                         longNames: r.longNames, dropped: r.droppedSingles,
                         unknown: r.keptUnknown }));

  // THE INPUT IS NOT MUTATED, and this rule adds to a row's figure exactly as
  // the fold does, so the same trap applies: run it twice, get it twice.
  const again = wrAlbumsOnly(rows, shape);
  const dl2 = again.rows.find(x => x.album === 'DEADLINE');
  check(dl2 && dl2.streams === 562761 + 7592,
        'and running it twice gives the same answer', String(dl2 && dl2.streams));
}

// ── 23b. THE MARKER LIST IS ONE TEXT IN TWO FILES ──────────────────────────
//
// CLAUDE.md records four title matchers drifting apart for a month, and the
// lesson taken there was that one text in several places is checkable where
// several texts are not. `wrAlbumsOnly` is synchronous and api/cron-scrobbles.js
// can only be imported lazily, so this is a copy -- and this is the check that
// keeps it one.
{
  console.log('\n--- 23b. the different-recording marker list has not drifted');
  const cron = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  const lit = (src, name) => {
    const m = src.match(new RegExp(`const ${name} = (/.*/i);`));
    return m && m[1];
  };
  const a = lit(cron, 'DIFFERENT_RECORDING');
  const b = lit(wrappedSrc, 'WR_OTHER_EDITION');
  check(Boolean(a) && Boolean(b), 'both literals were found',
        JSON.stringify({ cron: Boolean(a), wrapped: Boolean(b) }));
  check(a === b, 'and they are the same text',
        a === b ? '' : `\n    cron:    ${a}\n    wrapped: ${b}`);
}

// ── 24. THE ALBUM CHART TAKES, PER SOURCE, THE LARGER OF TWO VIEWS ──────────
//
// Reported 2026-12-31: "you say among my most scrobbled albums there are press
// play with like 5.9k streams ... but i streamed sawadika over 10k, Tarantino
// oke 4k times". Measured and exactly right. The chart was built only from
// kind='album' rows, and the extension and Chartsfy store no album string at
// all -- on that fan, 205,262 extension plays with ZERO album rows against
// Last.fm's 214,711, so about half the listening was invisible to this one
// chart while every figure on it looked plausible.
//
// WHY THE RULE IS PER SOURCE AND NOT A STRAIGHT REPLACEMENT. A source's
// captured album rows and its derived track rows describe THE SAME PLAYS, so
// they are alternatives, never addends. And neither side wins everywhere:
// Last.fm reports an album for songs our catalogue does not know (90.3% of its
// titles place, so captured beats derived), while the extension reports none at
// all. The fixture below reproduces BOTH, so a mutation that always derives and
// one that never derives each fail.
{
  console.log('\n--- 24. the album chart takes the larger view, per source');
  const CAT = [
    // PRESS PLAY, two tracks, so the catalogue reads it as a release.
    { album: 'PRESS PLAY', name: 'V12' }, { album: 'PRESS PLAY', name: 'Cobra' },
    { album: 'DEADLINE', name: 'JUMP' }, { album: 'DEADLINE', name: 'GO' },
  ];
  const trow = (source, track, plays) =>
    row({ kind: 'track', source, artist: 'LISA', track, album: '', plays });
  const arow = (source, album, plays) =>
    row({ kind: 'album', source, artist: 'LISA', album, track: '', plays });

  __resetArtMemos();
  const charts = await scrobbleCharts(sbWith([
    // LAST.FM: its captured album figure BEATS its placeable tracks, which is
    // the measured reality and the reason the captured path is not simply
    // replaced. 3000 > 900.
    arow('lastfm', 'PRESS PLAY', 3000),
    trow('lastfm', 'V12', 500), trow('lastfm', 'Cobra', 400),
    // AND A HEAVY TITLE THE CATALOGUE CANNOT PLACE, which is what makes the
    // choice measure PLACEABLE plays rather than raw ones. Last.fm's raw track
    // total is now 5900 -- more than its captured 3000 -- while only 900 of it
    // can reach a record. Counting the raw figure picks the losing side and
    // costs the fan 2100 plays on this album; without this row that mutation is
    // a no-op and reports as caught.
    trow('lastfm', 'Ain\'t In LA', 5000),
    // A SECOND SOURCE NAMING THE SAME RECORD, which is the ordinary case and is
    // what makes the dedup-signal check below mean anything: without it nothing
    // ever meets, `deduped` is 0 however the pool is built, and the mutation
    // that removes the pre-merge passes.
    arow('statsfm', 'PRESS PLAY', 1200),
    // ── THE PER-ALBUM CASE, which is what the owner's correction is about ──
    // Last.fm's album strings beat its track titles for PRESS PLAY (3000 > 900)
    // and LOSE badly for DEADLINE (100 against 7000). Choosing one view per
    // SOURCE applies whichever won overall to both records; per album each
    // record gets the view that saw more of it. Without a record that splits
    // the other way, a per-source rule and a per-album rule agree and the
    // mutation between them is a no-op.
    arow('lastfm', 'DEADLINE', 100),
    trow('lastfm', 'JUMP', 4000), trow('lastfm', 'GO', 3000),
    // THE EXTENSION: no album row exists at all, so its track titles are the
    // only view it has. This is the whole of the reported bug -- these plays
    // reached nothing.
    trow('extension', 'V12', 5000), trow('extension', 'Cobra', 4000),
    // A DERIVED ROW THE CATALOGUE CANNOT PLACE. An album row we do not
    // recognise is KEPT -- it may be a real record nobody told us about -- but
    // a song we cannot place is still a song, so this one is DROPPED rather
    // than charted as an album called "Dracula (with JENNIE)".
    trow('extension', 'Dracula (with JENNIE)', 7777),
  ], { tables: { artist_tracks: CAT } }));

  check(charts.ok === true, 'the read succeeded');
  const byAlbum = Object.fromEntries((charts.albums || []).map(a => [a.album, a.streams]));

  // EVERY SOURCE IS ADDED. 3000 (last.fm's albums) + 1200 (stats.fm's albums)
  // + 9000 (the extension's tracks, its only view). Under the shipped bug this
  // read 3000 and nothing anywhere said so.
  check(byAlbum['PRESS PLAY'] === 13200,
        'every source is added: 3000 + 1200 captured + 9000 derived',
        JSON.stringify(byAlbum));
  // THE PER-ALBUM HALF. Last.fm's own track titles saw more of DEADLINE than
  // its album strings did, so DEADLINE takes 7000 -- while PRESS PLAY above
  // keeps 3000 from the other view of the SAME source, in the same request.
  check(byAlbum['DEADLINE'] === 7000,
        'and one source can use a different view per record (DEADLINE 7000, PRESS PLAY 3000)',
        JSON.stringify(byAlbum));
  // THE DIRECTION THAT INFLATES A FAN'S OWN FIGURE: adding a source's two views
  // together counts it twice (3000 + 900 + 1200 + 9000 = 14100 on PRESS PLAY).
  check(byAlbum['PRESS PLAY'] !== 14100,
        'and a source is never counted on both of its views at once',
        String(byAlbum['PRESS PLAY']));

  const shp = charts.coverage?.albumShape || {};
  check(shp.bySource && shp.bySource.lastfm?.albumsFromTracks === 1
        && shp.bySource.lastfm?.albums === 2,
        'last.fm won one of its two records from tracks and one from albums',
        JSON.stringify(shp.bySource));
  check(shp.bySource && shp.bySource.extension?.albumsFromTracks === 1,
        'and the extension won its only record from tracks (it has no other view)',
        JSON.stringify(shp.bySource));

  check(!('Dracula (with JENNIE)' in byAlbum) && !("Ain't In LA" in byAlbum),
        'a song the catalogue cannot place is not charted as an album',
        JSON.stringify(Object.keys(byAlbum)));
  check(shp.derivedDropped === 2 && shp.derivedDroppedPlays === 12777,
        'and each is reported as a DERIVED drop with its cost, not as droppedSingles',
        JSON.stringify({ placed: shp.derivedPlaced, dropped: shp.derivedDropped,
                         plays: shp.derivedDroppedPlays, singles: shp.droppedSingles }));
  // `deduped` must still mean "two SPELLINGS of one record met", not "two
  // sources reported the same name". Last.fm and Stats.fm both naming PRESS
  // PLAY is the ordinary case and has to cost nothing here, or the counter that
  // flags a new spelling reads in the hundreds and stops being read.
  check(shp.deduped === 0,
        'and an ordinary cross-source match is not reported as a spelling dedup',
        JSON.stringify({ deduped: shp.deduped, dedupedPlays: shp.dedupedPlays }));
}

// ── 24b. A TRACK ROW IS NEVER READ AS A RELEASE ─────────────────────────────
// `CLICK` is both a song and a release in the real catalogue. For a kind='album'
// row that name means the record; for a kind='track' row it means the song, and
// taking the release branch for a derived row charts the song as its own album
// -- a figure that looks entirely reasonable and is the wrong thing.
{
  console.log('\n--- 24b. a derived row is a song, never a release');
  const CAT = [
    { album: 'ME', name: 'CLICK' }, { album: 'ME', name: 'earthquake' },
    // CLICK also exists as its own release, with two entries, so
    // shape.releases knows the name.
    { album: 'CLICK', name: 'CLICK' }, { album: 'CLICK', name: 'CLICK (Sped Up)' },
  ];
  const trow = (source, track, plays) =>
    row({ kind: 'track', source, artist: 'JISOO', track, album: '', plays });
  __resetArtMemos();
  const charts = await scrobbleCharts(sbWith([trow('extension', 'CLICK', 600)],
    { tables: { artist_tracks: CAT } }));
  const shp = charts.coverage?.albumShape || {};
  const byAlbum = Object.fromEntries((charts.albums || []).map(a => [a.album, a.streams]));
  // It must have gone down the SONG path, which is what derivedPlaced counts.
  // keptKnown is the release branch, and a derived row must never reach it.
  check(shp.derivedPlaced === 1 && shp.keptKnown === 0,
        'the derived row took the song path, not the release path',
        JSON.stringify({ placed: shp.derivedPlaced, keptKnown: shp.keptKnown }));
  // AND WHICH RECORD IT LANDED ON, which is the half that was missing. Asking
  // only whether it was PLACED passes when it is placed on the wrong one -- so
  // the mutation that checks `releases` before songAlbum, reinstating exactly
  // the trap this section exists for, failed nothing.
  check(byAlbum['ME'] === 600 && !('CLICK' in byAlbum),
        'and it landed on ME, the record it is a song on -- not on CLICK',
        JSON.stringify(byAlbum));
}

// ── 24c. THE REAL FALLEN ANGEL NUMBERS, END TO END ──────────────────────────
// Reported 2026-12-31 and NOT closed by reasoning: the live chart reads 8,898
// where the captured and derived figures imply ~16,700. Every row below is the
// measured production data (2026_12_probe_fallen_angel.sql, one fan), fed
// through the real rule, so the answer is either "the rule produces 8,898 and
// here is where" or "the rule produces 16,700 and the live difference is in the
// data". Guessing between those two is what this section exists to stop.
{
  console.log('\n--- 24c. the real Fallen Angel rows, end to end');
  const CAT = [
    // The catalogue holds the EP with TWO of its three tracks: the lead single
    // keeps the single's name and never joined it.
    { album: 'Fallen Angel', name: 'Fallen Angel' },
    { album: 'Fallen Angel', name: 'Heaven' },
    { album: 'Less than a Lover', name: 'Less Than a Lover' },
  ];
  const t = (source, track, plays) =>
    row({ kind: 'track', source, artist: 'Jennie', track, album: '', plays });
  const al = (source, album, plays) =>
    row({ kind: 'album', source, artist: 'Jennie', album, track: '', plays });

  __resetArtMemos();
  // iTunes places the lead single on the EP, which is what the live run does:
  // `Less than a Lover` is absent from droppedTop.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ results: [
    { trackName: 'Less Than a Lover', artistName: 'JENNIE',
      collectionName: 'Fallen Angel - EP' },
  ] }) });
  let charts;
  try {
    charts = await scrobbleCharts(sbWith([
      al('lastfm', 'Fallen Angel', 3426), al('lastfm', 'Less than a Lover', 1670),
      t('lastfm', 'Fallen Angel', 2298), t('lastfm', 'Heaven', 489),
      t('lastfm', 'Less Than a Lover', 2309),
      t('extension', 'Fallen Angel', 6910), t('extension', 'Heaven', 1088),
      t('extension', 'Less Than a Lover', 1807),
      t('statsfm', 'Fallen Angel', 922), t('statsfm', 'Heaven', 248),
      t('statsfm', 'Less Than a Lover', 658),
      // THE TITLE TRACK UNDER A LONGER RELEASE NAME. Scrobblers report
      // `Power Trip (from GTAVI: The Album)` and `Sun Showers (From "...")`
      // for the same recording, so the loose key has to reach the record too.
      // Without a row of this shape the mutation that drops the loose branch
      // is a no-op and reports as caught.
      t('chartsfy', 'Fallen Angel (from the EP)', 500),
    ], { tables: { artist_tracks: CAT } }));
  } finally { globalThis.fetch = realFetch; }

  const byAlbum = Object.fromEntries((charts.albums || []).map(a => [a.album, a.streams]));
  const shp = charts.coverage?.albumShape || {};
  // last.fm: max(captured 3426+1670, derived 2298+489+2309) = 5096 either way.
  // extension: 6910+1088+1807 = 9805. stats.fm: 922+248+658 = 1828.
  check(byAlbum['Fallen Angel'] === 5096 + 9805 + 1828 + 500,
        'the EP carries every source, lead and title track included (5096+9805+1828+500)',
        JSON.stringify({ chart: byAlbum, bySource: shp.bySource,
                         dropped: shp.droppedTop }));
  check(!('Less than a Lover' in byAlbum),
        'and the lead single is not charted as a record of its own',
        JSON.stringify(Object.keys(byAlbum)));
}

console.log(`\n${fails ? `FAILURES: ${fails}` : 'All correct.'}`);
process.exit(fails ? 1 : 0);
