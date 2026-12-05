// THE WRAPPED'S TRACK→ARTIST MAP MUST NOT DRIFT FROM TRACKS.
//
// Run: node .github/scripts/test_wrapped_artists.mjs
//
// api/wrapped.js needs to know which artist each campaign track belongs to, to
// split a fan's own plays by member. user_daily_counts has a column per track
// and no artist anywhere, so the mapping has to live somewhere — and a
// hand-kept copy of a track list is the single most repeated failure in this
// repo. The `*_all` sums that stopped at `lwm`. The MILESTONE_TRACK_IDS banner.
// goal-history summing four tracks against a twenty-track bar. The Last.fm
// per-track fetch that had to be edited in lockstep on every release.
//
// Every one of those was silent. A song missing from TRACK_ARTIST does not
// throw — it just stops counting toward a member's total, and the member's
// number is still a plausible number.
//
// So the list is checked against the one that actually decides what counts:
// TRACKS in api/cron-scrobbles.js, parsed from the source rather than
// imported, because that module cannot be loaded without its npm deps.
import { readFileSync } from 'node:fs';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const check = (c, m, d = '') => {
  if (c) console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
  else { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); }
};

const cron    = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
const wrapped = readFileSync(root + 'api/wrapped.js', 'utf8');

// ── parse TRACKS ────────────────────────────────────────────────────────
// Entries look like: { id: 'jump', artist: 'BLACKPINK', track: 'JUMP' }
const tracks = [...cron.matchAll(/\{\s*id:\s*'([a-z0-9]+)'\s*,\s*artist:\s*'([^']*)'/g)]
  .map(m => ({ id: m[1], artist: m[2] }));
check(tracks.length >= 20, 'TRACKS parsed out of cron-scrobbles.js', `${tracks.length} entries`);
if (tracks.length < 20) { console.log('\nFAILURES: ' + fails); process.exit(1); }

// ── parse TRACK_ARTIST ──────────────────────────────────────────────────
const block = wrapped.match(/const TRACK_ARTIST = \{([\s\S]*?)\n\};/);
check(!!block, 'TRACK_ARTIST found in api/wrapped.js');
if (!block) { console.log('\nFAILURES: ' + fails); process.exit(1); }
const map = {};
for (const m of block[1].matchAll(/([a-z0-9]+):\s*'([^']*)'/g)) map[m[1]] = m[2];
check(Object.keys(map).length >= 20, 'and parsed', `${Object.keys(map).length} entries`);

// ── 1. every tracked song has an artist here ────────────────────────────
console.log('\n--- 1. nothing in TRACKS is missing from the map');
{
  const missing = tracks.filter(t => !(t.id in map)).map(t => t.id);
  check(missing.length === 0,
        'every campaign track is credited to an artist',
        missing.length ? `MISSING: ${missing.join(', ')} — add them to TRACK_ARTIST` : 'all present');
}

// ── 2. nothing invented ─────────────────────────────────────────────────
console.log('\n--- 2. the map invents no songs');
{
  const ids = new Set(tracks.map(t => t.id));
  const extra = Object.keys(map).filter(k => !ids.has(k));
  check(extra.length === 0, 'no id here is absent from TRACKS',
        extra.length ? `UNKNOWN: ${extra.join(', ')}` : 'none');
}

// ── 3. the credits agree ────────────────────────────────────────────────
console.log('\n--- 3. and they are credited to the same artist');
{
  // Compared case-insensitively and NFC-normalised. The two files spell the
  // same person differently on purpose in places ('ROSÉ' vs 'Rosé', 'Jennie'
  // vs 'JENNIE'), because the cron's strings have to match what Last.fm
  // returns while this map is only ever used as a display label. What must
  // not differ is WHO.
  const norm = (x) => String(x || '').normalize('NFC').toLowerCase().trim();
  const wrong = tracks.filter(t => norm(map[t.id]) !== norm(t.artist))
    .map(t => `${t.id}: TRACKS says ${t.artist}, map says ${map[t.id]}`);
  check(wrong.length === 0, 'every credit matches', wrong.join(' | ') || 'all agree');
}

// ── 4. the five, and only the five ──────────────────────────────────────
console.log('\n--- 4. the map names the group and the four members, nobody else');
{
  const norm = (x) => String(x || '').normalize('NFC').toUpperCase().trim();
  const who = [...new Set(Object.values(map).map(norm))].sort();
  const want = ['BLACKPINK', 'JENNIE', 'JISOO', 'LISA', 'ROSÉ'].map(norm).sort();
  check(JSON.stringify(who) === JSON.stringify(want),
        'exactly BLACKPINK, JENNIE, JISOO, LISA, ROSÉ', who.join(', '));
}

// ── 5. the split function is actually wired ─────────────────────────────
console.log('\n--- 5. the map is used, not merely declared');
{
  // A file that declares TRACK_ARTIST and never reads it passes every check
  // above while splitting nothing — the "no-op patch reports as a passing
  // mutation" trap, one level up. So the call site is asserted in source.
  check(/function artistSplit\(/.test(wrapped), 'artistSplit exists');
  check(/TRACK_ARTIST\[id\]/.test(wrapped), 'and reads TRACK_ARTIST');
  check(/artists:\s*artistSplit\(mine\.totals\)/.test(wrapped),
        'and the personal payload calls it');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
