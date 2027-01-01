/*
 * THE DAILY TO-DO LIST: stream a song by each of the five, every day.
 *
 *   GET /api/daily-todo?appUserId=<uuid>[&days=90]
 *
 * Five boxes -- BLACKPINK, JISOO, JENNIE, ROSÉ, LISA -- a tier ladder, and a
 * daily streak. Asked for by the owner on 2026-12-31 to start 1 January 2027.
 *
 * ── ANY SONG BY THE ARTIST COUNTS, NOT ONLY CAMPAIGN TRACKS ───────────────
 *
 * The owner's decision, and it is a fairness fix rather than a preference.
 * The 25 campaign songs are spread LISA 9 · JENNIE 6 · BLACKPINK 4 · JISOO 4 ·
 * ROSÉ 2, so a campaign-only list would make ROSÉ's box "play one of these two"
 * while LISA's is "play any of nine". Measured over December 2026: ROSÉ was the
 * lowest of the five on 1,022 of 1,500 active fan-days, median 1. A fan playing
 * APT. all day would have seen an unticked box and reported it as broken.
 *
 * ── WHERE THE TWO HALVES COME FROM, AND WHY THEY CANNOT DOUBLE COUNT ──────
 *
 * CAMPAIGN half: user_daily_counts, grouped by each TRACKS entry's own
 * `artist`. That table is fed by EVERY source, so this half works for every
 * fan whatever they scrobble with -- and because it is one grouping of one
 * array, two sources cannot disagree about it.
 *
 * NON-CAMPAIGN half: the two raw-play tables we own, through
 * todo_raw_artist_days(). Disjoint from the first by construction: Chartsfy
 * rows are taken only where track_id IS NULL and extension rows only from the
 * five classifyArtist() buckets, each of which is that table's own documented
 * meaning of "not a campaign track".
 *
 * ── LAST.FM IS NOT READ HERE, BY INSTRUCTION ──────────────────────────────
 *
 * Owner, 2027-01-01: "we are no longer fetching data from lastfm starting
 * January 1st, so you can ask chartsfy, but stop asking lastfm". So this
 * endpoint adds no Last.fm call of its own. It does NOT switch off the hourly
 * cron's existing Last.fm read -- that is a separate, far bigger change (75% of
 * fans active in December have no source besides Last.fm) and is not this
 * file's to make.
 *
 * WHAT THAT COSTS, STATED RATHER THAN HIDDEN: a fan whose only source is
 * Last.fm, Stats.fm, ListenBrainz or Musicat gets their CAMPAIGN plays counted
 * (user_daily_counts carries those) and none of their non-campaign ones,
 * because no per-play store exists for those sources. The response says so per
 * fan in `coverage`, so the page can tell them rather than showing a confident
 * empty box -- an unticked box otherwise asserts "you did not play ROSÉ" when
 * the truth is "we cannot see it".
 */
import { createClient } from '@supabase/supabase-js';
import { wrCreditedTo } from '../lib/artist_credit.mjs';

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// The five, in the order the list shows them: the group, then the members in
// debut-position order, which is how every other surface on the site lists them.
export const TODO_MEMBERS = ['BLACKPINK', 'JISOO', 'JENNIE', 'ROSÉ', 'LISA'];

// THE LADDER, measured rather than chosen. Over 1,500 active fan-days in
// December 2026 the share of days clearing each rung was 44.7 / 31.0 / 24.5 /
// 16.9 / 10.8 / 8.4 percent -- it roughly halves past 10, so no rung is a
// formality and none is unreachable. Even rung 1 is cleared on fewer than half
// of active days, because touching all five in one day is a real ask.
export const TODO_TIERS = [1, 5, 10, 20, 40, 60];

// The extension's non-campaign buckets, as ingest-scrobble.js writes them.
const EXT_BUCKET = {
  bp_group:   'BLACKPINK',
  solo_jisoo: 'JISOO',
  solo_jennie:'JENNIE',
  solo_rose:  'ROSÉ',
  solo_lisa:  'LISA',
};

// 00:00 UTC, never a local hour. The whole site's day boundary is the UTC day
// because that is when Spotify's streaming day resets worldwide; CLAUDE.md
// records six copies of a local-hour boundary going wrong at a DST changeover,
// and a seventh that hid as an accurate conversion of a wrong hour.
export const todoDayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const shiftDay = (key, deltaDays) =>
  new Date(Date.parse(key + 'T00:00:00Z') + deltaDays * 86400000).toISOString().slice(0, 10);

/*
 * Which tier a day reached: the MINIMUM across the five, not the total.
 * A fan who plays 300 songs that are all JUMP has done BLACKPINK's box and
 * nobody else's -- the list is five boxes, so the weakest decides it.
 */
export function todoTierOf(counts) {
  const min = Math.min(...TODO_MEMBERS.map(m => counts[m] || 0));
  let tier = 0;
  for (const t of TODO_TIERS) if (min >= t) tier = t;
  return { min, tier };
}

/*
 * The streak, and the one thing it must not do: break a run because TODAY is
 * not finished yet. The day is still being played, so the run is counted to
 * YESTERDAY and today is added only once it is actually complete. Otherwise
 * every fan's streak would read 0 every morning until they played again.
 */
export function todoStreak(completeByDay, today) {
  let current = 0;
  let cursor = completeByDay[today] ? today : shiftDay(today, -1);
  // An unfinished today is not a break; an unfinished yesterday is.
  while (completeByDay[cursor]) { current++; cursor = shiftDay(cursor, -1); }

  let best = 0, run = 0, prev = null;
  for (const day of Object.keys(completeByDay).sort()) {
    if (!completeByDay[day]) { run = 0; prev = day; continue; }
    run = (prev && shiftDay(prev, 1) === day && completeByDay[prev]) ? run + 1 : 1;
    if (run > best) best = run;
    prev = day;
  }
  return { current, best };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const appUserId = String(req.query.appUserId || '').trim();
  if (!appUserId) return res.status(400).json({ error: 'appUserId required' });
  // Bounded so one request cannot ask for an unbounded history: 90 days of one
  // fan is a few hundred grouped rows, well inside PostgREST's 1000-row cap.
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 90));

  // A LIST OF TODAY'S TASKS MUST NOT BE CACHED. A fan ticks a box by playing a
  // song and then reloads to see it; a cached copy would show the old answer
  // and read as the feature being broken.
  res.setHeader('Cache-Control', 'no-store');

  const sb = supabase();
  const today = todoDayKey();
  const from  = shiftDay(today, -(days - 1));

  // Empty rather than an error: a to-do list that 500s takes the page with it,
  // and "nothing played yet" is a real and common answer on a new day.
  const blank = () => ({
    today, tiers: TODO_TIERS, members: TODO_MEMBERS,
    counts: Object.fromEntries(TODO_MEMBERS.map(m => [m, 0])),
    tier: 0, min: 0, streak: { current: 0, best: 0 }, history: {},
    coverage: { campaign: false, nonCampaign: [], partial: true },
  });
  if (!sb) return res.status(200).json(blank());

  try {
    // ── the campaign half ────────────────────────────────────────────────
    // TRACKS is imported LAZILY: api/cron-scrobbles.js opens with an unguarded
    // Redis.fromEnv() that throws wherever Upstash is unset, and a static
    // import would take this endpoint down with it. Same reason api/wrapped.js
    // imports lfmTrackIdFor the same way.
    let byArtist = null;
    try {
      const { TRACKS } = await import('./cron-scrobbles.js');
      byArtist = new Map();
      for (const t of TRACKS) {
        const m = String(t.artist || '').toUpperCase();
        if (!byArtist.has(m)) byArtist.set(m, []);
        byArtist.get(m).push(t.id);
      }
    } catch { byArtist = null; }

    const perDay = {};                       // day -> { MEMBER: plays }
    const touch = (day) => (perDay[day] ||= Object.fromEntries(
      TODO_MEMBERS.map(m => [m, 0])));

    let campaignOk = false;
    if (byArtist) {
      // select('*') rather than a hand-written column list: PostgREST rejects
      // the WHOLE request over one unknown column, which is how the Chartsfy
      // day-end repair did nothing for its entire life. The columns that come
      // back ARE the table's columns, so a song shipped ahead of its migration
      // is simply absent rather than fatal.
      const r = await sb.from('user_daily_counts').select('*')
        .eq('app_user_id', appUserId)
        .gte('day_key', from).lte('day_key', today)
        .order('day_key', { ascending: true }).limit(400);
      if (!r.error) {
        campaignOk = true;
        for (const row of r.data || []) {
          const into = touch(row.day_key);
          for (const [member, ids] of byArtist) {
            if (!TODO_MEMBERS.includes(member)) continue;
            for (const id of ids) into[member] += Number(row[id]) || 0;
          }
        }
      }
    }

    // ── the non-campaign half ────────────────────────────────────────────
    const nonCampaign = [];
    const rpc = await sb.rpc('todo_raw_artist_days', {
      p_uid: appUserId,
      p_from: from + 'T00:00:00Z',
      p_to: shiftDay(today, 1) + 'T00:00:00Z',
    });
    if (!rpc.error) {
      for (const row of rpc.data || []) {
        const into = touch(row.day_key);
        if (row.source === 'extension') {
          const m = EXT_BUCKET[row.label];
          if (m) { into[m] += Number(row.plays) || 0; if (!nonCampaign.includes('extension')) nonCampaign.push('extension'); }
        } else {
          // ONE RULE, SHARED. wrCreditedTo lives in lib/artist_credit.mjs and
          // is the same function the Wrapped uses -- so "JENNIE, Grand Theft
          // Auto VI" credits JENNIE on both surfaces, `LiSA` credits nobody on
          // both, and neither can drift from the other.
          const credited = wrCreditedTo(row.label);
          for (const m of credited) {
            if (!TODO_MEMBERS.includes(m)) continue;
            into[m] += Number(row.plays) || 0;
            if (!nonCampaign.includes('chartsfy')) nonCampaign.push('chartsfy');
          }
        }
      }
    }

    // ── tiers, today, and the streak ─────────────────────────────────────
    const history = {}, completeByDay = {};
    for (const [day, counts] of Object.entries(perDay)) {
      const { min, tier } = todoTierOf(counts);
      history[day] = { counts, min, tier };
      completeByDay[day] = min >= TODO_TIERS[0];
    }
    const todayCounts = perDay[today] || Object.fromEntries(TODO_MEMBERS.map(m => [m, 0]));
    const { min, tier } = todoTierOf(todayCounts);

    return res.status(200).json({
      today,
      members: TODO_MEMBERS,
      tiers: TODO_TIERS,
      counts: todayCounts,
      min, tier,
      streak: todoStreak(completeByDay, today),
      history,
      // SO THE PAGE CAN SAY WHY A BOX IS EMPTY. An unticked box with no
      // explanation asserts "you did not play ROSÉ"; for a fan whose only
      // source is Last.fm or Stats.fm the truth is "we cannot see it", and
      // CLAUDE.md records eleven separate labels in this project asserting a
      // cause nobody checked.
      coverage: {
        campaign: campaignOk,
        nonCampaign,
        partial: nonCampaign.length === 0,
      },
    });
  } catch (e) {
    return res.status(200).json({ ...blank(), error: String(e && e.message || e) });
  }
}
