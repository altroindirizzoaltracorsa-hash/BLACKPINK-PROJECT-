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
check(/const n = artistExact\(a\.name\);/.test(src),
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

console.log('--- identity comes from the SPOTIFY ID where there is one');
// The name is a label the vendor can get wrong, and did. The Spotify id is
// the key both sides agree on, so it decides first and the name is only a
// fallback for a record carrying no id at all.
check(/MEMBER_BY_SPOTIFY/.test(src), 'the handler maps Spotify artist ids to members');
check(/5L1lO4eRHmJ7a0Q6csE5cT'\]?: 'lisa'|'5L1lO4eRHmJ7a0Q6csE5cT': 'lisa'/.test(src),
      "LISA_ID is in it");
// Anchored INSIDE the FOREIGN_SPOTIFY literal. A bare search for the id
// passed against a mutation that emptied that map, because the id also
// appears in the explanatory comment above it — the prose kept the test green.
check(/FOREIGN_SPOTIFY = \{\s*'0blbVefuxOGltDBa00dspv'/.test(src),
      'and the Japanese LiSA id is NAMED in FOREIGN_SPOTIFY as deliberately not ours',
      'absent would read as not-yet-looked-up');
// THE GUARD ITSELF. The behavioural checks below mirror the rule rather than
// importing it (countTracks and this loop are both inside the handler), so
// they cannot see this branch disappear: neutering it to `if (false)` sent
// the merged record straight down the trusted path and failed nothing.
check(/if \(mine\.length && alien\.length\) \{/.test(src),
      'a record holding one of ours AND a foreign id is set aside',
      'this branch IS the fix — mirrored tests cannot detect its removal');
check(/mergedRecords\.push\(/.test(src) && /continue;/.test(src),
      'and it is recorded and skipped, not fallen through');
// THE THREE VERIFIED DUPLICATES. BLACKPINK, JENNIE and ROSÉ each carry a
// second Spotify id that resolves to the SAME artist, so "has an id I don't
// recognise" would have condemned the group and two members next to the one
// real merge. Each must be present or they fall off the trusted path.
for (const [id, who] of [['2CRHmeDQ6WBHh49Q13wLgu', 'BLACKPINK'],
                         ['24f9YAxoloZseZHLz4iwrz', 'JENNIE'],
                         ['5w3DbhjT2puejcmZa2Eejn', 'ROSÉ']]) {
  check(src.includes(id), `${who}'s verified duplicate id is in the map`,
        'without it, that record reads as merged and stops counting');
}

// Drive the rule itself against the records the probe actually measured.
const BY_SPOTIFY = Object.fromEntries([
  ['41MozSoPIsD1dJM0CLPjZF', 'blackpink'], ['2CRHmeDQ6WBHh49Q13wLgu', 'blackpink'],
  ['6UZ0ba50XreR4TM8u322gs', 'jisoo'],
  ['250b0Wlc5Vk0CoUsaCY84M', 'jennie'], ['24f9YAxoloZseZHLz4iwrz', 'jennie'],
  ['3eVa5w3URK5duf6eyVDbu9', 'rose'], ['5w3DbhjT2puejcmZa2Eejn', 'rose'],
  ['5L1lO4eRHmJ7a0Q6csE5cT', 'lisa'],
]);
function attribute(records) {
  const out = { blackpink: 0, jisoo: 0, jennie: 0, rose: 0, lisa: 0 }, merged = [];
  for (const r of records) {
    const sids = r.sids || [];
    const mine = [...new Set(sids.map(s => BY_SPOTIFY[s]).filter(Boolean))];
    const alien = sids.filter(s => !BY_SPOTIFY[s]);
    if (mine.length && alien.length) { merged.push(r); continue; }
    if (mine.length === 1) { out[mine[0]] += r.streams; continue; }
    if (!sids.length) {
      const n = artistExact(r.name);
      if (n === 'BLACKPINK') out.blackpink += r.streams;
      else if (MEMBER_MAP[n]) out[MEMBER_MAP[n]] += r.streams;
    }
  }
  return { out, merged };
}
// Exactly the sampled fan's records, from probe-statsfm-artist.yml run 47296482898.
const { out, merged } = attribute([
  { name: 'BLACKPINK', streams: 198465, sids: ['41MozSoPIsD1dJM0CLPjZF', '2CRHmeDQ6WBHh49Q13wLgu'] },
  { name: 'JISOO',     streams: 23792,  sids: ['6UZ0ba50XreR4TM8u322gs'] },
  { name: 'JENNIE',    streams: 16232,  sids: ['24f9YAxoloZseZHLz4iwrz', '250b0Wlc5Vk0CoUsaCY84M'] },
  { name: 'LISA',      streams: 15986,  sids: [] },
  { name: 'ROSÉ', streams: 13245,  sids: ['3eVa5w3URK5duf6eyVDbu9', '5w3DbhjT2puejcmZa2Eejn'] },
  { name: 'LiSA',      streams: 3253,   sids: ['5L1lO4eRHmJ7a0Q6csE5cT', '0blbVefuxOGltDBa00dspv'] },
  { name: 'Rosé', streams: 809,    sids: [] },
  { name: 'Annalisa',  streams: 216,    sids: ['0EqkKYDK9EkKY5N7zU3FPv'] },
]);
check(out.blackpink === 198465, 'the group keeps its full aggregate', 'two ids, both verified ours');
check(out.jennie === 16232, 'JENNIE keeps hers despite a duplicate id');
check(out.rose === 13245, 'ROSÉ keeps hers despite a duplicate id');
check(out.jisoo === 23792, 'JISOO, one clean id');
check(out.lisa === 15986, 'LISA comes from the id-less record, by name');
check(merged.length === 1 && merged[0].name === 'LiSA',
      'the MERGED record is the only one set aside', `${merged[0]?.streams} streams, reported not counted`);
check(out.lisa !== 15986 + 3253, "and its 3,253 are NOT added to hers");
check(/Annalisa/.test(JSON.stringify(out)) === false && out.lisa === 15986,
      'an unrelated artist with a known-to-us-unknown id contributes nothing');
check(/mergedArtistRecords/.test(src), 'the response reports the set-aside record',
      'a short figure must say why');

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
