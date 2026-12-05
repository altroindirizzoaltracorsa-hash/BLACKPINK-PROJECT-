import { Redis } from '@upstash/redis';
import { createClient } from '@supabase/supabase-js';

// BLINKS UNITED WRAPPED — the year-in-review data layer.
//
// Two scopes behind one route, deliberately:
//   GET /api/wrapped                  → the community aggregate (public, cacheable)
//   GET /api/wrapped?appUserId=<id>   → that fan's own numbers, plus the slice of
//                                       the community figures needed to place them
//
// WHERE THE WINDOW STARTS, AND WHY IT IS NOT "2026".
// 2026-06-30 is the earliest `linked_accounts.created_at` — the day the first fan
// connected an account, i.e. the day this project started having listeners. The
// decision to use it was the owner's. Calling the page "2026" would promise six
// months that do not exist; `profiles` begins 06-01 and nothing fan-facing
// precedes that either.
//
// WHAT THE TWO DEPTHS ARE, AND WHY THEY MUST BE LABELLED SEPARATELY.
// A fan's all-time per-song totals come from Last.fm/Stats.fm as single integers
// with no dates inside them, so they reach back through that fan's whole
// listening life — years before this project. The per-DAY history is ours and
// starts when the column was created. Those are different measurements and the
// page must never add them or present one as the other. `allTime` and `window`
// are separate keys here for that reason.
//
// Guarded Redis init, the way leaderboard.js does it: Redis.fromEnv() throws when
// the UPSTASH_* vars are missing, and at module scope that throw takes the whole
// function down before the handler is entered — an opaque
// FUNCTION_INVOCATION_FAILED with no hint of the cause.
let redis = null;
try { redis = Redis.fromEnv(); } catch { redis = null; }

const LB_KEY           = 'bu_leaderboard_v1';
const GOAL_HISTORY_KEY = 'bu_goal_history_v1';
const CACHE_KEY        = 'bu_wrapped_community_v1';

// The community aggregate walks the whole user_daily_counts table (~15.5k rows,
// 16 pages at the client's 1000-row ceiling). That is far too many round trips to
// do per visitor, and on the pay-as-you-go plan the bill is COMMANDS, not bytes —
// so this is cached long and read rarely. A year-in-review does not need to be
// fresh to the minute; six hours is well inside what it is for.
const COMMUNITY_TTL_S = 6 * 60 * 60;

export const WINDOW_FROM = '2026-06-30';

// ── PREVIEW GATE ──────────────────────────────────────────────────────────
// While the Wrapped is being built it is visible to the owner only. The gate
// is HERE, on the data, because that is the only place it means anything: a
// hidden nav link and a locked-looking page stop nobody who types the URL or
// opens the network tab.
//
// Default-closed, and launched by setting WRAPPED_PUBLIC=1 in Vercel — an env
// var rather than a constant so going live costs no deploy, and unset means
// locked so a fresh environment can never serve it by accident.
const isWrappedPublic = () => process.env.WRAPPED_PUBLIC === '1';

// Two doors, deliberately, because they are for different things.
//
// ADMIN_SECRET is the site's real key — it can delete leaderboard entries —
// so it travels in a header only and never in a URL.
//
// WRAPPED_PREVIEW_TOKEN is a throwaway that unlocks nothing but this page, and
// it IS allowed in a URL, because the whole point is a link the owner can open
// on any device with nothing to type. That trade is only acceptable because
// the token is worthless: the worst a leak does is show someone an unfinished
// page. Never reuse ADMIN_SECRET for it.
//
// Both unset means nobody gets in, which is the right failure.
const isOwner = (req) => {
  const secret = process.env.ADMIN_SECRET;
  const given  = req.headers['x-admin-secret'] || req.query.key;
  if (secret && given === secret) return true;

  const token = process.env.WRAPPED_PREVIEW_TOKEN;
  const shown = req.headers['x-wrapped-preview'] || req.query.preview;
  return !!token && shown === token;
};

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// The current streaming day as 'YYYY-MM-DD'. 00:00 UTC, matching the client's
// streamDayKey(), api/cron-scrobbles.js's dayKey() and the day_key column these
// rows are stored under.
//
// NO LOCAL HOUR, AND NO NAMED ZONE. An eighth copy of the 2-AM-Rome boundary was
// found live in api/leaderboard.js on 2026-12-05, written in milliseconds so that
// none of the existing guards recognised it; a ninth must not arrive here. A
// year-in-review buckets by day more than anything else on the site, so this is
// the one function in the file that matters most. test_day_boundary.mjs pins it.
export function wrappedDayKey(offsetDays = 0) {
  const n = new Date();
  const start = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())
                - offsetDays * 86400000;
  const d = new Date(start);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

// Columns of user_daily_counts that are not a track's play count.
//
// THE TRACK LIST IS DERIVED FROM THE ROW, NOT WRITTEN OUT HERE. Every hand-kept
// copy of the track list in this repo has at some point drifted from the others —
// the `*_all` sums that stopped at `lwm`, the MILESTONE_TRACK_IDS banner,
// goal-history summing four tracks while the live bar sums twenty, a Last.fm
// per-track fetch that needed editing in lockstep on every release. A Wrapped
// that silently omits the newest single is the same failure wearing a party hat.
// So: whatever numeric columns the table has are the songs, minus these. A future
// release's column joins the Wrapped the moment its migration is applied, with no
// edit here and nothing to forget.
const NON_TRACK_COLUMNS = new Set(['app_user_id', 'day_key', 'updated_at', 'by_source', 'id']);

export const trackIdsOf = (row) => Object.keys(row || {})
  .filter(k => !NON_TRACK_COLUMNS.has(k) && typeof row[k] === 'number');

// Songs with no per-day column at all, so no daily shape exists for them however
// the window is sliced. The five PRESS PLAY EP tracks: api/cron-scrobbles.js
// deliberately kept the EP out of the durable columns ("the Fallen Angel EP's
// treatment"), but Fallen Angel's two got their migration a week later and these
// five never did. Every release since has one.
//
// Reported rather than hidden. Their all-time totals are real and on the board;
// it is only the day-by-day that is missing, and a page that ranked songs without
// saying so would show a fan an EP they played as if they had not.
export const NO_DAILY_HISTORY = ['v12', 'cobra', 'tarantino', 'cutuoff', 'sweat'];

// Walk every row in the window. Paginated because the client caps a select at
// 1000 rows and silently returns exactly that many — a limit that looks like an
// answer, which is how a total ends up 15x short with nothing in any log.
export async function allRows(sb, { appUserId = null } = {}) {
  const PAGE = 1000;
  const out = [];
  for (let from = 0; ; from += PAGE) {
    let q = sb.from('user_daily_counts').select('*')
      .gte('day_key', WINDOW_FROM)
      .order('day_key', { ascending: true })
      .range(from, from + PAGE - 1);
    if (appUserId) q = q.eq('app_user_id', appUserId);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...(data || []));
    if ((data || []).length < PAGE) return out;
    // A table that somehow never reports a short page must not spin forever.
    if (out.length > 500000) return out;
  }
}

// Longest run of consecutive calendar days carrying at least one play. Walks the
// day keys as dates rather than as array neighbours: a fan with a gap has no row
// for the missing day, so adjacency in the list is not adjacency in time.
export function longestStreak(dayKeys) {
  const days = [...new Set(dayKeys)].sort();
  let best = 0, run = 0, prev = null;
  for (const k of days) {
    const t = Date.parse(k + 'T00:00:00Z');
    run = (prev !== null && t - prev === 86400000) ? run + 1 : 1;
    if (run > best) best = run;
    prev = t;
  }
  return best;
}

// Rank songs two ways, because one of them is a trap.
//
// A FLAT TOTAL HANDS THE CROWN TO JUMP FOR EVERYONE, FOR EVER. JUMP has been
// accumulating since the first day; Christmas Came Early has had a day. Ranking
// by total plays is not a measure of what a fan loves, it is a measure of what
// has been available longest. So `perDay` divides by the days the song has
// actually existed in the data, and the page leads with whichever it says it is
// leading with.
export function rankSongs(totals, firstDays, windowTo) {
  const toT = Date.parse(windowTo + 'T00:00:00Z');
  return Object.keys(totals).map(id => {
    const first = firstDays[id] || null;
    const daysAvailable = first
      ? Math.max(1, Math.round((toT - Date.parse(first + 'T00:00:00Z')) / 86400000) + 1)
      : null;
    return {
      id,
      plays: totals[id],
      firstDay: first,
      daysAvailable,
      perDay: daysAvailable ? Math.round((totals[id] / daysAvailable) * 100) / 100 : null,
    };
  }).sort((a, b) => b.plays - a.plays);
}

export function aggregate(rows, windowTo) {
  const totals = {};
  const firstDays = {};
  const byDay = new Map();
  const fans = new Set();
  const fanDays = new Map();

  for (const row of rows) {
    const ids = trackIdsOf(row);
    let dayTotal = 0;
    for (const id of ids) {
      const v = row[id] || 0;
      if (v <= 0) { if (!(id in totals)) totals[id] = 0; continue; }
      totals[id] = (totals[id] || 0) + v;
      // The first day a column held a play is the song's real anchor here: a
      // column added later carries a defaulted 0 for every earlier day, so
      // min(day_key) over all rows would date every song to the table's start.
      if (!firstDays[id] || row.day_key < firstDays[id]) firstDays[id] = row.day_key;
      dayTotal += v;
    }
    if (dayTotal > 0) {
      fans.add(row.app_user_id);
      byDay.set(row.day_key, (byDay.get(row.day_key) || 0) + dayTotal);
      if (!fanDays.has(row.app_user_id)) fanDays.set(row.app_user_id, []);
      fanDays.get(row.app_user_id).push(row.day_key);
    }
  }

  const daily = [...byDay.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1)
    .map(([day, plays]) => ({ day, plays }));
  const totalPlays = daily.reduce((s, d) => s + d.plays, 0);
  const busiest = daily.reduce((b, d) => (!b || d.plays > b.plays) ? d : b, null);

  return {
    totals, firstDays, daily, totalPlays, fans, fanDays,
    busiestDay: busiest,
    songs: rankSongs(totals, firstDays, windowTo),
  };
}

async function communityWrapped(sb, windowTo) {
  const rows = await allRows(sb);
  const agg = aggregate(rows, windowTo);

  // Days the community goal was crossed. Read straight off the goal history key,
  // which only ever records a day that reached the bar — so this is a count of
  // crossings and CANNOT be turned into "how close we got" on the other days. The
  // near-misses were never stored.
  let goalDays = 0, goalDayList = [];
  try {
    const gh = redis ? await redis.get(GOAL_HISTORY_KEY) : null;
    const days = (gh && gh.days) || {};
    goalDayList = Object.keys(days).filter(k => k >= WINDOW_FROM && days[k]?.primary).sort();
    goalDays = goalDayList.length;
  } catch { /* the goal count is a nice-to-have; the rest of the page is not */ }

  return {
    scope: 'community',
    window: { from: WINDOW_FROM, to: windowTo, daysWithPlays: agg.daily.length },
    totalPlays: agg.totalPlays,
    fans: agg.fans.size,
    daily: agg.daily,
    busiestDay: agg.busiestDay,
    songs: agg.songs,
    goal: { daysReached: goalDays, days: goalDayList, bar: 15000,
            note: 'Only days that CROSSED the bar were ever recorded, so this is a count of crossings, not a comparison against the days that fell short.' },
    caveats: {
      noDailyHistory: NO_DAILY_HISTORY,
      noDailyHistoryWhy: 'The PRESS PLAY EP tracks have no user_daily_counts column, so they have real all-time totals but no day-by-day history. Not a gap in the window - a gap in what was ever recorded.',
      windowWhy: 'Starts at the earliest linked account (the first day this project had a listener), not at 1 January.',
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const appUserId = (req.query.appUserId || '').trim();
  const fresh     = req.query.fresh === '1';
  const windowTo  = wrappedDayKey(0);

  // THE GATE, BEFORE ANYTHING IS READ OR CACHED.
  //
  // no-store is set FIRST and unconditionally for a gated response. The public
  // branch below sets a long s-maxage, and if a refusal — or an owner's copy —
  // ever went out under that header, Vercel's edge would hold it and serve it
  // to everyone. This exact trap is already in CLAUDE.md: "the s-maxage I had
  // put on the stats response served both reads from Vercel's edge."
  const gated = !isWrappedPublic();
  if (gated) res.setHeader('Cache-Control', 'no-store');
  if (gated && !isOwner(req)) {
    return res.status(403).json({
      error: 'preview',
      message: 'The Wrapped is not public yet. Unlock it with the admin key, or set WRAPPED_PUBLIC=1 in Vercel to launch it.',
    });
  }

  const sb = supabase();
  if (!sb) return res.status(503).json({ error: 'Server not configured' });

  try {
    // ── Community, cached ──────────────────────────────────────────
    let community = null;
    if (!fresh && redis) {
      try {
        const c = await redis.get(CACHE_KEY);
        if (c && c.window?.to === windowTo) community = c;
      } catch { /* a cold cache is not an error */ }
    }
    if (!community) {
      community = await communityWrapped(sb, windowTo);
      if (redis) {
        try { await redis.set(CACHE_KEY, community, { ex: COMMUNITY_TTL_S }); } catch {}
      }
    }

    if (!appUserId) {
      // A finished community figure is the same for everyone and changes slowly,
      // so let the edge hold it. No fan data is in this response.
      //
      // ONLY ONCE PUBLIC. While gated, the owner's copy must not be left in a
      // shared edge cache where the gate no longer applies to it.
      if (!gated) {
        res.setHeader('Cache-Control', `public, s-maxage=${COMMUNITY_TTL_S}, stale-while-revalidate=600`);
      }
      return res.status(200).json(community);
    }

    // ── Personal ──────────────────────────────────────────────────
    // Never cached at the edge: it is one fan's listening.
    res.setHeader('Cache-Control', 'no-store');
    const myRows = await allRows(sb, { appUserId });
    const mine = aggregate(myRows, windowTo);
    const myDays = mine.daily.map(d => d.day);

    // All-time per song, from the board. STATED AS A DIFFERENT MEASUREMENT, not
    // folded into the window: these integers arrive from Last.fm/Stats.fm with no
    // dates inside them and cover the fan's whole listening life, which for many
    // fans predates this project by years. The five PRESS PLAY tracks have their
    // all-time here even though they have no daily history, which is exactly why
    // the two depths are reported side by side.
    let allTime = null;
    try {
      const lb = redis ? await redis.get(LB_KEY) : null;
      const entry = Object.values((lb && lb.users) || {})
        .find(u => u && (u.appUserId === appUserId || u.app_user_id === appUserId));
      if (entry?.scores) {
        allTime = {};
        for (const [k, v] of Object.entries(entry.scores)) {
          if (k.startsWith('overall_') && typeof v === 'number') allTime[k.slice(8)] = v;
        }
      }
    } catch { /* the window half stands on its own */ }

    return res.status(200).json({
      scope: 'personal',
      appUserId,
      window: { from: WINDOW_FROM, to: windowTo },
      you: {
        plays: mine.totalPlays,
        daysActive: myDays.length,
        longestStreak: longestStreak(myDays),
        firstDay: myDays[0] || null,
        bestDay: mine.busiestDay,
        daily: mine.daily,
        songs: mine.songs,
        shareOfCommunity: community.totalPlays
          ? Math.round((mine.totalPlays / community.totalPlays) * 10000) / 10000
          : null,
      },
      allTime: allTime && {
        perSong: allTime,
        note: 'All-time totals as the scrobblers report them: single integers with no dates inside, covering this fan\'s whole listening history - not the window above. Do not add the two.',
      },
      community: {
        totalPlays: community.totalPlays,
        fans: community.fans,
        songs: community.songs,
        busiestDay: community.busiestDay,
        goal: community.goal,
      },
      caveats: community.caveats,
    });
  } catch (e) {
    return res.status(500).json({ error: 'wrapped failed', detail: String(e.message || e).slice(0, 300) });
  }
}
