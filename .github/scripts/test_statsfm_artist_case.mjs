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
check(/const same = \([^)]*\) =>[^;]*toLowerCase\(\)[^;]*===[^;]*toLowerCase\(\)/.test(src),
      'and that helper lowercases BOTH sides');

console.log('--- the rule itself');
// Mirrored from the source above. Kept tiny on purpose: the assertions
// above are what stop this drifting away from what the handler runs.
const same = (x, y) => String(x || '').trim().toLowerCase() === String(y || '').trim().toLowerCase();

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
