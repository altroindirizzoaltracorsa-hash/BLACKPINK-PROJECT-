/*
 * THE user_daily_counts MERGE, SHARED BY EVERY DAY-LEVEL BACKFILL.
 *
 * Side-effect free on purpose: no Supabase client at module scope, no main(),
 * nothing read from process.env. backfill_lastfm_daily.mjs has to be STAGED
 * into a temp directory with its main() neutered before a test can touch it
 * (see test_lastfm_backfill.mjs), and the thing that most needs driving in a
 * test is exactly this file. Importing it costs nothing.
 *
 * WHY IT IS SHARED AND NOT COPIED. This is the whole risk of a backfill:
 * everything else only reads, and this is what decides what lands in a store
 * whose daily figures are HIGH-WATER MARKS and therefore cannot be lowered
 * afterwards. A second copy would drift, and the drift would be invisible --
 * CLAUDE.md records four title matchers doing precisely that for a month, so
 * that one play counted or not depending on how a fan listened.
 *
 * Extracted verbatim from backfill_lastfm_daily.mjs on 2026-12-31, which had
 * already applied seven windows with it. Not one rule changed.
 */

// WHICH COLUMNS THE TABLE HAS, read from the table rather than from a list.
// A hand-kept list of track ids is what made the Chartsfy day-end repair throw
// on every pass that had work to do, for its whole life, while reporting the
// reason into a payload nobody read.
export async function trackColumns(sb) {
  const { data, error } = await sb.from('user_daily_counts').select('*').limit(1);
  if (error) throw new Error(`user_daily_counts sample: ${error.message}`);
  const row = (data || [])[0];
  if (!row) throw new Error('user_daily_counts is empty; not guessing which columns exist');
  const skip = new Set(['app_user_id', 'day_key', 'updated_at', 'by_source', 'chartsfy_counts', 'id']);
  return Object.keys(row).filter(k => !skip.has(k) && typeof row[k] === 'number');
}

// Every stored row for these fans in the window, keyed uid\0day.
//
// PAGED, AND THE PAGING IS WHY THIS FUNCTION EXISTS AS A FUNCTION. PostgREST
// caps a select at 1000 rows and says nothing about it. This read asked for 50
// fans across a 184-day window -- up to ~9,200 rows -- and got 1000. Every row
// past the cap came back INVISIBLE, so `prev` was null, `Math.max(0, n)`
// returned the backfilling source's own count, and the upsert OVERWROTE a
// combined all-sources figure with a single-source one.
//
// MEASURED: on 2026-12-31 the Stats.fm run lowered 1,627 rows. One fan's Recap
// went 159,906 -> 80,814, and their 20-24 November read jump 17/25/17/2/0 where
// the untouched days either side read 148/149/146.
//
// IT IS THE SAME 1000-ROW CAP api/wrapped.js was fixed for the same morning,
// reused four hours later. So: ordered by the WHOLE primary key (one day_key is
// 200+ tied rows, and OFFSET over a non-unique sort returns a row twice and
// another never), paged with .range(), and a page that comes back full is
// followed by another rather than assumed to be the end.
export async function readExisting(sb, uids, fromDay, toDay) {
  const existing = new Map();
  const PAGE = 1000;
  for (let i = 0; i < uids.length; i += 50) {
    const slice = uids.slice(i, i + 50);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await sb
        .from('user_daily_counts')
        .select('*')
        .in('app_user_id', slice)
        .gte('day_key', fromDay)
        .lt('day_key', toDay)
        .order('day_key', { ascending: true })
        .order('app_user_id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`read existing: ${error.message}`);
      const rows = data || [];
      for (const r of rows) existing.set(r.app_user_id + '\u0000' + r.day_key, r);
      if (rows.length < PAGE) break;
    }
  }
  return existing;
}

// IT IS THE WHOLE RISK OF A BACKFILL. Three rules, and each fails silently if
// it goes:
//
//   * greatest(), never a sum, against what is stored.
//   * a column the table does not have is SKIPPED AND NAMED, never written --
//     PostgREST rejects the whole request over one unknown column, which is how
//     the Chartsfy day-end repair did nothing for its entire life.
//   * a row whose every column is already >= ours is not written at all, so a
//     re-run is a genuine no-op rather than a no-op-shaped UPDATE.
//
// WHY MAX AND NOT SUM. The live pipeline SUMS its sources. Summing here would
// be wrong in the one direction that cannot be undone: a daily figure is a
// high-water mark, so a day inflated by double counting keeps its floor for
// ever, while a day left short can be raised by any later run. For a fan whose
// only scrobbler is the one being backfilled the two are identical anyway --
// that source's figure IS their figure. Only a fan running two scrobblers on
// DIFFERENT Spotify accounts is under-counted by this, and nothing in any table
// we own can tell that case from the overlapping one (CLAUDE.md: "nothing joins
// a Spotify account to a Last.fm account, so only the fan knows").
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
      // found -- a whole 185,417-play write failed at batch 0), and for a row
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

export async function writeRows(sb, writes) {
  let stored = 0;
  for (let i = 0; i < writes.length; i += 200) {
    const batch = writes.slice(i, i + 200);
    const { error } = await sb
      .from('user_daily_counts')
      .upsert(batch, { onConflict: 'app_user_id,day_key' });
    if (error) throw new Error(`write failed at batch ${i}: ${error.message}`);
    stored += batch.length;
  }
  return stored;
}
