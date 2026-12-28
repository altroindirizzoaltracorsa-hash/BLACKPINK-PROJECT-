import { createClient } from '@supabase/supabase-js';

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// Returns one signed-in user's frozen per-day campaign counts for the current
// week (or any range from `from` onward), read from the durable user_daily_counts
// archive written by api/cron-scrobbles.js. The badges page uses this for PAST
// days so they match the leaderboard/finalized board on every device — the client
// can't re-derive Musicat/Stats.fm history for past days, but the cron froze it
// here while it was still "today".
//
// Any failure (including the table not existing before its one-time migration is
// applied) degrades to an empty map so the client silently falls back to its own
// per-day computation.
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const appUserId = (req.query.appUserId || '').trim();
  const from      = (req.query.from || '').trim(); // week-start day key, YYYY-MM-DD
  if (!appUserId) return res.status(400).json({ error: 'appUserId required' });

  res.setHeader('Cache-Control', 'no-store');

  const sb = supabase();
  if (!sb) return res.status(200).json({ days: {} });

  const to = (req.query.to || '').trim(); // optional upper bound day key, YYYY-MM-DD

  // day_key is a zero-padded YYYY-MM-DD string, so lexical >=/<= is chronological.
  const runQuery = async (cols) => {
    let q = sb.from('user_daily_counts').select(cols).eq('app_user_id', appUserId);
    if (from) q = q.gte('day_key', from);
    if (to)   q = q.lte('day_key', to);
    return q.order('day_key', { ascending: true }).limit(100);
  };

  try {
    const BASE = 'day_key,jump,shutdown,ddududu,ltal,go';
    // The newer releases (LISA SaWaDiKa, JISOO CLICK, JENNIE's Fallen Angel EP) are
    // stored in their own columns; include them so the badges "Today's Challenge"
    // breakdown counts them like the campaign tracks. Both the new-release columns
    // and by_source were added after this table's first migration, so degrade in
    // tiers: full → totals+new → totals-only, keeping the grid working meanwhile.
    const NEW = 'sawadika,click,fallenangel,heaven';
    let hasBySource = true, hasNew = true;
    let r = await runQuery(`${BASE},${NEW},by_source`);
    if (r.error) { hasBySource = false; r = await runQuery(`${BASE},${NEW}`); }
    if (r.error) { hasNew = false;      r = await runQuery(BASE); }
    if (r.error) return res.status(200).json({ days: {} });
    const data = r.data;

    // "new trick" (ROSÉ) fetched in its OWN tolerant query — kept out of the NEW
    // group so a missing `newtrick` column can't collapse the ladder above (which
    // would drop sawadika/click/fallenangel/heaven from badges). No-ops to {} until
    // the column is migrated.
    const ntByDay = {};
    try {
      const nr = await runQuery('day_key,newtrick');
      if (!nr.error) for (const row of (nr.data || [])) ntByDay[row.day_key] = row.newtrick || 0;
    } catch {}

    // ADDICTED (JISOO, 2026-10-30) in its OWN tolerant query, for the same
    // reason newtrick has one: kept out of the NEW group so a missing
    // `addicted` column cannot collapse the ladder above it and drop
    // sawadika/click/fallenangel/heaven from the grid. It had no column at all
    // until the 2026-11 migration, which is why this grid showed no ADDICTED
    // row from release day — the count was being computed and had nowhere to go.
    const adByDay = {};
    try {
      const ar = await runQuery('day_key,addicted');
      if (!ar.error) for (const row of (ar.data || [])) adByDay[row.day_key] = row.addicted || 0;
    } catch {}

    // "Someone to Hold" (JENNIE, 2026-11-06) in its own tolerant query, same
    // reason as the two above. Added with the release rather than after the
    // grid is noticed to be missing a row.
    const sthByDay = {};
    try {
      const sr = await runQuery('day_key,sth');
      if (!sr.error) for (const row of (sr.data || [])) sthByDay[row.day_key] = row.sth || 0;
    } catch {}

    // "Leave With Me" (LISA, 2026-11-18) in its own tolerant query, same
    // reason as the three above: one column that does not exist yet must not
    // take the whole grid down with it.
    const lwmByDay = {};
    try {
      const lr = await runQuery('day_key,lwm');
      if (!lr.error) for (const row of (lr.data || [])) lwmByDay[row.day_key] = row.lwm || 0;
    } catch {}

    // "Power Trip" (JENNIE, 2026-11-20) in its own tolerant query, same reason.
    const ptByDay = {};
    try {
      const pr = await runQuery('day_key,powertrip');
      if (!pr.error) for (const row of (pr.data || [])) ptByDay[row.day_key] = row.powertrip || 0;
    } catch {}

    // "Sun Showers" (JISOO, 2026-11-20) in its own tolerant query, same reason.
    const ssByDay = {};
    try {
      const sr = await runQuery('day_key,sunshowers');
      if (!sr.error) for (const row of (sr.data || [])) ssByDay[row.day_key] = row.sunshowers || 0;
    } catch {}

    // The four 1 Billion Project targets (promoted 2026-12-16) and ccety
    // (LISA, 2026-12-04), each in its own tolerant query for the same reason
    // as the singles above: a column that is not migrated yet must leave the
    // others readable rather than failing the whole SELECT.
    //
    // ccety is here because it was MISSING -- its column was added and
    // written while nothing ever read it back, so the grid showed a flat zero
    // for it regardless of what a fan played. test_daily_count_columns.mjs
    // had been failing on exactly that since 2026-12-04.
    const ccetyByDay = {};
    try {
      const r_ccety = await runQuery('day_key,ccety');
      if (!r_ccety.error) for (const row of (r_ccety.data || [])) ccetyByDay[row.day_key] = row.ccety || 0;
    } catch {}
    const flowerByDay = {};
    try {
      const r_flower = await runQuery('day_key,flower');
      if (!r_flower.error) for (const row of (r_flower.data || [])) flowerByDay[row.day_key] = row.flower || 0;
    } catch {}
    const soloByDay = {};
    try {
      const r_solo = await runQuery('day_key,solo');
      if (!r_solo.error) for (const row of (r_solo.data || [])) soloByDay[row.day_key] = row.solo || 0;
    } catch {}
    const ttteByDay = {};
    try {
      const r_ttte = await runQuery('day_key,ttte');
      if (!r_ttte.error) for (const row of (r_ttte.data || [])) ttteByDay[row.day_key] = row.ttte || 0;
    } catch {}
    const rockstarByDay = {};
    try {
      const r_rockstar = await runQuery('day_key,rockstar');
      if (!r_rockstar.error) for (const row of (r_rockstar.data || [])) rockstarByDay[row.day_key] = row.rockstar || 0;
    } catch {}

    const days = {};
    for (const row of (data || [])) {
      days[row.day_key] = {
        jump:     row.jump     || 0,
        shutdown: row.shutdown || 0,
        ddududu:  row.ddududu  || 0,
        ltal:     row.ltal     || 0,
        go:       row.go       || 0,
        sawadika:    hasNew ? (row.sawadika    || 0) : 0,
        click:       hasNew ? (row.click       || 0) : 0,
        fallenangel: hasNew ? (row.fallenangel || 0) : 0,
        heaven:      hasNew ? (row.heaven      || 0) : 0,
        newtrick:    ntByDay[row.day_key] || 0,
        addicted:    adByDay[row.day_key] || 0,
        sth:         sthByDay[row.day_key] || 0,
        lwm:         lwmByDay[row.day_key] || 0,
        powertrip:   ptByDay[row.day_key] || 0,
        sunshowers:  ssByDay[row.day_key] || 0,
        ccety:       ccetyByDay[row.day_key] || 0,
        flower:      flowerByDay[row.day_key] || 0,
        solo:        soloByDay[row.day_key] || 0,
        ttte:        ttteByDay[row.day_key] || 0,
        rockstar:    rockstarByDay[row.day_key] || 0,
        by_source: hasBySource ? (row.by_source || null) : null,
      };
    }
    return res.status(200).json({ days });
  } catch (e) {
    return res.status(200).json({ days: {} });
  }
}
