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
// THE SHAPE VERSION IS PART OF THE KEY, AND IT IS NOT DECORATION.
//
// Bump it whenever the community payload gains or loses a field. Without it a
// deploy that adds a section serves the OLD payload for the whole six-hour
// TTL: the response is byte-identical to yesterday's, the new keys are simply
// absent, and nothing anywhere says the cache is why. That happened on the
// very first deploy of the artists/albums/votes sections — the probe read
// 6481 bytes with no `artists` key and the deploy looked broken.
//
// CLAUDE.md already records this exact class of thing on /api/statsfm: "a
// plain probe after a deploy is served the old payload, with every figure
// byte-identical and the new field simply missing. Absence of a conditional
// field cannot tell NOT DEPLOYED from NOTHING TO REPORT."
//
// v2 = + artists, albums, votes, badges, leaderboard.
// v3 = the album span fixed; v2's album figures were inflated and must not
// be served from cache for six hours after the fix lands.
const CACHE_SHAPE      = 'v6';
const CACHE_KEY        = `bu_wrapped_community_${CACHE_SHAPE}`;

// The community aggregate walks the whole user_daily_counts table (~15.5k rows,
// 16 pages at the client's 1000-row ceiling). That is far too many round trips to
// do per visitor, and on the pay-as-you-go plan the bill is COMMANDS, not bytes —
// so this is cached long and read rarely. A year-in-review does not need to be
// fresh to the minute; six hours is well inside what it is for.
const COMMUNITY_TTL_S = 6 * 60 * 60;

export const WINDOW_FROM = '2026-06-30';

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

// ══════════════════════════════════════════════════════════════════════════
// THE EXTRAS: artists, albums, votes, badges, leaderboard wins
// ══════════════════════════════════════════════════════════════════════════
//
// Each one was MEASURED before it was built (probe-wrapped-extras.yml), because
// a section backed by an empty table ships a card reading 0 to every fan, and a
// fan cannot tell 0 from "you never did that". What the probe found, so the
// next reader can check rather than inherit:
//
//   artist_daily_stats   703 rows, exactly 5 artists, 2026-07-14 -> 12-03
//   artist_tracks        231 tracks, ALL with an album name and cover art,
//                        69 distinct albums; joins track_daily_stats on
//                        track_ref (NOT track_id)
//   vma/breaktudo/collab 2.47M votes across 104/16/14 voters in the window
//   user_stamps          12,494 stamps - but keyed on lfm_username
//   leaderboard_archive  164 daily periods from 2026-06-24, 24 weekly,
//                        213 fans in each standing
//
// A SPAN, NEVER A SUM OF DAILY DELTAS. Both artist_daily_stats and
// track_daily_stats carry cumulative totals alongside a delta, and CLAUDE.md is
// explicit that the deltas are smeared by split publishes: a two-day publish
// writes 0 on one row and double on the next, and averaging counts the double
// at full weight while the zero pulls nothing back (measured at 16% high on
// Magnetic). Last minus first over the window is immune, because the endpoints
// bracket the same real streams however they were labelled.

const num = (v) => (typeof v === 'number' ? v : Number(v || 0));

// Which artist each campaign track belongs to, for splitting a FAN'S OWN plays
// by artist. user_daily_counts has a column per track and no artist anywhere,
// so the mapping has to live somewhere.
//
// IT IS A HAND-KEPT LIST, WHICH THIS REPO HAS BEEN BURNED BY FIVE TIMES — the
// *_all sums that stopped at lwm, the MILESTONE_TRACK_IDS banner, goal-history
// summing four tracks against a twenty-track bar. So it is not trusted: 
// test_wrapped_artists.mjs parses TRACKS out of api/cron-scrobbles.js and fails
// if any id here is missing, unknown, or credited to a different artist. A new
// release that reaches TRACKS and not this map turns the build red instead of
// quietly dropping that song out of one member's total.
const TRACK_ARTIST = {
  jump: 'BLACKPINK', shutdown: 'BLACKPINK', ddududu: 'BLACKPINK', go: 'BLACKPINK',
  ltal: 'JENNIE', fallenangel: 'JENNIE', heaven: 'JENNIE', sth: 'JENNIE', powertrip: 'JENNIE',
  sawadika: 'LISA', v12: 'LISA', cobra: 'LISA', tarantino: 'LISA', cutuoff: 'LISA',
  sweat: 'LISA', lwm: 'LISA', ccety: 'LISA',
  click: 'JISOO', addicted: 'JISOO', sunshowers: 'JISOO',
  newtrick: 'ROSÉ',
};

// A fan's own plays, split by artist. Built from the same per-day rows the rest
// of the personal panel uses, so it can never disagree with the song list above
// it. Tracks with no per-day column (the PRESS PLAY five) simply are not in
// those rows, which is already reported in the caveats.
function artistSplit(totals) {
  const by = new Map();
  for (const [id, plays] of Object.entries(totals || {})) {
    if (!plays) continue;
    const who = TRACK_ARTIST[id];
    if (!who) continue;
    by.set(who, (by.get(who) || 0) + plays);
  }
  return [...by.entries()].map(([name, streams]) => ({ name, streams }))
    .sort((a, b) => b.streams - a.streams);
}

// Streams gained per artist across the window, by span.
async function artistSpans(sb, from, to) {
  const { data: names } = await sb.from('tracked_artists').select('spotify_artist_id,name,avatar_url');
  const nameOf = new Map((names || []).map(r => [r.spotify_artist_id, r]));

  // Only five artists over ~150 days, so the whole window is a few hundred
  // rows — small enough to take whole and group here, which avoids guessing
  // which date each artist actually has rows for.
  const { data, error } = await sb.from('artist_daily_stats')
    .select('artist_id,date,total_streams')
    .gte('date', from).lte('date', to)
    .order('date', { ascending: true }).limit(5000);
  if (error || !data?.length) return [];

  const first = new Map(), last = new Map();
  for (const r of data) {
    if (!first.has(r.artist_id)) first.set(r.artist_id, r);
    last.set(r.artist_id, r);
  }
  return [...last.keys()].map(id => {
    const meta = nameOf.get(id) || {};
    const a = num(first.get(id)?.total_streams), b = num(last.get(id)?.total_streams);
    return {
      id,
      name: meta.name || id,
      avatar: meta.avatar_url || null,
      streams: Math.max(0, b - a),
      from: first.get(id)?.date || null,
      to: last.get(id)?.date || null,
    };
  }).filter(a => a.streams > 0).sort((x, y) => y.streams - x.streams);
}

// Streams gained per ALBUM across the window, by span.
//
// FANDOM-WIDE ONLY, AND THE PAGE SAYS SO. These are Spotify's catalogue
// numbers, not what our fans played: per-fan history exists for the 21 campaign
// tracks alone, which are nearly all singles, so a personal album chart would
// be three rows and a lie. Reported under the community scope only.
export async function albumSpans(sb, from, to) {
  const { data: tracks } = await sb.from('artist_tracks')
    .select('id,album,album_art_url,album_release_date').limit(2000);
  if (!tracks?.length) return [];
  const byTrack = new Map(tracks.map(t => [t.id, t]));

  // TWO DATES, NOT TWO SLICES. The first version of this ordered by date and
  // took 1000 rows from each end, which sounds like "the two ends of the
  // window" and is not: with ~231 tracks, 1000 rows is about FOUR DATES. Any
  // track whose recording began after those four days was missing from the
  // baseline, and the code below then treated a missing baseline as zero and
  // credited the track's ENTIRE LIFETIME TOTAL as gained in the window.
  //
  // It was caught by a reader asking whether BLACKPINK 2021 'THE SHOW' LIVE
  // could really be the most streamed album at 3.1 billion. It could not:
  // that was 94% of its lifetime total appearing in five months, while BORN
  // PINK — whose tracks did fall inside the early slice — read a believable
  // 3%. The suspicion was merges; the cause was this.
  //
  // So: pick one date at each end and read every track ON that date. Two
  // lookups for the dates, two reads of ~231 rows. Still four commands.
  const dateAt = async (asc) => {
    const { data } = await sb.from('track_daily_stats').select('date')
      .gte('date', from).lte('date', to)
      .order('date', { ascending: asc }).limit(1);
    return data?.[0]?.date || null;
  };
  const [d0, d1] = await Promise.all([dateAt(true), dateAt(false)]);
  if (!d0 || !d1 || d0 === d1) return [];

  const rowsOn = async (date) => {
    const { data } = await sb.from('track_daily_stats')
      .select('track_ref,streams').eq('date', date).limit(2000);
    return data || [];
  };
  const [firstRows, lastRows] = await Promise.all([rowsOn(d0), rowsOn(d1)]);
  const first = new Map(firstRows.map(r => [r.track_ref, num(r.streams)]));
  const last  = new Map(lastRows.map(r => [r.track_ref, num(r.streams)]));

  // ── MERGED TRACKS, WHICH IS WHAT ACTUALLY BROKE THIS CHART ──────────
  //
  // On 2026-08-17 Spotify merged BLACKPINK's live and Japanese versions into
  // the studio songs. Every merged id then began returning the STUDIO total:
  // `Kill This Love - Live` went from 13,510,581, gaining ~2,900 a day, to
  // 1,072,665,392 overnight — a delta of 1.06 billion. That is a permanent
  // level shift of streams nobody played in this window, and a span cannot
  // tell it from listening.
  //
  // The signature is exact and is the one CLAUDE.md already defines for the
  // group tables: when Spotify merges, EVERY id in the group returns the
  // identical play_count. Lovesick Girls - Live and Lovesick Girls - JP Ver.
  // both read 760,323,599; BOOMBAYAH and BOOMBAYAH - Japanese Version both
  // read 822,017,955. Independent recordings do not collide on nine digits.
  //
  // So any value shared by two or more tracks on the latest date marks a
  // merged group, and every track in it is dropped: summing them would count
  // one song several times, and keeping even one of them would still carry
  // the level shift through the span. The count is reported, never hidden.
  const sharing = new Map();
  for (const [ref, v] of last) {
    if (!v) continue;
    if (!sharing.has(v)) sharing.set(v, []);
    sharing.get(v).push(ref);
  }

  // DROPPING BOTH SIDES WAS WRONG, AND IT TOOK THE STUDIO ALBUM WITH IT.
  //
  // A merge does not destroy the streams, it SUMS them. On 2026-08-17:
  //   DDU-DU DDU-DU - Japanese Version  81,173,637 ─┐
  //   DDU-DU DDU-DU                    885,183,825 ─┴→ both now 966,568,879
  //
  // Those are real plays and they belong to the studio song, which is on THE
  // ALBUM. The first fix dropped every member of a merged group, so THE ALBUM
  // lost How You Like That, Lovesick Girls and Pretty Savage and fell off the
  // chart entirely — a reader spotted that the album was simply missing.
  //
  // What is true of a merged group is only that its members must be counted
  // ONCE, and that the merge day is a level shift rather than listening. Both
  // fall out of one piece of arithmetic: the group gained
  //
  //     (what it reports now)  −  (what its members held between them before)
  //
  // which nets the absorbed back catalogue straight out. It is credited to
  // the member that already had the most streams — the canonical recording,
  // whose album is the one the song actually lives on.
  const groupOf = new Map();   // ref -> the group it belongs to
  for (const [endVal, refs] of sharing) {
    if (refs.length < 2) continue;
    const g = { refs, endVal };
    for (const r of refs) groupOf.set(r, g);
  }
  const doneGroups = new Set();

  const byAlbum = new Map();
  let excluded = 0, mergedOut = 0;
  for (const [ref, end] of last) {
    const t = byTrack.get(ref);
    if (!t?.album) continue;
    // A merged group is settled once, by whichever of its members comes up
    // first; the rest are skipped so one song cannot be counted twice.
    const g = groupOf.get(ref);
    if (g) {
      if (doneGroups.has(g)) continue;
      doneGroups.add(g);
      // Needs a baseline for EVERY member, or the sum of what they held
      // before is unknown and the absorbed history cannot be netted out.
      if (!g.refs.every(r => first.has(r))) { mergedOut += g.refs.length; continue; }
      const before = g.refs.reduce((sum, r) => sum + first.get(r), 0);
      const gainedGroup = Math.max(0, g.endVal - before);
      // Credited to the member that already had the most streams: the
      // canonical recording, and its album is where the song lives.
      const owner = g.refs.reduce((best, r) => (first.get(r) > first.get(best) ? r : best), g.refs[0]);
      const ot = byTrack.get(owner);
      mergedOut += g.refs.length - 1;     // the duplicates folded away
      if (!ot?.album || !gainedGroup) continue;
      const ga = byAlbum.get(ot.album) || { album: ot.album, art: ot.album_art_url || null,
                                            released: ot.album_release_date || null, streams: 0, tracks: 0 };
      ga.streams += gainedGroup; ga.tracks += 1;
      byAlbum.set(ot.album, ga);
      continue;
    }

    // NO BASELINE MEANS ONE OF TWO THINGS AND THEY ARE OPPOSITE.
    //
    // A track whose ALBUM came out inside the window is genuinely new, and
    // every stream it has was gained here — counting its full total is right,
    // and dropping it would erase each new release from the chart.
    //
    // A track whose album is older was simply not being recorded yet on the
    // baseline date. Its back catalogue was not played in this window and
    // must not be credited to it. We cannot know what it gained, so it is
    // excluded and counted in `excluded` rather than guessed at — the same
    // rule CLAUDE.md sets for a re-seeded group catalogue, where a track
    // joining with 780k already on it lands in one day's delta as if played
    // that day.
    let start;
    if (first.has(ref)) {
      start = first.get(ref);
    } else if (t.album_release_date && t.album_release_date >= from) {
      start = 0;
    } else {
      excluded++;
      continue;
    }
    const gained = Math.max(0, end - start);
    if (!gained) continue;
    const a = byAlbum.get(t.album) || { album: t.album, art: t.album_art_url || null,
                                        released: t.album_release_date || null, streams: 0, tracks: 0 };
    a.streams += gained; a.tracks += 1;
    byAlbum.set(t.album, a);
  }
  // RETURNED AS AN OBJECT, NOT AS PROPERTIES HUNG OFF AN ARRAY.
  //
  // The first version did `out.excluded = n` on the array and shipped. It
  // works in process and vanishes over the wire: JSON.stringify serialises an
  // array's INDICES and silently drops every other property, so the page
  // received the shortened chart with no idea anything had been removed —
  // precisely the "an omission nobody is told about" failure these counts
  // exist to prevent. The test missed it by calling this function directly
  // and never crossing a JSON boundary.
  return {
    list: [...byAlbum.values()].sort((x, y) => y.streams - x.streams).slice(0, 10),
    excluded,
    merged: mergedOut,
  };
}

// Votes. Three tables carry a `votes` count; MAMA carries none — it is one row
// per X account per voting day, so it contributes DAYS and is labelled as days,
// not folded into a vote total it does not measure.
const VOTE_TABLES = [
  { table: 'vma_user_votes',       label: 'VMAs' },
  { table: 'breaktudo_user_votes', label: 'BreakTudo' },
  { table: 'collab_user_votes',    label: 'Collab Awards' },
];

async function votesFor(sb, from, appUserId = null) {
  const out = { total: 0, byAward: [], mamaDays: 0 };
  for (const { table, label } of VOTE_TABLES) {
    try {
      let q = sb.from(table).select('app_user_id,votes').gte('day', from).limit(20000);
      if (appUserId) q = q.eq('app_user_id', appUserId);
      const { data, error } = await q;
      if (error) continue;
      const n = (data || []).reduce((s, r) => s + num(r.votes), 0);
      if (n > 0) out.byAward.push({ award: label, votes: n });
      out.total += n;
    } catch { /* one award missing must not cost the other two */ }
  }
  try {
    let q = sb.from('mama_x_votes').select('app_user_id,day').gte('day', from).limit(20000);
    if (appUserId) q = q.eq('app_user_id', appUserId);
    const { data } = await q;
    out.mamaDays = (data || []).length;
  } catch {}
  out.byAward.sort((a, b) => b.votes - a.votes);
  return out;
}

// Badges. user_stamps is keyed on lfm_username, NOT app_user_id, so a personal
// count needs the fan's Last.fm handle from linked_accounts first — and a fan
// who scrobbles through Stats.fm or the extension alone has no row here at all.
// That is a real hole, and the page reports the figure as absent rather than
// as a zero, because zero would read as "you earned none".
async function badgesFor(sb, from, appUserId = null) {
  let handles = null;
  if (appUserId) {
    const { data } = await sb.from('linked_accounts')
      .select('source_username').eq('app_user_id', appUserId).eq('source', 'lastfm');
    handles = (data || []).map(r => String(r.source_username || '').toLowerCase());
    if (!handles.length) return { stamps: null, days: null, reason: 'no Last.fm account linked' };
  }
  let q = sb.from('user_stamps').select('lfm_username,day_key,stamps').gte('day_key', from).limit(20000);
  const { data, error } = await q;
  if (error) return { stamps: null, days: null, reason: 'unavailable' };
  const rows = handles
    ? (data || []).filter(r => handles.includes(String(r.lfm_username || '').toLowerCase()))
    : (data || []);
  let stamps = 0;
  const days = new Set();
  for (const r of rows) {
    const n = Object.keys(r.stamps || {}).length;
    if (n) { stamps += n; days.add(r.day_key); }
  }
  return { stamps, days: days.size, reason: null };
}

// Times this fan finished first on a stored leaderboard.
//
// 164 daily periods from 2026-06-24 and 24 weekly ones, each holding all 213
// fans — deeper than the Wrapped window itself, so this is answerable for the
// whole of it. `daily_backup` is deliberately excluded: it is a second copy of
// the same standing, and counting it would double every win.
async function leaderboardWins(sb, from, appUserId = null) {
  const { data, error } = await sb.from('leaderboard_archive')
    .select('period,period_key,users').in('period', ['daily', 'weekly'])
    .gte('period_key', from).limit(500);
  if (error || !data) return { daily: 0, weekly: 0, periods: 0 };
  let daily = 0, weekly = 0, periods = 0;
  for (const row of data) {
    const users = row.users || {};
    const entries = Object.values(users);
    if (!entries.length) continue;
    periods++;
    if (!appUserId) continue;
    // #1 by the same all-time campaign total the board ranks on.
    let topId = null, topScore = -1;
    for (const u of entries) {
      const sc = num(u?.scores?.overall_all);
      if (sc > topScore) { topScore = sc; topId = u?.appUserId || u?.app_user_id || null; }
    }
    if (topScore > 0 && topId === appUserId) (row.period === 'daily' ? daily++ : weekly++);
  }
  return { daily, weekly, periods };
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

  // Fetched together: five independent reads, and the whole response is
  // cached for six hours, so the cost is five commands twice a day.
  const [artists, albums, votes, badges, wins] = await Promise.all([
    artistSpans(sb, WINDOW_FROM, windowTo).catch(() => []),
    albumSpans(sb, WINDOW_FROM, windowTo).catch(() => ({ list: [], excluded: 0, merged: 0 })),
    votesFor(sb, WINDOW_FROM).catch(() => null),
    badgesFor(sb, WINDOW_FROM).catch(() => null),
    leaderboardWins(sb, WINDOW_FROM).catch(() => null),
  ]);

  return {
    scope: 'community',
    window: { from: WINDOW_FROM, to: windowTo, daysWithPlays: agg.daily.length },
    artists,
    albums: albums.list,
    // Top-level, so they survive JSON as plain fields of the payload.
    albumsLeftOut: { untracked: albums.excluded, merged: albums.merged },
    votes,
    badges,
    leaderboard: wins,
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
      albumsAre: 'Album figures are Spotify\'s catalogue streams for the whole world, not what this fandom played. Per-fan history covers the campaign tracks only, which are nearly all singles, so there is no honest personal album chart to show.',
      artistsAre: 'Artist figures on this panel are Spotify catalogue streams too. Your own panel splits YOUR plays by artist instead.',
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

  const sb = supabase();
  if (!sb) return res.status(503).json({ error: 'Server not configured' });

  try {
    // ── Community, cached ──────────────────────────────────────────
    let community = null;
    if (!fresh && redis) {
      try {
        const c = await redis.get(CACHE_KEY);
        // The day must still match AND the payload must carry the fields this
        // build expects. The key already changes with the shape; this is the
        // belt to that braces, for a half-written or truncated cache entry.
        if (c && c.window?.to === windowTo && 'artists' in c) community = c;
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
      res.setHeader('Cache-Control', `public, s-maxage=${COMMUNITY_TTL_S}, stale-while-revalidate=600`);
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

    const [myVotes, myBadges, myWins] = await Promise.all([
      votesFor(sb, WINDOW_FROM, appUserId).catch(() => null),
      badgesFor(sb, WINDOW_FROM, appUserId).catch(() => null),
      leaderboardWins(sb, WINDOW_FROM, appUserId).catch(() => null),
    ]);

    return res.status(200).json({
      scope: 'personal',
      appUserId,
      window: { from: WINDOW_FROM, to: windowTo },
      votes: myVotes,
      badges: myBadges,
      leaderboard: myWins,
      you: {
        artists: artistSplit(mine.totals),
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
