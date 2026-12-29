/**
 * Capture each fan's per-artist and per-album play counts for the Wrapped.
 *
 * Usage (via the "Capture Wrapped charts" workflow):
 *   WRITE=0 node .github/scripts/capture_wrapped_charts.mjs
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
async function lastfmAccounts() {
  const { data, error } = await sb
    .from('linked_accounts')
    .select('app_user_id,source_username,created_at')
    .eq('source', 'lastfm')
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

async function chartsFor(handle, from) {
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

async function main() {
  console.log(`WRITE=${WRITE ? 1 : 0}  window: each fan's link date (floor ${PROJECT_START}) -> ${WINDOW_TO_DAY} exclusive`);
  if (!WRITE) console.log('DRY RUN -- nothing is written. Set WRITE=1 to store.');
  console.log();

  const accounts = await lastfmAccounts();
  console.log(`Last.fm accounts to read: ${accounts.length}${ONLY ? ` (filtered to "${ONLY}")` : ''}`);
  if (!accounts.length) {
    console.error('No Last.fm accounts found. Refusing to report success on an empty read.');
    return 1;
  }
  console.log();

  let ok = 0, gated = 0, failed = 0, empty = 0, missing = 0, rowsTotal = 0;
  const artistStrings = new Map();
  const failures = [];

  for (const acc of accounts) {
    let rows;
    try {
      rows = await chartsFor(acc.handle, acc.from);
    } catch (err) {
      if (err.code === 33) {
        gated++;
        // Named, never folded into "no plays". Error 33 fires BEFORE the user
        // lookup, so it says nothing even about whether the handle exists.
        if (gated === 1) {
          console.error('\nPRO REQUIRED (error 33) -- the key is refused. Aborting rather than');
          console.error('walking the rest of the board to collect identical refusals, and');
          console.error('rather than writing a partial capture that would look complete.');
          break;
        }
        continue;
      }
      // A handle Last.fm does not have is its own outcome, not a failure of
      // ours. Counting it with real failures would bury the ones worth looking
      // at under ~83 identical lines -- the same "317 identical lines is how a
      // real finding goes unread" problem the refresh log already had.
      if (err.code === 6) { missing++; continue; }
      failed++;
      failures.push(`${acc.handle}: ${err.message}`);
      continue;
    }

    if (!rows.length) { empty++; continue; }
    ok++;
    rowsTotal += rows.length;
    for (const r of rows) {
      if (r.kind === 'artist') {
        artistStrings.set(r.artist, (artistStrings.get(r.artist) || 0) + r.plays);
      }
    }

    if (WRITE) {
      const payload = rows.map(r => ({
        app_user_id: acc.uid,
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
      for (let i = 0; i < payload.length; i += 500) {
        const { error } = await sb
          .from('wrapped_scrobble_charts')
          .upsert(payload.slice(i, i + 500), { onConflict: 'app_user_id,handle,kind,artist,album,track' });
        if (error) {
          failed++; ok--;
          failures.push(`${acc.handle}: write failed -- ${error.message}`);
          break;
        }
      }
    }
  }

  console.log('── RESULT ────────────────────────────────────────────────────');
  console.log(`  accounts read OK:        ${ok}`);
  console.log(`  answered with no plays:  ${empty}   <- in their window, cause unknown`);
  console.log(`  no such handle (404):    ${missing}   <- counted, not itemised`);
  console.log(`  Pro-gated (error 33):    ${gated}`);
  console.log(`  failed:                  ${failed}`);
  console.log(`  chart rows ${WRITE ? 'written' : 'that would be written'}: ${rowsTotal}`);
  console.log(`  Last.fm calls:           ${calls}`);
  if (failures.length) {
    console.log('\n  failures (first 20):');
    for (const f of failures.slice(0, 20)) console.log(`    ${f}`);
  }

  // The credit strings, so the attribution rule in api/wrapped.js can be
  // checked against what Last.fm really returns rather than against the five
  // names somebody expected. Public artist names; no fan is named.
  console.log('\n  artist credit strings seen (top 40, plays pooled across fans):');
  const top = [...artistStrings.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  for (const [name, plays] of top) console.log(`    ${String(plays).padStart(9)}  ${name}`);

  // A run that reached nobody must not exit 0. The whole point is a one-shot
  // capture of data that stops existing on 1 January, so "it ran and stored
  // nothing" is the failure most worth shouting about.
  if (!ok) {
    console.error('\nNO ACCOUNT WAS READ. Nothing captured.');
    return 2;
  }
  if (gated) {
    console.error('\nThe key is Pro-gated, so this capture is INCOMPLETE.');
    return 3;
  }
  return 0;
}

main().then(c => process.exit(c)).catch(err => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
