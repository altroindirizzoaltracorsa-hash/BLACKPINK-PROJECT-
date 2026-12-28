// GET /api/youtube-milestones   — the board the homepage toggle and /youtube read.
//
// PUBLIC, unlike /api/youtube-catalog. The catalog endpoint walks YouTube and
// is admin-gated because it spends quota; this one only reads rows we already
// have, so every visitor can call it. It never touches the YouTube API.
//
// Params (all optional):
//   ?kinds=mv,performance   what counts (default), or 'all'
//   ?near=<days>            only videos arriving within this many days
//   ?limit=<n>              cap the list
//
// Returns { asOf, capturedAt, floor, step, hasRates, counts, blackpink[], members[] }
// — already split, already sorted, so the page renders it without deciding
// anything. Each entry: { videoId, title, channel, artist, kind, views, next,
// gap, pct, rate, days, eta }.

const STEP = 100e6;                     // the public milestone ladder, per video
const nextMilestone = v => Math.ceil((v + 1) / STEP) * STEP;
const prevMilestone = v => Math.floor(v / STEP) * STEP;
const DEFAULT_KINDS = ['mv', 'performance'];
// How far behind the newest reading a video may fall before the board stops
// showing it. Not a tuning knob — it is the line between "the snapshot was
// partial today" and "this video is no longer being read".
const STALE_DAYS = 7;

// POSTGREST CAPS A SELECT AND SAYS NOTHING. `limit: '20000'` came back as
// exactly 1,000 rows -- the server's own max-rows -- so this endpoint was
// reading 8 days of an 83-day history and had no way to know. A round number
// is the only tell, and this repo has now been bitten three times: 1,000 on
// the Chartsfy overlap select, 20,000 on an extension listing, and here.
//
// THIS WAS NOT ONLY THE CROSSINGS. `gainsPerVideo` walks the same rows to find
// the oldest reading inside a 7-day window, so the board's "7-day avg" column
// has been computed over whatever fraction of a week survived the cap, for as
// long as there have been more than 1,000 rows to truncate.
//
// Paged rather than asked for more: raising the number just moves the cliff,
// and the next person to add a video would walk off it with no error anywhere.
const PAGE = 1000;
const sbRestPaged = async (path, params, hardCap = 60000) => {
  const out = [];
  for (let offset = 0; offset < hardCap; offset += PAGE) {
    const page = await sbRest(path, { ...params, limit: String(PAGE), offset: String(offset) });
    out.push(...page);
    // A short page is the last page. Equal to PAGE means there may be more,
    // and the loop stops at hardCap rather than running forever on a table
    // that keeps growing.
    if (page.length < PAGE) break;
  }
  return out;
};

const sbRest = async (path, params) => {
  const url = `${process.env.SUPABASE_URL}/rest/v1${path}?${new URLSearchParams(params)}`;
  const r = await fetch(url, {
    headers: {
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
      apikey: process.env.SUPABASE_SERVICE_KEY,
    },
  });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

// ── who the video belongs to ───────────────────────────────────────────────
// The board groups by ARTIST, not by channel, because a solo MV hosted on the
// BLACKPINK channel — SOLO, LALISA, On The Ground, FLOWER, MONEY — is still a
// solo song and filing it under the group reads as a bug.
//
// The channel cannot answer this (all five of those sit on BLACKPINK's) and
// the YouTube API does not say who an artist is, so it comes from the title,
// which on these channels is rigidly formatted: everything before the first
// dash is the credit. "JENNIE, Doechii - ExtraL", "ROSÉ & Bruno Mars - APT.",
// "JISOO X ZAYN - EYES CLOSED", "BLACKPINK X PUBG MOBILE - Ready For Love".
//
// Derived at read time rather than stored, so correcting the rule is a deploy
// and not a migration plus a backfill.
const MEMBERS = ['JISOO', 'JENNIE', 'ROSE', 'LISA'];
const strip = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

function artistOf(title, channel) {
  const credit = strip(String(title).split(/\s[-–—]\s/)[0]);
  // BLACKPINK first: "BLACKPINK X Selena Gomez" is the group's, not Selena's.
  if (credit.startsWith('BLACKPINK')) return 'BLACKPINK';
  for (const m of MEMBERS) {
    // startsWith, not includes: "JENNIE, Doechii" is Jennie's, while a title
    // that merely mentions a member later is not hers.
    if (credit.startsWith(m)) return m === 'ROSE' ? 'ROSÉ' : m;
  }
  // No usable credit (a Short's chatty title, say) → fall back to the channel.
  const ch = strip(channel);
  if (ch.includes('LLOUD') || ch.includes('LISA')) return 'LISA';
  for (const m of MEMBERS) if (ch.startsWith(m)) return m === 'ROSE' ? 'ROSÉ' : m;
  return 'BLACKPINK';
}

// Newest row per video. PostgREST has no DISTINCT ON, so this takes the rows
// newest-first and keeps the first sighting of each — the same shape roadTo1B()
// uses in api/girlgroups.js, and the table is small enough that one read is
// cheaper than a query per video.
function latestPerVideo(rows) {
  const out = new Map();
  for (const r of rows) if (!out.has(r.video_ref)) out.set(r.video_ref, r);
  return out;
}

// ── DAILY GAIN ─────────────────────────────────────────────────────────────
// Two numbers, because one of them alone would mislead.
//
// `gain` is the newest reading's delta NORMALISED to 24 hours. The raw
// daily_delta is "views since the previous reading", and that gap is not a day
// — GitHub delays scheduled runs on this repo by 2-5 hours routinely, so a run
// 29 hours after the last one shows 29 hours of views under a label saying
// "day". Dividing by hours_since and multiplying by 24 is the whole fix, and
// it is why hours_since exists on the table at all.
//
// `gain7` is a SPAN over the last week: views gained between the oldest and
// newest readings in the window, divided by the days actually elapsed. That is
// the Magnetic rule, and the table's own comment says why averaging the deltas
// instead would be wrong. It is the steadier figure and the one worth reading
// when yesterday was odd.
//
// A NEGATIVE GAIN IS REAL. YouTube recounts continuously and takes totals back
// down; the schema says anything reading daily_delta must cope with a negative
// and must not "fix" it. So nothing here clamps.
const RECENT_DAYS = 7;
function gainsPerVideo(rows) {
  const byVideo = new Map();
  for (const r of rows) {
    if (!byVideo.has(r.video_ref)) byVideo.set(r.video_ref, []);
    byVideo.get(r.video_ref).push(r);
  }
  const out = new Map();
  for (const [ref, list] of byVideo) {
    // The query already orders captured_at descending, but this does not rely
    // on that staying true.
    list.sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at));
    const newest = list[0];
    let gain = null;
    const hrs = Number(newest.hours_since);
    if (newest.daily_delta != null && Number.isFinite(hrs) && hrs > 0) {
      gain = Math.round((Number(newest.daily_delta) / hrs) * 24);
    }
    // The oldest reading still inside the window, so the span is real elapsed
    // time rather than a row count.
    const cutoff = Date.parse(newest.captured_at) - RECENT_DAYS * 86400000;
    let oldest = null;
    for (const r of list) if (Date.parse(r.captured_at) >= cutoff) oldest = r;
    let gain7 = null, spanDays = null;
    if (oldest && oldest !== newest) {
      spanDays = (Date.parse(newest.captured_at) - Date.parse(oldest.captured_at)) / 86400000;
      if (spanDays > 0) gain7 = Math.round((Number(newest.views) - Number(oldest.views)) / spanDays);
    }
    out.set(ref, { gain, gain7, gainSpanDays: spanDays });
  }
  return out;
}

// ── crossings ───────────────────────────────────────────────────────────────
// WHEN a video passed a milestone, worked out from the readings we already
// hold. Nothing stores a crossing, and until this existed the card could only
// say what a video had passed, never when -- so it printed no date at all
// rather than claim one nobody had checked.
//
// IT COSTS NO EXTRA QUERY. The handler already pulls every daily row to find
// the newest reading per video and to work out gains; this walks the same
// rows a second time.
//
// A FIRST READING IS NEVER A CROSSING, and this is the trap worth naming. A
// video added to the board at 2.4B has every milestone up to 2.4B behind it,
// and announcing "passed 2.4 BILLION" the day we started watching would be a
// claim about our own bookkeeping, not about the video. A crossing requires a
// reading BELOW the milestone followed by one at or above it, so a video's
// first ever reading can never produce one.
//
// THE DATE IS WHEN WE FIRST SAW IT ABOVE, not the instant it happened. The
// snapshot runs daily, so the real moment lies between two readings; the
// field is named `firstSeenAbove` so nobody downstream reads it as exact.
export function recentCrossings(rows, videoById, withinDays) {
  const byVideo = new Map();
  for (const r of rows) {
    if (!byVideo.has(r.video_ref)) byVideo.set(r.video_ref, []);
    byVideo.get(r.video_ref).push(r);
  }
  const out = [];
  const now = Date.now();
  for (const [ref, list] of byVideo) {
    const v = videoById.get(ref);
    if (!v) continue;
    // Oldest first: a crossing is a transition, so the order has to be the
    // order the readings happened in.
    list.sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at));
    let best = null;
    for (let i = 1; i < list.length; i++) {
      const before = Number(list[i - 1].views);
      const after  = Number(list[i].views);
      if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
      // A RECOUNT CAN TAKE A TOTAL BACK DOWN -- the schema says so and nothing
      // here may "fix" it. A fall below a milestone is not a crossing, and a
      // re-crossing of the same milestone afterwards is not news either; the
      // last upward transition is what stands.
      const stepBefore = Math.floor(before / STEP);
      const stepAfter  = Math.floor(after / STEP);
      if (stepAfter <= stepBefore) continue;
      best = {
        milestone: stepAfter * STEP,
        firstSeenAbove: list[i].date,
        capturedAt: list[i].captured_at,
        views: after,
      };
    }
    if (!best) continue;
    const ageDays = (now - Date.parse(best.capturedAt)) / 86400000;
    if (withinDays != null && ageDays > withinDays) continue;
    out.push({
      videoId: v.video_id,
      title: v.title,
      channel: v.channel,
      artist: artistOf(v.title, v.channel),
      kind: v.kind,
      ...best,
      // The card draws "NEXT UP ..." from these, so they travel with the
      // crossing rather than being recomputed by the client -- one definition
      // of the ladder, on the side that owns STEP.
      next: nextMilestone(best.views),
      gap: nextMilestone(best.views) - best.views,
      daysAgo: Math.max(0, Math.round(ageDays)),
    });
  }
  // Newest first, and on a tie the bigger milestone leads: two videos crossing
  // on the same day is common, and 2.1B is the better story than 300M.
  out.sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || b.milestone - a.milestone);
  return out;
}

export default async function handler(req, res) {
  // A visitor-facing board that moves once a day. A minute of shared cache
  // absorbs a rush without anyone seeing a stale milestone.
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return res.status(200).json({ error: 'not-configured', blackpink: [], members: [] });
  }

  const kindsParam = String(req.query.kinds || '').trim();
  const keepAll = kindsParam === 'all';
  const kinds = kindsParam && !keepAll
    ? kindsParam.split(',').map(s => s.trim()).filter(Boolean)
    : DEFAULT_KINDS;
  const crossWithin = req.query.crossed_within ? Number(req.query.crossed_within) : 30;
  // A couple of days of slack: a crossing is a transition, so the reading
  // BEFORE it has to be inside the window too.
  const histDays = Math.min(400, Math.max(RECENT_DAYS + 2, crossWithin + 3));
  const histFrom = new Date(Date.now() - histDays * 86400000).toISOString().slice(0, 10);
  const near = req.query.near ? Number(req.query.near) : null;
  const limit = req.query.limit ? Math.max(1, parseInt(req.query.limit, 10)) : null;

  try {
    const [videos, stats, rates] = await Promise.all([
      sbRest('/youtube_videos', {
        select: 'id,video_id,title,channel,kind',
        limit: '2000',
      }),
      sbRestPaged('/youtube_video_daily_stats', {
        // daily_delta and hours_since come along for the DAILY GAIN. They are
        // already on every row this query returns, so the gain costs no extra
        // request — it was being fetched and thrown away.
        select: 'video_ref,date,views,captured_at,daily_delta,hours_since',
        order: 'captured_at.desc',
        // BOUNDED BY DATE, so paging does not mean pulling the whole table on
        // every visitor request as the history grows. The window is whatever
        // the widest consumer needs: the 7-day gain, or the crossings window
        // if that is wider.
        date: `gte.${histFrom}`,
      }),
      sbRest('/youtube_video_rates', {
        select: 'video_ref,views_per_day,readings,span_days',
        limit: '2000',
      }),
    ]);

    if (!videos.length || !stats.length) {
      return res.status(200).json({
        asOf: null, blackpink: [], members: [],
        note: 'No readings yet — the daily snapshot has not run.',
      });
    }

    const latest = latestPerVideo(stats);
    const gainOf = gainsPerVideo(stats);
    const rateOf = new Map(rates.map(r => [r.video_ref, r]));

    let asOf = null, capturedAt = null;
    const all = [];
    for (const v of videos) {
      const s = latest.get(v.id);
      if (!s) continue;                                   // never read yet
      if (!keepAll && !kinds.includes(v.kind)) continue;
      if (!asOf || s.date > asOf) { asOf = s.date; capturedAt = s.captured_at; }

      const views = Number(s.views);
      const next = nextMilestone(views), prev = prevMilestone(views);
      const r = rateOf.get(v.id);
      // A rate needs two readings; one reading yields null, never a guess.
      const rate = r && r.views_per_day != null && Number(r.views_per_day) > 0
        ? Number(r.views_per_day) : null;
      const gap = next - views;
      const days = rate ? gap / rate : null;

      all.push({
        videoId: v.video_id,
        title: v.title,
        channel: v.channel,
        artist: artistOf(v.title, v.channel),
        kind: v.kind,
        views, next, gap,
        pct: ((views - prev) / (next - prev)) * 100,
        rate,
        // The day's gain, and the steadier week-span version beside it.
        gain:  (gainOf.get(v.id) || {}).gain  ?? null,
        gain7: (gainOf.get(v.id) || {}).gain7 ?? null,
        gainSpanDays: (gainOf.get(v.id) || {}).gainSpanDays ?? null,
        days,
        eta: days == null ? null
          : new Date(Date.now() + days * 86400000).toISOString().slice(0, 10),
        readings: r ? r.readings : 1,
        _date: s.date,
      });
    }

    // A row the snapshot has stopped reading must leave, not sit there frozen.
    // The board stamps ONE "as of" date across the whole page, so a video that
    // dropped out of the catalogue — aged past the fresh-release window still
    // under the floor, renamed, made private, moved channel — would keep its
    // last reading and wear today's date. Stale beats missing nowhere here: a
    // view count is a number people quote. STALE_DAYS of slack, because a
    // partial snapshot can legitimately leave a few videos a day behind.
    const newest = all.reduce((d, x) => (x._date > d ? x._date : d), '');
    const cutoff = new Date(Date.parse(newest) - STALE_DAYS * 86400000)
      .toISOString().slice(0, 10);
    const fresh = all.filter(x => x._date >= cutoff);
    const dropped = all.length - fresh.length;
    all.length = 0;
    all.push(...fresh);
    for (const x of all) delete x._date;

    // Soonest first once rates exist, smallest gap until then. The two disagree
    // — a 16M gap at 130k/day is four months out while a 12.7M gap at 620k/day
    // lands in three weeks — so the board says which one it is using, rather
    // than letting the order quietly change meaning when the rates arrive.
    const hasRates = all.some(x => x.days != null);
    const sortedBy = hasRates ? 'soonest' : 'gap';
    all.sort(hasRates
      // Videos without a rate yet go last, ordered among themselves by gap.
      ? (a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || a.gap - b.gap
      : (a, b) => a.gap - b.gap);

    let list = all;
    if (near != null) list = list.filter(x => x.days != null && x.days <= near);
    if (limit != null) list = list.slice(0, limit);

    // Milestones recently PASSED, as opposed to the ones ahead. Computed off
    // the rows already fetched, filtered to the same kinds the board shows so
    // the homepage cannot announce something /youtube does not list.
    const videoById = new Map(videos.map(v => [v.id, v]));
    const crossings = recentCrossings(stats, videoById, crossWithin)
      .filter(c => keepAll || kinds.includes(c.kind));

    return res.status(200).json({
      asOf, capturedAt, step: STEP,
      kinds: keepAll ? 'all' : kinds,
      sortedBy, hasRates,
      // HOW MUCH HISTORY THIS CALL ACTUALLY SAW. The crossings list came back
      // empty while the same transition computed in SQL found seven, and the
      // first suspect is PostgREST capping the rows below the limit asked for
      // -- a cap this repo has already been bitten by twice (1,000 on a select,
      // 20,000 on an extension listing), both times reading as a real answer.
      // A row count and a day span cost nothing and tell the two apart.
      statRows: stats.length,
      statDays: new Set(stats.map(r => r.date)).size,
      counts: { total: all.length, shown: list.length, droppedStale: dropped },
      blackpink: list.filter(x => x.artist === 'BLACKPINK'),
      members: list.filter(x => x.artist !== 'BLACKPINK'),
      crossings,
    });
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e) });
  }
}
