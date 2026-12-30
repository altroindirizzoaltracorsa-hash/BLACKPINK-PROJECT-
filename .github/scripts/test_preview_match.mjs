// /api/artwork?preview= — the 30-second previews the Recap story plays.
//
// Run: node .github/scripts/test_preview_match.mjs
//
// WHY THIS IS STRICTER THAN THE ARTWORK MATCHER BESIDE IT, which is the whole
// point of the file. The cover resolver is allowed a `|| results[0]` fallback:
// a wrong sleeve is a wrong picture, and a missing one is a blank box. A wrong
// PREVIEW plays a stranger's song at a fan, out loud, and is the one failure
// here that cannot be mistaken for a loading state. So the preview matcher
// requires BOTH the artist and the title and has no fallback at all -- no
// match means no preview, which costs a play button and is recoverable.
//
// iTunes is stubbed. The real responses were checked from a GitHub runner
// first (BLACKPINK/JUMP, JENNIE/Power Trip, BLACKPINK/DDU-DU DDU-DU all
// resolve); this pins the RULE, which is the half that can silently drift.
import handler from '../../api/artwork.js';

let fails = 0;
const ok = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const PREVIEW = 'https://audio-ssl.itunes.apple.com/real.m4a';
const DECOY   = 'https://audio-ssl.itunes.apple.com/decoy.m4a';

// Answer the iTunes search with whatever a case wants. Every other host throws,
// so a resolver that reached for one would fail loudly instead of silently.
let RESULTS = [];
globalThis.fetch = async (url) => {
  if (!String(url).startsWith('https://itunes.apple.com/search')) {
    throw new Error('unexpected host: ' + url);
  }
  return { ok: true, json: async () => ({ results: RESULTS }) };
};

async function askPreview(ids) {
  let body = null, code = 0;
  await handler(
    { query: { preview: ids } },
    { setHeader() {}, status(c) { code = c; return this; }, json(b) { body = b; return this; } },
  );
  return { code, ...body };
}

// ── 1. the straightforward match ───────────────────────────────────────────
console.log('\n1. a result matching artist and title is used');
{
  RESULTS = [{ artistName: 'BLACKPINK', trackName: 'JUMP', previewUrl: PREVIEW }];
  const r = await askPreview('jump');
  check(r.code === 200, 'answers 200', String(r.code));
  check(r.preview?.jump === PREVIEW, 'and hands back the preview URL');
  check((r.missing || []).length === 0, 'with nothing reported missing');
}

// ── 2. NO results[0] FALLBACK ──────────────────────────────────────────────
// The failure that makes this file necessary: iTunes puts covers, knockoffs
// and "in the style of" karaoke tracks above the real song all the time.
console.log('\n2. a near miss is refused rather than played');
{
  RESULTS = [
    { artistName: 'Tribute Band', trackName: 'JUMP', previewUrl: DECOY },
    { artistName: 'Van Halen', trackName: 'Jump', previewUrl: DECOY },
  ];
  const r = await askPreview('jump');
  check(!r.preview?.jump, 'a right title by the wrong artist is not played');
  check((r.missing || []).includes('jump'), 'and the song is named as missing');

  RESULTS = [{ artistName: 'BLACKPINK', trackName: 'Shut Down', previewUrl: DECOY }];
  const r2 = await askPreview('jump');
  check(!r2.preview?.jump, 'nor is the right artist singing a different song');

  RESULTS = [{ artistName: 'BLACKPINK', trackName: 'JUMP' }];
  const r3 = await askPreview('jump');
  check(!r3.preview?.jump, 'nor a perfect match that carries no previewUrl');
}

// ── 3. a different RECORDING is not the song ───────────────────────────────
// `trackKey` in cron-scrobbles.js keeps a dash suffix's letters for exactly
// this reason, and the same rule has to hold here or the story plays a remix
// and calls it the song of the year.
console.log('\n3. remixes and live cuts are different recordings');
{
  // ALL of these are refused, and that is stricter than anywhere else in the
  // repo on purpose. `trackKey` strips brackets, so `JUMP (Live)` normalises
  // onto `JUMP` and the day/week counters deliberately include it -- right for
  // a play count, wrong out loud: a slide reading "your song of the year" that
  // plays a live cut is wrong in a way a fan can hear.
  for (const name of ['JUMP - Remix', 'JUMP (Live)', 'JUMP - Sped Up', 'JUMP (Instrumental)',
                      'JUMP (Acoustic Version)', 'JUMP [Club Mix]', 'JUMP (Karaoke)']) {
    RESULTS = [{ artistName: 'BLACKPINK', trackName: name, previewUrl: DECOY }];
    const r = await askPreview('jump');
    check(!r.preview?.jump, 'refused', name);
  }
  // And the real one is still taken when it is further down the list, which is
  // where iTunes usually puts it once the remixes are in the way.
  RESULTS = [
    { artistName: 'BLACKPINK', trackName: 'JUMP (Live)', previewUrl: DECOY },
    { artistName: 'BLACKPINK', trackName: 'JUMP - Remix', previewUrl: DECOY },
    { artistName: 'BLACKPINK', trackName: 'JUMP', previewUrl: PREVIEW },
  ];
  const r = await askPreview('jump');
  check(r.preview?.jump === PREVIEW, 'and the studio cut is found past them');
}

// ── 4. a bracketed RELEASE name is the same recording ──────────────────────
// The Power Trip case: one song shipped under two credits, and stripping the
// bracket is what recovered 95,737 plays on the Last.fm side.
console.log('\n4. a longer release title is still the song');
{
  RESULTS = [{ artistName: 'JENNIE, Grand Theft Auto VI',
               trackName: 'Power Trip (from GTAVI: The Album)', previewUrl: PREVIEW }];
  const r = await askPreview('powertrip');
  check(r.preview?.powertrip === PREVIEW, 'the suffixed credit resolves');
}

// ── 5. the other shapes are untouched ──────────────────────────────────────
// `preview` is its own branch, so the two older shapes must not have moved.
console.log('\n5. the art shapes still work');
{
  RESULTS = [{ artistName: 'BLACKPINK', trackName: 'JUMP',
               previewUrl: PREVIEW, artworkUrl100: 'https://img/100x100bb.jpg' }];
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('open.spotify.com/oembed')) return { ok: true, json: async () => ({ thumbnail_url: 'https://i.scdn.co/cover.jpg' }) };
    if (u.startsWith('https://itunes.apple.com/search')) return { ok: true, json: async () => ({ results: RESULTS }) };
    throw new Error('nope');
  };
  let body = null;
  await handler({ query: { ids: 'jump,go' } },
    { setHeader() {}, status() { return this; }, json(b) { body = b; return this; } });
  check(body?.art?.jump === 'https://i.scdn.co/cover.jpg', 'the batch art shape is unchanged');
  check(Array.isArray(body?.missing), 'and still names what it could not resolve');
  check(body?.preview === undefined, 'and does NOT carry previews, which cost their own lookup');
}

// ── 6. an unknown id is dropped, not looked up ─────────────────────────────
console.log('\n6. only tracked songs are asked about');
{
  let asked = 0;
  globalThis.fetch = async () => { asked++; return { ok: true, json: async () => ({ results: [] }) }; };
  const r = await askPreview('jump,not-a-song,../../etc/passwd');
  check(asked === 1, 'one lookup, for the one real id', `${asked}`);
  check(!(r.missing || []).includes('not-a-song'), 'and an unknown id is not reported as a missing preview');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
