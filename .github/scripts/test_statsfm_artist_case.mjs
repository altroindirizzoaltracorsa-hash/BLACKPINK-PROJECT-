// THE STATS.FM MATCHER COMPARES THE ARTIST CASE-INSENSITIVELY.
//
// Run: node .github/scripts/test_statsfm_artist_case.mjs
//
// WHAT WENT WRONG. api/statsfm.js matched the artist with an exact `===`:
//
//     artists.some(a => a.name === t.artist)
//
// Stats.fm spells her **LiSA** — capital L, lowercase i. Every entry in that
// list says 'LISA'. So `'LiSA' === 'LISA'` was false and EVERY LISA TRACK
// READ ZERO on the Stats.fm path, for every fan: Leave With Me, SaWaDiKa,
// all five PRESS PLAY tracks, and Christmas Came Early on release day.
//
// It was invisible for two reasons. The endpoint answers `0`, which is also
// what "this fan never played it" looks like. And the same account's
// BLACKPINK, JENNIE, JISOO and ROSÉ tracks matched Stats.fm's own numbers to
// the digit — JUMP 12, Shut Down 6, DDU-DU 4, GO 3, new trick 11, Power Trip
// 16, Sun Showers 16 — because those four are spelled as we spell them. One
// artist's casing differing is not something anyone spots by eye.
//
// The other three matchers (cron-scrobbles, ingest-scrobble, index.html) all
// lowercase already. This was the only `===` in the four, which is exactly
// why only Stats.fm was affected — and why a parity test across matchers
// would not have caught it either: they agree on titles, not on casing.
//
// `countTracks` is declared INSIDE the request handler and cannot be
// imported, so this drives the rule directly AND asserts in source that the
// filter still uses it. Without the source half, a file that defines a
// case-insensitive helper and never calls it passes every behavioural check
// while counting nothing.

import { readFileSync } from 'node:fs';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const src = readFileSync('api/statsfm.js', 'utf8');

console.log('--- the source no longer compares the artist exactly');
check(!/artists\.some\(\s*a\s*=>\s*a\.name === t\.artist\s*\)/.test(src),
      'the bare `a.name === t.artist` compare is gone');
check(/artists\.some\(\s*a\s*=>\s*same\(/.test(src),
      'the filter calls the case-insensitive helper');
check(/const same = \([^)]*\) => artistExact\([^)]*\)\.toLowerCase\(\) === artistExact\([^)]*\)\.toLowerCase\(\)/.test(src),
      'and that helper lowercases BOTH sides, over NFC');
check(/const artistExact = \([^)]*\) =>[^;]*normalize\('NFC'\)\.trim\(\)/.test(src),
      '`artistExact` normalises to NFC and trims');
check(!/const artistExact = [^;]*toLowerCase/.test(src),
      'and does NOT lowercase — the artist level depends on that');

console.log('--- THE ARTIST LEVEL IS CASE-SENSITIVE ON PURPOSE (tripwire)');
// THIS IS THE OPPOSITE OF THE BUG ABOVE AND IT COST A WRONG COMMIT.
// MEMBER_MAP looked like the same mistake — an exact keyed lookup that misses
// Stats.fm's 'LiSA' — so it was "fixed" case-insensitively. Measured after
// the fact (probe-statsfm-artist.yml, run 47294346312), Stats.fm holds TWO
// records differing only by case and they are DIFFERENT ARTISTS:
//
//   164843 'LISA'  k-pop, no Spotify id, 15,986 of the sampled fan's streams
//    93565 'LiSA'  anime/j-rock + k-pop, and externalIds.spotify carries
//                  BLACKPINK LISA's id AND a second one — her record MERGED
//                  with the unrelated Japanese singer LiSA. 3,251 streams.
//
// So 'LISA' matched her all along; nothing was dropped, and folding 'LiSA' in
// ADDS a stranger's plays to memberPlays.lisa. A merged record cannot be
// split from outside, so no care makes that figure hers.
//
// The per-track matcher is case-insensitive because a TITLE PREFIX has to
// match there as well. Here the name is the only condition, so case is the
// only thing separating two artists. If these checks fail, somebody has made
// the two rules agree — read this before deciding that is an improvement.
// ANCHORED TO THE SEMICOLON. Without the `;` this matched as a prefix, so
// appending `.toLowerCase()` at the call site — which IS the wrong fix being
// re-applied, the one mutation that matters most here — passed every check.
// Caught by mutation-testing the tripwire itself.
check(/const n = artistExact\(item\.artist\?\.name\);/.test(src),
      'the artist-level loop uses artistExact and nothing further',
      'anchored to the semicolon, or a trailing .toLowerCase() slips through');
check(/if \(n === 'BLACKPINK'\)/.test(src),
      "and compares against 'BLACKPINK' with its real casing");
check(/MEMBER_MAP\[artistExact\(display\)\] = id/.test(src),
      'MEMBER_MAP keys are built through artistExact, not hand-written',
      'so no literal in this file has to be in the right Unicode form');
check(!/const MEMBER_MAP = \{\s*'/.test(src),
      'and no literal key is spelled out in the object');
// Requires the EVIDENCE, not the warning. A note saying "on purpose" invites
// the next reader to disagree with it; the two record ids and the probe run
// are what let them check instead, and they are the part worth pinning.
check(/164843/.test(src) && /93565/.test(src),
      'the source names BOTH Stats.fm record ids');
check(/probe-statsfm-artist\.yml/.test(src),
      'and the probe that can re-measure it',
      'a reading of a third party can go stale — name how to retake it');

console.log('--- the rule itself');
// Mirrored from the source above. Kept tiny on purpose: the assertions
// above are what stop this drifting away from what the handler runs.
const artistExact = (x) => String(x || '').normalize('NFC').trim();
const artistKey = (x) => artistExact(x).toLowerCase();
const same = (x, y) => artistKey(x) === artistKey(y);

// An NFC é and an NFD e+combining-acute look identical and are different
// strings. Lowercasing alone does not equate them, so without the NFC step
// a decomposed 'ROSÉ' from Stats.fm would miss exactly as 'LiSA' did.
check(same('ROSÉ', 'ROSÉ'), 'a decomposed ROSÉ matches a composed one',
      'NFC, not just case');
check(artistKey('ROSÉ') === 'rosé', "artistKey('ROSÉ') is the map's key");

// Drive the map construction itself, so the artist-level half is tested
// behaviourally and not only asserted in source.
const MEMBER_MAP = {};
for (const [display, id] of [['JISOO', 'jisoo'], ['LISA', 'lisa'], ['ROSÉ', 'rose'], ['JENNIE', 'jennie']]) {
  MEMBER_MAP[artistExact(display)] = id;
}
check(MEMBER_MAP[artistExact('LISA')] === 'lisa',
      "Stats.fm's own 'LISA' record (164843) still reaches memberPlays.lisa");
check(MEMBER_MAP[artistExact('LiSA')] === undefined,
      "the MERGED 'LiSA' record (93565) does NOT",
      'it holds the Japanese singer too, and cannot be split');
check(MEMBER_MAP[artistExact('Rosé')] === undefined,
      "and 'Rosé' (6327319) does not reach memberPlays.rose either",
      'same shape, different member');
check(MEMBER_MAP[artistExact('ROSÉ')] === 'rose',
      'but a DECOMPOSED ROSÉ does — NFC equates two spellings of one name',
      'which is why normalising is safe where lowercasing is not');
check(MEMBER_MAP[artistExact('BLACKPINK')] === undefined, 'the group is not a member', 'it is counted separately');
check(Object.keys(MEMBER_MAP).length === 4, 'all four members have a key');

check(same('LiSA', 'LISA'), "Stats.fm's 'LiSA' matches our 'LISA'", 'the whole bug');
check(same('BLACKPINK', 'BLACKPINK'), 'an exact spelling still matches');
check(same('Jennie', 'JENNIE'), 'casing never decides a match');
check(same(' LISA ', 'LISA'), 'surrounding whitespace does not decide one either');
check(!same('LALISA', 'LISA'), 'a different artist still does not match');
check(!same('', 'LISA'), 'an empty artist name matches nothing');
check(!same(undefined, 'LISA'), 'a missing artist name does not throw or match');

console.log('--- the title prefix is what keeps this safe');
// There is an unrelated Japanese artist also spelled LiSA. A
// case-insensitive artist compare alone would reach her, so the prefix
// carries the weight: she would need a release whose title starts with one
// of ours before a single play could be miscounted.
check(/name\.startsWith\(t\.prefix\)/.test(src), 'the title prefix check is still there');
check(/isDifferentRecording\(name\)/.test(src), 'and the remix/live exclusion still runs first');

console.log('--- every artist in the list is one Stats.fm could spell differently');
// Not an assertion about their spelling — we cannot know it without asking.
// This just surfaces the list, so the next person reading a zero knows which
// names are in play and that probe-statsfm-title.yml answers it.
const artists = [...src.matchAll(/artist:\s*'([^']+)'/g)].map(m => m[1]);
const uniq = [...new Set(artists)].sort();
check(uniq.length > 0, 'the matcher lists artists', uniq.join(', '));
check(uniq.includes('LISA'), "LISA is among them — Stats.fm returns 'LiSA' for her");

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
