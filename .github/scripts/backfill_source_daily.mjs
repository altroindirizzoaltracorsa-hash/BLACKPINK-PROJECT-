/*
 * BACKFILL user_daily_counts FROM LISTENBRAINZ AND STATS.FM, DAY BY DAY.
 *
 *   WRITE=0 node .github/scripts/backfill_source_daily.mjs
 *   WRITE=1 SOURCE=listenbrainz FROM=2026-06-30 TO=2027-01-01 node .github/scripts/backfill_source_daily.mjs
 *
 * ── WHY ───────────────────────────────────────────────────────────────────
 *
 * backfill_lastfm_daily.mjs repaired the Last.fm share of the Recap window
 * (30 June -> 29 December, 1,363,507 plays over seven runs). It said in its own
 * write-up what it did NOT repair, and this is that: ListenBrainz and Stats.fm
 * have no day-level backfill, so a fan whose plays went through either of them
 * is still short for every day their row did not exist -- and daily figures are
 * HIGH-WATER MARKS, so nothing repairs it later on its own.
 *
 * Two populations, measured rather than assumed (CLAUDE.md's source-pair
 * table): statsfm 48 fans / 70 accounts, listenbrainz 9 fans / 10 accounts.
 * Small in people; the Stats.fm one is not small in plays.
 *
 * NEITHER IS DEADLINED. Unlike Last.fm, which stops being read directly on
 * 1 January, both of these stay readable -- ListenBrainz is free and ungated,
 * Stats.fm needs no key. So this can be re-run.
 *
 * ── ONE MATCHER PER SOURCE, IMPORTED, NEVER COPIED ────────────────────────
 *
 * The two sources are matched by DIFFERENT production rules, and that is
 * faithful rather than sloppy. CLAUDE.md's four-matcher table:
 *
 *     Last.fm / Libre.fm   cron-scrobbles.js  trackMatches   <- title equality
 *     ListenBrainz         the SAME trackMatches
 *     BU extension         ingest-scrobble.js matchTrack
 *     Musicat / Stats.fm   statsfm.js         countTracks    <- title PREFIX
 *
 * So ListenBrainz goes through `lfmTrackIdFor` (which is `trackMatches`, and is
 * what api/cron-scrobbles.js' own countLbByTrack uses) and Stats.fm goes
 * through `sfmTrackIdOf` (which calls `countTracks`). Using one rule for both
 * would make this backfill disagree with the hourly cron about whether a given
 * play is a campaign play -- the exact drift that had the extension and
 * Stats.fm counting `DDU-DU DDU-DU (Remix)` for a month while Last.fm did not.
 *
 * The difference is not academic: the prefix rule catches a title with a
 * NON-BRACKETED suffix, so Stats.fm's `Christmas Came Early This Year` resolves
 * to ccety where `trackKey` (which strips brackets, not trailing words) would
 * miss it.
 *
 * api/statsfm.js had `countTracks` declared inside its request handler until
 * 2026-12-31; it is exported now precisely so this file does not carry a fifth
 * copy. api/cron-scrobbles.js opens with an unguarded `Redis.fromEnv()`, which
 * is why the workflow sets dummy Upstash variables: the client is constructed
 * and never used.
 *
 * ── HOW EACH SOURCE IS READ ───────────────────────────────────────────────
 *
 * LISTENBRAINZ gives individual listens with `listened_at`, a unix-second play
 * START, so a day bucket is the timestamp and nothing else. Paged BACKWARDS
 * from the window's end; running out of pages THROWS rather than returning
 * short, because a short read merges as a smaller figure and `greatest()` would
 * hide it for ever.
 *
 * STATS.FM is the awkward one, three ways:
 *
 *   1. A stored handle is a VANITY NAME, not the id the endpoints take. It is
 *      resolved through /users/{handle} -> customId, exactly as api/statsfm.js
 *      has always done; skipping that hop 404s a perfectly good account and
 *      reads as "this fan deleted their Stats.fm".
 *   2. A per-play item carries `trackName` and `artistIds` -- artist IDS, NO
 *      NAMES -- so the matcher cannot read it directly, and the artist half
 *      cannot be dropped because our prefixes include `go`, `solo`, `flower`,
 *      `rockstar`, `heaven` and `click`. Plays are resolved through `trackId`
 *      against the top/tracks lists, which carry id, name and artists[].name --
 *      the same resolution api/statsfm.js uses for its dedup candidates.
 *   3. IT STAMPS THE END OF A PLAY. Every other source stamps the start, so the
 *      day bucket is `endTime - playedMs`. A play that began at 23:58 and ended
 *      at 00:01 belongs to the earlier day, as it does for every other source.
 *
 * NO PAGER ON /streams, EVER. Measured (CLAUDE.md, runs 52341995548/52342...):
 * `offset` and `page` are IGNORED -- page two comes back as page one verbatim,
 * all ids identical -- while `limit` is honoured well past 1000. So the window
 * is chunked by DATE instead, and a chunk that comes back at its limit is
 * SPLIT IN HALF and re-asked, down to a single day, rather than trusted. A
 * truncated window is the failure that looks exactly like an answer.
 *
 * ── HOW IT MERGES ─────────────────────────────────────────────────────────
 *
 * Through lib/daily_merge.mjs, which is backfill_lastfm_daily.mjs' own merge,
 * extracted so there is one copy: greatest() and never a sum, every row carries
 * every column (an unplayed song takes the STORED figure, never 0), a column
 * the table lacks is skipped AND NAMED, and a row with nothing to raise is not
 * written at all so a re-run is a genuine no-op.
 *
 * A fan's OWN accounts are summed with each other, because that is what the
 * live pipeline does per account.
 *
 * TODAY IS REFUSED. Every row is written WHOLE, which is only safe where
 * nothing else is writing it; today's row belongs to the hourly cron, which
 * recomputes it from every source.
 */
import { createClient } from '@supabase/supabase-js';
import { lfmTrackIdFor } from '../../api/cron-scrobbles.js';
import { sfmTrackIdOf } from '../../api/statsfm.js';
import { trackColumns, readExisting, mergeRows, writeRows } from './lib/daily_merge.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
  process.exit(1);
}
const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const WRITE    = process.env.WRITE === '1';
// The whole Recap window by default. 2026-06-30 is the earliest
// linked_accounts.created_at; TO is exclusive and must not reach today.
const FROM_DAY = process.env.FROM || '2026-06-30';
const TO_DAY   = process.env.TO   || '2026-12-31';
const ONLY     = (process.env.ONLY_HANDLE || '').trim().toLowerCase();
const LIMIT    = Number(process.env.LIMIT_HANDLES || 0);
const SOURCES  = (process.env.SOURCE || 'listenbrainz,statsfm')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const TODAY_UTC = new Date().toISOString().slice(0, 10);
const dayToUnix = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);
const FROM = dayToUnix(FROM_DAY);
const TO   = dayToUnix(TO_DAY);
if (!Number.isFinite(FROM) || !Number.isFinite(TO) || TO <= FROM) {
  console.error(`Bad window: ${FROM_DAY} -> ${TO_DAY}`);
  process.exit(1);
}
const dayKeyOf = (uts) => new Date(uts * 1000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── ListenBrainz ───────────────────────────────────────────────────────────
const LB       = 'https://api.listenbrainz.org/1/';
const LB_RATE  = Math.max(1, Number(process.env.LB_RATE_PER_SEC || 4));
const LB_PAGE  = Math.min(1000, Math.max(1, Number(process.env.LB_PAGE || 1000)));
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
    if (r.status === 404) throw new Error('HTTP 404 no such ListenBrainz user');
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

export async function lbDailyCountsFor(handle) {
  // READ HERE, NOT AT MODULE SCOPE, so a test can drive the refusal below
  // without walking 300 real pages to reach it. A check that takes a minute is
  // a check that gets commented out.
  const maxPages = Math.max(1, Number(process.env.LB_MAX_PAGES || 400));
  const byDay = new Map();
  // IT WALKS FORWARD, AND THAT IS NOT A STYLE CHOICE. Measured 2026-12-31
  // (probe-listenbrainz-paging.yml, run 52897478300) against a public account,
  // count=5, over a window its own listens fall inside:
  //
  //     no bounds        -> the NEWEST five
  //     min_ts only      -> the OLDEST five in range
  //     max_ts only      -> the newest five below the bound
  //     BOTH             -> the OLDEST five in range
  //
  // So `min_ts` anchors the page to the OLDEST end of the range. A backwards
  // walk -- pin min_ts, move max_ts down to the page's oldest minus one -- reads
  // the oldest page and then asks for a range BELOW it, which is empty: one page
  // per account, for ever, with no error. That is what the first dry run of this
  // script did, and the evidence was a round number: at count=1000 five accounts
  // read exactly 5000 plays, and at count=200 the same five read exactly 1000.
  // The total scaled with the page size.
  //
  // It also produced a plausible-looking lie. The gains landed in 30 June ..
  // 16 August and read as "the cron already had September onwards" -- when in
  // fact those are simply the OLDEST listens, which is all it ever fetched.
  let minTs = FROM, pages = 0, listens = 0, tracked = 0;
  // THE CURSOR ADVANCES TO THE PAGE'S NEWEST AND NOT PAST IT, so no listen can
  // fall between two pages. Whether min_ts is inclusive or exclusive is NOT
  // measured, and this is what makes that not matter: if it is inclusive the
  // boundary listen comes back a second time, and `seen` drops it. The other
  // choice (cursor = newest + 1) would skip a listen sitting exactly there if
  // the bound is exclusive, and a double count is the direction that cannot be
  // undone -- daily figures are high-water marks.
  const seen = new Set();
  for (;;) {
    if (pages >= maxPages) {
      throw new Error(`more than ${maxPages} pages (${listens} listens so far); `
                      + 'refusing to store a partial window');
    }
    pages++;
    const d = await lbGet(`user/${encodeURIComponent(handle)}/listens`,
                          { min_ts: minTs, max_ts: TO - 1, count: LB_PAGE });
    const page = d?.payload?.listens || [];
    if (!page.length) break;
    let newest = -Infinity;
    for (const l of page) {
      const uts = Number(l?.listened_at);
      if (Number.isFinite(uts) && uts > newest) newest = uts;
      if (!Number.isFinite(uts) || uts < FROM || uts >= TO) continue;
      const key = uts + '\u0000' + String(l?.track_metadata?.track_name || '')
                      + '\u0000' + String(l?.track_metadata?.artist_name || '');
      if (seen.has(key)) continue;
      seen.add(key);
      listens++;
      // The SAME shape api/cron-scrobbles.js' countLbByTrack reads, and the
      // same `.trim()` on the title: lfmTrackIdFor lowercases but does not trim,
      // and a stray trailing space would otherwise count here and not there.
      const id = lfmTrackIdFor({
        name:   String(l?.track_metadata?.track_name || '').trim(),
        artist: String(l?.track_metadata?.artist_name || ''),
      });
      if (!id) continue;
      tracked++;
      const day = dayKeyOf(uts);
      let row = byDay.get(day);
      if (!row) { row = {}; byDay.set(day, row); }
      row[id] = (row[id] || 0) + 1;
    }
    if (page.length < LB_PAGE) break;
    if (!Number.isFinite(newest)) break;
    // A FULL PAGE THAT DID NOT MOVE THE CURSOR would spin until the page cap, so
    // a tie is broken by stepping one second past it. Only reachable if a whole
    // page shares one timestamp, which a real listen history cannot produce.
    minTs = newest > minTs ? newest : newest + 1;
    if (minTs >= TO) break;
  }
  return { byDay, read: listens, tracked, pages };
}

// ── Stats.fm ───────────────────────────────────────────────────────────────
// No key and no auth. The headers are copied from api/statsfm.js, which has
// been reading this API per visitor for months: a bare fetch is refused.
const SFM   = 'https://api.stats.fm/api/v1';
const SFM_H = {
  'Accept': 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Origin': 'https://stats.fm',
  'Referer': 'https://stats.fm/',
  'Accept-Language': 'en-US,en;q=0.9',
};
const SFM_RATE   = Math.max(1, Number(process.env.STATSFM_RATE_PER_SEC || 3));
const SFM_LIMIT  = Math.max(100, Number(process.env.STATSFM_PLAYS_LIMIT || 4000));
const SFM_CHUNK  = Math.max(1, Number(process.env.STATSFM_CHUNK_DAYS || 30));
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
      r = await fetch(SFM + path, { headers: SFM_H, signal: AbortSignal.timeout(45000) });
    } catch (err) {
      if (attempt === 2) throw new Error(`network: ${err.message}`);
      await sleep(1500 * (attempt + 1));
      continue;
    }
    const body = await r.text();
    // A 404 is "no such user" and will not change on a retry; retrying it spends
    // the run's clock to learn nothing, which CLAUDE.md records costing the
    // hourly refresh 18 of 213 rows.
    if (r.status === 404) throw new Error('HTTP 404 no such Stats.fm user');
    let json = null;
    try { json = JSON.parse(body); } catch { /* not json */ }
    if (r.ok && json) return json;
    if (attempt === 2) throw new Error(`HTTP ${r.status} ${body.slice(0, 160)}`);
    await sleep(1500 * (attempt + 1));
  }
  throw new Error('unreachable');
}

async function sfmCustomId(handle) {
  const d = await sfm(`/users/${encodeURIComponent(handle)}`);
  if (d?.status >= 400 || d?.error || d?.message === 'Forbidden') {
    throw new Error(`Stats.fm: ${d.message || d.error || d.status}`);
  }
  const u = d.item ?? d;
  return u.customId ?? u.id ?? handle;
}

// STATS.FM STAMPS THE END OF A PLAY; everything else stamps the start, so the
// day bucket comes from the start. Lifted from api/statsfm.js' startOfPlay,
// including the reason it is not `Number(playedMs)`: Number(null) is 0, and so
// are Number(''), Number([]) and Number(false) -- every one would pass a finite
// check, give `start = end - 0`, and stamp the play with its END time, which is
// the quiet fallback this exists to refuse.
const PLAY_MS_MAX = 2 * 3600_000;
export function sfmPlayStartMs(p) {
  const end = Date.parse(p?.endTime);
  if (!Number.isFinite(end)) return null;
  const raw = p?.playedMs;
  const played = typeof raw === 'number' ? raw
    : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
  // A MISSING OR ABSURD DURATION DROPS THE PLAY, never falls back to the end
  // time: a play stamped minutes late lands in the wrong day bucket, and here
  // that is a figure in the wrong row rather than merely an unmatched one.
  if (!Number.isFinite(played) || played < 0 || played > PLAY_MS_MAX) return null;
  return end - played;
}

// One chunk of the window, SPLIT AND RE-ASKED if it comes back at its limit.
// `idToRecord` accumulates across chunks on purpose: a song outside one chunk's
// top-100 may be inside another's, and a record once seen resolves every later
// play of it.
async function sfmChunk(id, fromMs, toMs, idToRecord, stat, depth = 0) {
  const q = `after=${fromMs}&before=${toMs}`;
  const u = `/users/${encodeURIComponent(id)}`;
  const [plays, tops] = await Promise.all([
    sfm(`${u}/streams?${q}&limit=${SFM_LIMIT}`),
    sfm(`${u}/top/tracks?${q}&limit=100`),
  ]);
  const items = (d) => Array.isArray(d?.items) ? d.items : (Array.isArray(d) ? d : []);
  for (const it of items(tops)) {
    const rec = (it && typeof it.track === 'object' && it.track) ? it.track : it;
    if (rec && rec.id != null && !idToRecord.has(rec.id)) idToRecord.set(rec.id, rec);
  }
  const list = items(plays);
  if (list.length >= SFM_LIMIT) {
    // AT THE LIMIT MEANS TRUNCATED, and `offset`/`page` are ignored upstream, so
    // halving the DATE range is the only way to see the rest. A single day that
    // still truncates is refused rather than stored short.
    const mid = Math.floor((fromMs + toMs) / 2);
    if (depth >= 12 || toMs - fromMs <= 86_400_000) {
      throw new Error(`/streams returned ${list.length} >= limit ${SFM_LIMIT} for a `
                      + `${Math.round((toMs - fromMs) / 86400000)}-day chunk and cannot be `
                      + 'split further; refusing to store a partial window');
    }
    stat.splits++;
    await sfmChunk(id, fromMs, mid, idToRecord, stat, depth + 1);
    await sfmChunk(id, mid, toMs, idToRecord, stat, depth + 1);
    return;
  }
  stat.plays.push(...list);
}

export async function sfmDailyCountsFor(handle) {
  const id = await sfmCustomId(handle);
  const idToRecord = new Map();
  const stat = { plays: [], splits: 0 };
  for (let s = FROM; s < TO; s += SFM_CHUNK * 86400) {
    const e = Math.min(TO, s + SFM_CHUNK * 86400);
    await sfmChunk(id, s * 1000, e * 1000, idToRecord, stat);
  }
  // RESOLVED AFTER EVERY CHUNK IS IN, so a record first seen in December also
  // resolves a July play of the same song.
  const byDay = new Map();
  const trackIdCache = new Map();
  let read = 0, tracked = 0, unresolved = 0, badDuration = 0, untracked = 0;
  for (const p of stat.plays) {
    read++;
    const startMs = sfmPlayStartMs(p);
    if (startMs == null) { badDuration++; continue; }
    const uts = Math.floor(startMs / 1000);
    // Filtered on OUR clock, not on theirs. CLAUDE.md records as unsettled
    // whether these endpoints honour an epoch bound or snap to the fan's local
    // day; a snap would widen the window, and widening is harmless here because
    // every play is bucketed from its own timestamp and anything outside the
    // window is dropped right here.
    if (uts < FROM || uts >= TO) continue;
    const rec = idToRecord.get(p?.trackId);
    if (!rec) { unresolved++; continue; }
    let tid = trackIdCache.get(p.trackId);
    if (tid === undefined) { tid = sfmTrackIdOf(rec); trackIdCache.set(p.trackId, tid); }
    if (!tid) { untracked++; continue; }
    tracked++;
    const day = dayKeyOf(uts);
    let row = byDay.get(day);
    if (!row) { row = {}; byDay.set(day, row); }
    row[tid] = (row[tid] || 0) + 1;
  }
  return { byDay, read, tracked, unresolved, badDuration, untracked, splits: stat.splits,
           records: idToRecord.size };
}

// ── accounts ───────────────────────────────────────────────────────────────
async function accountsFor(source) {
  const { data, error } = await sb
    .from('linked_accounts')
    .select('app_user_id,source_username')
    .eq('source', source)
    .limit(20000);
  if (error) throw new Error(`linked_accounts(${source}): ${error.message}`);
  const out = [], seen = new Set();
  for (const r of data || []) {
    const handle = String(r.source_username || '').trim().replace(/^@/, '');
    if (!handle || !r.app_user_id) continue;
    const key = r.app_user_id + '\u0000' + handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (ONLY && handle.toLowerCase() !== ONLY) continue;
    out.push({ uid: String(r.app_user_id), handle });
  }
  return LIMIT > 0 ? out.slice(0, LIMIT) : out;
}

const READERS = {
  listenbrainz: { read: lbDailyCountsFor,  calls: () => lbCalls },
  statsfm:      { read: sfmDailyCountsFor, calls: () => sfmCalls },
};

async function main() {
  console.log(`WRITE=${WRITE ? 1 : 0}  window: ${FROM_DAY} -> ${TO_DAY} (exclusive)`);
  console.log(`sources: ${SOURCES.join(', ')}`);
  // CHECKED HERE RATHER THAN AT MODULE SCOPE: a `process.exit` beside the
  // constants makes the module unimportable, and the test loads it to drive the
  // readers and never calls main.
  if (TO_DAY > TODAY_UTC) {
    console.error(`::error::TO (${TO_DAY}) must not reach past today (${TODAY_UTC}). `
                  + 'Today\'s row belongs to the hourly cron, which recomputes it from '
                  + 'every source; a whole-row backfill write would race it. Nothing read.');
    return 2;
  }
  for (const s of SOURCES) {
    if (!READERS[s]) { console.error(`::error::unknown SOURCE "${s}"`); return 2; }
  }
  if (!WRITE) console.log('DRY RUN -- nothing is written. Set WRITE=1 to store.\n');

  const cols = await trackColumns(sb);
  console.log(`track columns the table has: ${cols.length}`);
  const colSet = new Set(cols);

  let exit = 0, grandStored = 0, grandGained = 0;

  for (const source of SOURCES) {
    const { read, calls } = READERS[source];
    const accounts = await accountsFor(source);
    console.log(`\n──── ${source}: ${accounts.length} account(s)`);
    if (!accounts.length) {
      // NOT AN ERROR. A source nobody has linked is a fact about the board; a
      // run that reached nobody at all is what would be one.
      console.log('  nobody has linked this source; nothing to do.');
      continue;
    }

    const perFan = new Map();
    const failures = [];
    const tot = { ok: 0, read: 0, tracked: 0, unresolved: 0, badDuration: 0, untracked: 0, splits: 0 };
    for (const a of accounts) {
      try {
        const r = await read(a.handle);
        tot.ok++;
        tot.read += r.read || 0;
        tot.tracked += r.tracked || 0;
        tot.unresolved += r.unresolved || 0;
        tot.badDuration += r.badDuration || 0;
        tot.untracked += r.untracked || 0;
        tot.splits += r.splits || 0;
        let fan = perFan.get(a.uid);
        if (!fan) { fan = new Map(); perFan.set(a.uid, fan); }
        for (const [day, counts] of r.byDay) {
          let into = fan.get(day);
          if (!into) { into = {}; fan.set(day, into); }
          for (const [id, n] of Object.entries(counts)) into[id] = (into[id] || 0) + n;
        }
      } catch (e) {
        failures.push(`${a.handle}: ${e.message}`);
      }
    }

    console.log(`  accounts read: ${tot.ok}/${accounts.length}   failed: ${failures.length}   api calls: ${calls()}`);
    console.log(`  plays in window: ${tot.read}   of them tracked songs: ${tot.tracked}`);
    if (source === 'statsfm') {
      // EACH ITS OWN NUMBER. "could not be identified at all", "identified but
      // its duration is unusable" and "identified and is not a campaign song"
      // are three different facts with three different fixes, and only the
      // first two are shortfalls. unresolved climbing is the top/tracks cap
      // biting; splits > 0 means a chunk really was truncated and was re-asked.
      console.log(`  unresolved: ${tot.unresolved}   bad duration: ${tot.badDuration}`
                  + `   not a campaign song: ${tot.untracked}   chunk splits: ${tot.splits}`);
    }
    if (failures.length) {
      console.log('  failures (first 12):');
      for (const f of failures.slice(0, 12)) console.log(`    ${f}`);
    }

    const uids = [...perFan.keys()];
    const existing = await readExisting(sb, uids, FROM_DAY, TO_DAY);
    const { writes, rowsNew, rowsRaised, playsGained, perDayGain, skippedCols } =
      mergeRows(perFan, existing, colSet);

    console.log(`  rows CREATED: ${rowsNew}   raised: ${rowsRaised}   plays gained: ${playsGained}`);
    if (skippedCols.size) {
      // A song with no column is a day of its plays lost, so it is NAMED rather
      // than folded into the total.
      console.log(`  SKIPPED (no column in the table yet): ${[...skippedCols].join(', ')}`);
    }
    const days = [...perDayGain.keys()].sort();
    if (days.length) {
      console.log(`  days touched: ${days.length}  (${days[0]} .. ${days[days.length - 1]})`);
      const byMonth = new Map();
      for (const d of days) byMonth.set(d.slice(0, 7), (byMonth.get(d.slice(0, 7)) || 0) + perDayGain.get(d));
      for (const m of [...byMonth.keys()].sort()) console.log(`    ${m}  +${byMonth.get(m)}`);
    }
    grandGained += playsGained;

    if (WRITE && writes.length) {
      try {
        const stored = await writeRows(sb, writes);
        grandStored += stored;
        console.log(`  rows stored: ${stored}`);
      } catch (e) {
        console.error(`::error::${source}: ${e.message}`);
        exit = 4;
      }
    }
    // An incomplete capture of data a fan cannot otherwise get back must not go
    // green. ListenBrainz and Stats.fm are both re-runnable, so this is a
    // signal and not a catastrophe -- but it has to be visible.
    if (failures.length && tot.ok === 0) exit = exit || 5;
  }

  console.log(`\ntotal plays gained: ${grandGained}   rows stored: ${WRITE ? grandStored : 0}`);
  if (!WRITE) console.log('DRY RUN -- nothing stored.');
  return exit;
}

// Importable: the test loads this module to drive the readers and the
// conversion, and must not trigger a run doing it.
if (process.env.BACKFILL_NO_MAIN !== '1') {
  main().then(c => process.exit(c)).catch(err => {
    console.error(`::error::${err?.message || err}`);
    process.exit(1);
  });
}
