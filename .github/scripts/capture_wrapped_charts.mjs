/**
 * Capture each fan's per-artist and per-album play counts for the Wrapped,
 * from EVERY scrobbler we can read.
 *
 * Usage (via the "Capture Wrapped charts" workflow):
 *   WRITE=0 node .github/scripts/capture_wrapped_charts.mjs
 *   WRITE=0 SOURCES=statsfm,extension node .github/scripts/capture_wrapped_charts.mjs
 *
 * ── IT READ LAST.FM ONLY, AND THAT LEFT 58 ACTIVE FANS WITH NOTHING ────────
 * Measured 2026-12-30: 122 fans have captured charts, 176 were active this
 * month, so 58 have no personal Wrapped at all -- 32 of them are on Stats.fm
 * with no Last.fm handle, and the extension's 411,229 plays across 12 fans were
 * never read. The owner, 2026-12-30: "Then try to do it so we can detect
 * issues. Also remember to pull the extension numbers!"
 *
 * Four sources, two shapes:
 *
 *   lastfm     3 API calls a handle. getWeeklyArtistChart / AlbumChart /
 *              TrackChart, arbitrary from/to. THE ONLY SOURCE WITH AN ALBUM
 *              STRING OF THE FAN'S OWN, and the only one that stops existing.
 *   statsfm    4 API calls an account: resolve the handle to its customId
 *              (a stored handle is a vanity name, not the id the API takes),
 *              then top/artists, top/albums and top/tracks over after/before.
 *   extension  one RPC a fan over extension_scrobbles. Artist and track only:
 *              the table stores no album string.
 *   chartsfy   the same RPC over chartsfy_scrobbles. Shallow by construction
 *              -- that store began 2026-12-28 -- and reported as such rather
 *              than presented as a year.
 *
 * ── THE SOURCES ARE SUMMED, WHICH CAN DOUBLE COUNT, AND THAT IS VISIBLE ────
 * A fan whose Spotify feeds both Last.fm and the extension is counted twice.
 * Measured per fan per artist, 2026-12-30: of 400,164 extension plays on the 10
 * fans carrying both, taking the per-artist MAX instead of the sum would remove
 * 231,794 -- 58%. The sum is kept, for three reasons and not by default:
 *
 *   * Every one of those 10 rows sits AT its agreement ceiling
 *     (thinner/thicker), so the agreement figure is saturated and says almost
 *     nothing. Over five artists it could hardly do otherwise -- two unrelated
 *     Spotify accounts both streaming BLACKPINK agree perfectly on the artist
 *     axis. CLAUDE.md records that exact misreading.
 *   * The heaviest fan reports 164,514 extension plays against 67,018 on
 *     Last.fm across 10 Spotify accounts, and another 160,647 against 91,478
 *     across 57. One account's listening would make Last.fm the SUPERSET and
 *     therefore larger; it is far smaller, which is Last.fm's daily scrobble
 *     cap refusing them -- and that refusal is why the extension exists.
 *   * Nothing in any table binds a Spotify account to a Last.fm handle, so
 *     neither choice is provably right. Summing over-counts and is
 *     REVERSIBLE, because every row carries its source; cutting 58% off a
 *     one-shot capture is not.
 *
 * So the decision belongs to the owner, it is made on the READ, and
 * wrapped_scrobble_charts_sources is what makes it a number not a guess.
 *
 * ── WHY THIS RUNS NOW AND CANNOT RUN LATER ─────────────────────────────────
 * index.html has had the renderers for both charts, their dedup note and an
 * honest "coming soon" card since 2026-12-05. api/wrapped.js could never fill
 * them, because user_daily_counts holds only the 24 campaign tracks and
 * test_wrapped_artists.mjs exists to stop anyone ranking the five members over
 * those: they are spread LISA 8, JENNIE 5, BLACKPINK 4, JISOO 3, ROSÉ 1, so a
 * ranking over them measures which songs we track.
 *
 * The direct Last.fm read ends on 1 January, so these figures are readable for
 * a few days and then never again. This is a one-shot capture into
 * wrapped_scrobble_charts, not a refresh loop.
 *
 * ── WHY TWO CALLS A FAN AND NOT A PAGED WALK ───────────────────────────────
 * Measured, not assumed (probe-lastfm-history.yml, 2026-12-29): one account
 * reports 388,619 plays all time and 28,251 in June alone, so paging
 * user.getRecentTracks for its window is ~900 requests -- tens of thousands
 * across the board, against a key the live site shares.
 *
 * user.getWeeklyArtistChart and user.getWeeklyAlbumChart take an arbitrary
 * from/to and return per-artist and per-album playcounts directly. That the
 * range is really honoured was checked three ways rather than trusted: one
 * day / one month / six months returned 0 / 13,000 / 78,630 plays. An endpoint
 * that ignored the range would have returned the same figure three times, and
 * one that snapped to its own chart week would have looked correct while
 * describing another span -- which is why the comparison, not any single
 * figure, is what settled it.
 *
 * ── THE WINDOW IS PER FAN, AND THAT IS A DECISION ALREADY TAKEN ────────────
 * It starts the day THEY linked, because their earlier plays are not ours to
 * count, and ends at the window end given. api/leaderboard.js stamps a `since`
 * on every linked account and falls back to linked_accounts.created_at, which
 * has been recording the real link moment all along; this reads that column
 * directly, floored at the project's start.
 *
 * So a November joiner contributes November onward. Summing fans with
 * different start dates is CORRECT for a community total -- it is everything
 * we logged -- and for each fan's own page. It is wrong only for ranking fans
 * against each other, which neither of these two charts does.
 *
 * ── THE WINDOW TRAVELS WITH EVERY ROW, AND THE WRITE OVERWRITES ────────────
 * A play count with no span attached is this project's single most-repeated
 * failure, and here the span is not even the same between two rows. So each
 * row carries its own window_from/window_to.
 *
 * The upsert OVERWRITES rather than max-merging, which is the opposite of
 * every other write in this repo and is deliberate: a row records "what
 * Last.fm said for THIS window", and a max() across two runs with different
 * windows would produce a figure belonging to the wider one under bounds
 * describing the narrower -- a number whose own stated span is wrong, which is
 * worse than a number that is merely smaller. Re-running with a later window
 * end is therefore safe and strictly better.
 *
 * ── WHAT IT DOES NOT DO ────────────────────────────────────────────────────
 * It stores the credit STRING exactly as Last.fm returned it and attributes
 * nothing to a member. Attribution is a rule over those strings, it lives in
 * api/wrapped.js, and keeping the strings means it can be re-decided without a
 * re-fetch that will be impossible. Resolving at ingest is why 10,962
 * extension plays needed a one-off UPDATE when four targets were promoted.
 */
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
const WRITE        = process.env.WRITE === '1';
// Public: hardcoded in index.html, which anyone can read.
const LFM_KEY      = process.env.LASTFM_KEY || '666b8ef2f3cc360fbc20df275fba2981';
const RATE         = Math.max(1, Number(process.env.LASTFM_RATE_PER_SEC || 4));
const ONLY         = (process.env.ONLY_HANDLE || '').trim().toLowerCase();
const LIMIT_FANS   = Number(process.env.LIMIT_FANS || 0);
// AN ALLOWLIST, SO A TYPO RUNS NOTHING RATHER THAN EVERYTHING. `SOURCES=statfm`
// silently reading all four would be the worst outcome of a misspelling here,
// since the write is the irreversible half.
const ALL_SOURCES  = ['lastfm', 'statsfm', 'extension', 'chartsfy', 'listenbrainz'];
const SOURCES      = (process.env.SOURCES || ALL_SOURCES.join(','))
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// The project's own start. A fan's Last.fm history reaches years back and none
// of it before they linked is ours to count, so this is a floor on the window
// and not the window itself.
const PROJECT_START = process.env.PROJECT_START || '2026-06-01';
// Exclusive. The owner's stated span ends 31 December, so the default is
// 00:00 UTC on 1 January -- 00:00 UTC because that is the boundary everywhere
// in this project and is never expressed as a local hour.
const WINDOW_TO_DAY = process.env.WINDOW_TO || '2027-01-01';

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
  process.exit(1);
}
for (const s of SOURCES) {
  if (!ALL_SOURCES.includes(s)) {
    console.error(`Unknown source "${s}". Known: ${ALL_SOURCES.join(', ')}.`);
    process.exit(1);
  }
}
if (!SOURCES.length) { console.error('SOURCES is empty; nothing to read.'); process.exit(1); }

const dayToUnix = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);
for (const [name, v] of [['PROJECT_START', PROJECT_START], ['WINDOW_TO', WINDOW_TO_DAY]]) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(dayToUnix(v))) {
    console.error(`${name} must be YYYY-MM-DD, got "${v}".`);
    process.exit(1);
  }
}
const FLOOR = dayToUnix(PROJECT_START);
const WIN_TO = dayToUnix(WINDOW_TO_DAY);
if (WIN_TO <= FLOOR) {
  console.error(`WINDOW_TO (${WINDOW_TO_DAY}) is not after PROJECT_START (${PROJECT_START}).`);
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

// ── Pacing ─────────────────────────────────────────────────────────────────
// One Last.fm key serves this script, the hourly cron and every visitor's
// proxy, so a burst here spends somebody else's budget. Error 29 is the key
// being over budget, and it clears; error 33 is the Pro gate and never does.
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let lastCall = 0;
let keyRefused = false;
let calls = 0;

async function lfm(params) {
  if (keyRefused) {
    const e = new Error('HTTP 403 Pro Required (error 33) -- key already refused this run');
    e.code = 33;
    throw e;
  }
  const gap = 1000 / RATE;
  const wait = lastCall + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  calls++;

  const url = 'https://ws.audioscrobbler.com/2.0/?' + new URLSearchParams({
    ...params, api_key: LFM_KEY, format: 'json',
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    let r, body;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      body = await r.text();
    } catch (err) {
      if (attempt === 2) throw new Error(`network: ${err.message}`);
      await sleep(1500 * (attempt + 1));
      continue;
    }
    let json = null;
    try { json = JSON.parse(body); } catch { /* not json */ }
    const code = json?.error;
    if (code === 33) {
      // A fact about the KEY, so the second call of a run already knows the
      // answer to the three-hundredth. Tripped once and never persisted: the
      // next run's first call goes out for real, so this heals by itself if
      // the key starts working. A cached "Last.fm is off" would survive an
      // exemption landing -- a failure this repo has recorded twice.
      keyRefused = true;
      const e = new Error('HTTP 403 Pro Required (error 33)');
      e.code = 33;
      throw e;
    }
    if (r.ok && json) return json;
    // A 404 / error 6 IS "no such user", which is a fact about the account and
    // will not change on a retry. Retrying it anyway is not merely wasteful: it
    // spends the RUN'S CLOCK, and CLAUDE.md records this exact fault costing
    // the hourly refresh 18 of 213 rows during the Pro outage, where lfmFetch
    // retried every doomed call twice with backoff. ~83 of this board's handles
    // answer 404, so at three attempts and two backoffs each that is roughly
    // twenty minutes of sleeping to learn nothing.
    if (code === 6 || r.status === 404) {
      const e = new Error(`HTTP ${r.status} error=6 no such user`);
      e.code = 6;
      throw e;
    }
    if (code === 29 && attempt < 2) { await sleep(2500 * (attempt + 1)); continue; }
    if (attempt === 2) throw new Error(`HTTP ${r.status} error=${code ?? '?'} ${body.slice(0, 160)}`);
    await sleep(1500 * (attempt + 1));
  }
  throw new Error('unreachable');
}

// A single-result response makes the list an OBJECT rather than an array,
// which is the classic way a one-album fan reads as a crash instead of a
// result.
const listOf = (block, key) => {
  const raw = (block || {})[key];
  if (raw == null) return [];
  return Array.isArray(raw) ? raw : [raw];
};

const intOf = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

// ── Fans with a Last.fm handle, and when each linked ───────────────────────
// LAST.FM ONLY, NOT librefm. Libre.fm sits behind Cloudflare and refuses every
// request from a datacenter IP -- including to its own homepage -- so no
// capture can ever read it. Including those handles would spend a call each to
// earn a 403 and then report those fans as having played nothing, which
// asserts a cause nobody checked.
async function linkedAccounts(source) {
  const { data, error } = await sb
    .from('linked_accounts')
    .select('app_user_id,source_username,created_at')
    .eq('source', source)
    .limit(20000);
  if (error) throw new Error(`linked_accounts: ${error.message}`);
  const out = [], seen = new Set();
  for (const r of data || []) {
    const handle = String(r.source_username || '').trim();
    if (!handle || !r.app_user_id) continue;
    const key = r.app_user_id + '\u0000' + handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // The link moment, floored at the project's start. An unparseable or
    // missing created_at falls back to the floor rather than to "now": a
    // now-anchored window is empty, and an empty chart for an established fan
    // reads as "they played nothing" rather than "we could not date them".
    const linked = Date.parse(r.created_at || '');
    const from = Number.isFinite(linked) ? Math.max(FLOOR, Math.floor(linked / 1000)) : FLOOR;
    if (ONLY && handle.toLowerCase() !== ONLY) continue;
    out.push({ uid: r.app_user_id, handle, from });
  }
  return LIMIT_FANS > 0 ? out.slice(0, LIMIT_FANS) : out;
}

// ── STATS.FM ───────────────────────────────────────────────────────────────
// No key and no auth. The headers are copied from api/statsfm.js, which has
// been reading this API per visitor for months: a bare fetch is refused.
const SFM = 'https://api.stats.fm/api/v1';
const SFM_H = {
  'Accept': 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Origin': 'https://stats.fm',
  'Referer': 'https://stats.fm/',
  'Accept-Language': 'en-US,en;q=0.9',
};
const SFM_RATE = Math.max(1, Number(process.env.STATSFM_RATE_PER_SEC || 3));
let sfmLast = 0, sfmCalls = 0;

async function sfm(path) {
  const gap = 1000 / SFM_RATE;
  const wait = sfmLast + gap - Date.now();
  if (wait > 0) await sleep(wait);
  sfmLast = Date.now();
  sfmCalls++;
  for (let attempt = 0; attempt < 3; attempt++) {
    let r;
    try {
      r = await fetch(SFM + path, { headers: SFM_H, signal: AbortSignal.timeout(30000) });
    } catch (err) {
      if (attempt === 2) throw new Error(`network: ${err.message}`);
      await sleep(1500 * (attempt + 1));
      continue;
    }
    const body = await r.text();
    // A 404 is "no such user" and will not change on a retry; retrying it
    // spends the run's clock to learn nothing, which is the fault CLAUDE.md
    // records costing the hourly refresh 18 of 213 rows.
    if (r.status === 404) { const e = new Error('HTTP 404 no such Stats.fm user'); e.code = 6; throw e; }
    let json = null;
    try { json = JSON.parse(body); } catch { /* not json */ }
    if (r.ok && json) return json;
    if (attempt === 2) throw new Error(`HTTP ${r.status} ${body.slice(0, 160)}`);
    await sleep(1500 * (attempt + 1));
  }
  throw new Error('unreachable');
}

// A STORED HANDLE IS A VANITY NAME, NOT THE ID THE TOP ENDPOINTS TAKE.
// api/statsfm.js resolves it the same way and has done all along; skipping this
// hop returns a 404 for a perfectly good account, which reads as "this fan
// deleted their Stats.fm" and is a cause nobody checked.
async function sfmCustomId(handle) {
  const d = await sfm(`/users/${encodeURIComponent(handle)}`);
  if (d?.status >= 400 || d?.error || d?.message === 'Forbidden') {
    throw new Error(`Stats.fm: ${d.message || d.error || d.status}`);
  }
  const u = d.item ?? d;
  return u.customId ?? u.id ?? handle;
}

// Shapes read off live responses rather than from docs, and every extractor
// REPORTS an item it cannot read instead of returning nothing: a source that
// silently yields zero rows is indistinguishable from a fan who played nothing,
// which is this project's single most-repeated failure.
let sfmUnreadable = 0, sfmNullStreams = 0;
const sfmNames = (o) => {
  const a = o?.artists;
  if (Array.isArray(a) && a.length) return a.map(x => String(x?.name || '').trim()).filter(Boolean).join(', ');
  return String(o?.artistName || o?.artist?.name || '').trim();
};

async function statsfmChartsFor(handle, fromMs, toMs) {
  const id = await sfmCustomId(handle);
  const q = `after=${fromMs}&before=${toMs}`;
  const u = `/users/${encodeURIComponent(id)}`;
  // top/albums is asked for alongside the other two because it is the one
  // endpoint that could give a non-Last.fm fan a real album chart. Whether it
  // exists is NOT assumed: a failure here is caught and reported per source,
  // so a 404 costs the album rows and not the whole account.
  let albums = null, albumsErr = null;
  const [artists, tracks] = await Promise.all([
    sfm(`${u}/top/artists?${q}&limit=50`),
    sfm(`${u}/top/tracks?${q}&limit=100`),
  ]);
  try { albums = await sfm(`${u}/top/albums?${q}&limit=50`); }
  catch (e) { albumsErr = e.message; }

  const rows = [];
  const items = (d) => Array.isArray(d?.items) ? d.items : (Array.isArray(d) ? d : []);
  for (const it of items(artists)) {
    const name = String(it?.artist?.name || '').trim();
    const plays = intOf(it?.streams);
    if (!name) { sfmUnreadable++; continue; }
    // NULL IS NOT ZERO. CLAUDE.md records range=lifetime nulling `streams` for
    // some free accounts; a null written as 0 reads as "played it once or
    // twice", a claim the response never made. Counted, not stored.
    if (plays == null || plays === 0) { if (plays == null) sfmNullStreams++; continue; }
    // srcId is Stats.fm's OWN record id, carried so collapseRows() can tell
    // "the same record came back twice" (drop) from "two records share a name"
    // (sum). Without it those two are one duplicate key and indistinguishable.
    rows.push({ kind: 'artist', artist: name, album: '', track: '', plays, mbid: null,
                srcId: it?.artist?.id ?? null });
  }
  for (const it of items(albums)) {
    const name = String(it?.album?.name || '').trim();
    const art = sfmNames(it?.album);
    const plays = intOf(it?.streams);
    if (!name || !art) { if (!name) sfmUnreadable++; continue; }
    if (plays == null || plays === 0) { if (plays == null) sfmNullStreams++; continue; }
    rows.push({ kind: 'album', artist: art, album: name, track: '', plays, mbid: null,
                srcId: it?.album?.id ?? null });
  }
  for (const it of items(tracks)) {
    const name = String(it?.track?.name || '').trim();
    const art = sfmNames(it?.track);
    const plays = intOf(it?.streams);
    if (!name || !art) { if (!name) sfmUnreadable++; continue; }
    if (plays == null || plays === 0) { if (plays == null) sfmNullStreams++; continue; }
    rows.push({ kind: 'track', artist: art, album: '', track: name, plays, mbid: null,
                srcId: it?.track?.id ?? null });
  }
  return { rows, albumsErr };
}

// ── THE RAW-PLAY TABLES (extension, chartsfy) ──────────────────────────────
// Grouped in Postgres, because PostgREST can neither GROUP BY nor SELECT
// DISTINCT and extension_scrobbles holds 411,229 rows -- counting them here
// would be 411 requests of a thousand rows each. See
// supabase/2026_12_wrapped_raw_counts.sql.
const RAW_TRACK_LIMIT = Number(process.env.RAW_TRACK_LIMIT || 500);

async function rawFans(source) {
  const { data, error } = await sb.rpc('wrapped_raw_fans', {
    p_source: source,
    p_from: new Date(FLOOR * 1000).toISOString(),
    p_to: new Date(WIN_TO * 1000).toISOString(),
  });
  if (error) throw new Error(`wrapped_raw_fans(${source}): ${error.message}`);
  const out = [];
  for (const r of data || []) {
    if (!r.app_user_id) continue;
    const handle = String(r.handle || '').trim() || '(all accounts)';
    if (ONLY && handle.toLowerCase() !== ONLY) continue;
    // THE WINDOW IS WHAT WE ASKED FOR, NOT WHAT CAME BACK. Narrowing it to the
    // fan's first and last play would describe their listening rather than the
    // span this figure covers, and a reader comparing two fans needs the span.
    // first_play is printed instead, so a shallow source is visible as shallow.
    out.push({ uid: r.app_user_id, handle, from: FLOOR,
               firstPlay: r.first_play, lastPlay: r.last_play, plays: Number(r.plays || 0) });
  }
  return LIMIT_FANS > 0 ? out.slice(0, LIMIT_FANS) : out;
}

async function rawChartsFor(source, uid) {
  const { data, error } = await sb.rpc('wrapped_raw_counts', {
    p_source: source,
    p_user: uid,
    p_from: new Date(FLOOR * 1000).toISOString(),
    p_to: new Date(WIN_TO * 1000).toISOString(),
    p_track_limit: RAW_TRACK_LIMIT,
  });
  if (error) throw new Error(`wrapped_raw_counts(${source}): ${error.message}`);
  const rows = [];
  let tracks = 0;
  for (const r of data || []) {
    const plays = intOf(r.plays);
    const artist = String(r.artist || '').trim();
    if (!artist || !plays) continue;
    if (r.kind === 'artist') {
      rows.push({ kind: 'artist', artist, album: '', track: '', plays, mbid: null });
    } else if (r.kind === 'track') {
      const track = String(r.track || '').trim();
      if (!track) continue;
      tracks++;
      rows.push({ kind: 'track', artist, album: '', track, plays, mbid: null });
    }
  }
  // CHECKED, NOT ASSUMED. PostgREST caps a select at 1000 rows and ignores
  // .limit() above it; the function's own p_track_limit is what keeps a per-fan
  // call under that, and if a fan ever reaches it the tail was cut.
  return { rows, trackLimitHit: tracks >= RAW_TRACK_LIMIT };
}

// ── LISTENBRAINZ ───────────────────────────────────────────────────────────
//
// WHY IT IS HERE. Reported by the owner, 2026-12-30: "you need to sum scrobbles
// from lastfm+musicat+listenbrainz+chartsfy+extension". This capture read four
// of those six, and a fan whose only scrobbler is one of the missing two gets no
// personal Wrapped at all -- nine fans carry listenbrainz, twelve carry musicat.
//
// WHAT IT GIVES THAT THE RAW TABLES CANNOT: an album. ListenBrainz keeps the
// full listen history with timestamps, free and ungated, and every listen
// carries artist_name, track_name AND release_name -- so unlike the extension
// and Chartsfy (which store no album string) a ListenBrainz fan gets a real
// album chart. It is also the only source here that needs no key.
//
// PAGED FORWARD, AND IT REFUSES RATHER THAN RETURNING SHORT. The upsert
// OVERWRITES, so a truncated read would replace a good earlier capture with a
// smaller one, silently and permanently -- the same failure CLAUDE.md records
// for the 1000-row PostgREST cap, which "looks like an answer". Running out of
// pages therefore throws and the account is reported as failed.
//
// IT PAGED BACKWARDS UNTIL 2026-12-31 AND READ ONE PAGE PER ACCOUNT. Measured
// (probe-listenbrainz-paging.yml, run 52897478300): `min_ts` anchors the page to
// the OLDEST end of the range, and when both bounds are given min_ts is what
// decides which page you get. So pinning min_ts and walking max_ts DOWN returns
// the oldest page and then asks for a range below it, which is empty -- one page,
// no error, and a chart that looks complete. Caught by its sibling backfill
// reading exactly 5000 plays across five accounts at count=1000 and exactly 1000
// at count=200: a total that scales with the page size is not a total.
const LB = 'https://api.listenbrainz.org/1/';
const LB_RATE = Math.max(1, Number(process.env.LB_RATE_PER_SEC || 4));
const LB_PAGE = Math.min(1000, Math.max(1, Number(process.env.LB_PAGE || 1000)));
let lbLast = 0, lbCalls = 0;

async function lbGet(path, params) {
  const gap = 1000 / LB_RATE;
  const wait = lbLast + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lbLast = Date.now();
  lbCalls++;
  const url = LB + path + '?' + new URLSearchParams(params);
  // RETRIED, BECAUSE A TRANSIENT REFUSAL COSTS A WHOLE ACCOUNT. Measured
  // 2026-12-31: a 225-call run came back with `<!DOCTYPE ...` for five of ten
  // accounts -- ListenBrainz rate limiting, served as an HTML page rather than
  // JSON -- and with no retry each one threw out of the account entirely. The
  // run reported `accounts read: 2/10` and looked like eight dead handles.
  //
  // A 404 IS NOT RETRIED. It means "no such user" and will not change, and
  // retrying it spends the run's clock to learn nothing, which CLAUDE.md
  // records costing the hourly refresh 18 of 213 rows.
  for (let attempt = 0; attempt < 4; attempt++) {
    let r;
    try {
      r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(45000) });
    } catch (err) {
      if (attempt === 3) throw new Error(`network: ${err.message}`);
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (r.status === 404) {
      // code 6 is "this source does not have that handle", which every reader
      // raises the same way so main() can count it apart from a real failure.
      // Without it a dead handle is counted with the failures, the run exits 4,
      // and a capture that stored everything it could reads as partial -- which
      // is how a red run stops being read at all. Last.fm and Stats.fm both set
      // it; this reader did not, so five dead handles failed the 2026-12-31
      // capture while its own failure text said "no such ListenBrainz user" and
      // the "no such handle" column read 0.
      const e = new Error('HTTP 404 no such ListenBrainz user');
      e.code = 6;
      throw e;
    }
    const body = await r.text();
    let json = null;
    try { json = JSON.parse(body); } catch { /* an HTML refusal, not JSON */ }
    if (r.ok && json) {
      // ListenBrainz publishes its own budget. Honouring it is cheaper than
      // being refused and backing off afterwards.
      const left = Number(r.headers.get('x-ratelimit-remaining'));
      const resetIn = Number(r.headers.get('x-ratelimit-reset-in'));
      if (Number.isFinite(left) && left <= 1 && Number.isFinite(resetIn) && resetIn > 0) {
        await sleep(Math.min(10000, resetIn * 1000 + 250));
      }
      return json;
    }
    if (attempt === 3) {
      // THE STATUS, NOT THE PARSE ERROR. "Unexpected token '<'" says nothing
      // about what happened; `HTTP 429` says it exactly, and the two have
      // different fixes.
      throw new Error(`HTTP ${r.status}${json ? '' : ' (not JSON)'} ${body.slice(0, 120).replace(/\s+/g, ' ')}`);
    }
    const ra = Number(r.headers.get('retry-after'));
    await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(30000, ra * 1000) : 2000 * (attempt + 1));
  }
  throw new Error('unreachable');
}

async function listenbrainzChartsFor(handle, from) {
  // READ HERE, NOT AT MODULE SCOPE, so the refusal below can be driven by a
  // test without walking 300 real pages to reach it. A check that takes a
  // minute is a check that gets commented out.
  const maxPages = Math.max(1, Number(process.env.LB_MAX_PAGES || 300));
  const artist = new Map(), album = new Map(), track = new Map();
  const bump = (m, key, parts) => {
    const cur = m.get(key);
    if (cur) { cur.plays++; return; }
    m.set(key, { ...parts, plays: 1 });
  };
  let minTs = from, pages = 0, listens = 0;
  // The cursor advances to the page's NEWEST and not past it, so nothing can
  // fall between two pages. Whether min_ts is inclusive is unmeasured, which is
  // why `seen` is here: if it is, the boundary listen comes back once more and
  // is dropped, where a +1 cursor would silently skip a listen sitting exactly
  // there. These are COUNTS, so a re-read would inflate a chart.
  const seen = new Set();
  for (;;) {
    if (pages >= maxPages) {
      throw new Error(`ran out of pages at ${listens} listens (LB_MAX_PAGES=${maxPages}); `
                      + 'refusing to store a short read');
    }
    pages++;
    const d = await lbGet(`user/${encodeURIComponent(handle)}/listens`,
                          { min_ts: minTs, max_ts: WIN_TO, count: LB_PAGE });
    const page = d?.payload?.listens || [];
    if (!page.length) break;
    let newest = -Infinity;
    for (const l of page) {
      const ts = Number(l?.listened_at);
      if (Number.isFinite(ts) && ts > newest) newest = ts;
      const m = l?.track_metadata || {};
      const a = String(m.artist_name || '').trim();
      const t = String(m.track_name || '').trim();
      const al = String(m.release_name || '').trim();
      if (!a) continue;
      const key = ts + '\u0000' + t + '\u0000' + a;
      if (seen.has(key)) continue;
      seen.add(key);
      bump(artist, a, { kind: 'artist', artist: a, album: '', track: '' });
      if (t) bump(track, a + '\u0000' + t, { kind: 'track', artist: a, album: '', track: t });
      // An album row only where the listen carried one. A missing release_name
      // is a property of the CLIENT the fan scrobbles with, so coverage varies
      // per fan -- writing a blank album would put every such play on one
      // nameless record.
      if (al) bump(album, a + '\u0000' + al, { kind: 'album', artist: a, album: al, track: '' });
    }
    listens += page.length;
    if (page.length < LB_PAGE) break;
    if (!Number.isFinite(newest)) break;
    // A full page that did not move the cursor would spin to the page cap.
    minTs = newest > minTs ? newest : newest + 1;
    if (minTs >= WIN_TO) break;
  }
  const rows = [];
  for (const m of [artist, album, track]) {
    for (const r of m.values()) rows.push({ ...r, mbid: null });
  }
  return { rows, listens };
}

async function lastfmChartsFor(handle, from) {
  // THREE calls, and the third earns its keep. The page has an ALL SONGS /
  // CAMPAIGN toggle and the campaign side cannot be built from artist-level
  // counts -- there is no filtering an artist total down to 24 songs. The
  // obvious alternative was a map from campaign track id to member, which
  // test_wrapped_artists.mjs refuses by design; per-track rows carry Last.fm's
  // own credit string instead, so the artist is data and not a hand-kept list.
  const [artists, albums, tracks] = await Promise.all([
    lfm({ method: 'user.getWeeklyArtistChart', user: handle, from, to: WIN_TO }),
    lfm({ method: 'user.getWeeklyAlbumChart',  user: handle, from, to: WIN_TO }),
    lfm({ method: 'user.getWeeklyTrackChart',  user: handle, from, to: WIN_TO }),
  ]);
  const rows = [];
  for (const a of listOf(artists?.weeklyartistchart, 'artist')) {
    const name = String(a?.name || '').trim();
    const plays = intOf(a?.playcount);
    // A row with no name or no usable count is DROPPED and counted, never
    // stored as a zero: a zero in a chart reads as "played once or twice",
    // which is a claim the response did not make.
    if (!name || !plays) continue;
    rows.push({ kind: 'artist', artist: name, album: '', track: '', plays, mbid: a?.mbid || null });
  }
  for (const a of listOf(albums?.weeklyalbumchart, 'album')) {
    const name = String(a?.name || '').trim();
    // The album endpoint nests its artist, and under `#text` rather than
    // `name` -- read off the live response, not the docs.
    const art = String(a?.artist?.['#text'] ?? a?.artist?.name ?? '').trim();
    const plays = intOf(a?.playcount);
    if (!name || !art || !plays) continue;
    rows.push({ kind: 'album', artist: art, album: name, track: '', plays, mbid: a?.mbid || null });
  }
  for (const a of listOf(tracks?.weeklytrackchart, 'track')) {
    const name = String(a?.name || '').trim();
    const art = String(a?.artist?.['#text'] ?? a?.artist?.name ?? '').trim();
    const plays = intOf(a?.playcount);
    if (!name || !art || !plays) continue;
    rows.push({ kind: 'track', artist: art, album: '', track: name, plays, mbid: a?.mbid || null });
  }
  return rows;
}

// ── TWO ROWS CAN SHARE ONE CHART KEY, AND POSTGRES REFUSES THE WHOLE WRITE ──
// Live, 2026-12-30: 17 of 47 Stats.fm accounts failed with "ON CONFLICT DO
// UPDATE command cannot affect row a second time" -- one INSERT carrying two
// rows with the same conflict key, which Postgres rejects outright rather than
// resolving. The fan's whole capture was lost, and only because the error was
// loud; a duplicate that straddled the 500-row chunk boundary would be two
// separate statements and the second would simply OVERWRITE the first, losing
// those plays with nothing anywhere to say so.
//
// Stats.fm is where it bites because Stats.fm keeps SEVERAL ARTIST RECORDS
// WITH THE SAME NAME -- CLAUDE.md already records id 164843 and id 29679207
// both called `LISA` -- so two rows arrive reading (artist, 'LISA', '', '').
//
// THE TWO CASES ARE DIFFERENT FACTS AND ARE COUNTED SEPARATELY, because
// summing is right for one and wrong for the other:
//
//   * THE SAME RECORD TWICE (one source id seen twice) is a paging or response
//     artefact and summing it INVENTS PLAYS NOBODY MADE -- the exact failure
//     CLAUDE.md records for streams/recent, where a pager re-counted one page
//     ~10x and turned a real 19 into 110. Dropped, not added.
//   * TWO RECORDS, ONE NAME is two real sets of plays under a string our chart
//     treats as one artist. Summed -- and that is not a judgement call: the
//     READ side (scrobbleCharts in api/wrapped.js) keys its maps on names, so
//     it sums them anyway. Collapsing here only makes the stored rows agree
//     with what the page will do with them.
//
// Run for EVERY source, not only Stats.fm. The raw-play sources are grouped in
// Postgres so they cannot duplicate a key today, and Last.fm returned none --
// but "no duplicates in the one run somebody looked at" is not a property of
// either source, and this failure is silent in the chunk-straddling case.
function collapseRows(rows) {
  const seenId = new Set();
  const byKey = new Map();
  let repeatedRecords = 0, mergedNames = 0;
  for (const r of rows) {
    if (r.srcId != null) {
      const idKey = `${r.kind}\u0000${r.srcId}`;
      if (seenId.has(idKey)) { repeatedRecords++; continue; }
      seenId.add(idKey);
    }
    const key = `${r.kind}\u0000${r.artist}\u0000${r.album}\u0000${r.track}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, { ...r }); continue; }
    prev.plays += r.plays;
    // Keep the first mbid rather than the last: a null arriving second must not
    // erase an identifier the first row carried.
    if (!prev.mbid && r.mbid) prev.mbid = r.mbid;
    mergedNames++;
  }
  return { rows: [...byKey.values()], repeatedRecords, mergedNames };
}

// Every source lists its accounts and reads one, so main() does not branch on
// which source it is holding. `rows` is the same shape from all four and
// attribution happens nowhere here.
//
// `kinds` is what this source CAN return, not what it did. Without it an
// extension fan's missing album chart is indistinguishable from an album
// endpoint that broke -- and those have opposite fixes.
const READERS = {
  lastfm: {
    kinds: ['artist', 'album', 'track'],
    accounts: () => linkedAccounts('lastfm'),
    read: async (acc) => ({ rows: await lastfmChartsFor(acc.handle, acc.from) }),
  },
  statsfm: {
    kinds: ['artist', 'album', 'track'],
    accounts: () => linkedAccounts('statsfm'),
    read: async (acc) => statsfmChartsFor(acc.handle, acc.from * 1000, WIN_TO * 1000),
  },
  extension: {
    kinds: ['artist', 'track'],
    note: 'no album string in extension_scrobbles; album rows are not written',
    accounts: () => rawFans('extension'),
    read: async (acc) => rawChartsFor('extension', acc.uid),
  },
  chartsfy: {
    kinds: ['artist', 'track'],
    note: 'no album string in chartsfy_scrobbles; the store began 2026-12-28, so this is days not months',
    accounts: () => rawFans('chartsfy'),
    read: async (acc) => rawChartsFor('chartsfy', acc.uid),
  },
  // Claims all three kinds, and the album half is conditional on the fan's own
  // scrobbler sending release_name -- so `!!` on albums here means "none of
  // this source's fans scrobble with a client that reports an album", not a
  // broken extractor. Worth distinguishing before anyone chases it.
  listenbrainz: {
    kinds: ['artist', 'album', 'track'],
    accounts: () => linkedAccounts('listenbrainz'),
    read: async (acc) => listenbrainzChartsFor(acc.handle, acc.from),
  },
};

async function captureSource(source, artistStrings) {
  const reader = READERS[source];
  // PER KIND, BECAUSE A TOTAL CANNOT SAY WHICH ONE IS MISSING. Stats.fm's
  // top/albums is the only endpoint here whose existence was a guess, and a
  // 200 carrying a shape the extractor does not recognise yields no rows
  // SILENTLY -- indistinguishable from a source that has no albums by design,
  // which is exactly what the extension is. `kinds` above says what each source
  // can return; this says what it did.
  const st = { source, accounts: 0, ok: 0, empty: 0, missing: 0, gated: 0,
               failed: 0, rows: 0, wrote: 0, plays: 0,
               byKind: { artist: 0, album: 0, track: 0 },
               repeatedRecords: 0, mergedNames: 0,
               failures: [], notes: [] };
  const accounts = await reader.accounts();
  st.accounts = accounts.length;
  console.log(`── ${source.toUpperCase()} ─────────────────────────────────────────────`);
  if (reader.note) console.log(`  note: ${reader.note}`);
  console.log(`  accounts to read: ${accounts.length}${ONLY ? ` (filtered to "${ONLY}")` : ''}`);
  if (!accounts.length) {
    // NOT an error here, unlike the whole-run case below: a source nobody has
    // linked is an ordinary state, and only a run that reached NOBODY AT ALL
    // is the failure worth shouting about.
    console.log('  nothing linked for this source.\n');
    return st;
  }
  if (accounts[0]?.firstPlay) {
    const oldest = accounts.map(a => a.firstPlay).filter(Boolean).sort()[0];
    console.log(`  oldest play in this source: ${String(oldest).slice(0, 10)}`
      + `   <- the window says ${PROJECT_START}; this says how much of it is real`);
  }

  for (const acc of accounts) {
    let rows, extra = {};
    try {
      ({ rows, ...extra } = await reader.read(acc));
    } catch (err) {
      if (err.code === 33) {
        st.gated++;
        // Named, never folded into "no plays". Error 33 fires BEFORE the user
        // lookup, so it says nothing even about whether the handle exists.
        if (st.gated === 1) {
          console.error('  PRO REQUIRED (error 33) -- the key is refused. Skipping the rest of');
          console.error('  this source rather than collecting identical refusals, and rather');
          console.error('  than writing a partial capture that would look complete.');
          break;
        }
        continue;
      }
      // A handle the source does not have is its own outcome, not a failure of
      // ours. Counting it with real failures would bury the ones worth looking
      // at under ~83 identical lines -- the same "317 identical lines is how a
      // real finding goes unread" problem the refresh log already had.
      if (err.code === 6) { st.missing++; continue; }
      st.failed++;
      st.failures.push(`${acc.handle}: ${err.message}`);
      continue;
    }
    if (extra.albumsErr && st.notes.length < 3) st.notes.push(`top/albums: ${extra.albumsErr}`);
    if (extra.trackLimitHit) st.notes.push(`${acc.handle}: hit the ${RAW_TRACK_LIMIT}-track cap, tail cut`);

    if (!rows.length) { st.empty++; continue; }
    // BEFORE the counters, not only before the write: a row that is about to be
    // merged away is not a row this source gave us, and a per-kind count taken
    // ahead of the collapse describes a payload nobody stores.
    const col = collapseRows(rows);
    rows = col.rows;
    st.repeatedRecords += col.repeatedRecords;
    st.mergedNames += col.mergedNames;
    if (!rows.length) { st.empty++; continue; }
    st.ok++;
    st.rows += rows.length;
    for (const r of rows) {
      if (st.byKind[r.kind] !== undefined) st.byKind[r.kind]++;
      if (r.kind !== 'artist') continue;
      st.plays += r.plays;
      artistStrings.set(r.artist, (artistStrings.get(r.artist) || 0) + r.plays);
    }

    if (WRITE) {
      const payload = rows.map(r => ({
        app_user_id: acc.uid,
        source,
        handle: acc.handle,
        kind: r.kind,
        artist: r.artist,
        album: r.album,
        track: r.track,
        plays: r.plays,
        mbid: r.mbid,
        window_from: new Date(acc.from * 1000).toISOString(),
        window_to: new Date(WIN_TO * 1000).toISOString(),
        fetched_at: new Date().toISOString(),
      }));
      // Chunked: a heavy fan returns ~600 albums and a single enormous upsert
      // is the one request most likely to time out, which would lose a fan we
      // cannot re-read after 1 January.
      let wroteHere = 0;
      for (let i = 0; i < payload.length; i += 500) {
        const chunk = payload.slice(i, i + 500);
        const { error } = await sb
          .from('wrapped_scrobble_charts')
          .upsert(chunk, { onConflict: 'app_user_id,source,handle,kind,artist,album,track' });
        if (error) {
          st.failed++; st.ok--;
          st.failures.push(`${acc.handle}: write failed -- ${error.message}`);
          break;
        }
        wroteHere += chunk.length;
      }
      // COUNTED ON SUCCESS ONLY. The 2026-12-30 run reported "rows written:
      // 5843" for a source where 17 accounts wrote NOTHING -- a figure that
      // asserted a thing nobody checked, which is this repo's most repeated
      // fault. Rows read and rows stored are now two numbers.
      st.wrote += wroteHere;
    }
  }

  console.log(`  read OK: ${st.ok}   no plays: ${st.empty}   no such handle: ${st.missing}`
    + `   Pro-gated: ${st.gated}   failed: ${st.failed}`);
  console.log(`  rows read: ${st.rows}`
    + (WRITE ? `   rows STORED: ${st.wrote}` : '   (dry run, nothing stored)')
    + `   (artist-level plays: ${st.plays})`);
  // Two different facts with opposite fixes: the same record twice is a
  // response artefact and summing it would invent plays; two records sharing a
  // name is real listening our chart treats as one artist. Never one number.
  if (st.repeatedRecords || st.mergedNames) {
    console.log(`  collapsed before writing: ${st.repeatedRecords} repeated record(s) DROPPED`
      + ` · ${st.mergedNames} row(s) merged onto a shared name`);
  }
  console.log(`  by kind: artist ${st.byKind.artist} · album ${st.byKind.album}`
    + ` · track ${st.byKind.track}   (this source can return: ${reader.kinds.join(', ')})`);
  // A KIND THIS SOURCE CLAIMS TO RETURN AND RETURNED NONE OF is the one state
  // worth shouting about: it means the endpoint answered and the extractor
  // could not read it, which looks exactly like a source that has no such data.
  for (const k of reader.kinds) {
    if (st.ok && !st.byKind[k]) {
      console.log(`  !! ${source} CAN return ${k} rows and returned ZERO.`
        + ' The endpoint answered and nothing was extracted -- read its shape before trusting this run.');
    }
  }
  for (const n of st.notes) console.log(`  ! ${n}`);
  if (st.failures.length) {
    console.log('  failures (first 10):');
    for (const f of st.failures.slice(0, 10)) console.log(`    ${f}`);
  }
  console.log();
  return st;
}

async function main() {
  console.log(`WRITE=${WRITE ? 1 : 0}  sources: ${SOURCES.join(', ')}`);
  console.log(`window: each account's link date (floor ${PROJECT_START}) -> ${WINDOW_TO_DAY} exclusive`);
  if (!WRITE) console.log('DRY RUN -- nothing is written. Set WRITE=1 to store.');
  console.log();

  const artistStrings = new Map();
  const stats = [];
  for (const source of SOURCES) stats.push(await captureSource(source, artistStrings));

  console.log('── RESULT ────────────────────────────────────────────────────');
  console.log('  source     accts   ok  empty  404  gated  fail      rows    stored      plays'
    + '   artist   album   track');
  for (const s of stats) {
    console.log(`  ${s.source.padEnd(10)} ${String(s.accounts).padStart(5)} `
      + `${String(s.ok).padStart(4)} ${String(s.empty).padStart(6)} `
      + `${String(s.missing).padStart(4)} ${String(s.gated).padStart(6)} `
      + `${String(s.failed).padStart(5)} ${String(s.rows).padStart(9)} `
      + `${(WRITE ? String(s.wrote) : '-').padStart(9)} `
      + `${String(s.plays).padStart(10)} ${String(s.byKind.artist).padStart(8)} `
      + `${String(s.byKind.album).padStart(7)} ${String(s.byKind.track).padStart(7)}`);
  }
  console.log(`  Last.fm calls: ${calls}   Stats.fm calls: ${sfmCalls}   ListenBrainz calls: ${lbCalls}`);
  if (sfmUnreadable || sfmNullStreams) {
    // A SOURCE THAT SILENTLY YIELDS NOTHING LOOKS LIKE A FAN WHO PLAYED
    // NOTHING. These two say which: an item whose shape we could not read is a
    // response that changed, a null `streams` is Stats.fm withholding the count.
    console.log(`  Stats.fm items unreadable: ${sfmUnreadable}   null streams: ${sfmNullStreams}`);
  }

  // The credit strings, so the attribution rule in api/wrapped.js can be
  // checked against what the sources really return rather than against the five
  // names somebody expected. Public artist names; no fan is named.
  console.log('\n  artist credit strings seen (top 40, plays pooled across fans AND sources):');
  const top = [...artistStrings.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  for (const [name, plays] of top) console.log(`    ${String(plays).padStart(9)}  ${name}`);

  // A run that reached nobody must not exit 0. The whole point is a one-shot
  // capture of data that stops existing on 1 January, so "it ran and stored
  // nothing" is the failure most worth shouting about.
  const ok = stats.reduce((n, s) => n + s.ok, 0);
  const gated = stats.reduce((n, s) => n + s.gated, 0);
  if (!ok) {
    console.error('\nNO ACCOUNT WAS READ ON ANY SOURCE. Nothing captured.');
    return 2;
  }
  // Reported per source above, so a gated Last.fm no longer hides a healthy
  // Stats.fm -- but it still fails the run, because an INCOMPLETE capture of
  // data that stops existing must not go green.
  if (gated) {
    console.error('\nThe Last.fm key is Pro-gated, so this capture is INCOMPLETE for that source.');
    return 3;
  }
  // A FAILED WRITE MUST NOT GO GREEN. On 2026-12-30 this run exited 0 with 17
  // Stats.fm accounts having stored nothing -- the whole point is a one-shot
  // capture of data that stops existing, so a partial store is the failure most
  // worth shouting about and the least visible from outside.
  const failed = stats.reduce((n, s) => n + s.failed, 0);
  if (WRITE && failed) {
    console.error(`\n${failed} account(s) FAILED. This capture is partial; read the`);
    console.error('failures above and re-run -- the upsert is idempotent per window.');
    return 4;
  }
  return 0;
}

main().then(c => process.exit(c)).catch(err => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
