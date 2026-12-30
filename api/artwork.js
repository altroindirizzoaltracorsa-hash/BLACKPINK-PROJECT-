// Cover art for a tracked song.
//
// Three shapes:
//   /api/artwork?id=jump         -> { url }            (the original, unchanged)
//   /api/artwork?ids=jump,go     -> { art: { id: url } }
//   /api/artwork?preview=jump    -> { preview: { id: url } }   30s from iTunes
//
// THE BATCH FORM EXISTS BECAUSE THE WRAPPED NEEDS TWENTY AT ONCE. Twenty
// separate round trips on a page whose whole job is a ranking is twenty
// chances to be slow, and the covers are identical for every reader, so they
// belong in one edge-cached response rather than in each visitor's waterfall.
//
// Resolution order per track: Spotify oEmbed (the exact single cover), then
// Last.fm, then iTunes. Spotify is first because it is the only one that is
// certainly the right RELEASE — Last.fm and iTunes match on a title string
// and will hand back a compilation or a remix sleeve for a song that exists
// several times, which this catalogue is full of.
const LASTFM_KEY = '666b8ef2f3cc360fbc20df275fba2981';

// Every id in index.html's TRACKS, with the Spotify id that page already
// carries. test_wrapped_art.mjs compares the two lists and fails when they
// drift, because a release added there and missed here shows no cover and
// says nothing about it — this repo's hand-kept track lists have drifted five
// separate times, which is why this one is pinned instead of trusted.
const TRACKS = {
  jump:        { spotify: '5H1sKFMzDeMtXwND3V6hRY', artist: 'BLACKPINK', track: 'JUMP' },
  shutdown:    { spotify: '6tCd8bPvYnceDG7W9M1RMk', artist: 'BLACKPINK', track: 'Shut Down' },
  ddududu:     { spotify: '69BIczdH6QMnFx7dsSssN8', artist: 'BLACKPINK', track: 'DDU-DU DDU-DU' },
  go:          { spotify: '0mYa3o6tlUN5HRippmKmwH', artist: 'BLACKPINK', track: 'GO' },
  // TARGETS THAT ARE NOT TRACKED SONGS (added 2026-12-15). The page's badge
  // TRACKS list does not carry these four -- they are stream-count targets,
  // not songs a fan earns badges for -- so test_wrapped_art compares this map
  // against the UNION of that list and SPOTIFY_TRACKS rather than against the
  // badge list alone. Without a cover here their share card draws an empty
  // sleeve and says nothing about why.
  flower:      { spotify: '69CrOS7vEHIrhC2ILyEi0s', artist: 'JISOO',     track: 'FLOWER' },
  solo:        { spotify: '2wVDWtLKXunswWecARNILj', artist: 'JENNIE',    track: 'SOLO' },
  ttte:        { spotify: '1z5ebC9238uGoBgzYyvGpQ', artist: 'ROSÉ',      track: 'toxic till the end' },
  rockstar:    { spotify: '65ZihkVQO3KqPj7ZKxmcev', artist: 'LISA',      track: 'Rockstar' },
  sawadika:    { spotify: '1VWiDyYTrqQhhmnWANWkFa', artist: 'LISA',      track: 'SaWaDiKa' },
  // Caught by test_wrapped_art.mjs on its first run, and worth recording why
  // it was missed: index.html writes this one's URL as a template literal
  // round NEWTRICK_TRACK_ID, so the regex that pulled every other id out of
  // that file skipped it in silence. A list extracted by pattern is only as
  // complete as the pattern, which is the argument for the test rather than
  // for a more careful extraction.
  newtrick:    { spotify: '5GKBPdWbW4RQtx9VkQ6xKO', artist: 'ROSÉ',      track: 'new trick' },
  click:       { spotify: '1zyNO73bPNPC6KBi3raNmZ', artist: 'JISOO',     track: 'CLICK' },
  ltal:        { spotify: '19UnXjpLshSLobPspdyxlD', artist: 'Jennie',    track: 'Less Than a Lover' },
  fallenangel: { spotify: '75QkBCdRc5DGgcyPiVSg4b', artist: 'Jennie',    track: 'Fallen Angel' },
  heaven:      { spotify: '6uhCnqc4Tncn1vqkuGubPO', artist: 'Jennie',    track: 'Heaven' },
  v12:         { spotify: '5Uexd0lzW1yRLgjlUqi3Uc', artist: 'LISA',      track: 'V12' },
  cobra:       { spotify: '6esE3NNWOh6qiQSo4I62Lv', artist: 'LISA',      track: 'Cobra' },
  tarantino:   { spotify: '3bgnrHHwyYRtz3ykzAVImy', artist: 'LISA',      track: 'Tarantino' },
  cutuoff:     { spotify: '4NOZnyEKqujVEhHYobZfrk', artist: 'LISA',      track: 'Cut U Off' },
  sweat:       { spotify: '2dvKssoXPLt3RwTEGCIdGd', artist: 'LISA',      track: 'Sweat' },
  addicted:    { spotify: '0SqDNsDiJyvrbXGsIvt0hN', artist: 'JISOO',     track: 'ADDICTED' },
  sth:         { spotify: '41GdHxKlxBzXZde4io6tbz', artist: 'Jennie',    track: 'Someone to Hold' },
  lwm:         { spotify: '6SDT6lj8sVzFK0o8UI2Y2G', artist: 'LISA',      track: 'Leave With Me' },
  powertrip:   { spotify: '1cyE4XiRueT0ANCp3CuJOK', artist: 'Jennie',    track: 'Power Trip' },
  sunshowers:  { spotify: '43LLlCRgC6fYYqIaXGLmpd', artist: 'JISOO',     track: 'Sun Showers' },
  ccety:       { spotify: '391cyQGBom3dN2oCqE5r62', artist: 'LISA',      track: 'Christmas Came Early' },
};

// Last.fm's "no image" placeholder, which it serves with a 200 and which
// would otherwise be cached for a week as though it were a cover.
const LASTFM_BLANK = '2a96cbd8b46e442fc41c2b86b821562f';

async function resolve(info) {
  // 1. Spotify oEmbed — the exact single cover.
  try {
    const r = await fetch(`https://open.spotify.com/oembed?url=https://open.spotify.com/track/${info.spotify}`);
    if (r.ok) {
      const d = await r.json();
      if (d.thumbnail_url) return d.thumbnail_url;
    }
  } catch { /* fall through */ }

  // 2. Last.fm track.getInfo. Pro-gated since 2026-12-01 for the scrobble
  //    methods; left in because it costs one failed request and will come
  //    back if the key is ever exempted.
  try {
    const url = `https://ws.audioscrobbler.com/2.0/?method=track.getInfo`
      + `&artist=${encodeURIComponent(info.artist)}&track=${encodeURIComponent(info.track)}`
      + `&api_key=${LASTFM_KEY}&format=json`;
    const r = await fetch(url);
    const d = await r.json();
    const imgs = d?.track?.album?.image || [];
    const src = imgs.find(i => i.size === 'extralarge')?.['#text'] || '';
    if (src && !src.includes(LASTFM_BLANK)) return src;
  } catch { /* fall through */ }

  // 3. iTunes Search. Matched on the CREDITED artist rather than on
  //    "BLACKPINK", which is what the first version searched for — it would
  //    have found nothing for any of the sixteen solo tracks added above.
  try {
    const term = `${info.artist} ${info.track}`;
    const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=10`);
    const d = await r.json();
    const want = info.artist.toLowerCase();
    const item = (d.results || []).find(x => (x.artistName || '').toLowerCase().includes(want))
              || (d.results || [])[0];
    if (item?.artworkUrl100) return item.artworkUrl100.replace('100x100bb.jpg', '600x600bb.jpg');
  } catch { /* fall through */ }

  return null;
}

// ── 30-SECOND PREVIEWS ──────────────────────────────────────────────────────
// iTunes hands back `previewUrl` in the SAME song search tier 3 above already
// uses for artwork -- but artwork almost never reaches tier 3, because Spotify
// oEmbed answers first. So this is its own lookup rather than a field plucked
// off a response we already had.
//
// MATCHED ON BOTH NAMES, AND NEVER ON results[0]. A wrong cover is a wrong
// picture; a wrong preview PLAYS A STRANGER'S SONG at a fan, which is the one
// failure here that cannot be mistaken for a loading state. The artwork
// matcher above is allowed its `|| results[0]` fallback for exactly that
// reason and this one is not: no match means no preview, which costs a play
// button and is the recoverable direction.
const pvNorm = (s) => String(s || '')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  // The bracketed release names only -- `Power Trip (from GTAVI: The Album)`
  // is the same recording under a longer title. A ` - Remix` suffix keeps its
  // letters and therefore stops matching, which is the behaviour we want and
  // the same rule trackKey follows in cron-scrobbles.js.
  .replace(/\(.*?\)|\[.*?\]/g, ' ')
  .replace(/[^a-z0-9]+/g, '');

// A DIFFERENT RECORDING IS NOT THE SONG, and here that is stricter than it is
// anywhere else in this repo. `trackKey` strips brackets, so `JUMP (Live)`
// normalises onto `JUMP` and the day/week counters deliberately include it --
// a decision recorded in CLAUDE.md, and the right one for a play count. Out
// loud it is not: a slide reading "your song of the year" that plays a live
// cut is wrong in a way a fan can hear. Inspected on BOTH sides of the strip,
// because `Power Trip (from GTAVI: The Album)` is the same recording under a
// longer release name and must keep matching.
const PV_OTHER = /\b(remix|live|ver|version|instrumental|acapella|acoustic|karaoke|tribute|sped\s*up|slowed|reverb|demo|mix|rehearsal)\b/i;
const pvDifferentRecording = (name) => {
  const s = String(name || '');
  const inBrackets = (s.match(/\((.*?)\)|\[(.*?)\]/g) || []).join(' ');
  // A spaced dash, or `DDU-DU DDU-DU` splits on its own hyphens.
  const afterDash = s.split(/\s+-\s+/).slice(1).join(' ');
  return PV_OTHER.test(inBrackets) || PV_OTHER.test(afterDash);
};

async function resolvePreview(info) {
  try {
    const term = `${info.artist} ${info.track}`;
    const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=15`);
    if (!r.ok) return null;
    const d = await r.json();
    const wantT = pvNorm(info.track);
    const wantA = info.artist.toLowerCase();
    const hit = (d.results || []).find(x =>
      x.previewUrl
      && pvNorm(x.trackName) === wantT
      && !pvDifferentRecording(x.trackName)
      && (x.artistName || '').toLowerCase().includes(wantA));
    return hit?.previewUrl || null;
  } catch { return null; }
}

export default async function handler(req, res) {
  // A week at the edge, a day in the browser. A cover does not change, and
  // the alternative is every visitor paying for three upstream lookups.
  const CACHE = 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400';

  // ── previews ─────────────────────────────────────────────────────
  // Its own shape, not a field bolted onto the art response: the two have
  // different resolvers and different failure modes, and a caller that wants
  // one should not pay an iTunes lookup for the other.
  //   /api/artwork?preview=jump,go -> { preview: { id: url }, missing: [...] }
  const pv = (req.query.preview || '').trim();
  if (pv) {
    const ids = [...new Set(pv.split(',').map(s => s.trim()).filter(s => TRACKS[s]))].slice(0, 40);
    const found = await Promise.all(ids.map(async id => [id, await resolvePreview(TRACKS[id])]));
    const preview = {};
    for (const [id, url] of found) if (url) preview[id] = url;
    res.setHeader('Cache-Control', CACHE);
    // Named, for the same reason `missing` is named below: a song whose
    // preview did not resolve has to be distinguishable from one nobody
    // asked about, or the page cannot tell "no preview" from "not fetched".
    return res.status(200).json({ preview, missing: ids.filter(id => !preview[id]) });
  }

  // ── batch ────────────────────────────────────────────────────────
  const idsParam = (req.query.ids || '').trim();
  if (idsParam) {
    const ids = [...new Set(idsParam.split(',').map(s => s.trim()).filter(s => TRACKS[s]))].slice(0, 40);
    const found = await Promise.all(ids.map(async id => [id, await resolve(TRACKS[id])]));
    const art = {};
    for (const [id, url] of found) if (url) art[id] = url;
    res.setHeader('Cache-Control', CACHE);
    // `missing` is named rather than left as a hole: a cover that silently
    // fails to resolve looks the same as a track nobody asked about.
    return res.status(200).json({ art, missing: ids.filter(id => !art[id]) });
  }

  // ── single (unchanged shape) ─────────────────────────────────────
  const info = TRACKS[req.query.id];
  if (!info) return res.status(400).json({ error: 'Unknown track' });
  const url = await resolve(info);
  if (!url) return res.status(404).json({ error: 'No artwork found' });
  res.setHeader('Cache-Control', CACHE);
  return res.status(200).json({ url });
}
