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
const wrappedSrc = readFileSync(root + 'api/wrapped.js', 'utf8');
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
  stubs + strip(wrappedSrc, WRAPPED_IMPORTS, 'api/wrapped.js')
  + '\nexport { scrobbleCharts };\n');

const mod = await import(join(dir, 'wrapped.mjs'));
const { wrCreditedTo, scrobbleCharts } = mod;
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
const sbWith = (rows, opts = {}) => {
  const seen = { tables: [], ranges: [], ors: 0 };
  const api = {
    seen,
    from: (t) => { seen.tables.push(t); return {
      select: () => {
        const q = {
          eq: () => q,
          or: () => { seen.ors++; return q; },
          order: () => q,
          limit: () => q,
          range: (a, b) => {
            seen.ranges.push([a, b]);
            // `endless` hands back a full page forever, which is what a read
            // that cannot terminate looks like from here.
            const slice = opts.endless
              ? rows.slice(0, b - a + 1)
              : rows.slice(a, b + 1);
            return Promise.resolve({ data: slice, error: opts.error || null });
          },
          then: (res) => res({ data: rows, error: opts.error || null }),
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

console.log(`\n${fails ? `FAILURES: ${fails}` : 'All correct.'}`);
process.exit(fails ? 1 : 0);
