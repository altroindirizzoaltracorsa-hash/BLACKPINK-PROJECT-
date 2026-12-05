// A CAMPAIGN-TRACK ARTIST SPLIT MUST NOT COME BACK.
//
// Run: node .github/scripts/test_wrapped_artists.mjs
//
// This file used to check that a TRACK_ARTIST map in api/wrapped.js agreed
// with TRACKS in api/cron-scrobbles.js. The map was removed, and this is now
// the tripwire against re-adding it — because re-adding it is the obvious
// thing to do, it takes about four lines, and the result looks completely
// reasonable.
//
// WHY IT IS WRONG. user_daily_counts holds only the 21 campaign tracks, and
// they are not spread evenly across the five:
//
//     LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1
//
// So a member ranking built from them puts ROSÉ last for having one tracked
// song, not for anything a fan played. It shipped once, on the personal
// panel, under the heading "Your artist of the year" — correct arithmetic
// labelled as something it was not. Same shape as a BORN PINK album figure
// built from the one campaign track on it.
//
// WHAT WOULD BE RIGHT: per-member totals from each fan's scrobbler, which
// count every BLACKPINK song. Last.fm has them for 182 fans (Pro-gated);
// Stats.fm for 47 (its LISA record carries two Spotify artist ids, so hers is
// not trustworthy). Until one clears, the page shows the section as waiting.
//
// So this test passes only while the section is HONESTLY EMPTY, and fails
// both if the split returns and if the placeholder quietly disappears.
import { readFileSync } from 'node:fs';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const check = (c, m, d = '') => {
  if (c) console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
  else { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); }
};

const api  = readFileSync(root + 'api/wrapped.js', 'utf8');
const page = readFileSync(root + 'index.html', 'utf8');
const code = (t) => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── 1. the split is gone ────────────────────────────────────────────────
console.log('\n--- 1. no artist split is computed from the campaign tracks');
{
  const a = code(api);
  check(!/const TRACK_ARTIST\s*=/.test(a),
        'no TRACK_ARTIST map in api/wrapped.js');
  check(!/function artistSplit\s*\(/.test(a),
        'no artistSplit()');
  check(!/artists:\s*artistSplit/.test(a),
        'and the personal payload does not send one');
  // Any map from a campaign id to a member name is the same thing under
  // another name, so the shape is checked rather than the identifier.
  const mapLike = /\b(jump|ddududu|shutdown|sawadika)\s*:\s*['"](BLACKPINK|LISA|JENNIE|JISOO|ROS)/i.test(a);
  check(!mapLike, 'and no map from a track id to a member under another name');
}

// ── 2. no Spotify catalogue figures at all ──────────────────────────────
console.log('\n--- 2. the page carries no Spotify catalogue data');
{
  // Decided 2026-12-05: "everything should be based on scrobbles, not on
  // spotify data. that's the whole point of it being a blinks united
  // wrapped, not a spotify wrapped: is what we did."
  //
  // Those sections produced nearly every misreading this page had — a
  // 191,450,381 beside a 1,279,235 community total — and each was answered
  // with a bigger label until the labels ran out. The second reason is
  // better: scoped to six months a catalogue total reads as WRONG, not
  // partial. BORN PINK gained 102M against a lifetime 3.58B.
  const a = code(api);
  check(!/artist_daily_stats/.test(a), 'api/wrapped.js does not read artist_daily_stats');
  check(!/track_daily_stats/.test(a),  'nor track_daily_stats');
  check(!/function (artistSpans|albumSpans)/.test(a), 'and neither span function remains');
  check(!/worldwide, not us/i.test(page), 'the page has no "worldwide" section left');
  // The renderers survive for the scrobble versions; they must not be
  // pointed back at catalogue data.
  check(/Do NOT point either of them/i.test(page),
        'the kept renderers carry the warning against reusing them for Spotify data');
}

// ── 3. the sections exist, and say they are waiting ─────────────────────
console.log('\n--- 3. the empty sections are honest, not blank');
{
  for (const id of ['wr-c-soon-members', 'wr-y-soon-members', 'wr-c-soon-albums', 'wr-y-soon-albums']) {
    check(page.includes(`id="${id}"`), `${id} exists on the page`);
  }
  check(/function wrSoon\(/.test(page), 'and a placeholder renderer fills them');
  // The reason has to be ON the page, not only in a commit message.
  check(/WR_WAITING_MEMBERS\s*=/.test(page) && /one tracked song/i.test(page),
        'the member placeholder explains the ROSÉ distortion in the copy');
  check(/WR_WAITING_ALBUMS\s*=/.test(page) && /scrobbler/i.test(page),
        'and the album placeholder names what it is waiting for');
  // A placeholder that renders a 0 is the failure it exists to prevent.
  check(!/wrSoon\([^)]*\b0\b/.test(page), 'and no placeholder shows a zero');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
