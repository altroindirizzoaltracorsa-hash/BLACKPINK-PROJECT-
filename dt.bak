/*
 * THE DAILY TO-DO LIST: stream a song by each of the five, every day.
 *
 *   GET /api/daily-todo?appUserId=<uuid>[&days=365]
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
 * Last.fm or Musicat gets their CAMPAIGN plays counted (user_daily_counts
 * carries those) and none of their non-campaign ones. The response says so per
 * fan in `coverage`, so the page can tell them rather than showing a confident
 * empty box -- an unticked box otherwise asserts "you did not play ROSÉ" when
 * the truth is "we cannot see it".
 *
 * ── THIRD HALF, 2027-01-01: LISTENBRAINZ AND STATS.FM ─────────────────────
 *
 * Those two used to be in the paragraph above and are not any more. The reason
 * they were there was never that the data is unavailable -- the cron fetches a
 * ListenBrainz fan's WHOLE week of listens and a Stats.fm fan's WHOLE top-100
 * ranking for the window, matches them against TRACKS and lets the rest fall
 * out of scope on return. Every non-campaign play was in our hands for the
 * duration of one function call.
 *
 * So the cron now buckets those by artist where they already sit in memory and
 * writes five counts per fan per day into user_artist_days, which this reads
 * below. Zero extra requests to either service.
 *
 * MUSICAT IS STILL OUT, and for a different reason that no store can fix:
 * api/proxy-image.js queries it one POST per KNOWN track UUID, so a song we did
 * not name is unknowable by construction -- and it holds UUIDs for 10 of the 25
 * campaign tracks, so it cannot see three fifths of the campaign either.
 */
import { createClient } from '@supabase/supabase-js';
import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// The five, in the order the list shows them: the group, then the members in
// debut-position order, which is how every other surface on the site lists them.
//
// TAKEN FROM THE CREDIT MODULE rather than written out again. It used to be a
// literal here, which meant the names this list renders and the names
// wrCreditedTo can return were two lists to keep in step by hand -- and a
// spelling that drifted would make a row render with a permanent zero, since
// nothing it counts could ever key onto it. `ROSÉ` is precisely the one to get
// wrong: it is the only name with an accent, and CLAUDE.md records a
// hand-written accented key in this project being unreviewable for exactly that
// reason.
export const TODO_MEMBERS = WR_MEMBERS;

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
  const days = Object.keys(completeByDay).sort();
  // The oldest day we hold anything for. It is at or after the window start,
  // so one comparison covers both ways of running out of evidence.
  const minDay = days[0] || today;

  let current = 0;
  let cursor = completeByDay[today] ? today : shiftDay(today, -1);
  // An unfinished today is not a break; an unfinished yesterday is.
  while (completeByDay[cursor]) { current++; cursor = shiftDay(cursor, -1); }

  /*
   * A RUN THAT REACHES THE OLDEST DAY WE HOLD IS A FLOOR, NOT A COUNT, and
   * saying "365 days" there asserts that day 366 was a miss when nobody looked.
   *
   * It is reachable two ways and they are the same fact: the request asks for
   * a bounded window (365 days by default), and a fan's own data starts when it
   * starts. Either way the walk-back stopped because the evidence stopped.
   * Without this the card reads as a measurement of the fan where it is a
   * measurement of the window -- the failure CLAUDE.md records eleven times.
   *
   * It matters far more per artist than for the all-five list: a fan plays
   * BLACKPINK most days, so that row hits the edge where the five-of-five run
   * rarely does.
   */
  const atEdge = current > 0 && cursor < minDay;

  let best = 0, run = 0, prev = null, runStart = null, bestStart = null;
  for (const day of days) {
    if (!completeByDay[day]) { run = 0; prev = day; continue; }
    if (prev && shiftDay(prev, 1) === day && completeByDay[prev]) run++;
    else { run = 1; runStart = day; }
    if (run > best) { best = run; bestStart = runStart; }
    prev = day;
  }
  // The best run is clipped by the same edge when it begins on the oldest day
  // we hold. Flagged separately because the card shows the two figures apart,
  // and a "90+" beside an exact "best 47" is a different sentence from both
  // being floors.
  return { current, best, atEdge, bestAtEdge: best > 0 && bestStart === minDay };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const appUserId = String(req.query.appUserId || '').trim();
  if (!appUserId) return res.status(400).json({ error: 'appUserId required' });
  /*
   * A YEAR BY DEFAULT, BECAUSE A STREAK MUST BE THE REAL NUMBER.
   *
   * It was 90, and a run that reached the edge came back as "90+" -- honest,
   * and on the row a fan plays daily that is the USUAL answer rather than an
   * edge one, so the headline figure was a property of the window rather than
   * of the fan. Owner, 2027-01-02: "if its 365 days, show it. Don't stop at 90,
   * just show the actual number as far as we can reach".
   *
   * `atEdge` STAYS, and widening is exactly what makes it mean something: the
   * walk now stops at the oldest day we HOLD (the backfilled 2026-06-30) rather
   * than at an arbitrary cutoff, so the figure is everything we can see and the
   * `+` says only that there may be more behind it.
   *
   * 365 is the ceiling the stores can answer for, not a second opinion about
   * the feature -- see the two paged reads below, which is what widening cost.
   */
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 365));

  // PostgREST's own cap, and a stop so a store that keeps answering full pages
  // cannot spin for ever. 8 pages is ~8,000 rows against a worst case of ~1,825.
  const PAGE = 1000, MAX_PAGES = 8;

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
    tier: 0, min: 0, history: {},
    // THE SAME SHAPE AS A REAL ANSWER. A fallback that omits `streaks` makes
    // every row's detail line read "0 days" where the truth is "we could not
    // look", and the card cannot tell the two apart from an absent key.
    streak: { current: 0, best: 0, atEdge: false, bestAtEdge: false },
    streaks: Object.fromEntries(TODO_MEMBERS.map(m =>
      [m, { current: 0, best: 0, atEdge: false, bestAtEdge: false }])),
    coverage: { campaign: false, nonCampaign: [], partial: true, truncated: false, readTruncated: false },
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
    /*
     * PAGED, AND THAT IS WHAT A 365-DAY WINDOW COST.
     *
     * PostgREST caps a result at 1000 rows and IGNORES .limit() above it, for
     * an RPC exactly as for a select. The extension half groups by the five
     * artist buckets, so a heavy fan is up to 5 rows a day: ~450 over 90 days
     * and ~1,825 over a year. The function's own header says "one fan's 90 days
     * come back as a few hundred rows at most" -- true when it was written, and
     * the sentence that stops being true the moment the window is widened.
     *
     * Silent truncation here UNDER-reports, which is the direction that looks
     * like a fact: a day trimmed off the end of the read is a day with no play
     * in it, which BREAKS a streak that is really intact. So it pages to
     * exhaustion and REFUSES rather than returning short -- the rule this
     * project has now paid for three times (the Chartsfy overlap probe read
     * "largely disjoint" off 1000 rows; the Wrapped community panel computed
     * its totals from 1000 of 146,611; a backfill overwrote 259,622 plays with
     * what an unpaged read could not see).
     *
     * Ordered on (source, day_key, label), which the function's own GROUP BY
     * makes UNIQUE -- a non-unique sort key lets tied rows swap across a page
     * boundary, so one row is read twice and another never, which is the defect
     * `api/wrapped.js` was fixed for two days ago.
     */
    const rpcRows = [];
    let rpcError = null, rpcTruncated = false;
    for (let page = 0; ; page++) {
      const r = await sb.rpc('todo_raw_artist_days', {
        p_uid: appUserId,
        p_from: from + 'T00:00:00Z',
        p_to: shiftDay(today, 1) + 'T00:00:00Z',
      })
        .order('source', { ascending: true })
        .order('day_key', { ascending: true })
        .order('label', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (r.error) { rpcError = r.error; break; }
      const got = r.data || [];
      rpcRows.push(...got);
      if (got.length < PAGE) break;
      // A fan cannot legitimately have more rows than this; stop rather than
      // loop for ever against a store that keeps answering full pages.
      if (page + 1 >= MAX_PAGES) { rpcTruncated = true; break; }
    }
    const rpc = { error: rpcError, data: rpcRows };
    if (!rpc.error) {
      for (const row of rpc.data || []) {
        const into = touch(row.day_key);
        if (row.source === 'extension') {
          const m = EXT_BUCKET[row.label];
          if (m) { into[m] += Number(row.plays) || 0; if (!nonCampaign.includes('extension')) nonCampaign.push('extension'); }
        } else {
          // ONE RULE, SHARED. wrCreditedTo lives in api/artist_credit.js and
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

    // ── the non-campaign half, sources with no raw-play table ────────────
    //
    // ListenBrainz and Stats.fm are read live by the cron and their plays are
    // never stored, so there is no per-play table to group. What exists is
    // user_artist_days: five counts per fan per day per source, written at the
    // moment those lists were already in memory. See
    // supabase/2027_01_user_artist_days.sql for why a count store and not a
    // third raw-play table.
    //
    // DISJOINT FROM THE CAMPAIGN HALF by the writers, not by anything here:
    // each counts only the plays its own campaign matcher refused. So these
    // are added, exactly as the RPC's rows are.
    //
    // select('*') for the same reason the campaign half uses it -- the columns
    // come from the rows rather than from a hand-kept list.
    //
    // PAGED, and it USED to be bounded at 800 on the arithmetic "one fan over
    // at most 365 days across two sources is 730 rows". That was true of two
    // sources and is a sentence with an expiry date on it: Musicat is an open
    // question (task #30), and a third source is 1,095 -- past the bound AND
    // past PostgREST's 1000-row cap, which IGNORES .limit() above it. The
    // failure would be silent and would UNDER-report, and a day missing from
    // the read is a day with no play in it, which breaks a streak that is
    // really intact. So it pages to exhaustion instead of resting on a count.
    //
    // (day_key, source) is unique per fan, which is what makes the paging safe:
    // a non-unique sort key lets tied rows swap across a page boundary.
    const ARTIST_COLUMN = { BLACKPINK: 'bp', JISOO: 'jisoo', JENNIE: 'jennie', 'ROSÉ': 'rose', LISA: 'lisa' };
    let artistTruncated = false;
    const adRows = [];
    let adError = null;
    for (let page = 0; ; page++) {
      const r = await sb.from('user_artist_days').select('*')
        .eq('app_user_id', appUserId)
        .gte('day_key', from).lte('day_key', today)
        .order('day_key', { ascending: true })
        .order('source', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (r.error) { adError = r.error; break; }
      const got = r.data || [];
      adRows.push(...got);
      if (got.length < PAGE) break;
      if (page + 1 >= MAX_PAGES) { artistTruncated = true; break; }
    }
    const ad = { error: adError, data: adRows };
    if (!ad.error) {
      for (const row of ad.data || []) {
        const into = touch(row.day_key);
        for (const m of TODO_MEMBERS) into[m] += Number(row[ARTIST_COLUMN[m]]) || 0;
        // The SOURCE is reported whether or not it found anything, because the
        // row's existence is the fact that matters to `coverage`: it means we
        // looked. Only counting sources with a non-zero total would tell a fan
        // whose ListenBrainz answered and held nothing that we cannot see their
        // ListenBrainz at all -- which is the confident-wrong-label fault this
        // endpoint's coverage block exists to avoid.
        if (row.source && !nonCampaign.includes(row.source)) nonCampaign.push(row.source);
        if (row.truncated) artistTruncated = true;
      }
    }

    // ── tiers, today, and the streak ─────────────────────────────────────
    const history = {}, completeByDay = {};
    for (const [day, counts] of Object.entries(perDay)) {
      const { min, tier } = todoTierOf(counts);
      history[day] = { counts, min, tier };
      completeByDay[day] = min >= TODO_TIERS[0];
    }

    /*
     * PER-ARTIST STREAKS, through the SAME todoStreak as the five-of-five one.
     *
     * Asked for 2027-01-01: "by tapping on each row you can see them". The
     * figures were already derivable on the page -- `history` carries the five
     * counts for every day -- so this adds no query and no store. It is here
     * rather than in the browser so that both numbers come out of one
     * definition of a streak: two implementations agree until the day one of
     * them is edited, and this file already records four title matchers that
     * drifted exactly that way.
     *
     * Same rung as the list itself (TODO_TIERS[0]), so a row's own streak and
     * its tick can never disagree about what counts as a day.
     */
    const streaks = Object.fromEntries(TODO_MEMBERS.map(m => [m, todoStreak(
      Object.fromEntries(Object.entries(perDay).map(
        ([day, c]) => [day, (c[m] || 0) >= TODO_TIERS[0]])),
      today,
    )]));
    const todayCounts = perDay[today] || Object.fromEntries(TODO_MEMBERS.map(m => [m, 0]));
    const { min, tier } = todoTierOf(todayCounts);

    return res.status(200).json({
      today,
      members: TODO_MEMBERS,
      tiers: TODO_TIERS,
      counts: todayCounts,
      min, tier,
      streak: todoStreak(completeByDay, today),
      streaks,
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
        // TRUE WHERE A SOURCE'S WINDOW WAS CUT SHORT, so these figures are a
        // floor rather than a count. Stats.fm's top/tracks is capped at 100
        // DISTINCT songs a window, so a very broad listener's tail is missing.
        // Carried here rather than left in the table because a figure that
        // cannot say it is short gets read as complete -- and on this list that
        // means a fan is told they did not play ROSÉ when the truth is that she
        // fell off the end of the window.
        truncated: artistTruncated,
        // AND TRUE WHERE OUR OWN PAGING GAVE UP, which is a different fact from
        // the one above: `truncated` is a source's window being short, this is
        // the read of our own store being short. Both make the figures a floor,
        // and a streak computed over a short read is TOO LOW -- a day the read
        // never reached looks like a day with no play in it. Reported rather
        // than inferred from a row count, because a round number is the only
        // hint a capped read gives and this project has twice read one as an
        // answer.
        readTruncated: rpcTruncated || artistTruncated,
      },
    });
  } catch (e) {
    return res.status(200).json({ ...blank(), error: String(e && e.message || e) });
  }
}
