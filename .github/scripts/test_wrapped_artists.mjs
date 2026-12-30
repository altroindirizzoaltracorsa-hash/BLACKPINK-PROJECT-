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
  // AND IT MUST NOT NAME A BLOCKER THAT IS OVER. Both sentences said Last.fm's
  // API was paused for us; Pro was bought 2026-12-29 and the charts ship, so
  // these now render only for a fan whose scrobbler we could not READ -- and
  // blaming an ended outage sends the one person who can fix it off to wait.
  // Matched on the claim, not on the wording, so the copy can still be reworded.
  const wait = (page.match(/const WR_WAITING_(?:ALBUMS|MEMBERS)\s*=[\s\S]*?;/g) || []).join('\n');
  check(wait.length > 200, 'precondition: both waiting strings were found',
        `${wait.length} chars`);
  check(!/\bpaused\b/i.test(wait),
        'and neither waiting string still claims the API is paused',
        (wait.match(/[^.]*\bpaused\b[^.]*\./i) || ['none'])[0].trim().slice(0, 60));
  // A placeholder that renders a 0 is the failure it exists to prevent.
  check(!/wrSoon\([^)]*\b0\b/.test(page), 'and no placeholder shows a zero');
}

// ── 4. the built-ahead layout, and the cell it refuses ──────────────────
console.log('\n--- 4. the artist layout is built ahead of the data');
{
  // Decided 2026-12-05 and built 2026-12-12, so that when a scrobbler opens
  // up this section needs numbers and nothing else. These are source
  // assertions on purpose: wrArtistSection lives inside index.html's inline
  // script and cannot be imported, and test_wrapped_page.mjs drives its
  // BEHAVIOUR in a real browser. Neither half is a superset — the behavioural
  // check cannot see a branch that was deleted, and this cannot see whether
  // anything reached the screen.
  const p = page;
  check(/function wrArtistSection\(/.test(p), 'wrArtistSection exists');
  // ANCHORED ON THE ARGUMENT, NOT ON THE STATEMENT LAYOUT. The first version
  // matched `getElementById('wr-c-soon-members') … wrArtistSection(`, which
  // assumed the call sat on the right of that assignment — and three of these
  // went red the moment the call was hoisted into a variable, on a change
  // that made the code MORE correct. A check that breaks when the code is
  // rearranged is a check on formatting.
  // BOTH PANELS READ `d.artists`, and the personal one reading `y.artists` is
  // the bug this check went stale on. The payload puts `artists` and `albums`
  // at its TOP LEVEL beside `you`, not inside it, so `y.artists` was undefined
  // for every fan and both personal charts showed their waiting card however
  // much that fan had captured. Fixed 2026-12-29; this assertion kept
  // demanding the broken spelling and had been red ever since. So the two
  // calls differ only in the label they pass, which is what `whose` is for.
  const calls = [...p.matchAll(/wrArtistSection\(([a-z]+)\.artists,\s*([^)]*)\)/g)];
  check(calls.length === 2, 'both panels call it', `${calls.length} call sites`);
  check(calls.every(m => m[1] === 'd'),
        'each off the payload\'s own top level, never off `you`',
        calls.map(m => m[1] + '.artists').join(' · '));
  check(new Set(calls.map(m => m[2])).size === 2,
        'and they label whose figures these are differently',
        calls.map(m => m[2]).join(' · '));
  // The waiting card must still be the fallback, not a replaced branch — once
  // per panel.
  check((p.match(/\|\|\s*\n?\s*wrSoon\(/g) || []).length >= 2,
        'with the honest waiting card still behind it, on both panels',
        `${(p.match(/\|\|\s*\n?\s*wrSoon\(/g) || []).length} fallbacks`);
  // THE CLASS AND THE CONTENT COME FROM ONE VALUE. They were computed from
  // two different conditions once — wrArtistSection() for the content and
  // `!d.artists` for the class — and those disagree exactly where the stale
  // catalogue fixture lives: a waiting card rendered inside a container that
  // had just lost the class that styles it. Caught by the browser test, not
  // by reading the diff, so it is pinned here next to the code.
  check(/classList\.toggle\('wr-soon', !cArtists\)/.test(p)
     && /classList\.toggle\('wr-soon', !yArtists\)/.test(p),
        'and the class is toggled off that same value, not off a second condition');

  // THE REFUSED CELL. `artists.members` has no campaign variant, so the
  // track-set toggle can only ever reach the three totals. If a future
  // payload grows one, or the renderer starts reading members out of the
  // selected set, this is the tripwire — re-adding it is four
  // obvious-looking lines that produce a completely reasonable chart.
  check(/artists\.members\b/.test(p) && !/totals[^\n]*\]\s*\.members/.test(p),
        'the member ranking is read whole, never out of the selected track set');
  check(!/_wrArtSet[^\n]*members/.test(p),
        'and the track set never selects the member list', 'no _wrArtSet→members path');
  // The copy is one sentence split across concatenated source lines, so the
  // seams are rejoined before looking — the first version of this check used
  // [^\n]* and failed on code that was correct, which is the "assert the
  // anchor matched before believing a result" rule arriving as a false alarm.
  // No leading \s* : the literals end with their trailing space INSIDE the
  // quotes, so eating it would join "BLACKPINK 4," straight onto "JISOO".
  const joined = p.replace(/'\s*\+\s*'/g, '').replace(/[ \t]+/g, ' ');
  check(/LISA 8, JENNIE 5, BLACKPINK 4, JISOO 3, ROS\u00c9 1/.test(joined),
        'the spread that makes it unfair is written in the copy, not only in a commit');

  // EVERYONE IS NOT THE OTHER TWO ADDED UP. A play counts once in each total
  // and a dual-credit song counts in both members' rows, so both surprises
  // have to be stated where the figures are.
  check(/WR_ART_DEDUP_NOTE\s*=/.test(p) && /added together/i.test(p),
        'the deduped total says it is not the two beneath it');
  check(/WR_ART_MEMBER_NOTE\s*=/.test(p) && /counts for both/i.test(p),
        'and the member list says a dual credit counts twice');
  // DECLARED IS NOT RENDERED. Both checks above pass against a file that
  // defines the constants and never puts them on screen — the same hole as a
  // file declaring isDifferentRecording() and never calling it, which this
  // repo has already shipped once. The mutation that drops the note from the
  // template was caught by the browser test alone; this closes it here too,
  // so the two halves stop depending on each other.
  check(/escapeHtml\(WR_ART_DEDUP_NOTE\)/.test(p), 'and the dedup note is actually rendered');
  check(/escapeHtml\(WR_ART_MEMBER_NOTE\)/.test(p), 'and so is the member note');

  // A PERCENTAGE MUST NAME WHAT IT IS A PERCENTAGE OF — wrRankRows throws
  // without it, so the only way to get this wrong is to pass something that
  // does not describe the rows. The five rows sum to the denominator by
  // construction, which is what "of the five" says.
  check(/wrRankRows\(members, 'plays', 'of the five'\)/.test(p),
        'the ranking names its denominator');

  // The stale catalogue payload used BOTH of these keys with different
  // shapes, and the repo's own fixture still carried one. "Has the key" is
  // not the question.
  check(/Array\.isArray\(artists\)/.test(p),
        'an old flat artists array cannot render the new section');
  check(/function wrScrobbleAlbums\(/.test(p) && /a\.tracks === undefined/.test(p),
        'and a catalogue album row cannot reach wrAlbumCards');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
