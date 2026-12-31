/*
 * STORE RAW LAST.FM PLAYS, WITH THEIR TIMESTAMPS, BEFORE THE KEY GOES.
 *
 *   WRITE=0 LIMIT_HANDLES=2 node .github/scripts/backfill_lastfm_raw.mjs
 *   WRITE=1 FROM=2026-06-30 TO=2027-01-01 node .github/scripts/backfill_lastfm_raw.mjs
 *
 * ── WHY, AND WHY TONIGHT ──────────────────────────────────────────────────
 *
 * Last.fm Pro is not being renewed and the API stops being read on 1 January
 * 2027. user.getRecentTracks is the ONLY Last.fm method with dates in it, so
 * after that there is no route to dated Last.fm history at all.
 *
 * Everything we had stored was already aggregated. backfill_lastfm_daily.mjs
 * buckets each play into (fan, UTC day, track id) and throws the rest away:
 *
 *     const id = lfmTrackIdFor(s);
 *     if (!id) continue;          // every NON-CAMPAIGN play, dropped
 *     const day = dayKeyOf(uts);  // the SECOND reduced to a UTC date
 *
 * So "what hour do BLINKs stream" is unanswerable for the whole year except for
 * the 12 extension fans and 6 Chartsfy fans whose raw tables keep seconds, and
 * a Pink Venom play reached no dated store anywhere. This keeps the play.
 *
 * ── WHAT MAKES IT SAFE TO RUN UNDER TIME PRESSURE ─────────────────────────
 *
 * It writes to ONE BRAND-NEW TABLE and nothing else. It does not read or write
 * user_daily_counts, the board, the archive or any published figure, so no
 * number a fan can see moves, and nothing here is a high-water mark that a bad
 * run would freeze. Inserts are ON CONFLICT DO NOTHING, so a re-run is a no-op
 * and an interrupted run is resumable by simply running it again.
 *
 * PER HANDLE, NOT AT THE END. Each handle's plays are written before the next is
 * read. Two reasons and both bite tonight: a whole-window buffer is ~2M rows
 * (~400MB) in one Node process, and a crash at handle 300 of 355 would otherwise
 * lose all 300. Progress is printed per handle so a re-run can resume with
 * SKIP_HANDLES.
 *
 * ── WHAT IT WILL NOT DO ───────────────────────────────────────────────────
 *
 * It never resolves attribution at ingest beyond a recomputable track_id cache,
 * never stores a now-playing track (it has no date, so counting it would file a
 * play on whichever day the backfill ran), and never reports a truncated read as
 * a complete one.
 */
import { createClient } from '@supabase/supabase-js';
// ONE MATCHER, IMPORTED, NEVER COPIED -- the same reasoning as the daily
// backfill. track_id here is only a cache of what the cron's matcher said at the
// time; the strings beside it are what makes history re-derivable. That module
// opens with an unguarded Redis.fromEnv(), which is why the workflow sets dummy
// Upstash variables: the client is constructed and never used.
import { lfmTrackIdFor } from '../../api/cron-scrobbles.js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
  process.exit(1);
}
const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const WRITE    = process.env.WRITE === '1';
// The Recap window by default: the first linked account (2026-06-30) to the
// instant the window closes. Reach further back a month at a time with FROM/TO
// if there is time -- a fan's Last.fm history runs for years, and a deep handle
// is ~1,900 pages on its own, so "everything" is not a single run.
const FROM_DAY = process.env.FROM || '2026-06-30';
const TO_DAY   = process.env.TO   || '2027-01-01';   // exclusive
const ONLY     = (process.env.ONLY_HANDLE || '').trim().toLowerCase();
const LIMIT    = Number(process.env.LIMIT_HANDLES || 0);
const SKIP     = Number(process.env.SKIP_HANDLES || 0);
// 0 = one request per handle for the whole window, which is every run before
// 2026-12-31. Set it to sweep a long span in bounded pieces -- see windowChunks.
const CHUNK_MONTHS = Math.max(0, Number(process.env.CHUNK_MONTHS || 0));
const SKIP_CHUNKS  = Math.max(0, Number(process.env.SKIP_CHUNKS || 0));

const LFM_KEY  = process.env.LASTFM_KEY || '666b8ef2f3cc360fbc20df275fba2981';
const RATE     = Math.max(1, Number(process.env.LASTFM_RATE_PER_SEC || 4));
// A refusal, not a silent truncation: 200 plays a page, so 1200 pages is 240,000
// in the window for one handle -- past the deepest account measured (388,619
// ALL TIME). Unlike the ListenBrainz capture, which overwrites per window, a
// short read here is additive and a later run fills it in; the refusal is so
// that "stored 10 pages of 102" is never reported as success.
const MAX_PAGES = Math.max(1, Number(process.env.MAX_PAGES || 1200));
const BATCH     = Math.max(1, Number(process.env.BATCH || 500));

// TODAY IS NOT REFUSED HERE, and the contrast with backfill_lastfm_daily.mjs is
// deliberate. That script refuses TO > today because it writes WHOLE ROWS to
// user_daily_counts, which the hourly cron also writes for the current day, so
// its read-then-write would race. This one inserts into a table nothing else
// writes, and today's plays are exactly what a window closing tonight needs.

const dayToUnix = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);
const FROM = dayToUnix(FROM_DAY);
const TO   = dayToUnix(TO_DAY);
if (!Number.isFinite(FROM) || !Number.isFinite(TO) || TO <= FROM) {
  console.error(`Bad window: ${FROM_DAY} -> ${TO_DAY}`);
  process.exit(1);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── Last.fm ────────────────────────────────────────────────────────────────
let lfmLast = 0, lfmCalls = 0, proGated = false;

async function lfm(params) {
  if (proGated) throw new Error('Last.fm key is Pro-gated (error 33)');
  const gap = 1000 / RATE;
  const wait = lfmLast + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lfmLast = Date.now();
  lfmCalls++;
  const qs = new URLSearchParams({ ...params, api_key: LFM_KEY, format: 'json' });
  const r = await fetch(`https://ws.audioscrobbler.com/2.0/?${qs}`);
  const body = await r.text();
  let d = null;
  try { d = JSON.parse(body); } catch {
    throw new Error(`Last.fm returned non-JSON (HTTP ${r.status})`);
  }
  if (d && d.error) {
    // ERROR 33 IS A FACT ABOUT THE KEY, NOT ABOUT THIS HANDLE, so the first one
    // stops the whole run rather than marking 355 handles as failures. Same
    // reasoning as lfmKeyRefused in the cron, and NOT persisted: a later run
    // asks for real.
    if (Number(d.error) === 33) { proGated = true; }
    throw new Error(`Last.fm error ${d.error}: ${d.message}`);
  }
  if (!r.ok) throw new Error(`Last.fm HTTP ${r.status}`);
  return d;
}

// A play's album/mbid fields arrive as { '#text': '...' } and are routinely
// EMPTY STRINGS rather than absent. '' is normalised to null so that "this
// scrobbler sends no album" cannot be read later as an album named ''.
const textOf = (v) => {
  const s = (v && typeof v === 'object' ? v['#text'] : v);
  const t = typeof s === 'string' ? s.trim() : '';
  return t === '' ? null : t;
};

/*
 * Every play this handle made in the window, as rows ready to insert.
 *
 * OCCURRENCE IS ASSIGNED HERE, grouped by exactly the columns the unique
 * constraint names (minus occurrence itself). The Nth play of one song at one
 * second gets N-1 so both rows survive -- a key without it would reproduce the
 * bug test_chartsfy_cron.mjs §7 exists for, permanently and in storage.
 */
export async function rawPlaysFor(uid, handle, from = FROM, to = TO) {
  const rows = [];
  const seen = new Map();          // uid|handle|uts|artist|track -> count so far
  let pages = 1, seenPlays = 0, nowPlaying = 0, undated = 0, tracked = 0;

  for (let page = 1; page <= pages; page++) {
    if (page > MAX_PAGES) {
      throw new Error(`more than ${MAX_PAGES} pages (${seenPlays} plays so far); `
                      + 'refusing to report a partial window as complete');
    }
    const d = await lfm({ method: 'user.getRecentTracks', user: handle,
                          from: String(from), to: String(to - 1),
                          limit: '200', page: String(page) });
    const rt = d?.recenttracks;
    const list = Array.isArray(rt?.track) ? rt.track : (rt?.track ? [rt.track] : []);
    const total = Number(rt?.['@attr']?.totalPages || 1);
    if (Number.isFinite(total) && total > pages) pages = total;

    for (const s of list) {
      // A NOW-PLAYING TRACK IS NOT A SCROBBLE YET. Storing it would put a play
      // at whichever instant the backfill happened to run.
      //
      // ITS `continue` IS DEFENSIVE AND THE COUNTER IS NOT. Last.fm omits
      // `date` on a now-playing track, so the undated guard below already stops
      // it from being stored and deleting the `continue` alone fails no check
      // (measured, not assumed -- mutation M2 scored 0 the first time). What
      // this line uniquely decides is which of two DIFFERENT FACTS gets
      // reported: "the fan is listening right now" and "Last.fm sent a play we
      // could not read" have different causes and only the second is a thing to
      // look into. Keeping the `continue` means the storing rule does not rest
      // on an undocumented habit of the API either, which is the case the test
      // drives directly by handing it a now-playing track that DOES carry one.
      if (s?.['@attr']?.nowplaying) { nowPlaying++; continue; }
      if (!s?.date?.uts) { undated++; continue; }
      const uts = Number(s.date.uts);
      if (!Number.isFinite(uts) || uts < from || uts >= to) continue;

      const artist = textOf(s.artist);
      const track  = typeof s.name === 'string' ? s.name.trim() : '';
      // artist and track are NOT NULL in the table, so a play missing either is
      // unstorable. Counted rather than dropped in silence.
      if (!artist || !track) { undated++; continue; }
      seenPlays++;

      const key = `${uts}\u0000${artist}\u0000${track}`;
      const occ = seen.get(key) || 0;
      seen.set(key, occ + 1);

      const id = lfmTrackIdFor(s);
      if (id) tracked++;

      rows.push({
        app_user_id: uid,
        handle,
        artist,
        track,
        album:       textOf(s.album),
        track_mbid:  textOf(s.mbid),
        artist_mbid: textOf(s.artist?.mbid),
        played_at:   new Date(uts * 1000).toISOString(),
        occurrence:  occ,
        track_id:    id || null,
      });
    }
    if (!list.length) break;
  }
  return { rows, pages, seenPlays, nowPlaying, undated, tracked };
}

// ── writing ────────────────────────────────────────────────────────────────
const CONFLICT = 'app_user_id,handle,played_at,artist,track,occurrence';

/*
 * INSERT-ONLY. ignoreDuplicates makes this ON CONFLICT DO NOTHING, so a row
 * already stored is left exactly as it is and a re-run costs nothing but the
 * reads. .select('id') is what makes `inserted` a MEASURED number rather than
 * the payload's length -- CLAUDE.md records a run reporting "rows written: 5843"
 * for a source where 17 accounts had written nothing, because the counter was
 * incremented from what was SENT.
 */
export async function storeRows(client, rows) {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const { data, error } = await client
      .from('lastfm_scrobbles')
      .upsert(chunk, { onConflict: CONFLICT, ignoreDuplicates: true })
      .select('id');
    if (error) throw new Error(`lastfm_scrobbles insert: ${error.message}`);
    inserted += (data || []).length;
  }
  return inserted;
}

// ── the board's Last.fm handles ────────────────────────────────────────────
/*
 * ORDERED EXPLICITLY, because SKIP_HANDLES is an index into this list and an
 * unordered select has no stable order to index into. PostgREST re-sorts on
 * every request and ties may come back in any order, which is the fault
 * api/wrapped.js was fixed for on 2026-12-31 -- there it double-counted rows,
 * here it would make "resume at 300" skip a different 300 handles.
 */
async function lastfmHandles() {
  const out = [], seen = new Set();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('linked_accounts')
      .select('app_user_id,source_username')
      .eq('source', 'lastfm')
      .order('app_user_id', { ascending: true })
      .order('source_username', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`linked_accounts: ${error.message}`);
    for (const r of data || []) {
      const handle = String(r.source_username || '').trim().replace(/^@/, '');
      if (!handle || !r.app_user_id) continue;
      const key = r.app_user_id + '\u0000' + handle.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (ONLY && handle.toLowerCase() !== ONLY) continue;
      out.push({ uid: String(r.app_user_id), handle });
    }
    if (!data || data.length < PAGE) break;
  }
  const after = SKIP > 0 ? out.slice(SKIP) : out;
  return LIMIT > 0 ? after.slice(0, LIMIT) : after;
}

/*
 * THE WINDOW IS SWEPT NEWEST-FIRST, IN BOUNDED CHUNKS.
 *
 * Two reasons, and the first is the one that decides the order. A deep handle is
 * ~1,900 pages over its whole Last.fm life, so one 20-year request risks tripping
 * MAX_PAGES and LOSING THAT HANDLE ENTIRELY for the whole span -- a refusal is
 * per request, so a bounded chunk confines it to one year of one fan. And
 * because a run can be cut off (the timeout, a usage limit, the key being
 * cancelled), the order decides WHAT survives being cut off: newest-first means
 * the loss is always the oldest and thinnest history, never this year's.
 *
 * CHUNK_MONTHS=0 keeps the original single-window behaviour, which is what every
 * run before 2026-12-31 used and what the test drives.
 */
export function windowChunks() {
  if (!CHUNK_MONTHS) return [{ from: FROM, to: TO, label: `${FROM_DAY} -> ${TO_DAY}` }];
  const out = [];
  const end = new Date(TO_DAY + 'T00:00:00Z');
  const floor = new Date(FROM_DAY + 'T00:00:00Z');
  let hi = end;
  while (hi > floor) {
    const lo = new Date(hi);
    lo.setUTCMonth(lo.getUTCMonth() - CHUNK_MONTHS);
    const from = lo < floor ? floor : lo;
    out.push({
      from: Math.floor(from.getTime() / 1000),
      to: Math.floor(hi.getTime() / 1000),
      label: `${from.toISOString().slice(0, 10)} -> ${hi.toISOString().slice(0, 10)}`,
    });
    hi = from;
  }
  return out;                        // already newest-first
}

async function main() {
  console.log(`WRITE=${WRITE ? 1 : 0}  window: ${FROM_DAY} -> ${TO_DAY} (exclusive)`);
  if (!WRITE) console.log('DRY RUN -- nothing is written. Set WRITE=1 to store.\n');

  const handles = await lastfmHandles();
  console.log(`last.fm handles: ${handles.length}`
              + (SKIP > 0 ? `  (skipping the first ${SKIP} of the first chunk)` : ''));

  const chunks = windowChunks().slice(SKIP_CHUNKS);
  console.log(`chunks: ${chunks.length}, newest first`
              + (SKIP_CHUNKS > 0 ? `  (skipped ${SKIP_CHUNKS})` : '') + '\n');

  const failures = [];
  let okHandles = 0, totalPlays = 0, totalTracked = 0, totalInserted = 0;
  let totalNowPlaying = 0, totalUndated = 0, maxPages = 0, withAlbum = 0;

  outer:
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    // RESUME IS TWO-DIMENSIONAL, so SKIP_HANDLES applies to the FIRST chunk only.
    // "died at chunk 3, handle 120" resumes exactly as SKIP_CHUNKS=3
    // SKIP_HANDLES=120; applying it to every chunk would silently skip the same
    // 120 fans in all of them.
    const from = c === 0 ? SKIP : 0;
    console.log(`--- chunk ${SKIP_CHUNKS + c + 1}/${SKIP_CHUNKS + chunks.length}: ${chunk.label} ---`);

    for (let i = from; i < handles.length; i++) {
      const h = handles[i];
      try {
        const r = await rawPlaysFor(h.uid, h.handle, chunk.from, chunk.to);
        okHandles++;
        totalPlays += r.seenPlays;
        totalTracked += r.tracked;
        totalNowPlaying += r.nowPlaying;
        totalUndated += r.undated;
        withAlbum += r.rows.filter(x => x.album).length;
        if (r.pages > maxPages) maxPages = r.pages;

        let ins = 0;
        if (WRITE && r.rows.length) ins = await storeRows(sb, r.rows);
        totalInserted += ins;

        // PER HANDLE, so a cut-off run resumes from the last line printed, and
        // so a handle that reads a lot and stores nothing is visible. Quiet
        // handles are not printed once a chunk is plainly working, or a 12-chunk
        // sweep of 355 handles buries the ones that matter in 4,000 lines.
        if (r.seenPlays || ins) {
          console.log(`  [${String(SKIP_CHUNKS + c + 1).padStart(2)}/${String(i + 1).padStart(4)}] `
                      + `${h.handle}: ${r.seenPlays} plays over ${r.pages} page(s)`
                      + (WRITE ? `, inserted ${ins}` : ''));
        }
      } catch (e) {
        failures.push(`[chunk ${SKIP_CHUNKS + c + 1}] ${h.handle}: ${e.message}`);
        console.log(`  [${String(SKIP_CHUNKS + c + 1).padStart(2)}/${String(i + 1).padStart(4)}] `
                    + `${h.handle}: FAILED -- ${e.message}`);
        if (proGated) break outer;
      }
    }
  }

  console.log(`\nhandle-chunks read: ${okHandles}   failed: ${failures.length}`);
  console.log(`last.fm calls: ${lfmCalls}   deepest handle: ${maxPages} page(s)`);
  console.log(`plays in window: ${totalPlays}   of them campaign tracks: ${totalTracked}`);
  // THE ALBUM IS THE POINT, so its coverage is reported rather than assumed. The
  // Wrapped capture measured 100% on ONE account and CLAUDE.md flags that as a
  // property of that fan's scrobbler, not of the API.
  console.log(`plays carrying an album: ${withAlbum}`
              + (totalPlays ? ` (${(withAlbum / totalPlays * 100).toFixed(1)}%)` : ''));
  console.log(`skipped: ${totalNowPlaying} now-playing, ${totalUndated} undated/unnamed`);
  if (failures.length) {
    console.log('  failures (first 12):');
    for (const f of failures.slice(0, 12)) console.log(`    ${f}`);
  }
  if (proGated) {
    console.error('\n::error::Last.fm answered error 33 (Pro required). Run stopped.');
    return 3;
  }

  if (!WRITE) {
    console.log('\nDRY RUN -- nothing stored.');
    return 0;
  }
  // READ AND STORED ARE TWO NUMBERS. A re-run legitimately inserts 0 of a large
  // read; a FIRST run that does is a write path that is failing quietly.
  console.log(`\nrows INSERTED: ${totalInserted} (of ${totalPlays} read; `
              + `the rest were already stored)`);
  if (failures.length) {
    console.error('::error::Some handles were not read. Re-run to fill them in '
                  + '(inserts are ON CONFLICT DO NOTHING, so it costs only the reads).');
    return 4;
  }
  return 0;
}

// Importable for the test, which drives rawPlaysFor and storeRows and never
// calls main -- a bare top-level await would run the whole backfill on import.
if (process.env.LFM_RAW_NO_MAIN !== '1') {
  main().then(c => process.exit(c)).catch(e => {
    console.error(`::error::${e.stack || e.message}`);
    process.exit(1);
  });
}
