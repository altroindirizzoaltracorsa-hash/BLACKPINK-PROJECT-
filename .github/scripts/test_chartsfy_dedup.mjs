#!/usr/bin/env node
// THE CHARTSFY/EXTENSION DEDUP.
//
// Measured 2026-12-27: one Spotify account wired through both routes gave
// Chartsfy 44, extension 40, MATCHED 40 over a settled window -- 100% of the
// extension's plays, median offset 1s, max 6s. Every one was being added into
// todayCounts and weekCounts twice.
//
// THE CHECKS THAT MATTER HERE ARE THE ONES THAT REFUSE TO DROP. Campaign
// streamers run the same playlist on several Spotify accounts at once, and
// those near-simultaneous plays are two REAL streams. A dedup that collapses
// them deletes work a fan did, which is worse than the over-count it fixes --
// an inflated number annoys, a deleted play drives a fan off. So the drop is
// narrowed three ways (same track, tight tolerance, one-to-one) and each
// narrowing has a test whose failure means plays are being destroyed.
//
// Its own file rather than a section of test_chartsfy_cron.mjs, because the
// import surface is different: this drives one pure exported function and does
// not stage the module.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');

// STAGED, because api/cron-scrobbles.js imports npm packages a bare `import`
// of it cannot resolve. CLAUDE.md records five harnesses that threw on load
// for exactly this and reported ZERO FAIL LINES -- a run that tests nothing
// looks, to anything counting failures, like a run that passes. So the strip
// is asserted and a load failure below is a FAILED CHECK, not a dead run.
const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
];
let built = src;
// The staged copy lives in /tmp, so './artist_credit.js' would resolve to
// /tmp/artist_credit.js. Repointed at the real module rather than stubbed:
// it is the project's one artist-credit rule and a stub would make this
// harness assert against a copy of it.
{
  const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!built.includes(__ac)) {
    console.log('FAIL harness: api/cron-scrobbles.js no longer imports artist_credit.js that way.');
    console.log('     Fix this staging rather than letting the file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(__ac, __ac.replace("'./artist_credit.js'", "\"/home/user/BLACKPINK-PROJECT-/api/artist_credit.js\""));
}
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     api/cron-scrobbles.js changed its imports; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}
built = `
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => true;
const Redis = { fromEnv: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
` + built;
const dir = mkdtempSync(join(tmpdir(), 'bu-dedup-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

let dropExtensionTwins = null;
try {
  ({ dropExtensionTwins } = await import(modPath));
} catch (e) {
  console.log('  FAIL IMPORTS: the module loads so the dedup can be driven  (' + (e && e.message) + ')');
  process.exit(1);
}

const fails = [];
const check = (c, m, d) => {
  console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : ''));
  if (!c) fails.push(m);
};
const once = (re, what) => {
  const n = (src.match(re) || []).length;
  check(n === 1, what, `matched ${n}x, expected 1`);
};

const T0 = Date.parse('2026-12-27T08:00:00Z');
const at = (sec, track = 'jump') => ({ playedAt: new Date(T0 + sec * 1000).toISOString(), _t: track });
const idOf = p => p._t === 'none' ? null : p._t;
const ext = obj => new Map(Object.entries(obj).map(([k, v]) => [k, v.map(s => T0 + s * 1000)]));
const TOL = 15000;

console.log('\n§1 the measured case: every play has a twin');
{
  // Four plays, four extension rows a second or two off -- the live shape.
  const plays = [at(0), at(180), at(360), at(540)];
  const r = dropExtensionTwins(plays, ext({ jump: [1, 181, 366, 539] }), idOf, TOL);
  check(r.dropped === 4, 'all four are recognised as duplicates', `dropped ${r.dropped}`);
  check(r.kept.length === 0, 'and none are counted a second time', `kept ${r.kept.length}`);
  check(r.maxOffsetMs === 6000, 'the widest offset it dropped at is reported', `${r.maxOffsetMs}ms`);
}

console.log('\n§2 a different track is never cancelled');
{
  // THE SKIPPER CASE. With it running a play lands every ~90s, so without the
  // track condition a Chartsfy JUMP would happily cancel an extension FLOWER
  // that merely sits nearby.
  const plays = [at(0, 'jump')];
  const r = dropExtensionTwins(plays, ext({ flower: [2] }), idOf, TOL);
  check(r.dropped === 0, 'a nearby play of ANOTHER track does not cancel it', `dropped ${r.dropped}`);
  check(r.kept.length === 1, 'and the real play survives');
}

console.log('\n§3 outside the tolerance, nothing is dropped');
{
  const plays = [at(0)];
  check(dropExtensionTwins(plays, ext({ jump: [16] }), idOf, TOL).dropped === 0,
    'a twin 16s away is outside a 15s tolerance');
  check(dropExtensionTwins(plays, ext({ jump: [14] }), idOf, TOL).dropped === 1,
    'and one 14s away is inside it');
}

console.log('\n§4 ONE TO ONE — one extension row cannot wipe a run of plays');
{
  // THE PARALLEL-ACCOUNTS GUARD. A fan repeating a song, or two accounts in
  // step, produces several plays close together. One extension row is evidence
  // of ONE duplicate; without this, a single row would delete all of them.
  const plays = [at(0), at(1), at(2), at(3)];
  const r = dropExtensionTwins(plays, ext({ jump: [1] }), idOf, TOL);
  check(r.dropped === 1, 'one extension row cancels exactly one play', `dropped ${r.dropped}`);
  check(r.kept.length === 3, 'the other three are kept — they are real plays', `kept ${r.kept.length}`);
}

console.log('\n§5 nearest first — never pair across a wide gap when a tight one exists');
{
  // THE FIRST VERSION OF THIS CHECK COULD NOT FAIL. It fed one extension row
  // and two plays, and since the plays are processed in TIME ORDER the nearest
  // one is reached first anyway -- so first-in-range and nearest-first agreed
  // and the mutation passed against broken code.
  //
  // They diverge only when ONE play has two candidates at different distances
  // and a LATER play needs one of them. Here the play at +0s can pair with the
  // extension row at -14s or the one at +1s:
  //   nearest-first  -> takes +1s (1s apart). The play at +2s then has only
  //                     -14s left, which is 16s away and out of range: KEPT.
  //                     1 dropped, maxOffset 1s.
  //   first-in-range -> takes -14s (the first in the sorted array that is in
  //                     range), freeing +1s for the play at +2s: BOTH dropped,
  //                     maxOffset 14s.
  // So first-in-range deletes a play nearest-first keeps, and reports a 14s
  // offset for what it calls the same event. Both halves are asserted.
  const plays = [at(0), at(2)];
  const r = dropExtensionTwins(plays, ext({ jump: [-14, 1] }), idOf, TOL);
  check(r.dropped === 1, 'the ambiguous pairing drops ONE, not two', `dropped ${r.dropped}`);
  check(r.kept.length === 1 && Date.parse(r.kept[0].playedAt) === T0 + 2000,
    'and the play with no tight twin is kept', r.kept.map(p => p.playedAt).join(','));
  check(r.maxOffsetMs === 1000,
    'and maxOffsetMs reports the tight pair, not the wide one it declined',
    `${r.maxOffsetMs}ms`);
}

console.log('\n§6 an unread or empty extension side changes nothing');
{
  check(dropExtensionTwins([at(0)], null, idOf, TOL).dropped === 0,
    'unread (null) drops nothing — a failed read must not delete plays');
  check(dropExtensionTwins([at(0)], new Map(), idOf, TOL).dropped === 0,
    'and an empty map drops nothing');
  check(dropExtensionTwins([at(0)], ext({ jump: [] }), idOf, TOL).dropped === 0,
    'and a track with no rows drops nothing');

  // AND UNREAD MUST REACH HERE AS null, NOT AS AN EMPTY MAP. Both drop
  // nothing, so no behavioural check can tell them apart -- but an empty map
  // makes `dedupRead` report TRUE for a read that failed, so the run would
  // claim it checked when it did not. Source-asserted because that is the only
  // place the difference exists.
  const fn = src.slice(src.indexOf('async function extensionTimesByTrack'),
                       src.indexOf('export function dropExtensionTwins'));
  check(/if \(error\) return null;/.test(fn), 'a Supabase error returns null (unread), not an empty map');
  check(/catch \{ return null; \}/.test(fn), 'and so does a thrown read');
}

console.log('\n§7 untracked and malformed plays are left alone');
{
  check(dropExtensionTwins([at(0, 'none')], ext({ jump: [0] }), idOf, TOL).dropped === 0,
    'a play that matches no tracked song is not deduped (it is not counted either)');
  const bad = [{ playedAt: 'yesterday', _t: 'jump' }];
  const r = dropExtensionTwins(bad, ext({ jump: [0] }), idOf, TOL);
  check(r.dropped === 0 && r.kept.length === 1,
    'an unparseable timestamp is kept rather than dropped or thrown on');
}

console.log('\n§8 the wiring — behaviour above cannot see any of this');
{
  once(/plays = r\.kept; deduped = r\.dropped;/,
    'the cron actually REPLACES its plays with the deduped list');
  // Before the tally, or the cached day buckets keep the duplicate for ever:
  // `seen` only ever adds, so a play counted once cannot be withdrawn.
  const iDedup = src.indexOf('dropExtensionTwins(plays, extByTrack');
  const iBatch = src.indexOf('const batch = new Map();');
  check(iDedup > 0 && iBatch > 0 && iDedup < iBatch,
    'and does it BEFORE the tally, so a dropped play is never written',
    `dedup@${iDedup} batch@${iBatch}`);

  once(/dedupRead = extByTrack !== null;/,
    'an unread extension side is recorded, not read as "nothing to drop"');
  for (const f of ['deduped: w.deduped', 'dedupMaxOffsetMs: w.dedupMaxOffsetMs', 'dedupRead: w.dedupRead']) {
    check(src.includes(f), `the run reports ${f.split(':')[0]}`);
  }

  // The off switch is an allowlist: CFY_DEDUP=false is truthy in JS, and so is
  // "disabled". A typo must fail to deduping, not to the double count.
  once(/\['0', 'false', 'off', 'no'\]\.includes\(raw\)/,
    'the off switch is an allowlist, so a typo cannot silently restore the double count');
  once(/const CFY_DEDUP_TOL_MS = Math\.max\(0, Math\.min\(120,/,
    'the tolerance is clamped, so an env typo cannot widen it without bound');

  // The extension read is paged. PostgREST caps a select at 1000 and returns a
  // complete-looking result; here that would under-dedup, silently.
  check(/\.range\(off, off \+ PAGE - 1\)/.test(src) && /for \(let off = 0; off < CAP; off \+= PAGE\)/.test(src),
    'the extension read is paged, not left to the PostgREST 1000-row cap');
}

console.log('\n§9 the report — "read 21, DEDUPED 216" shipped on the first live run');
{
  // `playsRead` was `plays.length` AFTER `plays = r.kept`, so the line said we
  // dropped ten times more plays than we read. Both numbers were individually
  // correct and the sentence they formed was impossible, which tells a reader
  // nothing except that one of them is lying. This is the arithmetic the line
  // has to satisfy:
  //     playsRead = counted + skipped + deduped + untracked
  once(/const playsFetched = plays\.length;/,
    'what Chartsfy returned is captured under its own name');
  const iFetched = src.indexOf('const playsFetched = plays.length;');
  const iKept    = src.indexOf('plays = r.kept;');
  check(iFetched > 0 && iKept > 0 && iFetched < iKept,
    'and BEFORE the dedup shortens the list, or it measures the survivors',
    `fetched@${iFetched} kept@${iKept}`);
  once(/playsRead: playsFetched,/,
    'so the figure the others are subtracted from is the one reported');
  check(!/playsRead: plays\.length/.test(src),
    'and the post-dedup length is not reported as "read"');

  // A WIDEST OFFSET MEANS NOTHING WITHOUT THE BUDGET IT SPENT. The live run
  // read 13s, which is either comfortable or two seconds from the edge
  // depending on a constant the log did not carry -- so a reader tuning
  // CFY_DEDUP_TOL_S would use whichever number they remembered. That is this
  // repo's recorded-in-two-places fault, in the one line built to tune it.
  once(/dedupTolMs: CFY_DEDUP_TOL_MS,/,
    'the tolerance travels with the offset it is judged against');
  check(src.includes('dedupTolMs: w.dedupTolMs'),
    'and reaches the run report, not just the window object');

  const wf = readFileSync(new URL('../workflows/refresh-scrobbles.yml', import.meta.url), 'utf8');
  const line = (wf.match(/^.*CHARTSFY WINDOW.*$/m) || [''])[0];
  check(/dedupTolMs/.test(line) && !/\b15000\b/.test(line),
    'and the log line prints it beside the offset, with no literal to drift',
    /\b15000\b/.test(line) ? 'the line carries a hardcoded 15000' : 'reads the field');
  // The stray paren that printed "widest 9)s)" on the first live run.
  check(!/\/ 1000\)\)s\)/.test(line),
    'and the offset is not printed with the stray paren that shipped');
}

console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nAll correct.');
process.exit(fails.length ? 1 : 0);
