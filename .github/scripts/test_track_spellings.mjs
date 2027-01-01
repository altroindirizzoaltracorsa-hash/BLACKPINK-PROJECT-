// ONE SONG FILED UNDER SEVERAL LAST.FM TRACKS MUST BE SUMMED — ONCE EACH.
//
// Run: node .github/scripts/test_track_spellings.mjs
//
// WHAT WENT WRONG, reported 2026-11-29 as fans' Power Trip counts looking low.
// Last.fm files a song under (artist, title), and Power Trip exists four times
// because the song shipped as two Spotify releases with different credits:
//
//   Jennie                      / Power Trip                         114,938
//   Jennie                      / Power Trip (from GTAVI: The Album)  83,925
//   JENNIE, Grand Theft Auto VI / Power Trip (from GTAVI: The Album)   11,811
//   JENNIE, Grand Theft Auto VI / Power Trip                               1
//
// The all-time figure asked for the bare title only and saw 114,938 of
// 210,675 plays — a 46% undercount, ~12,000 listeners invisible. The day and
// week counts were always right, because trackKey() strips the parenthetical
// and the artist compare is `includes`.
//
// THE DANGEROUS HALF IS THE FIX, NOT THE BUG. Last.fm AUTOCORRECTS: asking for
// 'pOwEr tRiP' returns name='Power Trip' artist='Jennie' with the same mbid as
// the bare title. So a naive "query every spelling and add them up" counts one
// track twice and INVENTS plays nobody made — turning an undercount into an
// overcount, which is worse because it flatters. Hence the dedup on Last.fm's
// resolved identity, and hence this test exists mostly to pin that.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d) => (c ? ok(m, d) : bad(m, d));

const IMPORTS = [
  "import { Redis } from '@upstash/redis';",
  "import { createClient } from '@supabase/supabase-js';",
  "import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';",
];
const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
for (const line of IMPORTS) {
  if (!src.includes(line)) {
    console.log(`  FAIL harness: expected import not found: ${line}`);
    process.exit(1);
  }
}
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
for (const line of IMPORTS) built = built.replace(line, '');
built = `const Redis = { fromEnv: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }) };
const createClient = () => ({});
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => true;
` + built + `
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
export { fetchTrackPlaysAll, trackSig, TRACKS_SIG };
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-spellings-'));
const modPath = join(dir, 'cron.mjs');
writeFileSync(modPath, built);
process.env.LASTFM_RATE_PER_SEC = '500';
const mod = await import('file://' + modPath);
check(typeof mod.fetchTrackPlaysAll === 'function', 'harness built the real module');

// ── A Last.fm that models the four real tracks, autocorrect included ─────────
// Keyed by the (artist, title) ASKED FOR; the value is what Last.fm RESOLVES
// to, which is the distinction the dedup turns on.
const WORLD = {
  'jennie\u001fpower trip':
    { name: 'Power Trip', artist: 'Jennie', mbid: 'f5bc42eb', plays: 40 },
  // AUTOCORRECT: a different request, the SAME track back.
  'jennie\u001fpower trip stylised':
    { name: 'Power Trip', artist: 'Jennie', mbid: 'f5bc42eb', plays: 40 },
  'jennie\u001fpower trip (from gtavi: the album)':
    { name: 'Power Trip (from GTAVI: The Album)', artist: 'Jennie', mbid: '', plays: 25 },
  'jennie, grand theft auto vi\u001fpower trip (from gtavi: the album)':
    { name: 'Power Trip (from GTAVI: The Album)', artist: 'JENNIE, Grand Theft Auto VI', mbid: '', plays: 7 },
  'jennie, grand theft auto vi\u001fpower trip':
    { name: 'Power Trip', artist: 'JENNIE, Grand Theft Auto VI', mbid: '', plays: 3 },
};
let asked = [];
const fetchFn = async ({ artist, track }) => {
  asked.push(`${artist} — ${track}`);
  const hit = WORLD[`${String(artist).toLowerCase()}\u001f${String(track).toLowerCase()}`];
  if (!hit) { const e = new Error('Track not found'); e.lfmError = 6; throw e; }
  return { track: { name: hit.name, artist: { name: hit.artist }, mbid: hit.mbid,
                    userplaycount: String(hit.plays) } };
};
const reset = () => { asked = []; };

// ── 1. the four real tracks are summed ───────────────────────────────────────
console.log('--- a song filed four times is counted four times over');
{
  reset();
  const t = {
    id: 'powertrip', artist: 'Jennie', track: 'Power Trip',
    also: [
      { artist: 'Jennie',                      track: 'Power Trip (from GTAVI: The Album)' },
      { artist: 'JENNIE, Grand Theft Auto VI', track: 'Power Trip (from GTAVI: The Album)' },
      { artist: 'JENNIE, Grand Theft Auto VI', track: 'Power Trip' },
    ],
  };
  const n = await mod.fetchTrackPlaysAll('alice', t, fetchFn);
  check(n === 40 + 25 + 7 + 3, 'all four variants are added', `${n}, expected 75`);
  check(asked.length === 4, 'one request per variant', `${asked.length}`);
}

// ── 2. AUTOCORRECT MUST NOT DOUBLE COUNT ─────────────────────────────────────
// The failure that would be worse than the bug.
console.log('--- a spelling Last.fm autocorrects onto another is counted ONCE');
{
  reset();
  const t = {
    id: 'powertrip', artist: 'Jennie', track: 'Power Trip',
    also: [{ artist: 'Jennie', track: 'Power Trip Stylised' }],   // same mbid back
  };
  const n = await mod.fetchTrackPlaysAll('alice', t, fetchFn);
  check(n === 40, 'the autocorrected duplicate adds nothing',
        `${n}, expected 40 — ${n === 80 ? 'DOUBLE COUNTED' : 'ok'}`);
  check(asked.length === 2, 'it was still asked (dedup is on the answer, not the question)',
        `${asked.length}`);
}

// ── 2b. and dedup works with no mbid, on resolved artist+name ────────────────
// Three of the four real tracks have no mbid, so an mbid-only dedup would be
// untested by the live data and would silently stop protecting anything.
console.log('--- dedup also holds when Last.fm returns no mbid');
{
  reset();
  const t = {
    id: 'x', artist: 'JENNIE, Grand Theft Auto VI', track: 'Power Trip (from GTAVI: The Album)',
    also: [{ artist: 'jennie, grand theft auto vi', track: 'POWER TRIP (FROM GTAVI: THE ALBUM)' }],
  };
  const n = await mod.fetchTrackPlaysAll('alice', t, fetchFn);
  check(n === 7, 'the same mbid-less track asked twice is counted once',
        `${n}, expected 7`);
}

// ── 3. a track with no `also` is unchanged, and costs one request ────────────
// 19 of the 20 tracks are this case; a regression here would be a 20x cost rise.
console.log('--- a song with one spelling still costs exactly one request');
{
  reset();
  const n = await mod.fetchTrackPlaysAll('alice', { id: 'p', artist: 'Jennie', track: 'Power Trip' }, fetchFn);
  check(n === 40 && asked.length === 1, 'one request, right answer',
        `${n} from ${asked.length} request(s)`);
}

// ── 4. a missing variant is 0, not a thrown refresh ──────────────────────────
// Error 6 on one spelling must not cost the fan the other three — that is the
// error-6 outage (46 of 51 accounts) arriving by a new route.
console.log('--- a variant Last.fm does not have contributes 0 and does not throw');
{
  reset();
  const t = {
    id: 'p', artist: 'Jennie', track: 'Power Trip',
    also: [{ artist: 'Jennie', track: 'Power Trip (nonexistent spelling)' }],
  };
  let threw = null, n = null;
  try { n = await mod.fetchTrackPlaysAll('alice', t, fetchFn); } catch (e) { threw = e; }
  check(threw === null, 'no throw', threw ? threw.message : '');
  check(n === 40, 'and the real variant still counted', `${n}`);
}

// ── 5. `also` IS IN THE CACHE SIGNATURE ──────────────────────────────────────
// Without this, adding a spelling leaves every cached entry valid and an idle
// fan is served the old low figure forever. Exactly how the Sun Showers title
// correction failed to reach the fans who had stopped scrobbling.
console.log('--- adding a spelling invalidates the cached all-time figure');
{
  const bare = { id: 'p', artist: 'Jennie', track: 'Power Trip' };
  const withAlso = { ...bare, also: [{ artist: 'Jennie', track: 'Power Trip (from GTAVI: The Album)' }] };
  check(mod.trackSig(bare) !== mod.trackSig(withAlso),
        'the signature changes when `also` changes',
        `${JSON.stringify(mod.trackSig(bare))} vs ${JSON.stringify(mod.trackSig(withAlso))}`);
  const two = { ...bare, also: [{ artist: 'A', track: 'B' }, { artist: 'C', track: 'D' }] };
  const one = { ...bare, also: [{ artist: 'A', track: 'BC' }, { artist: '', track: 'D' }] };
  check(mod.trackSig(two) !== mod.trackSig(one),
        'and the separator cannot be forged by concatenation');
}

// ── 6. the real TRACKS list carries the Power Trip variants ──────────────────
// The point of the whole exercise; pinned so a future edit of TRACKS cannot
// quietly drop them and restore the 46% undercount.
console.log('--- the shipped TRACKS entry counts the measured Power Trip spellings');
{
  const pt = mod.TRACKS.find(t => t.id === 'powertrip');
  check(!!pt, 'powertrip is in TRACKS');
  const all = pt ? [{ artist: pt.artist, track: pt.track }, ...(pt.also || [])] : [];
  const has = (a, t) => all.some(v => v.artist.toLowerCase() === a && v.track.toLowerCase() === t);
  check(has('jennie', 'power trip'), 'the bare title under Jennie');
  check(has('jennie', 'power trip (from gtavi: the album)'),
        'the suffixed title under Jennie — 83,925 plays, the big miss');
  check(has('jennie, grand theft auto vi', 'power trip (from gtavi: the album)'),
        'the suffixed title under the dual credit — 11,811 plays');
  check(all.length >= 4, 'all four measured variants are listed', `${all.length}`);
}

// ── 7. REMIXES, LIVE CUTS AND VIDEO SCROBBLES STAY OUT ──────────────────────
// A campaign-rules decision, taken deliberately on 2026-11-29 and pinned here
// because the audit prints a ready-to-paste `also:` list that INCLUDES them —
// so the easy mistake is a future paste quietly folding 326,726 remix plays
// into DDU-DU DDU-DU's total. These are different recordings, not spellings.
//
// The asymmetry this leaves is known and intended: trackKey() strips
// parentheticals, so the day/week counts DO include the remixes. Narrowing
// that matcher would lower fans' visible daily numbers, which nobody asked
// for. If that is ever revisited, this test is the place it was decided.
console.log('--- different recordings are not counted as spellings of the song');
{
  const BANNED = [/\bremix\b/i, /\blive\b/i, /\bjp ver\b/i,
                  /music video/i, /performance video/i, /\bsped up\b/i,
                  /\binstrumental\b/i, /\bacoustic\b/i];
  let leaked = 0;
  for (const t of mod.TRACKS) {
    for (const a of (t.also || [])) {
      const hit = BANNED.find(re => re.test(a.track));
      if (hit) { leaked++; bad(`${t.id} counts a different recording`,
                               `${JSON.stringify(a.track)} matched ${hit}`); }
    }
  }
  check(leaked === 0, 'no `also` entry is a remix, live cut or video scrobble',
        `${mod.TRACKS.reduce((n, t) => n + (t.also || []).length, 0)} alternate spellings checked`);

  // And the look-alike hyphen really is the other character. 'DDU‐DU' and
  // 'DDU-DU' are indistinguishable on screen, so a variant typed with the
  // ordinary hyphen would duplicate the primary and match nothing new — the
  // dedup would silently drop it and the recovered plays would never arrive.
  const dd = mod.TRACKS.find(t => t.id === 'ddududu');
  if (dd) {
    const typo = (dd.also || []).find(a => a.track.includes('‐'));
    check(!!typo, 'the U+2010 hyphen variant is present and uses the real codepoint',
          typo ? JSON.stringify(typo.track) : 'MISSING — likely typed with an ordinary hyphen');
    check(!!typo && typo.track !== dd.track,
          'and it differs from the primary spelling');
  }
}

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
