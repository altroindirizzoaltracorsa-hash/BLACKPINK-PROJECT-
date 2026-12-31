import { Redis } from '@upstash/redis';
import { OG_CUTOFF } from './beta.js';
import { createClient } from '@supabase/supabase-js';
// NOTE: api/cron-scrobbles.js is imported LAZILY inside scrobbleCharts, not
// here. See the comment there -- a static import of it would make this whole
// endpoint crash on a missing env var.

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
// v13: `artists`, `albums`, `topSongs` and `chartCoverage` landed 2026-12-29.
// A SHAPE BUMP IS NOT OPTIONAL WHEN A FIELD IS ADDED. The cache guard compares
// this string, so without the bump every reader is served a v12 payload that
// simply lacks the new keys -- and the page's guards read a missing key as "no
// figures yet" and draw the waiting card. The data would be live, correct and
// invisible for six hours, with every figure on the page still right, which is
// the shape of cache fault this project has already spent two investigations
// on (the Stats.fm 20-minute cache, and the edge-cached visitor stats).
// v14: album covers (`albums[].art`) and the five faces (`members[].art`),
// 2026-12-29. Not a new section, which is exactly why the bump is easy to
// skip: the keys are OPTIONAL and the renderers already draw the card without
// them, so a stale v13 payload renders a perfectly correct, picture-free page
// for six hours and looks like the change never deployed.
// v15: the album chart drops singles and folds editions, so a v14 payload is
// not merely missing a key -- it holds the OLD CHART, with JUMP and CLICK on
// it, and would serve that for six hours looking exactly like the change
// never deployed.
// v18 -> v19: NOT a shape change. The payload under v18 holds a WRONG
// totalPlays -- it was computed by a paginated read whose sort key was not
// unique, so pages overlapped and rows were counted twice (see allRows). The
// key has to move or that inflated figure is served for the rest of its TTL,
// which on a page going live tomorrow would read exactly like the fix never
// deployed. A cached wrong number is worse than a cold cache.
const CACHE_SHAPE = 'v23';
const CACHE_KEY        = `bu_wrapped_community_${CACHE_SHAPE}`;

// The community aggregate walks the whole user_daily_counts table (~15.5k rows,
// 16 pages at the client's 1000-row ceiling). That is far too many round trips to
// do per visitor, and on the pay-as-you-go plan the bill is COMMANDS, not bytes —
// so this is cached long and read rarely. A year-in-review does not need to be
// fresh to the minute; six hours is well inside what it is for.
const COMMUNITY_TTL_S = 6 * 60 * 60;

export const WINDOW_FROM = '2026-06-30';

// THE LAST DAY THE 2026 RECAP COUNTS, and it is a CAP rather than a label.
//
// `windowTo` was `wrappedDayKey(0)` — today's UTC date, rolling — and allRows
// filtered `day_key >= WINDOW_FROM` with no upper bound at all. So at 00:00 UTC
// on 1 January, January's plays would have flowed into the "2026 Recap" and the
// window line would have read 2027-01-01, against the owner's own rule recorded
// in CLAUDE.md: "for the wrapped only from june (when the first account was
// connected) till December 31st". Nothing would have reported it; every figure
// would simply have kept climbing, plausibly, for ever.
//
// FOUND BECAUSE A COUNTDOWN WAS ASKED FOR, 2026-12-31. The teaser cards now say
// how long is left to add to 2026, and a card that promises a cutoff the server
// does not enforce is the one sentence on it that can be flatly wrong — the same
// objection that put OUT NOW on it in the first place. So the cap and the clock
// shipped together.
//
// TODAY IT IS A NO-OP, which is why it needs a test rather than a look: on
// 2026-12-31 wrappedDayKey(0) already returns this date, so capping changes no
// figure until the instant it is the only thing doing anything.
//
// THE CLIENT HOLDS THE SAME INSTANT as WR_WINDOW_END in index.html, because the
// teaser cards are drawn for a signed-out visitor who has no payload to read
// `window.to` from — so the one place the date could have been shared is the one
// place it cannot be. test_wrapped_page.mjs compares the two, the way
// test_linked_account_sources.mjs compares the CHECK constraint against the
// sources the server writes.
export const WINDOW_TO = '2026-12-31';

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
// the window is sliced.
//
// EMPTY SINCE 2026-12-30, AND THE TEST IS WHAT EMPTIED IT. It held the five
// PRESS PLAY EP tracks (`v12`, `cobra`, `tarantino`, `cutuoff`, `sweat`), which
// api/cron-scrobbles.js had kept out of the durable columns while Fallen Angel's
// two got their migration a week later. Their migration landed 2026-12-29, they
// are written by the generic column-driven write, and the raw-play backfill
// filled their history -- so the page was apologising for data it now has.
// test_wrapped.mjs §8 pins each entry against user_daily_counts.sql AND the
// migrations and FAILED the moment those columns appeared, which is the whole
// point of that check: a stale entry here is a line nobody deleted.
//
// IT STAYS A DECLARED LIST RATHER THAN A DERIVED ONE. This module learns which
// songs exist FROM the table's own columns (trackIdsOf), so by construction it
// cannot notice a song that has no column; there is nothing to derive it from.
// Whatever is on it is reported rather than hidden -- an all-time total is real
// and on the board, and a page that ranked songs from the daily table without
// saying so would show a fan an EP they played as if they had not.
export const NO_DAILY_HISTORY = [];

// Walk every row in the window. Paginated because the client caps a select at
// 1000 rows and silently returns exactly that many — a limit that looks like an
// answer, which is how a total ends up 15x short with nothing in any log.
//
// THE SORT KEY MUST BE UNIQUE, OR THE PAGES OVERLAP AND THE TOTAL IS A
// DIFFERENT NUMBER EVERY TIME YOU ASK.
//
// This ordered by `day_key` alone, and `day_key` is about as non-unique as a
// column gets here: every fan on the board has a row for the same day, so the
// 2026-12-31 block alone is 200+ rows that the database may order ANY way it
// likes. `OFFSET n LIMIT 1000` re-sorts on every page request, so a row that
// sat at index 999 on one pass can sit at 1000 on the next: it comes back in
// both pages and is counted twice, while whatever it displaced is never read.
// Postgres gives no stability guarantee for tied rows across separate queries,
// and in practice the tie order moves with the plan.
//
// MEASURED 2026-12-31, one quantity asked for four times:
//
//     SQL over the same rows (twice)   2,614,742   2,614,742
//     the cached API payload                       2,628,403
//     ?fresh=1                                     2,618,230
//     ?fresh=1 again                               2,636,548
//
// A spread of 21,806 plays, always ABOVE the truth — duplicates dominating
// misses, which is the signature. The owner asked why their Recap said 6.08%
// when the table said 6.12%; this was the whole of it.
//
// It was invisible because every reading looks completely plausible on its own
// and nothing compares two of them. The PERSONAL panel was never affected: one
// fan has ~185 rows, so `appUserId` returns a short first page and the loop
// never paginates at all. Only the community total, the community song ranking
// and the community day chart were wrong — the three figures nobody can check
// by eye.
//
// (day_key, app_user_id) is this table's primary key, so ordering by both makes
// the sort total and the pagination deterministic. The dedupe after it is belt
// and braces: ordering fixes the cause, and a Map keyed on the primary key
// means a future change to the order can never silently double-count again.
// `dupes` is reported rather than swallowed, because the only reason this
// survived is that nothing counted it.
export async function allRows(sb, { appUserId = null, onDupes = null } = {}) {
  const PAGE = 1000;
  const seen = new Map();
  let dupes = 0;
  for (let from = 0; ; from += PAGE) {
    let q = sb.from('user_daily_counts').select('*')
      .gte('day_key', WINDOW_FROM)
      // BOTH ENDS, or the Recap keeps growing past the year it is about. The
      // lower bound has always been here; the upper one was missing, and a
      // missing upper bound on a rolling window is invisible until the day it
      // isn't. See WINDOW_TO.
      .lte('day_key', WINDOW_TO)
      .order('day_key', { ascending: true })
      .order('app_user_id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (appUserId) q = q.eq('app_user_id', appUserId);
    const { data, error } = await q;
    if (error) throw error;
    for (const r of (data || [])) {
      const k = `${r.app_user_id}\u001f${r.day_key}`;
      if (seen.has(k)) { dupes++; continue; }
      seen.set(k, r);
    }
    if ((data || []).length < PAGE) break;
    // A table that somehow never reports a short page must not spin forever.
    if (seen.size > 500000) break;
  }
  if (onDupes) onDupes(dupes);
  return [...seen.values()];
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
// THE EXTRAS: votes, badges, leaderboard wins
// ══════════════════════════════════════════════════════════════════════════
//
// Each one was MEASURED before it was built (probe-wrapped-extras.yml), because
// a section backed by an empty table ships a card reading 0 to every fan, and a
// fan cannot tell 0 from "you never did that". What the probe found, so the
// next reader can check rather than inherit:
//
//   vma/breaktudo/collab 2.47M votes across 104/16/14 voters in the window
//   user_stamps          12,494 stamps - but keyed on lfm_username
//   leaderboard_archive  164 daily periods from 2026-06-24, 24 weekly,
//                        213 fans in each standing
//
// The artist and album sections this header used to cover are gone: they read
// Spotify's catalogue rather than our scrobbles. See the note below.

const num = (v) => (typeof v === 'number' ? v : Number(v || 0));

// NO ARTIST SPLIT FROM CAMPAIGN TRACKS. There used to be a TRACK_ARTIST map
// here and an artistSplit() that fed "Your artist of the year", and it was
// wrong in a way that looked fine: user_daily_counts holds only the 21
// campaign tracks, and they are not spread evenly across the five —
//
//     LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1
//
// so ranking members on it puts ROSÉ last for having one tracked song, not
// for anything a fan did. Exactly the distortion that would make BORN PINK
// look small for having one campaign track on it.
//
// The honest source is each fan's per-member totals from their scrobbler,
// which count every BLACKPINK song. Last.fm has them for 182 fans and is
// Pro-gated; Stats.fm has them for 47 but its LISA record carries two
// different Spotify artist ids, so hers cannot be trusted either way. Until
// one of those clears, the page shows the section as waiting rather than
// filling it with a ranking that is arithmetically fine and means something
// else. test_wrapped_artists.mjs fails if a campaign-track split comes back.

// NO SPOTIFY CATALOGUE FIGURES ON THIS PAGE. Decided by the owner
// 2026-12-05: "everything should be based on scrobbles, not on spotify data.
// that's the whole point of it being a blinks united wrapped, not a spotify
// wrapped: is what we did."
//
// There used to be artistSpans() and albumSpans() here, reading
// artist_daily_stats and track_daily_stats — Spotify's worldwide streams.
// They were the source of nearly every misreading this page produced: a
// 191,450,381 sitting beside a 1,279,235 community total, "so these are the
// most streamed?", "so basically now it's % of my scrobbles?". Each was
// answered with a bigger label, and the labels kept losing.
//
// The second reason is the owner's and is the better one: scoped to the
// window, a catalogue figure reads as WRONG rather than as partial. BORN
// PINK gained 102M in six months against a lifetime 3.58B, and 102M is what
// the page showed. No caption fixes a number that looks broken.
//
// The merge arithmetic those functions carried is NOT lost — it is recorded
// in CLAUDE.md under the 2026-08-17 heading, because it still applies to
// /streams, which has not been checked.

// Votes. Three tables carry a `votes` count; MAMA carries none — it is one row
// per X account per voting day, so it contributes DAYS and is labelled as days,
// not folded into a vote total it does not measure.
const VOTE_TABLES = [
  { table: 'vma_user_votes',       label: 'VMAs' },
  { table: 'breaktudo_user_votes', label: 'BreakTudo' },
  { table: 'collab_user_votes',    label: 'Collab Awards' },
];

// `to` IS NOT OPTIONAL IN PRACTICE, even though it has a default. Every
// window-scoped helper on this page took only `from`, so capping allRows alone
// would have left the Recap half capped: the window line saying 31 December
// while the vote and badge counts under it kept climbing into January. A
// partly-capped year is worse than an uncapped one, because the page then
// contradicts itself and only one half of it is wrong. See WINDOW_TO.
async function votesFor(sb, from, appUserId = null, to = WINDOW_TO) {
  const out = { total: 0, byAward: [], mamaDays: 0 };
  for (const { table, label } of VOTE_TABLES) {
    try {
      let q = sb.from(table).select('app_user_id,votes').gte('day', from).lte('day', to).limit(20000);
      if (appUserId) q = q.eq('app_user_id', appUserId);
      const { data, error } = await q;
      if (error) continue;
      const n = (data || []).reduce((s, r) => s + num(r.votes), 0);
      if (n > 0) out.byAward.push({ award: label, votes: n });
      out.total += n;
    } catch { /* one award missing must not cost the other two */ }
  }
  try {
    let q = sb.from('mama_x_votes').select('app_user_id,day').gte('day', from).lte('day', to).limit(20000);
    if (appUserId) q = q.eq('app_user_id', appUserId);
    const { data } = await q;
    out.mamaDays = (data || []).length;
  } catch {}
  out.byAward.sort((a, b) => b.votes - a.votes);
  return out;
}

// THE EARLY SUPPORTER BADGES, WHICH ARE NOT IN user_stamps AT ALL.
//
// A pre-save badge is not a scrobble, so it was absent from every badge
// figure on this page — reported as "in the community section i asked you to
// rank the badges earned and here as well you didn't include the early
// supporter". It is held as a flag on the fan's Supabase AUTH record
// (user_metadata), written by index.html when a signed-in fan's pre-save is
// confirmed, so counting it means walking auth rather than a table.
//
// The flag names are mirrored from index.html's SPECIAL_BADGES, whose checks
// each close over one of them. test_wrapped_badges.mjs compares the two sets
// and fails on drift: a release adds a badge there, and without a line here
// it would simply never be counted, with nothing to show for it.
//
// ids match SPECIAL_BADGES so the PAGE owns how a badge looks — the icons are
// per-campaign artwork and belong with the markup, not in an API response.
const SPECIAL_BADGE_FLAGS = [
  { id: 'lisa-sawadika-join',       flag: 'lisa_early_supporter',         song: 'hellosawadika — LISA' },
  { id: 'jisoo-click',              flag: 'jisoo_early_supporter',        song: 'CLICK — JISOO' },
  { id: 'jennie-fa-presave',        flag: 'fa_early_supporter',           song: 'Fallen Angel (EP) — JENNIE' },
  { id: 'jennie-ltal-presave',      flag: 'ltal_early_supporter',         song: 'Less Than a Lover — JENNIE' },
  { id: 'rose-newtrick-presave',    flag: 'rose_newtrick_early_supporter', song: 'new trick — ROSÉ' },
  { id: 'jennie-sth-presave',       flag: 'sth_early_supporter',          song: 'Someone to Hold — JENNIE' },
  { id: 'jennie-powertrip-dayone',  flag: 'pt_day_one',                   song: 'Power Trip — JENNIE' },
  { id: 'jisoo-sunshowers-presave', flag: 'ss_early_supporter',           song: 'Sun Showers — JISOO' },
  { id: 'jisoo-addicted-presave',   flag: 'addicted_early_supporter',     song: 'ADDICTED — JISOO' },
  { id: 'lisa-ccety-presave',       flag: 'ccety_early_supporter',        song: 'Christmas Came Early This Year — LISA' },
];

// How many fans hold each one. Walks the auth user list, which is why it runs
// inside the six-hourly community pass and nowhere near a per-fan request.
//
// WHAT THIS COUNTS, EXACTLY: accounts carrying the flag. The badge is earned
// in the browser and only reaches the account when a SIGNED-IN fan loads the
// site afterwards, so somebody who pre-saved and never signed in holds the
// badge on their own screen and is not in this number. That is a floor, and
// the page says so rather than presenting it as a census.
async function specialBadgeCounts(sb) {
  const counts = new Map(SPECIAL_BADGE_FLAGS.map(b => [b.flag, 0]));
  let accounts = 0;
  try {
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return { list: [], accounts: 0, ok: false, err: error.message };
      const users = (data && data.users) || [];
      if (!users.length) break;
      accounts += users.length;
      for (const u of users) {
        const md = u.user_metadata || {};
        for (const b of SPECIAL_BADGE_FLAGS) if (md[b.flag]) counts.set(b.flag, counts.get(b.flag) + 1);
      }
      if (users.length < 1000) break;
    }
  } catch (e) {
    // Unreadable is not zero, the same rule the leaderboard archive now
    // follows: ok:false travels so the page can say it does not know.
    return { list: [], accounts: 0, ok: false, err: e?.message || String(e) };
  }
  return {
    ok: true,
    accounts,
    list: SPECIAL_BADGE_FLAGS
      .map(b => ({ id: b.id, song: b.song, holders: counts.get(b.flag) || 0 }))
      .sort((x, y) => y.holders - x.holders),
  };
}

// Badges. user_stamps is keyed on lfm_username, NOT app_user_id, so a personal
// count needs the fan's Last.fm handle from linked_accounts first — and a fan
// who scrobbles through Stats.fm or the extension alone has no row here at all.
// That is a real hole, and the page reports the figure as absent rather than
// as a zero, because zero would read as "you earned none".
async function badgesFor(sb, from, appUserId = null, to = WINDOW_TO) {
  let handles = null;
  if (appUserId) {
    const { data } = await sb.from('linked_accounts')
      .select('source_username').eq('app_user_id', appUserId).eq('source', 'lastfm');
    handles = (data || []).map(r => String(r.source_username || '').toLowerCase());
    if (!handles.length) return { stamps: null, days: null, byTrack: [], reason: 'no Last.fm account linked' };
  }
  const { data, error } = await sb.from('user_stamps')
    .select('lfm_username,day_key,stamps').gte('day_key', from).lte('day_key', to).limit(20000);
  if (error) return { stamps: null, days: null, byTrack: [], reason: 'unavailable' };
  const rows = handles
    ? (data || []).filter(r => handles.includes(String(r.lfm_username || '').toLowerCase()))
    : (data || []);

  // WHICH badges, not just how many. A stamp is { mult, icon, label, count }
  // per track per day, so a track can be earned many times and at different
  // tiers — which is the whole point: the early release badges are one each,
  // the scrobble ones repeat daily.
  let stamps = 0;
  const days = new Set();
  const byTrack = new Map();
  for (const r of rows) {
    for (const [id, st] of Object.entries(r.stamps || {})) {
      stamps++;
      days.add(r.day_key);
      const e = byTrack.get(id) || { id, times: 0, bestMult: 0, label: null };
      e.times++;
      const m = num(st?.mult);
      // The best tier reached, kept with the label it came with so the page
      // does not have to rebuild "JUMP ×3" from parts and get it wrong.
      if (m > e.bestMult) { e.bestMult = m; e.label = st?.label || null; }
      byTrack.set(id, e);
    }
  }
  return {
    stamps, days: days.size, reason: null,
    byTrack: [...byTrack.values()].sort((x, y) => y.times - x.times),
  };
}

// Times this fan finished first on a stored leaderboard.
//
// 164 daily periods from 2026-06-24 and 24 weekly ones, each holding all 213
// fans — deeper than the Wrapped window itself, so this is answerable for the
// whole of it. `daily_backup` is deliberately excluded: it is a second copy of
// the same standing, and counting it would double every win.
//
// THE WALK IS DONE ONCE, NOT ONCE PER FAN. Reading `users` for every archived
// standing pulls each period's full standing — every fan, every score — and
// this used to happen on every personal request. Measured on the live
// endpoint for a fan with NO rows at all: `wins` 8,811ms of a 9,566ms
// response, 92% of it, which is what the YOU panel's spinner was waiting on.
//
// Who won is the same answer for everybody, so it is computed once and kept
// as a flat list of [period, board, winner]. A fan's own count is then a
// filter over ~340 entries. The index holds app_user_ids and is NEVER
// returned to a client — it lives in Redis beside the board, which already
// carries the same ids.
const WINS_KEY = 'bu_wrapped_wins_v1';

// `windowTo` DEFAULTS TO THE CAP RATHER THAN TO null, in both of these. The
// bound below is a real query filter now, and `.lte('period_key', null)` is not
// a filter -- it is a request PostgREST either rejects or reads as nothing.
// A caller that omits the window must get the window, never no window.
async function winnersIndex(sb, from, windowTo = WINDOW_TO, fresh = false) {
  // ?fresh=1 has to reach THIS cache too, or a forced refresh rebuilds the
  // community payload around a stale index and still reports the old wins —
  // a refresh that refreshes some of the page is worse than one that
  // refreshes none, because it looks like it worked.
  if (redis && !fresh) {
    try {
      const c = await redis.get(WINS_KEY);
      // Same window on both ends, or it is answering a different question.
      // ok === false is a failed read, never a cached answer.
      if (c && c.ok && c.from === from && c.to === windowTo && Array.isArray(c.rows)) return c;
    } catch { /* a cold index costs one slow request, not a wrong answer */ }
  }

  // READ IN PAGES, AND NEVER SWALLOW THE FAILURE.
  //
  // Each archived period holds the WHOLE standing as jsonb — every fan, every
  // score — so ~188 periods in one response is tens of megabytes. This used to
  // ask for all of them at once and, on `error || !data`, return
  // {daily:0, weekly:0, periods:0}. A fan who had topped boards was therefore
  // told they had topped none, which is how it was reported: "boards you
  // topped says 0 for me but i'm pretty sure i topped it yesterday". The live
  // response said `periods: 0`, and periods is counted BEFORE anything
  // per-fan, so the walk had plainly read nothing at all — the zeros were a
  // failed read wearing the costume of an answer.
  //
  // Same class as every "a label must never assert a cause the code did not
  // check" entry in CLAUDE.md, and the nastiest version of it: a zero is a
  // perfectly plausible number for this question.
  const PAGE = 12;
  const data = [];
  let readErr = null;
  for (let at = 0; ; at += PAGE) {
    const { data: page, error } = await sb.from('leaderboard_archive')
      .select('period,period_key,users').in('period', ['daily', 'weekly'])
      // `period` is the tiebreaker, not decoration: (period, period_key) is
      // this table's unique constraint, and `period_key` alone repeats for
      // every daily/weekly pair. See allRows for what a non-unique sort key
      // does to a paginated read -- it was measured handing back the same
      // quantity four different ways. PAGE is 12 here, so a boundary falls
      // every twelve rows and the exposure is far worse than it looks.
      .gte('period_key', from)
      // AND AN UPPER BOUND, which `windowTo` only LABELLED until 2026-12-31.
      // It was returned as `to:` and mixed into the cache key while the rows
      // themselves were read from `from` to whenever — so a January board win
      // would have been counted into the 2026 Recap under a field saying the
      // window ended in December. A label asserting something nobody enforced.
      // Weekly keys are the week's Monday in the same 'YYYY-MM-DD' shape as a
      // daily key (cron-scrobbles.js: dayKey(weekFrom)), so one lexicographic
      // bound is right for both. The week straddling the new year is kept: its
      // Monday is 28 December, and a weekly board earned partly in January is
      // inherent in a weekly board, not something a bound can fix.
      .lte('period_key', windowTo)
      .order('period_key', { ascending: true })
      .order('period', { ascending: true })
      .range(at, at + PAGE - 1);
    if (error) { readErr = error.message || String(error); break; }
    data.push(...(page || []));
    if ((page || []).length < PAGE) break;
    if (data.length > 2000) break;             // a table that never ends
  }
  // A partial read would under-count somebody's wins silently, so it is not
  // cached and not served as an answer.
  if (readErr || !data.length) return { from, to: windowTo, periods: 0, rows: [], ok: false, err: readErr };

  const rows = [];
  let periods = 0;
  for (const row of data) {
    const entries = Object.values(row.users || {});
    if (!entries.length) continue;
    periods++;
    const prefix = row.period === 'daily' ? 'daily_' : 'weekly_';

    // WHICH BOARD, not just how many. The site runs a sub-board per track
    // alongside the overall one, and a fan can top Fallen Angel forty times
    // and the general board never — the interesting fact, and the one a
    // single number hides.
    //
    // The board list is DERIVED from the score keys present in the standing,
    // not hardcoded: a release that gains a board gains a line here with
    // nothing to remember, and this repo's hand-kept track lists have
    // drifted five times.
    const boards = new Set();
    for (const u of entries) {
      for (const k of Object.keys(u?.scores || {})) {
        if (k.startsWith(prefix)) boards.add(k.slice(prefix.length));
      }
    }
    for (const b of boards) {
      if (b === 'date') continue;              // daily_date is a label, not a score
      let topId = null, topScore = 0;
      for (const u of entries) {
        const sc = num(u?.scores?.[prefix + b]);
        if (sc > topScore) { topScore = sc; topId = u?.appUserId || u?.app_user_id || null; }
      }
      // topScore > 0 matters: on a quiet board everyone is on nil and the
      // first entry walked would otherwise be crowned.
      if (topScore > 0 && topId) rows.push([row.period === 'daily' ? 'd' : 'w', b, topId]);
    }
  }

  const idx = { from, to: windowTo, periods, rows, ok: true, read: data.length };
  if (redis) { try { await redis.set(WINS_KEY, idx, { ex: COMMUNITY_TTL_S }); } catch {} }
  return idx;
}

async function leaderboardWins(sb, from, appUserId = null, windowTo = WINDOW_TO, fresh = false) {
  const idx = await winnersIndex(sb, from, windowTo, fresh);
  // UNREADABLE IS NOT ZERO. `ok: false` travels to the page so it can say it
  // does not know, rather than printing a 0 that reads as "you never won".
  if (!idx || idx.ok === false) {
    return { daily: null, weekly: null, periods: 0, byBoard: [], ok: false,
             err: idx?.err || 'archive unreadable' };
  }
  if (!appUserId) return { daily: 0, weekly: 0, periods: idx.periods, byBoard: [], ok: true, read: idx.read };

  const winsAll = new Map();
  let daily = 0, weekly = 0;
  for (const [period, board, winner] of idx.rows) {
    if (winner !== appUserId) continue;
    winsAll.set(board, (winsAll.get(board) || 0) + 1);
    if (period === 'd') daily++; else weekly++;
  }
  return {
    daily, weekly, periods: idx.periods, ok: true,
    byBoard: [...winsAll.entries()].map(([id, times]) => ({ id, times }))
      .sort((x, y) => y.times - x.times),
  };
}

// Display names for a ranking of fans.
//
// THE NAME COMES FROM THE BOARD, AND `profiles` IS THE WRONG TABLE.
//
// This read `profiles` on the strength of a comment of mine that said
// "profiles.id IS the app_user_id". It is not. supabase/profiles.sql says so
// in its own header: "It is not auth.users. The current account system is
// Supabase auth, and this is the earlier one" — a LEGACY table, 479 rows,
// `id` TEXT rather than uuid. Joining auth uuids against it resolved enough
// ids to look like it was working and returned names from a retired account
// system, so a fan saw a stranger's handle where their own should be. That
// is how it was reported: "i am _demibandwout idk where you got the_aly_96
// from."
//
// `bu_leaderboard_v1` is where every other name on this site comes from:
// api/leaderboard.js reads `entry.displayName || entry.username` for the
// board itself and again for chat authorship. Same expression here, so the
// Wrapped cannot name somebody differently from the page they came from.
//
// A fan with no board entry is skipped rather than shown as a raw uuid — an
// id is both meaningless and more identifying than a chosen name.
let _boardPromise = null;
// ONE read of the board per invocation, shared by everything that needs it.
// It is 235 KB and CLAUDE.md is explicit that every reader pays for its size,
// so the rankings and the OG count must not fetch it twice.
async function boardEntries() {
  if (!_boardPromise) {
    _boardPromise = (async () => {
      try {
        const lb = redis ? await redis.get(LB_KEY) : null;
        return Object.values((lb && lb.users) || {}).filter(Boolean);
      } catch { return []; }   // a ranking with no names is dropped, not guessed at
    })();
  }
  return _boardPromise;
}

async function boardNameMap() {
  const out = new Map();
  for (const u of await boardEntries()) {
    const id = u.appUserId || u.app_user_id;
    if (!id) continue;
    const name = (u.displayName || u.username || '').trim();
    if (name) out.set(id, { name, avatar: u.avatar || null });
  }
  return out;
}

// HOW MANY OF US HAVE BEEN HERE FROM THE START.
//
// beta_testers holds the Last.fm name each fan signed up with, and a fan is
// OG if that signup predates OG_CUTOFF — imported from api/beta.js rather
// than copied, so the Wrapped cannot disagree with the badge about who
// qualifies.
//
// MATCHED ON EVERY IDENTITY, for the reason the badge itself had to be
// fixed on 2026-12-07: the signup name is often not the board key
// (`Alice9629` on the board, `demibandwout` on Last.fm), and a rename or a
// relink parts them further. Keying on the board key alone counted 95 of
// the 121 who qualify.
// ONE ordered list of the OG, shared by the fandom tile and by a fan's own
// rank, so the two cannot disagree about who counts or how many there are.
// Memoized per invocation like boardEntries(), and cleared beside it.
let _ogPromise = null;
function ogStandings(sb) {
  if (!_ogPromise) _ogPromise = (async () => {
    const { data, error } = await sb.from('beta_testers')
      .select('lfm_username, created_at')
      .lt('created_at', OG_CUTOFF.toISOString())
      .limit(5000);
    if (error) return null;

    // Handle -> EARLIEST signup. A fan who relinked has a second row under
    // their new handle dated the day they relinked, and only the first one
    // says when they actually arrived.
    const at = new Map();
    for (const r of data || []) {
      const n = String(r.lfm_username || '').toLowerCase();
      const t = Date.parse(r.created_at);
      if (!n || !Number.isFinite(t)) continue;
      if (!at.has(n) || t < at.get(n)) at.set(n, t);
    }
    if (!at.size) return null;

    // COUNTED IN PEOPLE, NEVER IN HANDLES -- the unit this repo keeps getting
    // wrong (markMiss files under the display name; the first dead-handle
    // probe counted handles and read as minor). Measured by
    // probe-og-badge.yml on 2026-12-07: 222 OG handles on record, of which
    // 121 reach a board entry. A fan who relinked holds a row under each of
    // their names, so 222 is not a number of people and must never be shown
    // as one.
    //
    // EVERY OG, NOT ONLY THE ONES STILL ON THE BOARD. Asked for by the owner:
    // the club is everyone who signed up before the cutoff, and leaving the
    // board does not undo that. So a handle is resolved to a PERSON by three
    // steps, each narrower than a guess:
    //
    //   1. a board entry claiming it under any of its names -- the same
    //      resolution the badge itself uses;
    //   2. failing that, a linked_accounts row, which reaches fans who have
    //      an account but no board entry (434 links against 213 rows);
    //   3. failing that, the handle stands as its own person.
    //
    // Step 3 is where the residual uncertainty lives, and it only ever
    // OVERSTATES: two orphan handles belonging to one person who never linked
    // either of them count as two. There is no data anywhere that could merge
    // them, so the count is an upper bound on people and a lower bound on
    // nothing. It is still far closer than 222, which assumes every handle is
    // a different person including the ones we can prove are not.
    const low = (x) => String(x || '').toLowerCase();
    const entries = await boardEntries();

    // name -> the board entry that claims it. Built once; the alternative is
    // re-walking every entry for each of 222 handles.
    const entryByName = new Map();
    for (const u of entries) {
      const id = u.appUserId || u.app_user_id || ('board:' + low(u.username));
      for (const n of [low(u.username), low(u.displayName),
                       ...(u.linkedAccounts || []).map(a => low(a && a.username))]) {
        if (n && !entryByName.has(n)) entryByName.set(n, id);
      }
    }

    // Step 2. Not fatal if it fails: without it a fan off the board is still
    // counted, just possibly more than once, so a dead query degrades the
    // precision of the number and never its presence.
    const linkByName = new Map();
    try {
      const { data: links } = await sb.from('linked_accounts')
        .select('source_username, app_user_id').limit(20000);
      for (const r of links || []) {
        const n = low(r.source_username);
        if (n && r.app_user_id && !linkByName.has(n)) linkByName.set(n, r.app_user_id);
      }
    } catch { /* precision, not presence */ }

    const firstAt = new Map();     // person -> their earliest signup
    const onBoard = new Set();     // of those people, the ones still listed
    for (const [handle, ts] of at) {
      const seated = entryByName.get(handle);
      const pid = seated || linkByName.get(handle) || ('handle:' + handle);
      if (seated) onBoard.add(pid);
      const cur = firstAt.get(pid);
      if (cur === undefined || ts < cur) firstAt.set(pid, ts);
    }

    const ranked = [...firstAt].map(([id, t]) => ({ id, at: t }))
                               .sort((a, b) => a.at - b.at);
    return { ranked, onBoard: onBoard.size, of: entries.length };
  })().catch(() => null);
  return _ogPromise;
}

async function ogMembers(sb) {
  const s = await ogStandings(sb);
  if (!s || !s.ranked.length) return null;
  // `members` is every OG; `onBoard` is how many of them are still listed,
  // which is the scale that makes the figure mean something. `of` is the
  // board size, kept so the page can phrase that comparison.
  return { members: s.ranked.length, onBoard: s.onBoard, of: s.of };
}

// This fan's place in that queue. Ordered by when they signed up, so #1 is
// the first person who ever did -- which is the thing the rank is for.
//
// null, never 0 and never a rank out of a made-up total, when the fan holds
// no OG row or the read failed: "not OG" and "could not tell" are different
// facts and a number cannot carry both.
async function ogRankFor(sb, appUserId) {
  if (!appUserId) return null;
  const s = await ogStandings(sb);
  if (!s || !s.ranked.length) return null;
  const i = s.ranked.findIndex(r => r.id === appUserId);
  if (i < 0) return null;
  return { rank: i + 1, total: s.ranked.length, signedUpAt: new Date(s.ranked[i].at).toISOString() };
}

async function namesFor(_sb, ids) {
  const all = await boardNameMap();
  const out = new Map();
  for (const id of ids) if (all.has(id)) out.set(id, all.get(id));
  return out;
}

// Who streamed the most in the window. Built from the SAME per-day rows the
// rest of the community panel is built from, so the ranking and the total it
// sits under cannot disagree about who counted.
async function topStreamers(sb, rows, limit = 10) {
  const byFan = new Map();
  for (const row of rows) {
    let n = 0;
    for (const id of trackIdsOf(row)) n += row[id] || 0;
    if (n > 0) byFan.set(row.app_user_id, (byFan.get(row.app_user_id) || 0) + n);
  }
  // Twice the limit is fetched because fans without a board entry are dropped;
  // if that ever eats more than the spare, the ranking silently gets shorter,
  // so the shortfall is reported rather than left to be noticed.
  const top = [...byFan.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit * 2);
  const names = await namesFor(sb, top.map(([id]) => id));
  return {
    // An OBJECT, not an array with a property hung off it: JSON.stringify drops
    // non-index properties on arrays, which is how the per-track counts went
    // missing from this same payload once already.
    top: top.filter(([id]) => names.has(id)).slice(0, limit)
      .map(([id, streams]) => ({ name: names.get(id).name, avatar: names.get(id).avatar, streams })),
    unnamed: top.length - names.size,
  };
}

// Who voted the most in the window, across every award that records a count.
async function topVoters(sb, from, limit = 10, to = WINDOW_TO) {
  const byFan = new Map();
  for (const { table } of VOTE_TABLES) {
    try {
      const { data, error } = await sb.from(table)
        .select('app_user_id,votes').gte('day', from).lte('day', to).limit(20000);
      if (error) continue;
      for (const r of (data || [])) {
        const v = num(r.votes);
        if (v > 0) byFan.set(r.app_user_id, (byFan.get(r.app_user_id) || 0) + v);
      }
    } catch { /* one award missing must not cost the others */ }
  }
  const top = [...byFan.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit * 2);
  const names = await namesFor(sb, top.map(([id]) => id));
  return {
    top: top.filter(([id]) => names.has(id)).slice(0, limit)
      .map(([id, votes]) => ({ name: names.get(id).name, avatar: names.get(id).avatar, streams: votes })),
    unnamed: top.length - names.size,
  };
}

// ── THE ARTIST AND ALBUM CHARTS ────────────────────────────────────────────
//
// Fed by wrapped_scrobble_charts, captured once from Last.fm's
// getWeeklyArtistChart / getWeeklyAlbumChart / getWeeklyTrackChart over each
// fan's own window. See supabase/wrapped_scrobble_charts.sql for why the table
// exists and .github/scripts/capture_wrapped_charts.mjs for how it is filled.
//
// NOTHING HERE READS A SPOTIFY CATALOGUE TABLE, and test_wrapped_artists.mjs
// §2 fails if it ever does. Catalogue figures are worldwide streams over a
// lifetime; this page reports what THIS fandom scrobbled. The two differ by
// three orders of magnitude and every attempt to caption that difference lost.

// LAST.FM CREDITS BY STRING, so attribution is a rule over strings and not a
// lookup. The strings really in use, read off a live response rather than
// imagined: "BLACKPINK", "JISOO", "Jennie", "Lisa", "Rosé", "Lady Gaga,
// BLACKPINK", "Dua Lipa, BLACKPINK", "LISA, Anitta, Rema, FIFA Sound",
// "JENNIE, Grand Theft Auto VI".
const WR_MEMBER_BY_NORM = new Map([
  ['blackpink', 'BLACKPINK'],
  ['jisoo', 'JISOO'],
  ['jennie', 'JENNIE'],
  ['rose', 'ROSÉ'],
  ['lisa', 'LISA'],
]);

// LOOK-ALIKES, CHECKED CASE-SENSITIVELY AND BEFORE ANYTHING ELSE.
//
// Matching is case-insensitive because Last.fm's own canonical casing varies
// between "JISOO" and "Jennie" and "Lisa", so a case-sensitive rule would
// simply miss members. But case-folding alone merges BLACKPINK's LISA with
// `LiSA`, the Japanese singer, whose anime songs are perfectly likely to sit
// in a BLINK's library -- and her plays would land silently in LISA's row.
// This repo has already shipped and reverted exactly that merge on the
// Stats.fm side, where the fix was to let an id decide; Last.fm gives us no
// id we trust on every row, so the look-alike is named instead.
//
// THE RESIDUAL IS REAL AND IS NOT PAPERED OVER: another artist whose name
// case-folds onto one of ours and is not on this list would be counted. The
// list is the whole of the defence, so a name added here needs a reason.
const WR_NOT_OURS = new Set(['LiSA']);

// Accent-folded as well as case-folded, because ROSÉ scrobbles as "Rosé" and
// as "Rose" -- the same person under two spellings, which is the one thing
// folding is unambiguously right for. Folding CASE can merge two people;
// folding an accent cannot.
const wrNorm = (v) => String(v || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().trim();

// Which of the five a credit string names, as a Set. Empty means none of them,
// which is correct and common: Tame Impala's own Dracula counts for nobody,
// while "Tame Impala, JENNIE" counts for JENNIE. That is the credited-at-all
// rule, applied per RELEASE rather than per title.
export function wrCreditedTo(credit) {
  const out = new Set();
  // Split on the separators a credit really uses. A segment is matched WHOLE,
  // never as a substring: a substring rule would catch "Rosewood" for ROSÉ and
  // there would be nothing in any log to say so.
  // THE SEPARATOR SET IS EVIDENCE, NOT GUESSWORK. Each of these was read off
  // `chartCoverage.unparsedTop` on live data -- the counter named the credits
  // it was missing and these are what it named:
  //
  //   BLACKPINK • Recommended for you   284 plays   a Spotify UI artefact that
  //   LISA • Recommended for you        200 plays   fans scrobble as the ARTIST
  //   JISOO X ZAYN                      160 plays   an " X " separator
  //   지수(JISOO)                        152 plays   Korean name, latin in parens
  //
  // The bullet form is already on the record here: CLAUDE.md lists
  // 'ROSÉ • Recommended for you' as an `also:` entry on the Last.fm side, so
  // it is a known shape rather than one account's oddity.
  //
  // Parentheses are split rather than stripped, so BOTH halves get a chance to
  // match -- 지수(JISOO) yields 지수 and JISOO, and the latin half is the one we
  // know. Safe here because this runs on ARTIST credits only; a track title's
  // release suffix never reaches it.
  for (const seg of String(credit || '')
      .split(/\s*(?:[,&\u2022\u00b7\u00d7()\[\]\/|]|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bwith\b|\bvs\.?\b)\s*/i)) {
    const t = seg.trim();
    if (!t || WR_NOT_OURS.has(t)) continue;
    const m = WR_MEMBER_BY_NORM.get(wrNorm(t));
    if (m) out.add(m);
  }
  return out;
}

const WR_ALBUM_LIMIT = 12;
const WR_TRACK_LIMIT = 20;

// ── WHICH SCROBBLERS THE FIGURES CAME FROM, AND WHO IS COUNTED TWICE ───────
//
// THE READS SUM ACROSS SOURCES. A fan whose Spotify feeds both Last.fm and the
// extension therefore contributes twice, and nothing here dedups them --
// measured 2026-12-30, taking the per-artist MAX instead would cut 231,794 of
// 400,164 extension plays on the 10 fans carrying both. The sum is kept because
// the evidence cannot justify that cut (every one of those rows sits at its own
// agreement ceiling, so the agreement figure is saturated; and the heaviest fan
// reports far MORE on the extension than on Last.fm across 10 Spotify accounts,
// which is Last.fm's daily cap refusing scrobbles rather than one account seen
// twice). Nothing binds a Spotify account to a Last.fm handle in any table, so
// neither choice is provable.
//
// WHAT THIS IS FOR: the owner asked for it to be built "so we can detect
// issues". A silent sum is exactly what cannot be detected, so the split is
// published. `multiSourceFans` is the population the question is about.
async function sourceBreakdown(sb, appUserId, rows) {
  if (appUserId) {
    // Derived from the fan's own rows, which are already read -- a second query
    // would be a second chance for the two to disagree. Artist-kind only: a sum
    // over every kind counts one play up to three times.
    const plays = new Map();
    for (const r of rows) {
      if (r.kind !== 'artist') continue;
      const s = r.source || 'lastfm';
      plays.set(s, (plays.get(s) || 0) + (Number(r.plays) || 0));
    }
    return {
      // NULL, not 0: this read is one fan, so it cannot know how many fans
      // carry several sources, and a 0 would assert that none do.
      multiSourceFans: null,
      bySource: [...plays.entries()].sort((a, b) => b[1] - a[1])
        .map(([source, artistPlays]) => ({ source, artistPlays })),
    };
  }
  try {
    const { data, error } = await sb.from('wrapped_scrobble_charts_sources')
      .select('source,rows,fans,artist_plays,fans_sharing_with_another_source');
    if (error || !Array.isArray(data)) return null;
    return {
      multiSourceFans: data.reduce(
        (n, r) => Math.max(n, Number(r.fans_sharing_with_another_source) || 0), 0),
      bySource: data.map(r => ({
        source: r.source, rows: Number(r.rows) || 0, fans: Number(r.fans) || 0,
        artistPlays: Number(r.artist_plays) || 0,
        sharingWithAnotherSource: Number(r.fans_sharing_with_another_source) || 0,
      })).sort((a, b) => b.artistPlays - a.artistPlays),
    };
  } catch {
    // NULL, never an empty breakdown. "We could not read which sources these
    // came from" and "they all came from one source" are different facts, and
    // an empty array reads as the second.
    return null;
  }
}

// Every chart the page is waiting for, from one read.
//
// `appUserId` narrows it to one fan for the personal panel; without it this is
// the community total. Summing fans whose windows start on different days is
// CORRECT for a community figure -- it is everything we logged -- and wrong
// only for ranking fans against each other, which no chart here does.
// ONE MATCHER, LOADED LAZILY, AND THE LAZINESS IS NOT A STYLE CHOICE.
//
// The campaign side of the page's toggle must agree with what the hourly cron
// counts, or the same play means two different things on two pages -- which is
// why this takes lfmTrackIdFor from api/cron-scrobbles.js rather than keeping
// a second copy. CLAUDE.md records four title matchers drifting apart for a
// month, so a copy is not an option.
//
// But that module opens with an UNGUARDED `const redis = Redis.fromEnv()`,
// and this file deliberately guards its own in a try/catch because fromEnv()
// THROWS when the Upstash variables are missing. A static import would
// therefore turn a page that degrades into a page that 500s, for every
// section, on an env problem that has nothing to do with these two charts.
//
// So it is imported inside the function and its failure is contained. The
// campaign totals then come back NULL rather than 0: a zero says nobody played
// a campaign track, which is a claim this code would not have checked, and the
// page renders null as a dash with its reason.
let _matcherPromise = null;
async function campaignMatcher() {
  if (!_matcherPromise) {
    _matcherPromise = import('./cron-scrobbles.js')
      .then(m => m.lfmTrackIdFor)
      .catch(() => null);
  }
  return _matcherPromise;
}

// POSTGREST CAPS A SELECT AT 1000 ROWS AND IGNORES `.limit()` ABOVE IT.
//
// Not a theory. The first live version of this function asked for `.limit(200000)`
// and computed the community panel from EXACTLY 1000 of 146,611 rows -- 0.7% --
// with no error anywhere. BLACKPINK's pooled 1,332,443 plays rendered as a
// `complete` of 23,660, the album chart read "rosie 12, Ruby 7", and the entire
// fandom's campaign total came to 18. Every figure was plausible.
//
// This cap has done it before in this repo: it made `?overlap=1` report "largely
// disjoint" off 1000 extension plays. THE ROUND NUMBER IS THE CLUE both times,
// which is why the page size is named here and the row count is reported.
const PGRST_PAGE = 1000;
// Enough pages for the narrowed reads below with room to spare; a read that
// needs more than this has changed shape and must be looked at rather than
// quietly truncated.
const PGRST_MAX_PAGES = 40;

// A LOOSE SUPERSET, applied in SQL so the strict rule can run in JS.
//
// Every string wrCreditedTo() can match necessarily CONTAINS one of these as a
// substring, because each is a member's own name -- so this cannot drop a row
// the rule would have counted. It deliberately over-matches (Rosewood, LiSA,
// Rosalía all come back) and wrCreditedTo then refuses them precisely. SQL
// narrows, JS decides; putting the rule in SQL would make it un-re-decidable,
// which is the whole reason the credit strings are stored raw.
const WR_ARTIST_PATTERNS = ['blackpink', 'jisoo', 'jennie', 'ros', 'lisa'];
const wrArtistFilter = WR_ARTIST_PATTERNS.map(p => `artist.ilike.%${p}%`).join(',');

// Reads every page, and REFUSES rather than returning a short answer.
// A truncated chart is wrong, not partial.
async function readPaged(makeQuery) {
  const rows = [];
  for (let page = 0; page < PGRST_MAX_PAGES; page++) {
    const from = page * PGRST_PAGE;
    const { data, error } = await makeQuery().range(from, from + PGRST_PAGE - 1);
    if (error) return { error: error.message };
    rows.push(...(data || []));
    if (!data || data.length < PGRST_PAGE) return { rows, complete: true };
  }
  return { rows, complete: false };
}

// ── PICTURES ─────────────────────────────────────────────────────────────
//
// `.wr-album img` has been styled and `wrAlbumCards` has rendered `a.art`
// since the cards were built. Nothing ever set it, so every card was text on
// a dark rectangle. These resolve it, plus a face for each of the five.
//
// TWO NAMING WORLDS HAVE TO MEET FOR AN ALBUM. The chart's album names come
// from LAST.FM -- whatever a fan's scrobbler reported -- and the covers from
// SPOTIFY, through `artist_tracks.album_art_url`, which fetch_artist_streams.py
// has written the largest album image into every day since that column was
// added. Measured before any of this was built
// (supabase/2026_12_probe_album_art.sql, 2026-12-29): 69 of 69 catalogue
// albums carry a cover, and 27 of the chart's top 30 resolve from them -- no
// key, no token, no rate limit and no external call at all.
//
// THE MISSES ARE A SHAPE, NOT A TAIL, WHICH IS THE WHOLE REASON TIER 3 EXISTS.
// `artist_tracks` is unique on (artist, name) and auto-discovery folds a song
// re-released under a new id into the row it already has -- so JUMP's row
// carries `album = DEADLINE` and there is NO "JUMP" album row, while fans
// scrobbled the JUMP single. That put the biggest gap at RANK 2 of the chart
// (293,695 plays), not at the bottom of it, so "the long tail goes blank" was
// not the trade on offer. Singles folded away by Spotify's catalogue are
// exactly what iTunes still lists, which is why that is the fallback.
const WR_ART_TTL_HIT_S  = 60 * 60 * 24 * 30;  // a released cover does not change
// A MISS EXPIRES FAR SOONER THAN A HIT, and the asymmetry is deliberate: a hit
// is a fact about a record, a miss is a fact about one lookup on one day.
const WR_ART_TTL_MISS_S = 60 * 60 * 24;

const wrAlbumKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// Drops everything from the first bracket on, because the chart's `Ruby` is
// the catalogue's `Ruby (The Complete Collection)`. Measured as buying 71
// albums the exact key missed, so it is in because it earns its place rather
// than because it sounds sensible -- and it is the SAME rule the probe
// measured with, or the 71 would be a figure about a regex nobody shipped.
const wrAlbumKeyLoose = (s) => wrAlbumKey(String(s || '').replace(/\s*[([].*$/, ''));

// The catalogue's covers, read once and memoized for the request's life plus a
// little. The personal panel calls this per fan, and five rows of an
// unchanging table should not be a round trip each time.
const WR_CATALOG_ART_TTL_MS = 10 * 60 * 1000;
let _catalogArt = null;

async function catalogAlbumArt(sb) {
  if (_catalogArt && Date.now() - _catalogArt.at < WR_CATALOG_ART_TTL_MS) return _catalogArt;
  const read = await readPaged(() => sb.from('artist_tracks')
    .select('album,album_art_url')
    .not('album_art_url', 'is', null)
    // `id` is the tiebreaker: `album` repeats across every track on a record,
    // so on its own it cannot order a paginated read deterministically. A
    // duplicate here is harmless (the same key overwrites in a Map) but a MISS
    // is not -- the album silently loses its cover.
    .order('album', { ascending: true })
    .order('id', { ascending: true }));
  const exact = new Map();
  const looseAll = new Map();
  for (const r of (read.rows || [])) {
    if (!r.album || !r.album_art_url) continue;
    const e = wrAlbumKey(r.album);
    if (e && !exact.has(e)) exact.set(e, r.album_art_url);
    const l = wrAlbumKeyLoose(r.album);
    if (!l) continue;
    if (!looseAll.has(l)) looseAll.set(l, new Set());
    looseAll.get(l).add(r.album_art_url);
  }
  // A LOOSE KEY THAT SEVERAL RELEASES SHARE IS DROPPED, NOT PICKED FROM.
  // `KILL THIS LOVE` and `KILL THIS LOVE (JP Ver.)` collapse onto one key
  // carrying two different sleeves; choosing either is a coin toss served as
  // an answer, and a confidently wrong cover is worse than none because
  // nobody reports it. The exact map still answers both of those by name.
  const loose = new Map();
  for (const [k, urls] of looseAll) if (urls.size === 1) loose.set(k, [...urls][0]);
  _catalogArt = { at: Date.now(), exact, loose, rows: (read.rows || []).length, complete: read.complete !== false };
  return _catalogArt;
}

// ── IS A CHART ROW AN ALBUM, OR A SINGLE NAMED AFTER ITS ONE SONG? ────────
// Last.fm reports whichever RELEASE a scrobble carried, and on Spotify a
// single is a release -- so `JUMP`, `CLICK` and `new trick` arrive looking
// exactly like `DEADLINE`. The owner's rule for this chart, 2026-12-29:
// "they are already being counted as tracks, so no need to include them among
// albums, especially since they are just songs."
//
// `album_type` IS STORED NOWHERE in this project (not on artist_tracks, not in
// fetch_artist_streams.py), so Spotify's own single/album flag cannot be read.
// What the catalogue has is weaker, and MEASURING IT IS WHAT STOPPED THE
// OBVIOUS RULE SHIPPING. "A release the catalogue holds several tracks for is
// an album" is wrong in both directions:
//
//   * IT HOLLOWS OUT THE EPs. artist_tracks is unique on (artist_id, name) and
//     discovery folds a re-release into the row it already has, so a LEAD
//     SINGLE keeps the single's name and never joins its EP. Measured, and
//     confirmed by the owner against both: `Fallen Angel` holds 2 of its 3
//     tracks -- Less than a Lover is missing and charts separately at 87,719 --
//     and `PRESS PLAY` holds 5 of its 6, SaWaDiKa missing at 96,195. The gap is
//     the lead single both times, which is the one track most likely to chart.
//   * IT PROMOTES VERSION PACKS. `Rockstar` holds four rows and every one is
//     `Rockstar - Extended / Instrumental / Slowed Down / Sped Up`; `like
//     JENNIE` holds two Peggy Gou remixes. Neither is an album.
//
// So the test is NOT how many tracks a release has. It is whether the chart
// row's name is a SONG -- which is what a single release is, a release named
// after its one song. The ORDER is the whole rule: ask the catalogue whether
// it knows this name as a release first, and only then whether it knows it as
// a song. `Fallen Angel` and `CLICK` are both songs AND release names, and
// only the order tells the EP from the single.
//
// WHAT THE CATALOGUE DOES NOT RECOGNISE IS KEPT, and that is load-bearing
// rather than cautious. `Ruby` matches neither -- the catalogue carries only
// `Ruby (The Complete Collection)` -- so a rule that dropped the unknown would
// delete JENNIE's album of the year, which is the exact failure CLAUDE.md
// records a marker list causing here once already. Unknown is the safe
// direction: a single that slips through is a wrong label, a dropped album is
// a missing record.
//
// THE RESIDUAL, named rather than smoothed over: a two-track EP hollowed to
// one track by the mechanism above, WHOSE NAME IS ALSO ONE OF ITS SONGS, drops.
// `Fallen Angel` is exactly that shape and survives only because it still
// holds two. `ME` holds two and would survive at one regardless, because `ME`
// is not a song title and unknown names are kept.
const WR_CATALOG_SHAPE_TTL_MS = 10 * 60 * 1000;
let _catalogShape = null;

async function catalogShape(sb) {
  if (_catalogShape && Date.now() - _catalogShape.at < WR_CATALOG_SHAPE_TTL_MS) return _catalogShape;
  // Read separately from catalogAlbumArt rather than widening it: that one
  // filters to rows carrying a cover, and a release is no less a release for
  // having no sleeve. Two small reads beat one read doing two jobs badly.
  const read = await readPaged(() => sb.from('artist_tracks')
    .select('album,name')
    // Same tiebreaker, and here a dropped row costs more than a cover: this
    // map counts DISTINCT track names per release, and the ">= 2 tracks"
    // test is what tells a record from a single. A row lost at a page
    // boundary can push a two-track EP under that line and reclassify it.
    .order('album', { ascending: true })
    .order('id', { ascending: true }));
  const perAlbum = new Map();
  const songs = new Set();
  for (const r of (read.rows || [])) {
    if (r.name) songs.add(wrAlbumKey(r.name));
    if (!r.album) continue;
    const k = wrAlbumKey(r.album);
    if (!perAlbum.has(k)) perAlbum.set(k, new Set());
    perAlbum.get(k).add(wrAlbumKey(r.name || ''));
  }
  // DISTINCT TRACK NAMES, not row count: a release the catalogue knows one
  // song for is a single however many ids that song has.
  const releases = new Set();
  for (const [k, names] of perAlbum) if (names.size >= 2) releases.add(k);

  // WHERE A SINGLE'S PLAYS BELONG. Reported by the owner, 2026-12-30: "Only
  // 21k scrobbles of deadline since June? ... I wonder if you included the
  // title tracks inside the albums." They were not. Last.fm files a scrobble
  // under whatever release the fan played, so streaming the JUMP single
  // scrobbles the ALBUM "JUMP" -- a name the catalogue knows as a song, which
  // the filter below then DROPPED. The plays left the chart with it, and a
  // title track is the most played song on its record, so every album was
  // short by its biggest number.
  //
  // The catalogue already holds the answer (JUMP's row names DEADLINE), so
  // this is a reassignment, not a new source of truth -- a scrobble carries
  // exactly one album string, so nothing is counted twice.
  const songAlbum = new Map();
  const albumName = new Map();
  for (const r of (read.rows || [])) {
    if (!r.album || !r.name) continue;
    const ak = wrAlbumKey(r.album);
    if (!albumName.has(ak)) albumName.set(ak, r.album);
    if (!releases.has(ak)) continue;         // a single is no home for a single
    const sk = wrAlbumKey(r.name);
    // NO LONGER UNREACHABLE, and this comment used to say it was. It read
    // "removing it fails no check, because a chart row whose name is also a
    // release hits the `releases.has(k)` branch first and never reaches the
    // fold" -- true of an ALBUM row, and false from the moment derived track
    // rows arrived, because those deliberately skip that branch. The absence
    // this guard creates is now handled explicitly in wrAlbumsOnly's fromTrack
    // branch, which falls back to the release of the same name. The guard
    // STAYS: songAlbum is a map anything could read, and a song mapped to
    // itself is a trap for the next caller. A guard described as unreachable
    // is a guard nobody re-reads when the thing that reaches it is added.
    if (sk === ak) continue;                 // the release is named after it
    // AMBIGUOUS MEANS DROP, NOT PICK. A live cut and its studio cut can
    // normalise to one key across two records; folding onto a guess invents
    // plays on a release nobody played. CLAUDE.md records 12 such collisions,
    // 8 of them spanning different albums.
    if (songAlbum.has(sk) && songAlbum.get(sk) !== ak) songAlbum.set(sk, null);
    else if (!songAlbum.has(sk)) songAlbum.set(sk, ak);
  }
  _catalogShape = { at: Date.now(), releases, songs, songAlbum, albumName,
                    rows: (read.rows || []).length, complete: read.complete !== false };
  return _catalogShape;
}

// EDITION MARKERS ARE AN ALLOWLIST, SO AN UNRECOGNISED BRACKET MERGES NOTHING.
// The owner, 2026-12-29: "Ruby's streams are merged into ruby the complete
// edition" -- Spotify's own merge, so the chart carrying `Ruby` (69,746) and
// `Ruby (The Complete Collection)` (7,367) as two rows splits one record.
// `wrAlbumKeyLoose` already collapses them for covers.
//
// IT CANNOT BE A BLANKET LOOSE MERGE. `KILL THIS LOVE` and `KILL THIS LOVE
// (JP Ver.)` share a loose key and are DIFFERENT RECORDINGS -- CLAUDE.md flags
// that exact pair as the ambiguity the cover code refuses to resolve. An
// allowlist fails in the harmless direction: a bracket nobody listed is left
// alone, so the cost of being wrong is two rows instead of a wrong total.
const WR_EDITION_MARKER = /\b(complete|deluxe|special|expanded|anniversary|collector'?s)\b/i;

function wrMergeEditions(rows) {
  const byExact = new Map();
  for (const r of rows) byExact.set(wrAlbumKey(r.album), r);
  const out = [];
  let merged = 0;
  for (const r of rows) {
    const bracket = String(r.album || '').match(/[([]([^)\]]*)[)\]]\s*$/);
    const base = bracket && byExact.get(wrAlbumKeyLoose(r.album));
    // `base !== r` guards a release whose own name ends in a bracket with no
    // plainer sibling on the chart: its loose key finds itself, and merging a
    // row into itself would double its figure.
    if (bracket && base && base !== r && WR_EDITION_MARKER.test(bracket[1])) {
      base.streams += r.streams;
      merged++;
      continue; // the shorter name is the album's name; the edition folds in
    }
    out.push(r);
  }
  return { rows: out, merged };
}

// A BRACKET SAYING "DIFFERENT RECORDING", for the loose rule below only.
//
// TEXTUALLY IDENTICAL TO `DIFFERENT_RECORDING` IN api/cron-scrobbles.js, and
// test_wrapped_charts.mjs reads both files and compares the two literals, so
// this copy cannot drift the way CLAUDE.md records four title matchers drifting
// for a month. It is a copy rather than an import because `wrAlbumsOnly` is
// synchronous while that module can only be loaded lazily (it opens with an
// unguarded `Redis.fromEnv()` -- see campaignMatcher above), and a guard that
// goes missing when an env var does would silently merge two different records.
const WR_OTHER_EDITION = /\b(?:remix(?:es|ed)?|live|ver|version|instrumental|acoustic|karaoke|a\s*cappella|demo|reprise|sped\s*up|slowed|music\s*video|performance\s*video|dance\s*practice|mv)\b/i;

// Only the BRACKETS, never the whole name: `Live Nation` would otherwise make
// a record a live album, and the loose key is itself built by cutting at the
// first bracket, so the brackets are exactly the text the two rules disagree
// about.
const wrIsOtherEdition = (s) => {
  const b = (String(s || '').match(/\(([^)]*)\)|\[([^\]]*)\]/g) || []).join(' ');
  return Boolean(b) && WR_OTHER_EDITION.test(b);
};

// Returns the rows to chart plus what it did, because a silent filter and a
// filter that never ran look identical from outside -- and this one declines
// to run whenever the catalogue could not be read.
//
// `extraHomes` is the iTunes tier (resolveUnplacedSingles), consulted only
// where the catalogue has no answer. It is optional so every existing caller
// and test behaves exactly as before, and each of its answers is re-checked
// against `shape.releases` HERE rather than trusted: the entries are cached for
// a week and a release the catalogue has since stopped knowing would otherwise
// create a chart row with no album name behind it.
function wrAlbumsOnly(rows, shape, extraHomes = null) {
  if (!shape) {
    return { rows, ran: false, droppedSingles: 0, keptKnown: 0, keptUnknown: 0,
             merged: 0, folded: 0, foldedPlays: 0, foldedByItunes: 0,
             deduped: 0, dedupedPlays: 0, longNames: 0,
             derivedPlaced: 0, derivedDropped: 0, derivedDroppedPlays: 0,
             droppedTop: [] };
  }
  let droppedSingles = 0, keptKnown = 0, keptUnknown = 0, folded = 0, foldedPlays = 0;
  let derivedPlaced = 0, derivedDropped = 0, derivedDroppedPlays = 0;
  const droppedBy = new Map();
  let foldedByItunes = 0, deduped = 0, dedupedPlays = 0, longNames = 0;
  // CLONED, because the fold below ADDS to a row's figure and the caller's
  // array is built once per request and read by more than this. wrMergeEditions
  // already mutates in place; doing it to rows we own makes that safe rather
  // than merely unobserved. Identity still separates the clones, which is what
  // its `base !== r` guard needs.
  const kept = [];
  const byKey = new Map();
  const pending = [];
  // ONE RECORD IS ONE ROW. Two chart rows can resolve to the same release --
  // "DEADLINE" and "DEADLINE - EP" is the live instance -- and pushing both
  // put the same album on the chart twice, splitting its figure. byAlbum in
  // scrobbleCharts keys on the RAW artist+album string, so case and spacing
  // variants arrive separately too and this is where they come back together.
  const place = (key, r, rename) => {
    const prev = byKey.get(key);
    if (prev) { prev.streams += r.streams; deduped++; dedupedPlays += r.streams; return; }
    // Renamed ONLY where the row's own spelling was normalised to get here, so
    // an exact match still charts under the name the scrobblers reported and
    // this change is invisible to every row that was already right.
    if (rename) r.album = rename;
    kept.push(r); byKey.set(key, r);
  };

  // A single: its plays go onto the record it is on, or nowhere. Factored out
  // because two different keys now reach it (the row's own name, and the row's
  // name cut back to the song's) and a second copy is how they would disagree
  // about which of the two tiers answered.
  const asSingle = (key, r) => {
    const home = shape.songAlbum ? shape.songAlbum.get(key) : null;
    if (home) { pending.push([home, r, false]); return; }
    // Tier 2. Re-validated against the catalogue, so a stale cached answer
    // cannot conjure a release.
    const extra = extraHomes ? extraHomes.get(key) : null;
    if (extra && shape.releases.has(extra)) { pending.push([extra, r, true]); return; }
    droppedSingles++;
    // BY NAME, NOT ONLY COUNTED. "31 singles had nowhere to go" cannot say
    // WHICH, and guessing which record is short is how this project keeps
    // writing labels nobody checked -- CLAUDE.md records the unparsed-credit
    // counter crying wolf for exactly this reason until it named its heaviest
    // entries. These are public release names, the same class the chart itself
    // publishes, so no fan is identified.
    droppedBy.set(r.album, (droppedBy.get(r.album) || 0) + (r.streams || 0));
  };

  for (const src of rows) {
    const r = { ...src };
    const k = wrAlbumKey(r.album);

    // A ROW DERIVED FROM A TRACK. Its name is a SONG and never a release, so
    // the release check below is SKIPPED for it: `CLICK` is both a song and a
    // release in the catalogue, and charting the song as the album is exactly
    // the trap. Unplaceable means DROPPED, not charted -- an album row we
    // cannot recognise is kept because it may be a real record nobody told us
    // about, where a song we cannot place is still a song.
    if (r.fromTrack) {
      const lk = wrAlbumKeyLoose(r.album);
      const home = (shape.songAlbum && shape.songAlbum.get(k))
        || ((lk !== k && !wrIsOtherEdition(r.album) && shape.songAlbum)
              ? shape.songAlbum.get(lk) : null);
      if (home) { pending.push([home, r, false]); derivedPlaced++; continue; }
      // THE TITLE TRACK, which is the most played song on its own record and
      // was being DROPPED. catalogShape skips a song whose key equals its
      // album's (`sk === ak`, "the release is named after it") so that
      // songAlbum never maps a song to itself -- and its comment called that
      // guard "defensive and unreachable today, because a chart row whose name
      // is also a release hits the releases.has(k) branch first". True of an
      // ALBUM row, and these rows deliberately skip that branch: a track name
      // must be read as a song or `CLICK` the song charts as `CLICK` the
      // record. So a derived row for a title track reached a songAlbum with
      // nothing in it, fell through to iTunes, and was dropped. Measured on
      // one fan's Fallen Angel EP: 6,910 + 2,298 + 922 plays of the title track
      // gone, the chart reading 8,897 against 16,729.
      //
      // ASKED AFTER songAlbum AND NEVER BEFORE IT. `CLICK` is a song on ME and
      // also a release of its own; tier 1 answers ME and must keep winning, or
      // this fix reinstates the very trap the fromTrack branch exists for. A
      // standalone single is still dropped, because `releases` needs two
      // distinct tracks and a one-track release is not in it.
      if (shape.releases.has(k)) {
        pending.push([k, r, false]); derivedPlaced++; continue;
      }
      if (lk !== k && !wrIsOtherEdition(r.album) && shape.releases.has(lk)) {
        pending.push([lk, r, false]); derivedPlaced++; continue;
      }
      // Tier 2, the same iTunes answer the single-fold uses, and re-validated
      // against the catalogue so a stale cached answer cannot conjure a record.
      const extra = extraHomes ? (extraHomes.get(k) || extraHomes.get(lk)) : null;
      if (extra && shape.releases.has(extra)) {
        pending.push([extra, r, true]); derivedPlaced++; continue;
      }
      derivedDropped++; derivedDroppedPlays += r.streams;
      continue;
    }

    if (shape.releases.has(k)) { keptKnown++; place(k, r); continue; }

    // THE STORE SUFFIX, which is a shop's shelf label and not part of the
    // record's name. Reported 2026-12-30: "Deadline and deadline ep are the
    // same album" -- and they are, under two names, because a fan whose
    // scrobbler reads Apple Music files the plays under "DEADLINE - EP".
    // Stripping it is safe where the loose key below is not: " - EP" says
    // nothing about WHICH recording this is, so there is no pair it can
    // conflate. 361 distinct album strings on the board carry one.
    const sk = wrAlbumKey(String(r.album || '').replace(WR_ITUNES_SUFFIX, ''));
    if (sk !== k && shape.releases.has(sk)) {
      keptKnown++;
      place(sk, r, (shape.albumName && shape.albumName.get(sk)) || r.album);
      continue;
    }

    if (shape.songs.has(k)) {
      // A SINGLE, SO IT IS NOT CHARTED AS AN ALBUM -- the owner's rule, and
      // unchanged. What changed is where its plays go: onto the record the
      // song is on, instead of off the chart entirely.
      asSingle(k, r); continue;
    }

    // A SINGLE UNDER ITS LONG RELEASE NAME. Reported in the same message:
    // "Leave with me, goals are singles". They are, and the exact lookup could
    // not see it -- the catalogue knows the SONG as `Leave With Me` while the
    // release it sits on is `Leave With Me (Featured in Always Lalisa)`, so the
    // chart row's own name matched neither set and fell through as an unknown
    // album. Same shape: `Goals (FIFA World Cup 2026™)`, `Sun Showers (From
    // "The Angry Birds Movie 3")`, `Power Trip (from GTAVI: The Album)`.
    //
    // THE MARKER GUARD IS WHAT MAKES THIS SAFE, and without it this rule would
    // undo a decision already taken: `KILL THIS LOVE (JP Ver.)` cuts back to
    // `kill this love`, which IS a song, so it would be folded into the Korean
    // EP -- two different recordings merged, which CLAUDE.md flags as exactly
    // the ambiguity the cover code refuses to resolve. A bracket that names a
    // version, a remix or a live cut is left alone to chart on its own.
    const lk = wrAlbumKeyLoose(r.album);
    if (lk !== k && shape.songs.has(lk) && !wrIsOtherEdition(r.album)) {
      longNames++; asSingle(lk, r); continue;
    }

    keptUnknown++; place(k, r);
  }
  for (const [home, r, viaItunes] of pending) {
    let target = byKey.get(home);
    if (!target) {
      // The record is not on the chart under its own name, which is the
      // ordinary case for a fan who only ever played the single. It belongs
      // there now, with the catalogue's spelling of its name.
      target = { album: (shape.albumName && shape.albumName.get(home)) || r.album,
                 artist: r.artist, streams: 0 };
      kept.push(target); byKey.set(home, target);
    }
    target.streams += r.streams;
    folded++; foldedPlays += r.streams;
    if (viaItunes) foldedByItunes++;
  }
  const e = wrMergeEditions(kept);
  // `deduped` and `longNames` are their own counters and not folded into
  // `merged` or `droppedSingles`: two rows of one record arriving under two
  // names, a single recognised only by its long release name, and an edition
  // folding into its base are three different facts with three different
  // fixes, and a single total could not say which one moved.
  return { rows: e.rows, ran: true, droppedSingles, keptKnown, keptUnknown,
           merged: e.merged, folded, foldedPlays, foldedByItunes,
           deduped, dedupedPlays, longNames,
           // DERIVED ROWS GET THEIR OWN COUNTERS. "placed on a record" and
           // "was a song we could not place" are different facts with
           // different fixes, and neither belongs inside droppedSingles --
           // that one is about chart rows a scrobbler named after a single,
           // and derivedDropped climbing means the CATALOGUE has a hole.
           derivedPlaced, derivedDropped, derivedDroppedPlays,
           droppedTop: [...droppedBy.entries()]
             .sort((x, y) => y[1] - x[1]).slice(0, 8)
             .map(([album, plays]) => ({ album, plays })) };
}

// iTunes still lists the singles Spotify's catalogue folded into later albums.
// MATCHED ON BOTH NAMES, NEVER ON results[0]: a search for "Rose APT." answers
// with `APT. (Minecraft Note Blocks) - Single` first and a knockoff
// `ROSE APT - Single` third, and either would hand a card a stranger's sleeve
// that looks exactly as convincing as the real one. Equality after dropping a
// `- Single` / `- EP` suffix refuses both; failing to match costs a blank
// card, which is the recoverable direction.
async function itunesAlbumArt(artist, album) {
  const want = wrAlbumKey(album);
  if (!want) return null;
  const wantArtist = wrNorm(artist);
  const url = 'https://itunes.apple.com/search?entity=album&limit=10&term='
    + encodeURIComponent(`${artist} ${album}`.trim());
  const r = await fetch(url);
  if (!r.ok) return null;
  const d = await r.json();
  const bare = (n) => wrAlbumKey(String(n || '').replace(/\s*-\s*(single|ep)\s*$/i, ''));
  const hit = (d.results || []).find(x =>
    bare(x.collectionName) === want
    && (!wantArtist || wrNorm(x.artistName).includes(wantArtist)));
  if (!hit?.artworkUrl100) return null;
  return String(hit.artworkUrl100).replace('100x100bb.jpg', '600x600bb.jpg');
}

// ── WHICH RELEASE IS THIS SONG ON? THE CATALOGUE CANNOT ALWAYS SAY ─────────
//
// Reported by the owner, 2026-12-30, after the fold above shipped: "Only 3k
// press play scrobbles? Even if my sawadika scrobbles are 10k?" -- correct, and
// the fold could not reach it. `artist_tracks` is unique on (artist_id, name)
// and auto-discovery folds a re-release into the row it already has, so A LEAD
// SINGLE KEEPS THE SINGLE'S NAME AND NEVER JOINS ITS EP: SaWaDiKa's row names
// the album "SaWaDiKa", PRESS PLAY holds 5 of its 6 tracks, and the missing one
// is the biggest. 25 chart rows were in that state.
//
// MEASURED BEFORE IT WAS BUILT (probe-itunes-tracklist.yml, 2026-12-30), because
// the obvious objection is that iTunes lists the single release too, so its own
// first result is the very thing being resolved away. It lists BOTH:
//
//   LISA  SaWaDiKa  -> 'SaWaDiKa - Single'  AND  'PRESS PLAY - EP'  (1/6)
//   ROSÉ  APT.      -> 'APT. - Single'      AND  'rosie'            (6/12)
//   BLACKPINK JUMP  -> 'JUMP - Single'      AND  'DEADLINE - EP'    (1/5)
//   LISA  Rockstar  -> 'Alter Ego' (2/15)
//
// and CLICK, ADDICTED, new trick and Sun Showers return ONLY their own single,
// which is the right answer for them -- they are standalone singles and stay
// unplaced rather than being forced onto something.
//
// THE CATALOGUE ADJUDICATES, iTUNES ONLY NOMINATES. A collectionName is used
// only if the catalogue already knows it as a release, so iTunes can never
// introduce an album to the chart. That matters: the same probe returned
// 'MONA LISA' by *M Lisa & Motive* and 'Lisa Ellis' by *Lisa Ellis* among
// LISA's Rockstar results.
//
// THE ARTIST IS MATCHED THROUGH wrCreditedTo, NOT BY SUBSTRING. The probe used
// a substring test and those two impostors passed it -- "lisa" is inside both
// "m lisa & motive" and "lisa ellis", which is the exact fault CLAUDE.md records
// for Rosewood and Lisandro. Comparing the member SETS of the two credit strings
// reuses the rule the rest of this file attributes with (so there is one rule
// and not two), matches a segment whole, and keeps the Japanese LiSA out via
// WR_NOT_OURS. It also accepts iTunes widening a credit: our 'ROSÉ' against
// their 'ROSÉ & Bruno Mars' intersects on ROSÉ.
//
// THE RESIDUAL, named rather than smoothed over: a release the catalogue knows
// ONLY under a bracketed edition name is unreachable here, because the match is
// exact after the suffix strip and nothing loosens it. `Ruby` is that shape --
// the catalogue carries only `Ruby (The Complete Collection)`. A loose fallback
// was deliberately not built: no known chart row needs it, and `KILL THIS LOVE`
// / `KILL THIS LOVE (JP Ver.)` share a loose key while being different
// recordings, so the fallback would need its own ambiguity rule to test against
// no real instance. The cost of leaving it out is a row that stays dropped,
// which is the safe direction.
const WR_ITUNES_SUFFIX = /\s*-\s*(single|ep)\s*$/i;
const wrItunesCollectionKey = (n) => wrAlbumKey(String(n || '').replace(WR_ITUNES_SUFFIX, ''));

async function itunesSongHome(artist, song, releases) {
  const wantSong = wrItunesCollectionKey(song);
  if (!wantSong) return null;
  const ours = wrCreditedTo(artist);
  // Nobody of ours in the credit means no release of ours can be the answer,
  // so the call is not worth making.
  if (!ours.size) return null;
  const url = 'https://itunes.apple.com/search?entity=song&limit=50&term='
    + encodeURIComponent(`${artist} ${song}`.trim());
  const r = await fetch(url);
  if (!r.ok) return null;
  const d = await r.json();
  const homes = new Set();
  for (const it of (d.results || [])) {
    if (wrItunesCollectionKey(it.trackName) !== wantSong) continue;
    const theirs = wrCreditedTo(it.artistName);
    let shared = false;
    for (const m of theirs) if (ours.has(m)) { shared = true; break; }
    if (!shared) continue;
    const ck = wrItunesCollectionKey(it.collectionName);
    // The single's own release is named after the song, so it is not a home.
    //
    // DEFENSIVE AND UNREACHABLE FROM resolveUnplacedSingles, recorded as such
    // rather than written up as proven: removing it fails NO check, because a
    // song only reaches here when the catalogue does NOT know its name as a
    // release -- that is the branch wrAlbumsOnly took to get here -- so
    // `ck === wantSong` implies `!releases.has(ck)` and the line below refuses
    // it anyway. It stays because this function is exported and takes
    // `releases` as an argument, so a future caller could hand it a set in
    // which the song's own name IS a release, and then "the single is its own
    // album" would be returned as an answer. Same shape, and the same
    // reasoning, as the `sk === ak` guard in catalogShape().
    if (!ck || ck === wantSong) continue;
    if (releases.has(ck)) homes.add(ck);
  }
  // AMBIGUOUS MEANS DROP, NOT PICK -- the same rule the catalogue tier uses.
  // Two of our own releases both claiming one song is a question iTunes cannot
  // settle, and folding onto a guess invents plays on a record nobody played.
  return homes.size === 1 ? [...homes][0] : null;
}

// One lookup per unplaced single, cached for a week. Keyed on the pair alone
// and NOT on the catalogue: the answer is validated against `releases` again at
// the point of use, so a cached key the catalogue has since stopped knowing is
// ignored rather than acted on.
async function cachedSongHome(artist, song, releases) {
  const key = `bu_wr_home_v1:${wrNorm(artist)}|${wrAlbumKey(song)}`;
  if (redis) {
    try {
      const c = await redis.get(key);
      // '' is a remembered miss; undefined is "never asked". Collapsing them
      // with a truthiness test re-asks iTunes for every unplaceable single on
      // every uncached render, which is what the negative TTL exists to stop.
      if (typeof c === 'string') return c || null;
    } catch { /* an unreadable cache is not a reason to skip the lookup */ }
  }
  let home = null;
  try { home = await itunesSongHome(artist, song, releases); } catch { home = null; }
  if (redis) {
    try { await redis.set(key, home || '', { ex: home ? WR_ART_TTL_HIT_S : WR_ART_TTL_MISS_S }); } catch {}
  }
  return home;
}

// At most this many iTunes calls per cold render, biggest first. The cap costs
// the tail rather than the leaders, because a chart is read from the top: one
// unresolved row at rank 2 matters and twenty at the bottom do not.
const WR_SONG_HOME_MAX = 30;
const WR_SONG_HOME_BATCH = 6;

// Returns songKey -> release key for the chart rows the catalogue knows as
// songs but cannot place. Never throws: a chart without this tier is the chart
// as it was yesterday, and a cover-style failure must not cost the whole fold.
async function resolveUnplacedSingles(shape, rows) {
  const out = { homes: new Map(), asked: 0, placed: 0 };
  if (!shape || !shape.releases || !shape.songs) return out;
  try {
    const want = [];
    for (const r of rows) {
      const k = wrAlbumKey(r.album);
      if (shape.releases.has(k) || !shape.songs.has(k)) continue;
      if (shape.songAlbum && shape.songAlbum.get(k)) continue;   // tier 1 placed it
      want.push({ key: k, artist: r.artist, album: r.album, streams: r.streams || 0 });
    }
    want.sort((a, b) => b.streams - a.streams);
    const todo = want.slice(0, WR_SONG_HOME_MAX);
    for (let i = 0; i < todo.length; i += WR_SONG_HOME_BATCH) {
      // Paced in small batches rather than fired as one Promise.all: iTunes
      // throttles by IP and a Vercel IP is shared, so thirty at once is the
      // request most likely to come back 403 for everyone on it.
      await Promise.all(todo.slice(i, i + WR_SONG_HOME_BATCH).map(async (w) => {
        out.asked++;
        const home = await cachedSongHome(w.artist, w.album, shape.releases);
        if (home) { out.homes.set(w.key, home); out.placed++; }
      }));
    }
  } catch { /* report what was placed and chart the rest */ }
  return out;
}

// Redis around tier 3 only. Tiers 1 and 2 read our own table and are already
// free, so caching them would only add a way for a stale answer to outlive a
// catalogue update.
async function cachedRemoteAlbumArt(artist, album) {
  const key = `bu_wr_art_v1:${wrNorm(artist)}|${wrAlbumKey(album)}`;
  if (redis) {
    try {
      const c = await redis.get(key);
      // '' IS A REMEMBERED MISS AND undefined IS "NEVER ASKED". Collapsing the
      // two with a truthiness test would re-ask iTunes for every blank card on
      // every uncached render, which is the one thing the negative TTL exists
      // to stop -- so the string check comes first and only then the `|| null`.
      if (typeof c === 'string') return c || null;
    } catch { /* a cache that cannot be read is not a reason to skip the lookup */ }
  }
  let url = null;
  try { url = await itunesAlbumArt(artist, album); } catch { url = null; }
  if (redis) {
    try { await redis.set(key, url || '', { ex: url ? WR_ART_TTL_HIT_S : WR_ART_TTL_MISS_S }); } catch {}
  }
  return url;
}

// Only the albums that reach the page are resolved -- `albums` is sliced to
// WR_ALBUM_LIMIT before this runs -- so this is at most twelve map lookups and
// the odd iTunes call, nearly always already cached.
async function attachAlbumArt(sb, albums) {
  const out = { resolved: 0, of: albums.length, fromCatalogue: 0, fromItunes: 0 };
  if (!albums.length) return out;
  try {
    const cat = await catalogAlbumArt(sb);
    for (const a of albums) {
      const url = cat.exact.get(wrAlbumKey(a.album)) || cat.loose.get(wrAlbumKeyLoose(a.album));
      if (url) { a.art = url; out.fromCatalogue++; }
    }
    const missing = albums.filter(a => !a.art);
    if (missing.length) {
      await Promise.all(missing.map(async a => {
        const url = await cachedRemoteAlbumArt(a.artist, a.album);
        if (url) { a.art = url; out.fromItunes++; }
      }));
    }
  } catch { /* a chart without covers is still the chart */ }
  out.resolved = albums.filter(a => a.art).length;
  return out;
}

// THE FIVE FACES COME FROM SPOTIFY oEMBED, which needs no token and no key --
// the same trick api/artwork.js uses for a track, pointed at an artist, where
// it returns a 320px `thumbnail_url`. Verified against the live endpoint
// before this was written rather than assumed from the track form.
//
// The ids come from `tracked_artists` rather than from a map written out here.
// This file already keeps one hand-written list of the five (WR_MEMBER_BY_NORM,
// which has to be hand-written: it is a rule about strings) and a second one
// would be a second thing to forget. Rows are matched through the same
// normaliser, so a row this file does not recognise cannot put a face on the
// page.
const WR_FACE_TTL_MS = 60 * 60 * 1000;
let _faces = null;

async function memberFaces(sb) {
  if (_faces && Date.now() - _faces.at < WR_FACE_TTL_MS) return _faces.map;
  const map = new Map();
  try {
    const { data } = await sb.from('tracked_artists').select('spotify_artist_id,name').eq('active', true);
    // THE LOOK-ALIKE GUARD BELONGS HERE TOO, AND LEAVING IT OUT WAS CAUGHT BY
    // THE TEST RATHER THAN BY REVIEW. `wrNorm` folds case, so a row named
    // `LiSA` -- the Japanese singer -- resolves to LISA and would put her
    // photograph on LISA's row. CLAUDE.md records this repo shipping and
    // reverting exactly that merge on the Stats.fm side; the check is
    // case-SENSITIVE, because case is the only thing separating two people.
    const rows = (data || []).filter(r =>
      r.spotify_artist_id
      && WR_MEMBER_BY_NORM.get(wrNorm(r.name))
      && !WR_NOT_OURS.has(String(r.name || '').trim()));
    await Promise.all(rows.map(async r => {
      const member = WR_MEMBER_BY_NORM.get(wrNorm(r.name));
      const key = `bu_wr_face_v1:${r.spotify_artist_id}`;
      let url = null;
      // THE FLAG, NOT `url === null`. A remembered miss is stored as '' and
      // reads back as null, so testing the value would send every
      // not-found face to Spotify again on every render and the negative TTL
      // below would do nothing -- the same collapse the album cache avoids.
      let known = false;
      if (redis) {
        try { const c = await redis.get(key); if (typeof c === 'string') { url = c || null; known = true; } } catch {}
      }
      if (!known) {
        try {
          const resp = await fetch('https://open.spotify.com/oembed?url='
            + encodeURIComponent(`https://open.spotify.com/artist/${r.spotify_artist_id}`));
          if (resp.ok) url = (await resp.json())?.thumbnail_url || null;
        } catch { url = null; }
        if (redis) { try { await redis.set(key, url || '', { ex: url ? WR_ART_TTL_HIT_S : WR_ART_TTL_MISS_S }); } catch {} }
      }
      if (url) map.set(member, url);
    }));
  } catch { /* faces are decoration; the ranking is the page */ }
  _faces = { at: Date.now(), map };
  return map;
}

async function scrobbleCharts(sb, appUserId = null) {
  const lfmTrackIdFor = await campaignMatcher();
  // The community panel reads the POOLED VIEW -- grouping 146,611 rows in
  // Postgres rather than pulling them through a 1000-row window. The personal
  // panel reads the table, scoped to one fan, who holds ~1,500 rows at most.
  const read = appUserId
    // THE TIEBREAKERS COMPLETE THE PRIMARY KEY, and they are what make the
    // paged read deterministic. `plays` is wildly non-unique -- the tail of
    // any chart is thousands of rows reading 1 or 2 -- so ordering by it
    // alone lets pages overlap and the chart figures come back inflated by a
    // different amount on every request. app_user_id is fixed by the .eq, so
    // (source, handle, kind, artist, album, track) is the rest of the key;
    // the pooled view has already grouped away source and handle.
    ? await readPaged(() => sb.from('wrapped_scrobble_charts')
        .select('kind,artist,album,track,plays,window_from,window_to,source')
        .eq('app_user_id', appUserId).or(wrArtistFilter)
        .order('plays', { ascending: false })
        .order('kind', { ascending: true }).order('artist', { ascending: true })
        .order('album', { ascending: true }).order('track', { ascending: true })
        .order('source', { ascending: true }).order('handle', { ascending: true }))
    : await readPaged(() => sb.from('wrapped_scrobble_charts_pooled')
        .select('kind,artist,album,track,plays,window_from,window_to,source')
        .or(wrArtistFilter)
        .order('plays', { ascending: false })
        .order('kind', { ascending: true }).order('artist', { ascending: true })
        .order('album', { ascending: true }).order('track', { ascending: true }));

  const data = read.rows;
  // NULL, NEVER AN EMPTY CHART. A failed read and a fandom that played nothing
  // are opposite facts, and the page renders the honest waiting card for null
  // while an empty array would say "no albums" in a built layout.
  if (read.error || !Array.isArray(data) || !data.length) {
    return { ok: false, reason: read.error ? read.error : 'no rows captured yet' };
  }
  // A read that hit the page ceiling is NOT served. A short chart renders as a
  // complete one and is read as fact -- which is the exact failure this whole
  // paging block exists because of.
  if (!read.complete) {
    return { ok: false, reason: `read truncated at ${data.length} rows (hit the page ceiling)` };
  }

  // PER SOURCE, not merged, because the album figure is chosen per source.
  // capturedBySource holds the kind='album' rows a source reported; derivedBySource
  // holds its kind='track' rows restated as song-named rows, which the fold below
  // puts onto a record. Summing both for one source would count it twice.
  const capturedBySource = new Map();
  const derivedBySource = new Map();
  const byAlbum = new Map();
  const byTrack = new Map();
  const members = new Map();
  let allComplete = 0, allGroup = 0, allSolo = 0;
  let cmpComplete = 0, cmpGroup = 0, cmpSolo = 0;
  // Credit strings that name one of ours somewhere in the raw text but that
  // the segment rule did not match. Reported as a COUNT so a separator nobody
  // anticipated is visible instead of silently costing plays.
  let unparsedCredits = 0, unparsedPlays = 0;
  // The heaviest of them, BY NAME. A count says the rule missed something; it
  // cannot say WHAT, and guessing the cause of a number is how this project
  // keeps writing labels nobody checked. These are public artist credits, the
  // same class of name the chart itself publishes -- no fan is identified.
  const unparsedBy = new Map();
  let windowFrom = null, windowTo = null;

  for (const r of data) {
    const plays = Number(r.plays) || 0;
    if (plays <= 0) continue;
    const credited = wrCreditedTo(r.artist);

    if (!credited.size) {
      // Does the raw string mention one of ours at all? If so the rule missed
      // it and that is worth counting; if not, it is simply another artist.
      // A WHOLE-WORD mention, never a substring -- and the first version of
      // this counter got it wrong in the one way that matters.
      //
      // It used `.includes()`, so every over-match the loose SQL filter lets
      // through (Rosewood, Rosalia, Lisandro, Rosetta Stone) was reported as a
      // credit the rule had MISSED. Live, that read `unparsedCredits: 362` --
      // a number that sends the next reader hunting for a separator bug which
      // does not exist, when in fact the rule had refused those strings
      // exactly as it should. A diagnostic asserting a cause nobody checked is
      // the failure this project keeps recording; here it was a counter.
      //
      // So a string only counts as unparsed when one of the five appears as a
      // whole word that the segment splitter nonetheless failed to isolate --
      // "Somebody~JENNIE" yes, "Rosewood" no.
      //
      // THE REMAINING COUNT IS A FLOOR, NOT A TODO. Once the separators the
      // live data named were added it fell to 158 credits / 602 plays of
      // 2,780,637 (0.02%), and the heaviest is `Rose Villain` -- an Italian
      // rapper whose name genuinely contains "Rose" as a whole word and who
      // genuinely should not count. A name-based counter cannot tell her from
      // a missed separator, so expect a nonzero reading for ever and judge it
      // by whether `unparsedTop` names anything of OURS.
      const low = wrNorm(r.artist);
      const mentioned = [...WR_MEMBER_BY_NORM.keys()]
        .some(k => new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`).test(low));
      if (mentioned && !WR_NOT_OURS.has(String(r.artist || '').trim())) {
        unparsedCredits++; unparsedPlays += plays;
        unparsedBy.set(r.artist, (unparsedBy.get(r.artist) || 0) + plays);
      }
      continue;
    }

    // The window actually covered, pooled. Per-row because each fan's differs.
    if (r.window_from && (!windowFrom || r.window_from < windowFrom)) windowFrom = r.window_from;
    if (r.window_to && (!windowTo || r.window_to > windowTo)) windowTo = r.window_to;

    const isGroup = credited.has('BLACKPINK');
    const isSolo = [...credited].some(m => m !== 'BLACKPINK');

    if (r.kind === 'artist') {
      // `complete` counts the play ONCE however many of the five are credited.
      // group + solo can therefore exceed it, which is correct and is why the
      // page carries WR_ART_DEDUP_NOTE on screen rather than in a footnote.
      allComplete += plays;
      if (isGroup) allGroup += plays;
      if (isSolo) allSolo += plays;
      for (const m of credited) members.set(m, (members.get(m) || 0) + plays);
    } else if (r.kind === 'album') {
      const key = `${r.artist}\u0000${r.album}`;
      const cur = byAlbum.get(key) || { album: r.album, artist: r.artist, streams: 0 };
      cur.streams += plays;
      byAlbum.set(key, cur);
      const src = String(r.source || 'unknown');
      let m = capturedBySource.get(src);
      if (!m) { m = new Map(); capturedBySource.set(src, m); }
      const c2 = m.get(key) || { album: r.album, artist: r.artist, streams: 0 };
      c2.streams += plays;
      m.set(key, c2);
    } else if (r.kind === 'track') {
      // THE SAME PLAY, RESTATED AS A SONG-NAMED ALBUM CANDIDATE. The extension
      // and Chartsfy store no album string, so they produce no album rows at
      // all and were worth ZERO to this chart -- measured on one fan as 205,262
      // plays of 420,000. Their track rows carry a real title, and the fold
      // below already knows how to put a song on its record.
      const dsrc = String(r.source || 'unknown');
      let dl = derivedBySource.get(dsrc);
      if (!dl) { dl = []; derivedBySource.set(dsrc, dl); }
      dl.push({ album: r.track, artist: r.artist, streams: plays, fromTrack: true });
      const key = `${r.artist}\u0000${r.track}`;
      const cur = byTrack.get(key) || { name: r.track, artist: r.artist, streams: 0 };
      cur.streams += plays;
      byTrack.set(key, cur);

      // THE CAMPAIGN SIDE OF THE PAGE'S TOGGLE, and the reason per-track rows
      // are captured at all. It is decided by lfmTrackIdFor -- the SAME
      // matcher the hourly cron counts with -- so this page and the board
      // cannot disagree about what a campaign play is. The alternative was a
      // hand-written map from track id to member, which test_wrapped_artists
      // exists to refuse: the artist here is Last.fm's own credit, i.e. data.
      if (lfmTrackIdFor && lfmTrackIdFor({ name: r.track, artist: { '#text': r.artist } })) {
        cmpComplete += plays;
        if (isGroup) cmpGroup += plays;
        if (isSolo) cmpSolo += plays;
      }
    }
  }

  // ALL SONGS ONLY, and there is deliberately no campaign equivalent. The
  // 24 campaign tracks are spread LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3
  // · ROSÉ 1, so ranking the five over them puts ROSÉ last for having one
  // tracked song rather than for anything anyone played.
  const memberRows = [...members.entries()]
    .map(([name, streams]) => ({ name, streams }))
    .sort((a, b) => b.streams - a.streams);
  // SINGLES OUT BEFORE THE SLICE, OR THE CHART SHOWS FEWER THAN TWELVE.
  // Filtering afterwards would take twelve rows and hand back eight, leaving
  // four real albums off a chart that had room for them. The catalogue read
  // cannot fail the chart: wrAlbumsOnly declines to run without it and every
  // row is kept, which is the same safe direction as an unrecognised name.
  let albumShape = { ran: false, droppedSingles: 0, keptKnown: 0, keptUnknown: 0,
                     merged: 0, folded: 0, foldedPlays: 0,
                     itunesAsked: 0, itunesPlaced: 0, foldedByItunes: 0,
                     deduped: 0, dedupedPlays: 0, longNames: 0,
                     derivedPlaced: 0, derivedDropped: 0, derivedDroppedPlays: 0,
                     bySource: null, droppedTop: null };
  let albumPool = [...byAlbum.values()];
  let albumSourceChoice = null;
  try {
    const shape = await catalogShape(sb);
    // ── PER ALBUM, PER SOURCE: THE VIEW THAT SAW MORE OF THAT RECORD ────────
    //
    // EVERY SOURCE IS ADDED. What is chosen between is two views of ONE
    // source's own data: the album strings it reported (kind='album') and its
    // track titles put onto records through the catalogue. Those describe THE
    // SAME PLAYS, so within a source they are alternatives and never addends --
    // adding them doubles a fan's own figure, the one direction that cannot be
    // argued away. Across sources the chosen figures are SUMMED.
    //
    // WHY PER ALBUM AND NOT PER SOURCE. The first version of this chose one
    // view per source for all of its albums, and the owner caught what that
    // costs: Last.fm's album strings beat its track titles overall (91,716
    // against 65,385 on the reporting fan), so they won on EVERY record --
    // including Fallen Angel, where its track titles had seen more. One
    // source's weaker view was applied to a record where its stronger view had
    // the answer. Per album, each source contributes whichever of its own two
    // views saw more of THAT record.
    //
    // IT CANNOT INFLATE. Each view is a SUBSET of the source's real plays --
    // the captured one misses records the scrobbler named no album for, the
    // derived one misses titles the catalogue cannot place -- so per record
    // each is at most the truth, and so is the larger of them. Summing over
    // records therefore stays at or under that source's real total.
    //
    // The fold runs once per source per side rather than once over a merged
    // pool, because a maximum has to be taken AFTER a song has been placed on
    // its record: before the fold, "SaWaDiKa" and "PRESS PLAY" are different
    // keys and there is nothing to compare.
    const rawPool = [];
    for (const m of capturedBySource.values()) rawPool.push(...m.values());
    for (const l of derivedBySource.values()) rawPool.push(...l);
    // Tier 2 for the singles the catalogue cannot place. Asked BEFORE the rule
    // runs rather than inside it, so wrAlbumsOnly stays synchronous and
    // testable: the part worth pinning is the rule, not the lookup. Asked over
    // BOTH sides at once, so one answer serves every fold below.
    const extra = await resolveUnplacedSingles(shape, rawPool.length ? rawPool : albumPool);
    let shaped;
    if (shape && rawPool.length) {
      const COUNTERS = ['droppedSingles', 'keptKnown', 'keptUnknown', 'merged',
                        'folded', 'foldedPlays', 'foldedByItunes', 'deduped',
                        'dedupedPlays', 'longNames', 'derivedPlaced',
                        'derivedDropped', 'derivedDroppedPlays'];
      const agg = { rows: [], ran: true };
      for (const c of COUNTERS) agg[c] = 0;
      const perAlbum = new Map();
      const droppedAll = new Map();
      const report = {};
      for (const src of new Set([...capturedBySource.keys(), ...derivedBySource.keys()])) {
        const cap = [...(capturedBySource.get(src)?.values() || [])];
        const der = derivedBySource.get(src) || [];
        const a = wrAlbumsOnly(cap, shape, extra.homes);
        const b = wrAlbumsOnly(der, shape, extra.homes);
        for (const c of COUNTERS) agg[c] += (a[c] || 0) + (b[c] || 0);
        for (const side of [a, b]) {
          for (const d of side.droppedTop || []) {
            droppedAll.set(d.album, (droppedAll.get(d.album) || 0) + d.plays);
          }
        }
        const sideByKey = new Map();
        for (const r of a.rows) {
          sideByKey.set(wrAlbumKey(r.album), { row: r, cap: r.streams, der: 0 });
        }
        for (const r of b.rows) {
          const bk = wrAlbumKey(r.album);
          const e = sideByKey.get(bk);
          if (e) e.der = r.streams;
          else sideByKey.set(bk, { row: r, cap: 0, der: r.streams });
        }
        let fromTracks = 0, capTotal = 0, derTotal = 0;
        for (const [bk, e] of sideByKey) {
          capTotal += e.cap; derTotal += e.der;
          if (e.der > e.cap) fromTracks++;
          const take = e.der > e.cap ? e.der : e.cap;
          const cur = perAlbum.get(bk);
          if (cur) cur.streams += take;
          else perAlbum.set(bk, { album: e.row.album, artist: e.row.artist, streams: take });
        }
        // REPORTED PER SOURCE so a source that silently stops reporting albums,
        // or a catalogue that stops placing its titles, is visible: both read as
        // a chart that is merely smaller. `albumsFromTracks` is how many records
        // that source's track titles won, which is the per-album choice in one
        // number.
        report[src] = { captured: capTotal, derived: derTotal,
                        albums: sideByKey.size, albumsFromTracks: fromTracks };
      }
      agg.rows = [...perAlbum.values()];
      agg.droppedTop = [...droppedAll.entries()]
        .sort((x, y) => y[1] - x[1]).slice(0, 10)
        .map(([album, plays]) => ({ album, plays }));
      albumSourceChoice = report;
      shaped = agg;
    } else {
      // No catalogue: every row is kept and nothing is folded, which is the
      // same safe direction as an unrecognised name.
      shaped = wrAlbumsOnly(albumPool, shape, extra.homes);
    }
    albumPool = shaped.rows;
    albumShape = { ran: shaped.ran, droppedSingles: shaped.droppedSingles,
                   keptKnown: shaped.keptKnown, keptUnknown: shaped.keptUnknown,
                   merged: shaped.merged,
                   // ASKED AND PLACED ARE SEPARATE NUMBERS. "asked 25, placed
                   // 0" is iTunes refusing a shared Vercel IP; "asked 3, placed
                   // 3" is the catalogue having got better. One figure cannot
                   // tell those apart, and they have opposite fixes.
                   itunesAsked: extra.asked, itunesPlaced: extra.placed,
                   foldedByItunes: shaped.foldedByItunes,
                   // Two rows of one record met under one name (the " - EP"
                   // store suffix), and singles recognised only by their long
                   // release name. Both climb when a new scrobbler spells a
                   // release a new way, which is the thing to watch.
                   deduped: shaped.deduped, dedupedPlays: shaped.dedupedPlays,
                   longNames: shaped.longNames,
                   // `folded` is the singles whose plays were re-homed onto
                   // their album and `droppedSingles` the ones with nowhere to
                   // go -- different facts with different fixes, so they are
                   // never one number. droppedSingles climbing is the signal
                   // that the catalogue has stopped placing a release.
                   folded: shaped.folded, foldedPlays: shaped.foldedPlays,
                   derivedPlaced: shaped.derivedPlaced,
                   derivedDropped: shaped.derivedDropped,
                   derivedDroppedPlays: shaped.derivedDroppedPlays,
                   // WHICH SIDE EACH SOURCE CONTRIBUTED, and it has to be
                   // readable: a source silently flipping from `albums` to
                   // `tracks` changes what every figure on the chart is made
                   // of, and `null` here means the catalogue never loaded --
                   // which is not the same as "every source chose albums".
                   bySource: albumSourceChoice,
                   // WHICH records lost plays, not just how many. A single the
                   // catalogue cannot place and iTunes did not either has its
                   // plays dropped, and the record it belongs to is short by
                   // exactly them -- which no count can say.
                   droppedTop: shaped.droppedTop || null };
  } catch { /* report ran:false and chart everything */ }
  // Re-sorted after the merge, because folding an edition into its album
  // changes that album's figure and therefore its rank -- Ruby's two rows add
  // to more than either of them.
  // No `tracks` key on an album, which is what wrScrobbleAlbums() in
  // index.html tests to tell a scrobble chart from the Spotify catalogue
  // shape it refuses to render.
  const albumRows = albumPool.sort((a, b) => b.streams - a.streams).slice(0, WR_ALBUM_LIMIT);

  // Pictures last, over the sliced lists, so nothing is resolved for a row
  // that will not be drawn. Neither call can fail the chart: both swallow and
  // report instead, because a cover is decoration and the figures are the page.
  const [albumArt, faces, sources] = await Promise.all([
    attachAlbumArt(sb, albumRows),
    memberFaces(sb),
    sourceBreakdown(sb, appUserId, data),
  ]);
  for (const m of memberRows) { const f = faces.get(m.name); if (f) m.art = f; }

  return {
    ok: true,
    totals: {
      all:      { complete: allComplete, group: allGroup, solo: allSolo },
      // NULL, not 0, when the matcher could not be loaded: 0 reads as "nobody
      // played a campaign track" and that is not something this code checked.
      campaign: lfmTrackIdFor
        ? { complete: cmpComplete, group: cmpGroup, solo: cmpSolo }
        : { complete: null, group: null, solo: null },
    },
    members: memberRows,
    albums: albumRows,
    tracks: [...byTrack.values()].sort((a, b) => b.streams - a.streams).slice(0, WR_TRACK_LIMIT),
    coverage: {
      rows: data.length,
      // A COVER THAT SILENTLY FAILS TO RESOLVE LOOKS LIKE AN ALBUM NOBODY
      // ASKED ABOUT -- api/artwork.js's own lesson, and the reason the split
      // is reported rather than the total. `fromItunes` climbing is the sign
      // that the catalogue has stopped carrying a release it used to.
      albumArt,
      // THE SPLIT, NOT A TOTAL, AND `ran` FIRST. A chart with no singles on it
      // and a chart whose filter never ran look identical from outside, and
      // the second is what a failed catalogue read produces -- so `ran: false`
      // has to be readable without inferring it from a zero. `keptUnknown`
      // climbing means the catalogue has stopped recognising names it used to,
      // which is the state in which a single slips back onto the chart.
      albumShape,
      memberFaces: faces.size,
      // WHICH SCROBBLERS THESE FIGURES CAME FROM. Published because the reads
      // SUM across sources, so a fan on both Last.fm and the extension is
      // counted twice and nothing here dedups them -- see sourceBreakdown().
      // `multiSourceFans` is the population that question is about;
      // null means "not knowable from this read", never "nobody".
      sources,
      // So a future reader can tell a complete read from a capped one without
      // having to notice that the row count is a round number.
      pagedComplete: read.complete,
      unparsedCredits,
      unparsedPlays,
      unparsedTop: [...unparsedBy.entries()]
        .sort((a, b) => b[1] - a[1]).slice(0, 10)
        .map(([artist, plays]) => ({ artist, plays })),
      windowFrom,
      windowTo,
      // So a dash on the campaign tiles can be told from a genuine zero.
      campaignMatcherLoaded: Boolean(lfmTrackIdFor),
    },
  };
}

async function communityWrapped(sb, windowTo, fresh = false) {
  // `pageDupes` should be 0 for ever now that the read is ordered by the whole
  // primary key. It is carried into the payload rather than dropped because a
  // non-zero value is the one signal that paginated reads have gone
  // non-deterministic again, and the last time that happened the only symptom
  // was a headline percentage that quietly disagreed with the table.
  let pageDupes = 0;
  const rows = await allRows(sb, { onDupes: (n) => { pageDupes = n; } });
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
  const [votes, badges, wins, streamers, voters, special, og, charts] = await Promise.all([
    votesFor(sb, WINDOW_FROM).catch(() => null),
    badgesFor(sb, WINDOW_FROM).catch(() => null),
    leaderboardWins(sb, WINDOW_FROM, null, windowTo, fresh).catch(() => null),
    topStreamers(sb, rows).catch(() => ({ top: [], unnamed: 0 })),
    topVoters(sb, WINDOW_FROM).catch(() => ({ top: [], unnamed: 0 })),
    specialBadgeCounts(sb).catch(e => ({ list: [], accounts: 0, ok: false, err: e?.message })),
    ogMembers(sb).catch(() => null),
    // A chart failure must not take the page down, and must not look like an
    // empty chart either -- hence {ok:false} with the reason rather than null.
    scrobbleCharts(sb).catch(e => ({ ok: false, reason: String(e?.message || e).slice(0, 200) })),
  ]);

  return {
    scope: 'community',
    // Written into the payload so the cache guard above compares like with
    // like. Bump CACHE_SHAPE whenever this object's shape changes.
    shape: CACHE_SHAPE,
    window: { from: WINDOW_FROM, to: windowTo, daysWithPlays: agg.daily.length },
    votes,
    badges,
    leaderboard: wins,
    topStreamers: streamers.top,
    topVoters: voters.top,
    // Counts only, no names: how many of the fans who ranked high enough had no
    // board entry to be named from. A ranking that quietly shrinks because the
    // name lookup missed is the failure that produced the legacy-table bug, and
    // it is invisible from the rendered list.
    namesMissing: { streamers: streamers.unnamed, voters: voters.unnamed },
    specialBadges: special,
    og,
    totalPlays: agg.totalPlays,
    fans: agg.fans.size,
    // Rows the paginated read handed back twice. 0 is the only acceptable
    // value; anything else means the community figures above are inflated.
    pageDupes,
    daily: agg.daily,
    busiestDay: agg.busiestDay,
    songs: agg.songs,
    goal: { daysReached: goalDays, days: goalDayList, bar: 15000,
            note: 'Only days that CROSSED the bar were ever recorded, so this is a count of crossings, not a comparison against the days that fell short.' },
    // ── `artists` AND `albums`, LANDED 2026-12-29 ─────────────────────────
    //
    // They were owed the page since 2026-12-05 and waited on a source: the
    // figures need per-member and per-album counts that only a scrobbler has,
    // and Last.fm was Pro-gated from 2026-12-01. Pro went live and
    // getWeeklyArtistChart / getWeeklyAlbumChart / getWeeklyTrackChart take an
    // arbitrary from/to, so each fan's own window costs three calls. Captured
    // into wrapped_scrobble_charts; see scrobbleCharts() above.
    //
    // `undefined` when the capture has not run or could not be read, so the
    // page keeps its honest waiting card. NEVER an empty array: that renders a
    // built layout saying "no albums", which is a claim the data has not made.
    artists: charts.ok ? { totals: charts.totals, members: charts.members } : undefined,
    albums: charts.ok ? charts.albums : undefined,
    topSongs: charts.ok ? charts.tracks : undefined,
    chartCoverage: charts.ok ? charts.coverage : { ok: false, reason: charts.reason },
    //
    // The shape, and the four rules it encodes -- each silent when broken:
    //
    //   artists: {
    //     totals: {
    //       all:      { complete, group, solo },
    //       campaign: { complete, group, solo },
    //     },
    //     members: [ { name, streams }, … ],   // the five, ALL SONGS ONLY
    //   }
    //
    //  · NO `campaign.members`, ever. The 21 campaign tracks are spread
    //    LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1, so ranking the
    //    five over them measures the track LIST and puts ROSÉ last for having
    //    one tracked song. Across groups of members the counts even out
    //    enough to survive; member by member they do not.
    //  · `complete` is BLACKPINK plus the solos DEDUPED — not group + solo.
    //    A play counts once in each total.
    //  · A song credited to two of them counts in BOTH their `members` rows,
    //    so those five do NOT sum to `complete`. The page says so on screen.
    //  · A figure nobody could read is null, never 0. The tile renders null
    //    as a dash, and 0 is a claim the data would not support.
    //
    // Credit is per RELEASE, not per title (CLAUDE.md): both Power Trip
    // credits count for JENNIE; Tame Impala's own Dracula counts for nobody.
    caveats: {
      noDailyHistory: NO_DAILY_HISTORY,
      // Phrased for whatever is on the list rather than for the five that used
      // to be, or the sentence outlives them -- which is the fault NO_DAILY_HISTORY
      // itself just had. The page draws this only when the list is non-empty.
      noDailyHistoryWhy: 'These songs have no user_daily_counts column, so they have real all-time totals but no day-by-day history. Not a gap in the window - a gap in what was ever recorded.',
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
  // Per invocation, not per warm container: a module-level promise would pin
  // the board's names for as long as the lambda lives, so a fan who renamed
  // themselves would keep seeing the old one with nothing to explain it.
  _boardPromise = null;
  _ogPromise = null;
  // CLAMPED, NOT JUST TODAY'S DATE. ISO dates compare lexicographically, so the
  // smaller string is the earlier day. Before the cutoff this is today, exactly
  // as it was; after it, it stops at the last day the Recap is about. It feeds
  // the cache key, rankSongs' per-day-available rates and the archive walk, so
  // all three stay inside the year rather than drifting out of it one day at a
  // time. See WINDOW_TO.
  const today     = wrappedDayKey(0);
  const windowTo  = today > WINDOW_TO ? WINDOW_TO : today;

  const sb = supabase();
  if (!sb) return res.status(503).json({ error: 'Server not configured' });

  // Stage timings, in the response. Durations only - no fan data in them, and
  // the same practice api/cron-scrobbles.js already follows with tookMs. A
  // slow page is unfixable without knowing WHICH stage is slow, and guessing
  // is how the cache spent weeks dead while looking merely cold.
  const t0 = Date.now();
  const timings = {};
  const lap = (k, from) => { timings[k] = Date.now() - from; };

  try {
    // ── Community, cached ──────────────────────────────────────────
    let community = null;
    if (!fresh && redis) {
      try {
        const c = await redis.get(CACHE_KEY);
        // THE SENTINEL IS THE SHAPE CONSTANT ITSELF, NOT A FIELD NAME.
        //
        // This used to require `'artists' in c`. The artists section was then
        // removed in the scrobbles-only pivot, the payload stopped carrying
        // that key, and the guard started rejecting EVERY entry — so the cache
        // has been dead since, and each request recomputed the whole community
        // aggregate. The personal path does that before its own work, which is
        // what made the YOU panel sit on "loading".
        //
        // Nothing failed: a cache that never hits looks exactly like a cold
        // one. A hand-named field drifts away from the payload the moment the
        // payload changes, so the check is now a marker written BY this build
        // and compared against the same constant that keys the entry.
        if (c && c.shape === CACHE_SHAPE && c.window?.to === windowTo) community = c;
      } catch { /* a cold cache is not an error */ }
    }
    timings.cacheHit = community ? 1 : 0;
    if (!community) {
      community = await communityWrapped(sb, windowTo, fresh);
      if (redis) {
        try { await redis.set(CACHE_KEY, community, { ex: COMMUNITY_TTL_S }); } catch {}
      }
    }
    lap('community', t0);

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
    const tRows = Date.now();
    const myRows = await allRows(sb, { appUserId });
    const mine = aggregate(myRows, windowTo);
    const myDays = mine.daily.map(d => d.day);
    lap('rows', tRows);

    // All-time per song, from the board. STATED AS A DIFFERENT MEASUREMENT, not
    // folded into the window: these integers arrive from Last.fm/Stats.fm with no
    // dates inside them and cover the fan's whole listening life, which for many
    // fans predates this project by years. The five PRESS PLAY tracks have their
    // all-time here even though they have no daily history, which is exactly why
    // the two depths are reported side by side.
    let allTime = null;
    const tBoard = Date.now();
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

    lap('board', tBoard);

    // Timed separately rather than as one Promise.all figure: they run
    // together, so a single number cannot say which of the three is the slow
    // one, and leaderboardWins pulls every archived standing in full.
    const tV = Date.now(); let tvMs, tbMs, twMs;
    const [myVotes, myBadges, myWins, myOg, myCharts] = await Promise.all([
      votesFor(sb, WINDOW_FROM, appUserId).catch(() => null).then(r => { tvMs = Date.now() - tV; return r; }),
      badgesFor(sb, WINDOW_FROM, appUserId).catch(() => null).then(r => { tbMs = Date.now() - tV; return r; }),
      leaderboardWins(sb, WINDOW_FROM, appUserId, windowTo).catch(() => null).then(r => { twMs = Date.now() - tV; return r; }),
      // Rides along with the three above: it reuses the board this request
      // has already read and adds one small query, so the rank costs the
      // personal path nothing it was not already paying.
      ogRankFor(sb, appUserId).catch(() => null),
      // This fan's own rows only. The community panel pools every fan; here the
      // same function is narrowed by app_user_id, so the two panels cannot
      // compute one fan's figures two different ways.
      scrobbleCharts(sb, appUserId).catch(e => ({ ok: false, reason: String(e?.message || e).slice(0, 200) })),
    ]);
    timings.votes = tvMs; timings.badges = tbMs; timings.wins = twMs;
    lap('total', t0);

    return res.status(200).json({
      scope: 'personal',
      appUserId,
      timings,
      window: { from: WINDOW_FROM, to: windowTo },
      votes: myVotes,
      badges: myBadges,
      leaderboard: myWins,
      // { rank, total, signedUpAt }, or absent. See ogRankFor: absent means
      // "no OG row, or could not be read", never "rank zero".
      og: myOg,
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
      // Same keys as the community panel, over this fan's own window. The page
      // renders the identical layout for both and a figure that does not say
      // whose it is gets read as the other one's, which is why every label
      // there is completed by `whose`.
      artists: myCharts.ok ? { totals: myCharts.totals, members: myCharts.members } : undefined,
      albums: myCharts.ok ? myCharts.albums : undefined,
      topSongs: myCharts.ok ? myCharts.tracks : undefined,
      chartCoverage: myCharts.ok ? myCharts.coverage : { ok: false, reason: myCharts.reason },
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
