// THE ART AND BADGE LISTS MUST NOT DRIFT FROM THE PAGE.
//
// Run: node .github/scripts/test_wrapped_art.mjs
//
// Two lists now exist server-side that are copies of something in
// index.html, and both fail SILENTLY when a release is added to one and not
// the other:
//
//   · api/artwork.js TRACKS — a cover that is simply never resolved. The row
//     still renders, with an empty sleeve, and nothing anywhere says the id
//     was unknown.
//   · api/wrapped.js SPECIAL_BADGE_FLAGS — an Early Supporter badge that is
//     never counted. The community ranking is one row shorter than it should
//     be, which is indistinguishable from a campaign nobody pre-saved.
//
// This repo's hand-kept track lists have drifted five separate times (the
// `*_all` sums that stopped at `lwm`, MILESTONE_TRACK_IDS, goal-history's
// four tracks against the live bar's twenty, the per-track Last.fm list, the
// voting eligibility sums that stopped at `sunshowers`). Every one of them
// was a second copy of a list with nothing comparing it to the first.
import { readFileSync } from 'node:fs';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const check = (c, m, d = '') => {
  if (c) console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
  else { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); }
};

const page    = readFileSync(root + 'index.html', 'utf8');
const artwork = readFileSync(root + 'api/artwork.js', 'utf8');
const wrapped = readFileSync(root + 'api/wrapped.js', 'utf8');

// ── 1. every tracked song can get a cover ───────────────────────────────
console.log('\n--- 1. api/artwork.js knows every song index.html tracks');
{
  // TRACKS is parsed out of the page rather than listed here, so this test
  // cannot drift either. A hand-written expected list is the same bug one
  // level up.
  const block = page.slice(page.indexOf('\nconst TRACKS = ['));
  const body  = block.slice(0, block.indexOf('\n];'));
  const trackIds = [...body.matchAll(/\bid:\s*'([a-z0-9]+)'/g)].map(m => m[1]);
  check(trackIds.length >= 18, 'the page\'s TRACKS parsed', `${trackIds.length} songs`);

  // THE UNION OF TWO LISTS, because since 2026-12-15 they are two different
  // things. TRACKS is what a fan's plays count toward (badges, the daily
  // goal); SPOTIFY_TRACKS is the stream-count targets on /streams. Every
  // target was on both until FLOWER, SOLO, toxic till the end and Rockstar
  // were added as targets only -- and each of those still needs a cover,
  // because its share card draws one. Comparing against the badge list alone
  // would now demand that artwork.js DROP four entries whose absence is a
  // blank sleeve.
  const spBlock = page.slice(page.indexOf('\nconst SPOTIFY_TRACKS = ['));
  const spIds = [...spBlock.slice(0, spBlock.indexOf('\n];'))
    .matchAll(/\bid:\s*'([a-z0-9]+)'/g)].map(m => m[1]);
  check(spIds.length >= 4, 'and the page\'s SPOTIFY_TRACKS', `${spIds.length} targets`);
  const pageIds = [...new Set([...trackIds, ...spIds])];

  const artBlock = artwork.slice(artwork.indexOf('const TRACKS = {'));
  const artIds = [...artBlock.slice(0, artBlock.indexOf('\n};'))
    .matchAll(/^\s{2}([a-z0-9]+):\s*\{/gm)].map(m => m[1]);
  check(artIds.length >= 18, 'and artwork.js\'s', `${artIds.length} songs`);

  const missing = pageIds.filter(id => !artIds.includes(id));
  check(missing.length === 0, 'every tracked song and every target has an artwork entry',
        missing.length ? `no cover for: ${missing.join(', ')}` : '');

  const extra = artIds.filter(id => !pageIds.includes(id));
  check(extra.length === 0, 'and artwork.js carries nothing the page does not',
        extra.join(', '));

  // A Spotify id each, because that is the only lookup that is certainly the
  // right release — the other two match on a title string, and this
  // catalogue has several songs that exist under more than one.
  const withSpotify = [...artBlock.matchAll(/spotify:\s*'([A-Za-z0-9]{22})'/g)].length;
  check(withSpotify === artIds.length, 'each with a 22-character Spotify id',
        `${withSpotify}/${artIds.length}`);

  // Distinct, or two songs share a cover and nobody looks twice.
  const spotifyIds = [...artBlock.matchAll(/spotify:\s*'([A-Za-z0-9]{22})'/g)].map(m => m[1]);
  check(new Set(spotifyIds).size === spotifyIds.length,
        'and no two songs point at the same one');

  // The batch form is what the Wrapped uses; without it the page makes one
  // request per row.
  check(/req\.query\.ids/.test(artwork), 'the batch form exists');
  check(/missing:/.test(artwork),
        'and names the ids it could not resolve rather than leaving a hole');
}

// ── 2. every special badge is counted ───────────────────────────────────
console.log('\n--- 2. api/wrapped.js counts every badge index.html can award');
{
  // The page's badges are defined by SPECIAL_BADGES; each check() closes
  // over one user_metadata flag. Both halves are read from the page.
  const sbBlock = page.slice(page.indexOf('const SPECIAL_BADGES = ['));
  const sbBody  = sbBlock.slice(0, sbBlock.indexOf('\n];'));
  const pageBadgeIds = [...sbBody.matchAll(/\bid:\s*'([a-z0-9-]+)'/g)].map(m => m[1]);
  check(pageBadgeIds.length >= 10, 'the page\'s SPECIAL_BADGES parsed',
        `${pageBadgeIds.length} badges`);

  const flagBlock = wrapped.slice(wrapped.indexOf('const SPECIAL_BADGE_FLAGS = ['));
  const flagBody  = flagBlock.slice(0, flagBlock.indexOf('\n];'));
  const serverIds = [...flagBody.matchAll(/\bid:\s*'([a-z0-9-]+)'/g)].map(m => m[1]);

  const missing = pageBadgeIds.filter(id => !serverIds.includes(id));
  check(missing.length === 0, 'every badge the page awards is counted server-side',
        missing.length ? `never counted: ${missing.join(', ')}` : '');
  const extra = serverIds.filter(id => !pageBadgeIds.includes(id));
  check(extra.length === 0, 'and none is counted that the page cannot award',
        extra.join(', '));

  // The flags themselves: the server reads user_metadata keys, the page
  // writes them. A typo on either side is a badge that is held and never
  // seen, with nothing to show for it.
  const pageFlags   = new Set([...page.matchAll(/user_metadata\?\.([a-z0-9_]+)/g)].map(m => m[1])
    .filter(f => /_early_supporter$|_day_one$/.test(f)));
  const serverFlags = new Set([...flagBody.matchAll(/flag:\s*'([a-z0-9_]+)'/g)].map(m => m[1]));
  const flagsMissing = [...pageFlags].filter(f => !serverFlags.has(f));
  const flagsExtra   = [...serverFlags].filter(f => !pageFlags.has(f));
  check(flagsMissing.length === 0, 'every metadata flag the page sets is read',
        flagsMissing.join(', '));
  check(flagsExtra.length === 0, 'and every flag read is one the page sets',
        flagsExtra.join(', '));
  check(serverFlags.size === serverIds.length, 'one flag per badge, no reuse',
        `${serverFlags.size} flags for ${serverIds.length} badges`);
}

// ── 3. the page renders the badge, not a sentence about it ──────────────
console.log('\n--- 3. a badge is shown as the badge');
{
  check(/function wrStampBadgeRows\(/.test(page), 'stamps render with their tier icon');
  check(/TIER_ICONS\[mult - 1\]/.test(page), 'and the tier is the one actually reached');
  // The icons come from SPECIAL_BADGES itself, so the Wrapped cannot show a
  // different picture from the badges page.
  check(/SPECIAL_BADGES[\s\S]{0,120}\.find\(x => x\.id === id\)/.test(page),
        'and Early Supporter art is taken from SPECIAL_BADGES, not copied');
  check(!/wrSpecialBadgeIcon[\s\S]{0,400}<img src="\//.test(page.slice(page.indexOf('function wrSpecialBadgeIcon'), page.indexOf('function wrSpecialBadgeIcon') + 400)),
        'with no second copy of any badge image path');

  // The sleeve box is drawn even when the image is absent, or the ranking
  // reflows as twenty covers land.
  check(/\.wr-song-art \{[^}]*width: 40px/.test(page), 'the sleeve has a fixed box');
  check(/data-art="/.test(page), 'and every song row carries its id for the fill');
  // Decoration must never be able to take the page down.
  check(/catch \{ \/\* the list reads perfectly well without sleeves/.test(page),
        'and a failed art fetch is swallowed deliberately');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
