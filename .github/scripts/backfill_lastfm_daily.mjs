/*
 * BACKFILL user_daily_counts FROM LAST.FM, DAY BY DAY.
 *
 *   WRITE=0 node .github/scripts/backfill_lastfm_daily.mjs
 *   WRITE=1 FROM=2026-12-02 TO=2026-12-29 node .github/scripts/backfill_lastfm_daily.mjs
 *
 * ── WHY ───────────────────────────────────────────────────────────────────
 *
 * MEASURED, not inferred (supabase/2026_12_probe_daily_row_shape.sql). Rows in
 * user_daily_counts, per day:
 *
 *     2026-11-27 .. 12-01   171, 171, 171, 171, 171
 *     2026-12-02 .. 12-28   58, 59, 59, 59, 59, 58, 59 ... 60, 60
 *     2026-12-29            172
 *     2026-12-30            213
 *
 * A cliff of 171 -> 58 overnight on 2 December, holding for 27 days, and
 * recovering the moment Pro came back. 2026-12-01 is the day Last.fm's API went
 * Pro-only (error 33), and CLAUDE.md records the runs: 55 refreshed, 119 failed.
 *
 * A FAILED FAN KEEPS THEIR BOARD ROW BUT GETS NO DAILY ROW. That asymmetry is
 * why nobody saw it: the leaderboard stayed fully populated with last-known
 * numbers (CLAUDE.md says so in as many words), while the durable per-day store
 * -- which the badges grid, /api/user-week and the whole Recap read -- simply
 * had nothing for ~113 fans for 27 days. The Recap's "you streamed" figure is
 * short by all of it, and the daily figures are high-water marks, so nothing
 * repairs it later on its own.
 *
 * ── WHAT THIS DOES ────────────────────────────────────────────────────────
 *
 * user.getRecentTracks is the ONLY Last.fm method with dates inside it. It takes
 * from/to, returns 200 scrobbles a page newest-first, and each carries date.uts
 * -- so the plays can be bucketed into real UTC days and matched to tracked
 * songs with the cron's own matcher.
 *
 * ONE MATCHER, IMPORTED, NEVER COPIED. lfmTrackIdFor comes from
 * api/cron-scrobbles.js, so this and the hourly board cannot disagree about what
 * a campaign play is. CLAUDE.md records four title matchers drifting apart for a
 * month; a copy is not an option. That module opens with an unguarded
 * `Redis.fromEnv()`, which is why the workflow sets dummy Upstash variables: the
 * client is constructed and never used.
 *
 * ── HOW IT MERGES, AND WHY IT IS MAX AND NOT SUM ──────────────────────────
 *
 * Every write is greatest(recorded, lastfm), per song, per fan, per day. A
 * column can only rise.
 *
 * The live pipeline SUMS its sources. Summing here would be wrong in the one
 * direction that cannot be undone: a daily figure is a high-water mark, so a day
 * inflated by double counting keeps its floor for ever, while a day left short
 * can be raised by any later run. For the ~113 fans with no other scrobbler the
 * two are identical anyway -- their Last.fm figure IS their figure. Only a fan
 * who ran Last.fm and the extension on DIFFERENT Spotify accounts is
 * under-counted by this, and nothing in any table we own can tell that case from
 * the overlapping one (CLAUDE.md: "nothing joins a Spotify account to a Last.fm
 * account, so only the fan knows").
 *
 * A fan's own handles ARE summed with each other, because that is what the live
 * pipeline does per account and a fan runs several handles precisely to get past
 * Last.fm's daily scrobble cap.
 *
 * ── WHAT IT WILL NOT DO ───────────────────────────────────────────────────
 *
 * It never lowers a figure, never touches by_source or chartsfy_counts, and
 * never writes a column the table does not have (the fault that made the
 * Chartsfy day-end repair a no-op for its whole life). Re-running is a no-op.
 */
import { createClient } from '@supabase/supabase-js';
import { lfmTrackIdFor } from '../../api/cron-scrobbles.js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
  process.exit(1);
}
const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const WRITE = process.env.WRITE === '1';
// The December hole by default: the first day the Pro gate bit through the last
// day before it lifted. Widen with FROM/TO to cover the whole Recap window.
const FROM_DAY = process.env.FROM || '2026-12-02';
const TO_DAY   = process.env.TO   || '2026-12-29';   // exclusive
const ONLY     = (process.env.ONLY_HANDLE || '').trim().toLowerCase();
const LIMIT    = Number(process.env.LIMIT_HANDLES || 0);

const LFM_KEY  = process.env.LASTFM_KEY || '666b8ef2f3cc360fbc20df275fba2981';
const RATE     = Math.max(1, Number(process.env.LASTFM_RATE_PER_SEC || 4));
// A refusal, not a silent truncation. 200 scrobbles a page, so 400 pages is
// 80,000 plays in the window for one handle -- far past any real fan.
const MAX_PAGES = Math.max(1, Number(process.env.MAX_PAGES || 400));

// TODAY IS REFUSED, because every row is now written WHOLE (see mergeRows) and a
// whole-row write is only safe where nothing else is writing that row. For a day
// in the past nothing is: user_daily_counts rows are written for the CURRENT day
// (the Chartsfy day-end repair touches yesterday, and only rows that already
// exist). Today's row is written by the hourly cron, which recomputes it from
// every source -- so a backfill has nothing to add there and could, in the gap
// between its read and its write, hand back a figure the cron had just raised.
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
    // stops the whole run rather than marking 356 handles as failures. Same
    // reasoning as lfmKeyRefused in the cron, and NOT persisted anywhere: the
    // next run asks for real.
    if (Number(d.error) === 33) { proGated = true; }
    throw new Error(`Last.fm error ${d.error}: ${d.message}`);
  }
  if (!r.ok) throw new Error(`Last.fm HTTP ${r.status}`);
  return d;
}

// Every tracked play this handle made in the window, as { day: { trackId: n } }.
export async function dailyCountsFor(handle) {
  const byDay = new Map();
  let pages = 1, scrobbles = 0, tracked = 0;
  for (let page = 1; page <= pages; page++) {
    if (page > MAX_PAGES) {
      throw new Error(`more than ${MAX_PAGES} pages (${scrobbles} scrobbles so far); `
                      + 'refusing to store a partial window');
    }
    const d = await lfm({ method: 'user.getRecentTracks', user: handle,
                          from: String(FROM), to: String(TO - 1),
                          limit: '200', page: String(page) });
    const rt = d?.recenttracks;
    const list = Array.isArray(rt?.track) ? rt.track : (rt?.track ? [rt.track] : []);
    const total = Number(rt?.['@attr']?.totalPages || 1);
    if (Number.isFinite(total) && total > pages) pages = total;
    for (const s of list) {
      // A NOW-PLAYING TRACK CARRIES NO DATE and is not a scrobble yet. Counting
      // it would put a play on whichever day the backfill happened to run.
      if (!s?.date?.uts) continue;
      const uts = Number(s.date.uts);
      if (!Number.isFinite(uts) || uts < FROM || uts >= TO) continue;
      scrobbles++;
      const id = lfmTrackIdFor(s);
      if (!id) continue;
      tracked++;
      const day = dayKeyOf(uts);
      let row = byDay.get(day);
      if (!row) { row = {}; byDay.set(day, row); }
      row[id] = (row[id] || 0) + 1;
    }
    if (!list.length) break;
  }
  return { byDay, scrobbles, tracked, pages };
}

// ── the board's Last.fm handles ────────────────────────────────────────────
async function lastfmHandles() {
  const { data, error } = await sb
    .from('linked_accounts')
    .select('app_user_id,source_username')
    .eq('source', 'lastfm')
    .limit(20000);
  if (error) throw new Error(`linked_accounts: ${error.message}`);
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

// WHICH COLUMNS THE TABLE HAS, read from the table rather than from a list.
// A hand-kept list of track ids is what made the Chartsfy day-end repair throw
// on every pass that had work to do, for its whole life, while reporting the
// reason into a payload nobody read.
async function trackColumns() {
  const { data, error } = await sb.from('user_daily_counts').select('*').limit(1);
  if (error) throw new Error(`user_daily_counts sample: ${error.message}`);
  const row = (data || [])[0];
  if (!row) throw new Error('user_daily_counts is empty; not guessing which columns exist');
  const skip = new Set(['app_user_id', 'day_key', 'updated_at', 'by_source', 'chartsfy_counts', 'id']);
  return Object.keys(row).filter(k => !skip.has(k) && typeof row[k] === 'number');
}

// ── the merge, pulled out so it can be driven directly ─────────────────────
//
// IT IS THE WHOLE RISK OF THIS SCRIPT. Everything above only reads; this is
// what decides what lands in a store whose daily figures are high-water marks
// and therefore cannot be lowered afterwards. Three rules, and each fails
// silently if it goes:
//
//   * greatest(), never a sum, against what is stored.
//   * a column the table does not have is SKIPPED AND NAMED, never written --
//     PostgREST rejects the whole request over one unknown column, which is how
//     the Chartsfy day-end repair did nothing for its entire life.
//   * a row whose every column is already >= ours is not written at all, so a
//     re-run is a genuine no-op rather than a no-op-shaped UPDATE.
export function mergeRows(perFan, existing, colSet, nowIso = new Date().toISOString()) {
  const writes = [];
  const perDayGain = new Map();
  const skippedCols = new Set();
  let rowsNew = 0, rowsRaised = 0, playsGained = 0;
  const cols = [...colSet];
  for (const [uid, days] of perFan) {
    for (const [day, counts] of days) {
      const prev = existing.get(uid + '\u0000' + day) || null;
      const row = { app_user_id: uid, day_key: day, updated_at: nowIso };
      let gained = 0, changed = false;
      // EVERY ROW CARRIES EVERY COLUMN, and this is not tidiness.
      //
      // PostgREST builds ONE insert from the whole batch using the UNION of the
      // payload's keys, fills a key a row lacks with NULL -- not with the
      // column's DEFAULT -- and then writes that NULL back through
      // `DO UPDATE SET col = excluded.col`. So a row carrying only the songs its
      // fan played did two things at once: it was rejected outright on a
      // not-null column (`null value in column "jump"`, which is how this was
      // found -- the whole 185,417-play write failed at batch 0), and for a row
      // that did insert it would have ZEROED every song the fan did not play
      // that day. The second is the dangerous one: it reads as a successful
      // write and silently empties a day.
      //
      // So an unplayed column takes the STORED figure, never 0, and a figure can
      // still only rise. For a brand-new row there is nothing stored and 0 is
      // the truth.
      for (const id of cols) {
        const was = Number(prev?.[id] || 0);
        const n = Number(counts[id] || 0);
        const now = Math.max(was, n);
        if (now !== was) { changed = true; gained += now - was; }
        row[id] = now;
      }
      for (const id of Object.keys(counts)) if (!colSet.has(id)) skippedCols.add(id);
      if (!changed) continue;
      if (prev) rowsRaised++; else rowsNew++;
      playsGained += gained;
      perDayGain.set(day, (perDayGain.get(day) || 0) + gained);
      writes.push(row);
    }
  }
  return { writes, rowsNew, rowsRaised, playsGained, perDayGain, skippedCols };
}

async function main() {
  console.log(`WRITE=${WRITE ? 1 : 0}  window: ${FROM_DAY} -> ${TO_DAY} (exclusive)`);
  // CHECKED HERE RATHER THAN AT MODULE SCOPE. A `process.exit` beside the
  // constants makes the module unimportable, so the test harness -- which loads
  // it to drive mergeRows and dailyCountsFor, and never calls main -- died on
  // the import instead of running a single check.
  if (TO_DAY > TODAY_UTC) {
    console.error(`::error::TO (${TO_DAY}) must not reach past today (${TODAY_UTC}). `
                  + 'Today\'s row belongs to the hourly cron, which recomputes it from '
                  + 'every source; a whole-row backfill write would race it. Nothing read.');
    return 2;
  }
  if (!WRITE) console.log('DRY RUN -- nothing is written. Set WRITE=1 to store.\n');

  const cols = await trackColumns();
  console.log(`track columns the table has: ${cols.length}`);
  const colSet = new Set(cols);

  const handles = await lastfmHandles();
  console.log(`last.fm handles: ${handles.length}\n`);

  // Summed ACROSS a fan's handles, then max-merged against what is stored.
  const perFan = new Map();            // uid -> Map(day -> { trackId: n })
  const failures = [];
  let okHandles = 0, totalScrobbles = 0, totalTracked = 0, maxPages = 0;

  for (const h of handles) {
    try {
      const r = await dailyCountsFor(h.handle);
      okHandles++;
      totalScrobbles += r.scrobbles;
      totalTracked += r.tracked;
      if (r.pages > maxPages) maxPages = r.pages;
      let fan = perFan.get(h.uid);
      if (!fan) { fan = new Map(); perFan.set(h.uid, fan); }
      for (const [day, counts] of r.byDay) {
        let into = fan.get(day);
        if (!into) { into = {}; fan.set(day, into); }
        for (const [id, n] of Object.entries(counts)) into[id] = (into[id] || 0) + n;
      }
    } catch (e) {
      failures.push(`${h.handle}: ${e.message}`);
      if (proGated) break;
    }
  }

  console.log(`handles read: ${okHandles}/${handles.length}   failed: ${failures.length}`);
  console.log(`last.fm calls: ${lfmCalls}   deepest handle: ${maxPages} page(s)`);
  console.log(`scrobbles in window: ${totalScrobbles}   of them tracked songs: ${totalTracked}`);
  if (failures.length) {
    console.log(`  failures (first 12):`);
    for (const f of failures.slice(0, 12)) console.log(`    ${f}`);
  }
  if (proGated) {
    console.error('\n::error::Last.fm answered error 33 (Pro required). Nothing was stored.');
    return 3;
  }

  // ── merge ────────────────────────────────────────────────────────────────
  const uids = [...perFan.keys()];
  const existing = new Map();          // uid\0day -> row
  for (let i = 0; i < uids.length; i += 50) {
    const slice = uids.slice(i, i + 50);
    const { data, error } = await sb
      .from('user_daily_counts')
      .select('*')
      .in('app_user_id', slice)
      .gte('day_key', FROM_DAY)
      .lt('day_key', TO_DAY);
    if (error) throw new Error(`read existing: ${error.message}`);
    for (const r of data || []) existing.set(r.app_user_id + '\u0000' + r.day_key, r);
  }

  const { writes, rowsNew, rowsRaised, playsGained, perDayGain, skippedCols } =
    mergeRows(perFan, existing, colSet);

  console.log(`\nrows that would be CREATED: ${rowsNew}   raised: ${rowsRaised}   plays gained: ${playsGained}`);
  if (skippedCols.size) {
    // A song with no column is a day of its plays lost, so it is NAMED rather
    // than folded into the total.
    console.log(`  SKIPPED (no column in the table yet): ${[...skippedCols].join(', ')}`);
  }
  console.log('  per day:');
  for (const day of [...perDayGain.keys()].sort()) {
    console.log(`    ${day}  +${perDayGain.get(day)}`);
  }

  if (!WRITE) {
    console.log('\nDRY RUN -- nothing stored.');
    return 0;
  }

  let stored = 0;
  for (let i = 0; i < writes.length; i += 200) {
    const batch = writes.slice(i, i + 200);
    const { error } = await sb
      .from('user_daily_counts')
      .upsert(batch, { onConflict: 'app_user_id,day_key' });
    if (error) {
      console.error(`::error::write failed at batch ${i}: ${error.message}`);
      return 4;
    }
    stored += batch.length;
  }
  console.log(`\nrows stored: ${stored}`);
  return 0;
}

main().then(c => process.exit(c)).catch(err => {
  console.error(`::error::${err?.message || err}`);
  process.exit(1);
});
