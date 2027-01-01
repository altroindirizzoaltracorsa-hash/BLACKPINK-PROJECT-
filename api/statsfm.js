export const config = { runtime: 'edge' };

// THE PROJECT'S ONE ARTIST-CREDIT RULE, shared rather than re-written here.
// See countNonCampaignArtists below for why this path must NOT reuse the
// case-insensitive artistExact() compare that countTracks uses.
import { wrCreditedTo } from './artist_credit.js';

const SFM = 'https://api.stats.fm/api/v1';
const SFM_H = {
  'Accept': 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Origin': 'https://stats.fm',
  'Referer': 'https://stats.fm/',
  'Accept-Language': 'en-US,en;q=0.9',
};

// ── REMIXES AND LIVE VERSIONS DO NOT COUNT ──────────────────────────────────
//
// Instruction, 2026-11-29: "from now on, don't count the remixes or live
// versions unless they are merged by spotify itself".
//
// THIS PATH WAS MISSED WHEN THAT LANDED. The note in CLAUDE.md said the rule
// "had to go into BOTH matchers" — the cron and the badges page — and there
// were never two of them. A play reaches the board down FIVE paths carrying
// FOUR title matchers, which test_scrobbler_track_lists.mjs has listed all
// along; this file and api/ingest-scrobble.js are two of them. So a fan whose
// plays arrive through Stats.fm or Musicat kept counting DDU-DU DDU-DU
// (Remix) toward the campaign track while a Last.fm fan did not: one number
// meaning two different things depending on how the fan listens.
//
// AND THIS MATCHER IS THE BROADEST OF THE FOUR, so it was counting the most.
// countTracks matches on name.startsWith(prefix), which takes the bracketed
// form AND the Spotify-style dash form — 'ddu-du ddu-du - remix' — that the
// three title-equality matchers always refused, because keyName/trackKey keep
// the suffix's letters. Hence the dash half of variantText below, which is
// load-bearing here and carried by the other three only so that the rule is
// one text in four places rather than two texts that drift.
//
// The prefix match itself must stay: it is what makes a soundtrack
// attribution match without this list carrying it — 'power trip (from GTAVI:
// The Album)', 'sun showers (from "the angry birds movie 3")', 'leave with me
// (featured in always lalisa)' are the same recordings under longer release
// names, and none of their bracket text holds a marker word.
const DIFFERENT_RECORDING = /\b(?:remix(?:es|ed)?|live|ver|version|instrumental|acoustic|karaoke|a\s*cappella|demo|reprise|sped\s*up|slowed|music\s*video|performance\s*video|dance\s*practice|mv)\b/i;
// Spotify's merges override the exclusion: when it folds versions into the
// original every id returns the identical play_count, so it is one product.
// Empty because nothing is merged — measured across all nine tracked DDU-DU
// DDU-DU variants on 2026-11-29, every count distinct. Keep in step with the
// copies in api/cron-scrobbles.js, api/ingest-scrobble.js and index.html.
const SPOTIFY_MERGED_VARIANTS = new Set([]);
// Split on a SPACED dash only, so 'ddu-du ddu-du' survives intact — its
// hyphens have no spaces around them.
function variantText(s) {
  const str = String(s || '');
  const brackets = (str.match(/\(([^)]*)\)|\[([^\]]*)\]/g) || []).join(' ');
  const parts = str.split(/\s+[-–—]\s+/);
  return (brackets + ' ' + (parts.length > 1 ? parts.slice(1).join(' ') : '')).trim();
}
// Applied to the LISTENED title only, never to our own t.prefix — a tracked
// song whose official title one day contains "Version" would otherwise stop
// matching itself.
function isDifferentRecording(name) {
  const v = variantText(name);
  if (!v || !DIFFERENT_RECORDING.test(v)) return false;
  return !SPOTIFY_MERGED_VARIANTS.has(String(name || '').trim().toLowerCase());
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS });
}

// ── Stale-while-error cache (Upstash REST) ────────────────────────────────────
// Stats.fm rate-limits bursts (HTTP 502) — the leaderboard cron refreshes dozens
// of Stats.fm profiles per run, so a raw pass drops ~half of them. We cache the
// last good payload for a week and:
//   • serve it directly while fresh (fast, no upstream hit),
//   • re-scrape when stale and refresh the cache on success,
//   • fall back to the last good payload when the upstream errors,
// so a throttled call never zeroes a fan's score — it just serves slightly stale
// numbers until the next successful scrape.
// SECOND DATABASE (optional) — see the note in api/streams.js. Reads
// UPSTASH_REDIS_REST_URL_B/_TOKEN_B when both are set, otherwise the primary.
const storeUrl = () => process.env.UPSTASH_REDIS_REST_URL_B || process.env.UPSTASH_REDIS_REST_URL;
const storeToken = () => process.env.UPSTASH_REDIS_REST_TOKEN_B || process.env.UPSTASH_REDIS_REST_TOKEN;

const CACHE_FRESH_MS = 20 * 60 * 1000; // serve without re-scraping for 20 min
const CACHE_TTL_S    = 7 * 24 * 3600;  // keep last-good for a week as error fallback

async function cacheGet(key) {
  if (!storeUrl()) return null;
  try {
    const r = await fetch(`${storeUrl()}/get/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${storeToken()}` } });
    const d = await r.json();
    return d.result ? JSON.parse(d.result) : null;
  } catch { return null; }
}
async function cacheSet(key, entry) {
  if (!storeUrl()) return;
  try {
    await fetch(`${storeUrl()}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${storeToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['SET', key, JSON.stringify(entry), 'EX', String(CACHE_TTL_S)]]),
    });
  } catch {}
}

// Start of the current site day, as a UTC ISO string. 00:00 UTC — Spotify's own
// rollover, and the boundary the leaderboard buckets against.
//
// This was dayBoundaryUTC('Europe/Rome', 2): a correct conversion of 2 AM Rome,
// which is 00:00 UTC in summer and 01:00 UTC in winter. The comment above it
// even said so — "2am Italy = midnight UTC in summer, 1am UTC in winter" — and
// it drifted anyway, because naming a local hour is the mistake no matter how
// accurately the conversion is done afterwards.
function siteDayStartISO() {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())).toISOString();
}

// ── ?day=YYYY-MM-DD — ANY day, not just today. ───────────────────────────────
//
// This endpoint always had the capability and only ever asked for today. The
// windowed call below (`top/tracks?after=&before=`) takes two arbitrary Unix-ms
// bounds and returns an accurate per-track total for exactly that span — which
// is why it replaced the broken streams/recent pager in the first place. Only
// the arguments were pinned to the current day.
//
// That mattered because api/cron-scrobbles.js carried the note "these providers
// expose no per-day history to re-derive it, so on a later day it's simply 0
// until the fan opens their badges again". The first half of that was never
// true for Stats.fm, and the consequence was: a fan's Stats.fm plays counted
// for nothing on any day they did not personally open /badges, and the days
// already lost could not be recovered. With a day parameter both stop being
// true — the cron can pull any fan's day itself, and a missed one can be
// backfilled afterwards.
//
// UTC, like every other boundary here. The day runs [00:00 UTC, next 00:00 UTC).
// THE UTC DATE A WINDOW STARTS IN. `dayKey` is null for the live day on
// purpose (the payload's `day` field promises "null for today", and a backfill
// that silently got today's numbers for every date would look like it worked),
// so it cannot double as the thing the cache is keyed on -- see `cacheDay`.
const utcDateOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// EXPORTED so the test can drive the real thing across a real midnight. The
// bug this guards lives in the relationship between the window and the key, so
// a test that rebuilt either of them would be checking its own copy -- and a
// copy agrees with the original exactly until the day somebody changes one.
export function dayWindow(dayParam) {
  if (!dayParam) {
    const after = new Date(siteDayStartISO()).getTime();
    return {
      afterMs: after, beforeMs: Date.now(), dayKey: null,
      // ── THE LIVE DAY NEEDS A DATE IN ITS CACHE KEY, AND USED TO HAVE THE
      // LITERAL STRING 'today'. ──────────────────────────────────────────────
      //
      // The window below is computed correctly from UTC midnight, so it moves
      // the instant the day rolls over. The key did not. For CACHE_FRESH_MS
      // after 00:00 UTC, a payload computed in the last minutes of YESTERDAY
      // was still "fresh" under the same key and was served as TODAY -- so
      // every Stats.fm fan's day opened at yesterday's figure.
      //
      // Reported 2026-12-29 at 00:10 UTC, ten minutes into the new day: the
      // badges breakdown read JUMP today = 114 from Stats.fm while the fan's
      // own Stats.fm app read "Today: 1 stream". 114 was their JUMP count for
      // the 28th, a 349-stream day.
      //
      // IT DOES NOT CLEAR BY ITSELF, which is what makes it worth more than
      // the 20 minutes it lasts. Daily counts are high-water marks
      // (`Math.max` in api/cron-scrobbles.js), so any cron run or any fan
      // opening the site inside that window writes yesterday's figure as
      // today's FLOOR, and the day can never come back down.
      //
      // The `stale()` fallback is the worse half of the same fault: it serves
      // the cached payload with no age limit at all, up to the 7-day Redis
      // TTL, so a Stats.fm 502 -- measured at 14 of 51 accounts in one probe
      // -- could serve a payload from days ago as today's. Keying on the date
      // bounds that to the same day, which is what a last-good fallback is
      // supposed to mean.
      cacheDay: utcDateOf(after),
      final: false,
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayParam)) return { error: 'day must be YYYY-MM-DD' };
  const [y, m, d] = dayParam.split('-').map(Number);
  const afterMs = Date.UTC(y, m - 1, d);
  if (!Number.isFinite(afterMs)) return { error: 'day is not a real date' };
  const todayStart = new Date(siteDayStartISO()).getTime();
  if (afterMs > todayStart) return { error: 'day is in the future' };
  const beforeMs = afterMs + 86400000;
  // A finished day never changes again, so it is cacheable for as long as we
  // keep it. Today's window is still moving and keeps the short freshness.
  return {
    afterMs, beforeMs: Math.min(beforeMs, Date.now()), dayKey: dayParam,
    cacheDay: dayParam, final: afterMs < todayStart,
  };
}

// ONE BUILDER, EXPORTED, so the test drives the key the handler really uses.
// The defect this replaced was that the key and the window disagreed about
// which day it was, and a test holding its own copy of either can never see
// that: the copy agrees with the original until somebody edits one of them.
//
// v4: `playTimes` used to carry each play's END time and now carries its
// START. The field name did not change, so a payload cached under v3 would be
// served as if it were starts -- silently, for up to the last-good fallback's
// seven days, to the one caller whose whole job is comparing it against other
// sources' start times. Bumping the version makes every stale entry a miss
// instead of a wrong answer.
//
// v5: `artistsToday`/`artistsWeek` are new, and a payload cached under v4
// simply lacks them. That is the worse shape of the two: the cron reads a
// missing field as "this fan played nothing by anyone outside the campaign",
// which is a confident wrong answer rather than a gap, and it would then write
// that zero into a store whose figures only ever rise. Twenty minutes of fresh
// cache plus seven days of last-good fallback is long enough for that to be
// the first thing anybody sees of the feature.
export function sfmCacheKey({ username, win, weekTag, sinceTag, playsTag, playsEndTag }) {
  // `win.cacheDay`, NEVER `win.dayKey || 'today'`: the live day's dayKey is
  // null by contract, so that spelling pinned every live-day payload under one
  // key that does not change at midnight. See the note on cacheDay above.
  return `sfmcache:v5:${String(username).toLowerCase()}:${win.cacheDay}`
    + `:w${weekTag}:s${sinceTag}:p${playsTag}:e${playsEndTag}`;
}

// ── THE STATS.FM MATCHER, AT MODULE SCOPE SO IT CAN BE IMPORTED ────────────
//
// TRACKS, artistExact, countTracks and sfmTrackIdOf were declared INSIDE the
// request handler until 2026-12-31, which CLAUDE.md records as a real cost in
// three separate places: every test of this rule had to MIRROR it and then
// assert in source that the handler still calls the original, because "a
// mirrored test cannot detect the removal of the branch it mirrors".
//
// WHAT FORCED THE MOVE. The ListenBrainz/Stats.fm day-level backfill needs to
// ask "is this play one of the campaign songs?" of Stats.fm records, and the
// only alternatives were a FIFTH copy of a title matcher -- this repo already
// spent a month with four that agreed when written and silently disagreed
// later, so the same play counted or not depending on how a fan listened -- or
// a different rule in the backfill from the one the hourly cron uses, which is
// the same drift wearing a different hat.
//
// THIS IS PURE CODE MOTION. Not one character of the rule changed; it is the
// same text, dedented, with `export` in front. The handler's call sites are
// untouched and resolve to these bindings instead of to its own.

// artistExact: NFC, never case-folded. The long note at MEMBER_BY_SPOTIFY in
// the handler is why -- an NFC and an NFD "é" are one name in two spellings,
// while two casings can be two different people.
export const artistExact = (x) => String(x || '').normalize('NFC').trim();

export const TRACKS = [
  { id: 'jump',        prefix: 'jump',              artist: 'BLACKPINK' },
  { id: 'shutdown',    prefix: 'shut down',         artist: 'BLACKPINK' },
  { id: 'ddududu',     prefix: 'ddu-du ddu-du',     artist: 'BLACKPINK' },
  { id: 'go',          prefix: 'go',                artist: 'BLACKPINK' },
  { id: 'ltal',        prefix: 'less than a lover', artist: 'JENNIE' },
  { id: 'sawadika',    prefix: 'sawadika',          artist: 'LISA' },
  { id: 'click',       prefix: 'click',             artist: 'JISOO' },
  { id: 'fallenangel', prefix: 'fallen angel',      artist: 'JENNIE' },
  { id: 'heaven',      prefix: 'heaven',            artist: 'JENNIE' },
  { id: 'newtrick',    prefix: 'new trick',         artist: 'ROSÉ' },
  // PRESS PLAY EP (LISA). SaWaDiKa is track 1 and already has its entry
  // above — it keeps the id it has carried since September.
  { id: 'v12',         prefix: 'v12',               artist: 'LISA' },
  { id: 'cobra',       prefix: 'cobra',             artist: 'LISA' },
  { id: 'tarantino',   prefix: 'tarantino',         artist: 'LISA' },
  { id: 'cutuoff',     prefix: 'cut u off',         artist: 'LISA' },
  { id: 'sweat',       prefix: 'sweat',             artist: 'LISA' },
  // JISOO solo single (2026-10-30) — missed when the song shipped, so
  // Stats.fm/Musicat reported 0 for it however much it was played.
  { id: 'addicted',    prefix: 'addicted',          artist: 'JISOO' },
  // JENNIE for the Netflix film "Steps" (2026-11-06). A PREFIX match, so
  // whatever soundtrack attribution Spotify hangs off the end of the title
  // — "(From the Netflix Film ...)", "- From the Netflix Film ..." — is
  // matched either way. This is the one of the three matchers that does
  // not care which punctuation the suffix arrives with.
  { id: 'sth',         prefix: 'someone to hold',   artist: 'JENNIE' },
  // LISA for ALWAYS LALISA (2026-11-18). A PREFIX match, so whatever
  // soundtrack attribution hangs off the end — "(Featured in Always
  // Lalisa)" today, something else on a re-release — is matched either
  // way. This matcher is the one that does not care about punctuation.
  { id: 'lwm',         prefix: 'leave with me',     artist: 'LISA' },
  // JENNIE on the GTA VI album (2026-11-20). A PREFIX match, so the
  // soundtrack attribution Spotify hangs off the end — "(from GTAVI: The
  // Album)" — is matched without this list having to carry it.
  { id: 'powertrip',   prefix: 'power trip',        artist: 'JENNIE' },
  // JISOO for THE ANGRY BIRDS MOVIE 3 (2026-11-20). A PREFIX match, so the
  // film attribution Spotify hangs off the end is matched without this
  // list carrying it.
  { id: 'sunshowers',  prefix: 'sun showers',       artist: 'JISOO' },
  // LISA (2026-12-04). A PREFIX match, so a listing that appends "This
  // Year" or a soundtrack attribution is caught without this list
  // carrying it — the broadest of the four matchers, deliberately.
  { id: 'ccety',       prefix: 'christmas came early', artist: 'LISA' },
  // The four 1 Billion Project targets, promoted 2026-12-16. This is the
  // broadest of the four matchers (startsWith), which is what catches a
  // release-name suffix without listing it -- and isDifferentRecording()
  // is what still keeps remixes and live cuts out.
  { id: 'flower',      prefix: 'flower',               artist: 'JISOO' },
  { id: 'solo',        prefix: 'solo',                 artist: 'JENNIE' },
  { id: 'ttte',        prefix: 'toxic till the end',   artist: 'ROSÉ' },
  { id: 'rockstar',    prefix: 'rockstar',             artist: 'LISA' },
];

export function countTracks(list) {
  const result = {};
  for (const t of TRACKS) {
    result[t.id] = list
      .filter(i => {
        const name = (i.track?.name ?? i.name ?? '').toLowerCase();
        const artists = i.track?.artists ?? i.artists ?? [];
        // Remixes and live versions do not count — see isDifferentRecording
        // above. THIS MATCHER IS THE BROADEST OF THE FOUR and so the one
        // the rule matters most on: a PREFIX match counts
        // 'ddu-du ddu-du (remix)' AND 'ddu-du ddu-du - remix', where the
        // three title-EQUALITY matchers only ever counted the bracketed
        // form. Checked before the prefix, not after, so a different
        // recording never reaches the artist compare.
        // ARTIST CASE-INSENSITIVELY, AND THIS WAS AN EXACT `===` UNTIL
        // 2026-12-04. Stats.fm spells her **LiSA** — capital L, lowercase
        // i — and every entry here says 'LISA', so `'LiSA' === 'LISA'`
        // was false and EVERY LISA TRACK READ ZERO on this path, for
        // every fan: Leave With Me, SaWaDiKa, all five PRESS PLAY tracks,
        // and Christmas Came Early on release day. Reported as "cce has 0
        // scrobbles from anyone"; measured with probe-statsfm-title.yml,
        // which printed `artists=['LiSA']` against 219 all-time streams.
        //
        // Nothing else was wrong: the same account's JUMP, Shut Down,
        // DDU-DU, GO, new trick, Power Trip and Sun Showers all matched
        // Stats.fm's own figures exactly, because BLACKPINK, JENNIE,
        // JISOO and ROSÉ happen to be spelled as we spell them. One
        // artist's casing differing is not a thing to notice by eye.
        //
        // The other three matchers all lowercase already (cron-scrobbles,
        // ingest-scrobble, index.html) — this was the only `===`, which
        // is exactly why only Stats.fm was affected.
        //
        // The title prefix still has to match, which is what keeps this
        // safe: there IS an unrelated Japanese artist spelled LiSA, and a
        // case-insensitive compare alone would reach her. She would also
        // have to have released a song whose title starts with one of
        // ours for a single play to be miscounted.
        // Case-INSENSITIVE here, and deliberately NOT the same rule as
        // MEMBER_MAP above, which is case-sensitive because the name is
        // its only condition. Here the title prefix has already matched,
        // which is what makes folding 'LiSA' onto 'LISA' safe: see the
        // long note at MEMBER_MAP for the two Stats.fm records involved.
        const same = (x, y) => artistExact(x).toLowerCase() === artistExact(y).toLowerCase();
        return !isDifferentRecording(name)
          && name.startsWith(t.prefix) && artists.some(a => same(a?.name, t.artist));
      })
      .reduce((sum, i) => sum + (i.streams ?? i.count ?? Math.round((i.playedMs ?? 0) / 180000)), 0);
  }
  return result;
}

// Which tracked song is this record, if any. `streams: 1` makes the count
// land on exactly the matching id, so the answer is read off countTracks'
// own output instead of re-deciding it here.
export const sfmTrackIdOf = (rec) => {
  const counted = countTracks([{ track: rec, streams: 1 }]);
  for (const t of TRACKS) if ((counted[t.id] || 0) > 0) return t.id;
  return null;
};

// ── EVERY OTHER BLACKPINK PLAY IN THE WINDOW, BY ARTIST ─────────────────────
//
// The daily to-do list asks "did this fan play a song by JISOO today", where
// ANY song by her counts. countTracks above answers that for the 25 campaign
// tracks; for everything else Stats.fm hands us the answer and this path used
// to drop it on the floor. `top/tracks?after=&before=` returns the fan's WHOLE
// ranking for the window -- Pink Venom, Typa Girl, the b-sides, the features --
// and countTracks filtered it down to the tracked ids and let the rest fall out
// of scope when the handler returned.
//
// DISJOINT FROM countTracks BY CONSTRUCTION, because the to-do list adds this
// to the campaign figures it reads from user_daily_counts, which Stats.fm
// already feeds. An item is counted here only where sfmTrackIdOf() returns
// null -- the same matcher, asked the same question -- so a play cannot be in
// both halves however the matcher changes.
//
// ── WHY wrCreditedTo AND NOT artistExact, WHICH IS RIGHT 60 LINES UP ────────
//
// countTracks folds case ('LiSA' onto 'LISA') and CLAUDE.md is explicit that
// this is safe there *because a title prefix has already matched*: the
// unrelated Japanese singer spelled LiSA would need a song titled like one of
// ours before a single play could be miscounted.
//
// Here there is no title to anchor on. The artist name is the ONLY condition,
// which is the exact situation where case is what separates two people -- and
// her anime songs sit in plenty of BLINK libraries. Folding case here would
// walk her whole catalogue into LISA's row, which is the merge this repo has
// already shipped and reverted once on this very file's MEMBER_MAP. So this
// uses the shared rule, which names 'LiSA' in WR_NOT_OURS and checks it
// case-SENSITIVELY before anything else.
//
// Symmetry between the two would look like quality and cost accuracy. That
// sentence is already in CLAUDE.md about the two levels of this file.
//
// PER ARTIST NAME, not per joined credit string: Stats.fm gives an array of
// artist records, so each name is already one artist and wrCreditedTo's
// separator splitting has nothing to do. A play credited to two of ours counts
// for BOTH, which is right for a checklist -- it is not a total that could
// double, it is five independent "did they touch this artist" questions.
export function countNonCampaignArtists(list) {
  const out = { BLACKPINK: 0, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 };
  for (const i of list || []) {
    const rec = i.track ?? i;
    if (sfmTrackIdOf(rec)) continue;
    // Same fallback chain countTracks reduces with, so the two halves weigh a
    // play the same way.
    const streams = i.streams ?? i.count ?? Math.round((i.playedMs ?? 0) / 180000);
    if (!streams) continue;
    const credited = new Set();
    for (const a of rec.artists ?? []) {
      for (const m of wrCreditedTo(a?.name || '')) credited.add(m);
    }
    for (const m of credited) if (m in out) out[m] += streams;
  }
  return out;
}


export default async function handler(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' } });
  }

  const { searchParams } = new URL(request.url);
  // NORMALISED: a leading '@' is how people write a Stats.fm handle and how
  // some of them typed it when linking, but Stats.fm's own API does not
  // resolve '@name' — it answers with nothing at all, so the whole payload
  // comes back undefined and that account silently contributes zero. Measured
  // on a real row: the bare handle returned today.sunshowers=13 and the same
  // handle with an '@' returned `today: undefined`.
  //
  // Stripping it here is only HALF the fix and is useless — in fact harmful —
  // without the dedup in api/cron-scrobbles.js: once both spellings resolve,
  // a row carrying the same account twice would be fetched and ADDED twice.
  // See the note there.
  const username = String(searchParams.get('user') || '').trim().replace(/^@+/, '') || null;
  const debug = searchParams.get('debug');
  if (!username) return json({ error: 'user required' }, 400);

  const win = dayWindow(searchParams.get('day'));
  if (win.error) return json({ error: win.error }, 400);

  // v3: the key carries the day, because v2 held one payload per user and a
  // backfill asking for three different days would have been served the first
  // one three times.
  // The week window is part of the identity of the payload: without it here, a
  // cached day-only entry (week: null) would be served to a caller that asked
  // for the week, and the weekly board would read 0 for that fan for 20
  // minutes at a time with nothing to show for it.
  const weekTag = searchParams.get('weekFrom') || '0';
  // ?since= IS PART OF THE CACHE KEY. Without it a request for "plays since
  // this fan linked us" would be served a copy cached for a different window
  // — silently, and looking exactly like a real answer.
  const sinceTag = searchParams.get('since') || '0';
  // ?plays= IS PART OF THE KEY FOR THE SAME REASON, and the failure it
  // prevents is worse than the two above. Without it, a caller asking for
  // per-play timestamps would be served a payload cached WITHOUT them —
  // playTimes absent, which reads as "Stats.fm did not answer" — so the dedup
  // would stand down for 20 minutes at a time, silently, and every shared play
  // in that window would be counted twice. An absent field cannot be told from
  // a field nobody asked for unless the question is in the key.
  const playsTag = searchParams.get('plays') || '0';
  // ?playsEnd= TOO, for the same reason one level down: it adds a field, and a
  // caller asking for it must not be served a payload cached without it.
  const playsEndTag = searchParams.get('playsEnd') === '1' ? '1' : '0';
  // Built by sfmCacheKey above, which is where the version and the day live.
  const cacheKey = sfmCacheKey({ username, win, weekTag, sinceTag, playsTag, playsEndTag });
  const cached = debug ? null : await cacheGet(cacheKey);
  // A finished day is final — serve it from cache for as long as we hold it.
  // Today is still moving, so it keeps the 20-minute freshness.
  const freshFor = win.final ? CACHE_TTL_S * 1000 : CACHE_FRESH_MS;
  if (cached?.payload && cached.at && (Date.now() - cached.at) < freshFor) {
    return json(cached.payload);
  }
  // On any upstream failure below, prefer serving the last good payload over an
  // error, so a throttled scrape never drops the fan's contribution to zero.
  const stale = (errObj, status) => (cached?.payload ? json(cached.payload) : json(errObj, status));

  try {
    const ur = await fetch(`${SFM}/users/${encodeURIComponent(username)}`, { headers: SFM_H });
    const urText = await ur.text();
    if (!ur.ok) return stale({ error: `Stats.fm user lookup failed (HTTP ${ur.status})`, raw: urText.substring(0, 300) }, 502);

    let ud;
    try { ud = JSON.parse(urText); } catch { return stale({ error: 'Stats.fm returned non-JSON', raw: urText.substring(0, 300) }, 502); }

    if (ud.status >= 400 || ud.error || ud.message === 'Forbidden') {
      return stale({ error: `Stats.fm error: ${ud.message || ud.error || ud.status}`, raw: urText.substring(0, 300) }, 502);
    }

    const user = ud.item ?? ud;
    const customId = user.customId ?? user.id ?? username;
    const displayName = user.displayName ?? customId;

    if (debug === '1') return json({ step: 'user_ok', customId, displayName, raw: ud });

    // Same boundary as the main leaderboard: 00:00 UTC. `win` is today unless
    // ?day= asked for another one — see dayWindow.
    const localMidnight = new Date(win.afterMs).toISOString();
    const afterMs = win.afterMs; // Unix ms for the API

    // "today" = per-track streams since the site's 00:00 UTC boundary. stats.fm's
    // streams/recent endpoint has NO working pagination — every page returns the
    // same newest 50 regardless of before/after/offset/page — so the old manual
    // pager re-counted that one page ~10x and massively inflated "today" (e.g. a
    // real 19 showed as 110). top/tracks with after/before (Unix MS) returns an
    // accurate per-track total for the exact window in a single call.
    // The window's upper bound: now for today, the day's own end for a past one.
    // Leaving this as Date.now() was the bug a ?day= would otherwise ship with —
    // every requested day would have returned everything from that day UNTIL NOW.
    const nowMs = win.beforeMs;
    // ?weekFrom=<unix seconds> — one MORE window, in the same round trip.
    //
    // The leaderboard's weekly board needs the week, and the provider path in
    // api/cron-scrobbles.js has only ever been able to add TODAY's number to it
    // (the client submits one day and there was no way to ask for more), so a
    // fan's Stats.fm week has always been one day deep. Since the window is
    // arbitrary, the week is the same call with a wider span — asked for here
    // rather than by a second HTTP round trip, which would re-fetch the
    // lifetime and artist lists for nothing.
    const weekFromParam = parseInt(searchParams.get('weekFrom') || '', 10);
    const weekFromMs = Number.isFinite(weekFromParam) && weekFromParam > 0
      ? weekFromParam * 1000
      : null;
    // ── ?since=<unix ms>: plays since this fan CONNECTED Stats.fm ───────────
    //
    // For the all-time figure, replacing `range=lifetime`. Last.fm's all-time
    // is frozen and anything connected afterwards is summed on top from the
    // moment it was connected, so a second scrobbler cannot re-count plays
    // Last.fm already holds (measured: one fan, both sources reporting 1,000
    // plays, board showed 2,000).
    //
    // Milliseconds, not seconds like weekFrom — it is handed straight to the
    // same after/before the other windows use, and the anchor it comes from
    // (linked_accounts.created_at) is already in ms. Mixing the two units
    // would put the window in 1970 and sweep the fan's whole history, which is
    // precisely the double count this exists to prevent, so it is range
    // -checked rather than trusted: anything before 2015 or in the future is
    // refused outright.
    const sinceParam = parseInt(searchParams.get('since') || '', 10);
    const SFM_EPOCH = Date.UTC(2015, 0, 1);   // Stats.fm did not exist before this
    const sinceMs = Number.isFinite(sinceParam) && sinceParam > SFM_EPOCH && sinceParam < Date.now()
      ? sinceParam
      : null;
    // ── ?plays=<unix SECONDS>: per-play TIMESTAMPS, for cross-source dedup ──
    //
    // Everything above returns per-track TOTALS, which cannot be deduped
    // against another source: you cannot tell whether Stats.fm's 12 plays of
    // JUMP are the same 12 the fan's Last.fm also reports. This window returns
    // the individual plays, so a scrobble within a few seconds of one of them
    // can be recognised as the same play and counted once.
    //
    // SECONDS, like weekFrom and unlike since — it sits beside weekFrom in
    // every caller, and two adjacent params in different units is how a window
    // lands in 1970 and sweeps a whole history. Range-checked rather than
    // trusted: a window that does not land inside the last 400 days is refused.
    const playsParam = parseInt(searchParams.get('plays') || '', 10);
    const PLAYS_FLOOR_S = Math.floor((Date.now() - 400 * 86400 * 1000) / 1000);
    const playsFromMs = Number.isFinite(playsParam)
      && playsParam > PLAYS_FLOOR_S
      && playsParam * 1000 < Date.now()
      ? playsParam * 1000
      : null;
    // Diagnostic only: also return the raw END times, so the calibration probe
    // can show the conversion below was applied rather than assert it. Exactly
    // '1', not any truthy string, so a stray value cannot widen the payload.
    const wantPlaysEnd = searchParams.get('playsEnd') === '1';
    // ONE CALL, NEVER A PAGER. Measured 2026-12-28 (probe-statsfm-streams-
    // pagination.yml, runs 52341995548 / 52342... ): on /users/{id}/streams
    // BOTH `&offset=` and `&page=` are IGNORED — page two comes back as page
    // one verbatim, all 50 ids identical — while `limit` is honoured well past
    // 1000 and returns the window's true count (asked 4000, got 2513 distinct).
    // This is the same trap api/statsfm.js already records for streams/recent,
    // where a pager re-counted one page ~10x and turned a real 19 into 110.
    //
    // It matters asymmetrically here. A truncated window yields FEWER
    // candidates, finds fewer twins and over-counts, which is recoverable
    // because the plays are still at both sources. A repeated page would make
    // one play look like several cancellable candidates and would DELETE REAL
    // PLAYS, which afterwards cannot be told from plays never made. So: one
    // fat call, and the map is keyed by each play's own id regardless.
    const PLAYS_LIMIT = 4000;
    const [tr, ar, ttr, wkr, snr, plr] = await Promise.all([
      fetch(`${SFM}/users/${encodeURIComponent(customId)}/top/tracks?range=lifetime&limit=100`, { headers: SFM_H }),
      fetch(`${SFM}/users/${encodeURIComponent(customId)}/top/artists?range=lifetime&limit=50`, { headers: SFM_H }),
      fetch(`${SFM}/users/${encodeURIComponent(customId)}/top/tracks?after=${afterMs}&before=${nowMs}&limit=100`, { headers: SFM_H }),
      weekFromMs
        ? fetch(`${SFM}/users/${encodeURIComponent(customId)}/top/tracks?after=${weekFromMs}&before=${Date.now()}&limit=100`, { headers: SFM_H })
        : Promise.resolve(null),
      sinceMs
        ? fetch(`${SFM}/users/${encodeURIComponent(customId)}/top/tracks?after=${sinceMs}&before=${Date.now()}&limit=100`, { headers: SFM_H })
        : Promise.resolve(null),
      playsFromMs
        ? fetch(`${SFM}/users/${encodeURIComponent(customId)}/streams?after=${playsFromMs}&before=${Date.now()}&limit=${PLAYS_LIMIT}`, { headers: SFM_H })
        : Promise.resolve(null),
    ]);

    if (!tr.ok) return stale({ error: `Stats.fm tracks blocked (HTTP ${tr.status}) — try visiting https://stats.fm/${username}` }, 502);
    if (!ar.ok) return stale({ error: `Stats.fm artists blocked (HTTP ${ar.status})` }, 502);

    const td = await tr.json();
    const ad = await ar.json();
    // If the today-window call is throttled, fall back to an empty window (0 today)
    // rather than failing — all-time still updates.
    //
    // WHICH MAKES `todayItems` AMBIGUOUS, and one consumer cannot live with
    // that. [] here means EITHER "throttled" OR "played nothing", and the
    // per-track figures can tolerate the conflation because they are merged
    // upward against the previously published value. `artistsToday` below is
    // written into a store of its own, so it carries `todayRead` instead and
    // reports null rather than a confident set of zeros -- the same contract
    // `week` and `since` argue for three lines down.
    const todayRead = !!(ttr && ttr.ok);
    const todayItems = todayRead ? ((await ttr.json()).items ?? []) : [];
    // Same fallback as the day window: a throttled week call leaves the week
    // absent rather than failing the whole payload. Absent, not zero — the
    // caller must be able to tell "Stats.fm did not answer" from "no plays",
    // because writing a confident 0 over a real number is how this provider
    // silently erased people in the first place.
    const weekItems = wkr && wkr.ok ? ((await wkr.json()).items ?? []) : null;
    // null, never {} — the caller must be able to tell "Stats.fm did not
    // answer" from "no plays since they connected". Writing 0 for the first
    // case is how this provider erased people before.
    const sinceItems = snr && snr.ok ? ((await snr.json()).items ?? []) : null;
    // null, never [] — same contract again, and it carries more weight here
    // than anywhere else above. A caller that read "Stats.fm did not answer"
    // as "this fan has no plays in the window" would find NO twins and count
    // every shared play twice; one that read it as "every play is a twin"
    // would delete them. Absent has to stay distinguishable from empty.
    const playItems = plr && plr.ok ? ((await plr.json()).items ?? []) : null;

    const items = td.items ?? [];
    const adItems = ad.items ?? [];

    if (debug === '2') return json({
      step: 'today_top_tracks', localMidnight, afterMs, nowMs,
      todayCount: todayItems.length,
      samples: todayItems.slice(0, 10).map(i => ({ name: i.track?.name, artists: (i.track?.artists || []).map(a => a.name), streams: i.streams })),
    });

    // ── THE ARTIST LEVEL IS CASE-SENSITIVE ON PURPOSE. DO NOT "FIX" IT. ─────
    // This looked like the same bug as countTracks below and is the opposite
    // one, which cost a wrong commit before it was measured
    // (probe-statsfm-artist.yml, run `47294346312`). Stats.fm holds SEVERAL
    // artist records whose names differ only by case, and they are different
    // artists:
    //
    //   id 164843  'LISA'  k-pop/pop, 14.5M followers, NO Spotify id,
    //                      0 tracks — and 15,986 of this fan's streams. HERS.
    //   id  93565  'LiSA'  anime/j-pop/j-rock + k-pop, and
    //                      externalIds.spotify = [5L1lO4eRHmJ7a0Q6csE5cT,
    //                      0blbVefuxOGltDBa00dspv] — BLACKPINK's LISA (that
    //                      first id is LISA_ID in fetch_artist_streams.py)
    //                      MERGED WITH THE UNRELATED JAPANESE SINGER LiSA,
    //                      under her spelling. 3,251 of this fan's streams.
    //
    // So `MEMBER_MAP['LISA']` was matching her record all along and nothing
    // was being dropped here. Folding `'LiSA'` in does not recover her plays,
    // it ADDS a stranger's — and a merged record cannot be split from
    // outside, so there is no amount of care that makes that figure hers.
    // `Rosé` (id 6327319) sits next to `ROSÉ` (164844) the same way.
    //
    // Spotify itself credits **LISA** (probe-track-playcount.yml on
    // 391cyQGBom3dN2oCqE5r62: `credited to LISA`), so the lowercase-i is
    // Stats.fm's own tagging error, not a naming choice we have to follow.
    //
    // countTracks below IS case-insensitive, and the asymmetry is the point:
    // there a TITLE PREFIX has to match too, so the Japanese LiSA would need
    // a song called e.g. 'Christmas Came Early…' before one play could land
    // on ours. Here there is no second condition — the name is the whole
    // match — so case is the only thing keeping two artists apart.
    //
    // NFC without case folding: an NFC é and an NFD e+combining-acute render
    // identically and are different strings, so normalising them is a pure
    // win (it equates two spellings of ONE name), where lowercasing merges
    // names that belong to different people.
    const MEMBER_MAP = {};
    for (const [display, id] of [['JISOO', 'jisoo'], ['LISA', 'lisa'], ['ROSÉ', 'rose'], ['JENNIE', 'jennie']]) {
      MEMBER_MAP[artistExact(display)] = id;
    }

    // ── IDENTIFY BY SPOTIFY ID, NOT BY NAME, WHERE THERE IS ONE ─────────────
    // Each `top/artists` record carries `externalIds.spotify`. A Spotify id is
    // the one key both sides agree on: Stats.fm's own id is their internal
    // key and the display name is a label they can get wrong (and did).
    //
    // THREE OF THESE RECORDS CARRY TWO SPOTIFY IDS AND ONLY ONE IS A MERGE.
    // Resolved against Spotify's own artist pages, probe-statsfm-artist.yml
    // run `47296482898` — the extra id on BLACKPINK resolves to *blackpink*,
    // on JENNIE to *JENNIE*, on ROSÉ to *Rosé*: Spotify's own duplicate
    // artist pages, i.e. the same person twice. Only `93565`'s extra id
    // resolves to a DIFFERENT artist (the Japanese LiSA). Without resolving
    // them, "carries an id I don't recognise" would have condemned the group
    // and two members along with the one real merge.
    const MEMBER_BY_SPOTIFY = {
      '41MozSoPIsD1dJM0CLPjZF': 'blackpink',   // BLACKPINK_ID
      '2CRHmeDQ6WBHh49Q13wLgu': 'blackpink',   // verified duplicate -> 'blackpink'
      '6UZ0ba50XreR4TM8u322gs': 'jisoo',       // JISOO_ID
      '250b0Wlc5Vk0CoUsaCY84M': 'jennie',      // JENNIE_ID
      '24f9YAxoloZseZHLz4iwrz': 'jennie',      // verified duplicate -> 'JENNIE'
      '3eVa5w3URK5duf6eyVDbu9': 'rose',        // ROSE_ID
      '5w3DbhjT2puejcmZa2Eejn': 'rose',        // verified duplicate -> 'Rosé'
      '5L1lO4eRHmJ7a0Q6csE5cT': 'lisa',        // LISA_ID
    };
    // Named rather than merely absent, so the next reader knows this id was
    // looked up and is deliberately not ours.
    const FOREIGN_SPOTIFY = { '0blbVefuxOGltDBa00dspv': 'LiSA (the Japanese singer)' };

    let bpGroupPlays = 0;
    const memberPlays = { jisoo: 0, lisa: 0, rose: 0, jennie: 0 };
    // Not attributed to anyone, and REPORTED rather than silently dropped: a
    // figure we can see and cannot assign is worth surfacing, because the
    // alternative is a member split that is quietly short with nothing saying so.
    const mergedRecords = [];
    for (const item of adItems) {
      const a = item.artist || {};
      const n = artistExact(a.name);
      const streams = item.streams ?? item.count ?? item.playCount ?? Math.round((item.playedMs ?? item.durationMs ?? 0) / 180000);
      const sids = (a.externalIds?.spotify) || [];
      const mine = [...new Set(sids.map(s => MEMBER_BY_SPOTIFY[s]).filter(Boolean))];
      const alien = sids.filter(s => !MEMBER_BY_SPOTIFY[s]);

      // A record holding one of ours AND an id that is not ours is merged
      // across artists. Its total cannot be split from outside — there is no
      // per-id breakdown in the response — so it is attributed to nobody.
      // The fan's plays of OUR titles are not lost by this: countTracks reads
      // the track list, where title AND artist both have to match, so every
      // tracked song is counted there whichever artist record it hangs off.
      if (mine.length && alien.length) {
        mergedRecords.push({
          name: a.name, statsfmId: a.id, streams,
          wouldBe: mine, with: alien.map(s => FOREIGN_SPOTIFY[s] || s),
        });
        continue;
      }
      // Exactly one of ours and nothing foreign: trust the aggregate. This is
      // the full-coverage path — it counts Pink Venom, LALISA, MONEY and every
      // other untracked song, which is what makes this figure "all their
      // plays" rather than "the campaign tracks again".
      if (mine.length === 1) {
        if (mine[0] === 'blackpink') bpGroupPlays += streams;
        else memberPlays[mine[0]] += streams;
        continue;
      }
      // No Spotify id at all (Stats.fm record `164843` 'LISA' is like this —
      // no ids, no tracks, and 15,986 of the sampled fan's streams). Nothing
      // but the name is on offer, so the name decides, case-sensitively per
      // the note above. This path cannot tell her from another artist of the
      // same name: the fan also carries `29679207` 'LISA', 281 streams, which
      // this counts as hers on the strength of the string alone. Unavoidable
      // without an id, and small; do not mistake it for exactness.
      if (!sids.length) {
        if (n === 'BLACKPINK') bpGroupPlays += streams;
        else if (MEMBER_MAP[n]) memberPlays[MEMBER_MAP[n]] += streams;
      }
    }
    const artistPlays = bpGroupPlays + Object.values(memberPlays).reduce((s, v) => s + v, 0);



    const tracks = countTracks(items);
    const tracksToday = countTracks(todayItems);

    // ── PER-PLAY TIMESTAMPS, GROUPED BY TRACK (for cross-source dedup) ───────
    //
    // A play from /users/{id}/streams carries `trackName` and `artistIds` —
    // artist IDS, WITH NO NAMES — so countTracks cannot read it: it looks at
    // `i.track?.name` and `i.track?.artists`. And the artist half cannot
    // simply be dropped, because our prefixes include `go`, `flower`, `solo`,
    // `rockstar`, `heaven` and `click`. Another artist's `Rockstar` would
    // become a false candidate, and a false candidate CANCELS A REAL PLAY on
    // the other source — the one direction that cannot be undone afterwards.
    //
    // So a play is resolved to its full record through `trackId`, against the
    // top/tracks lists this handler already fetched (they carry `track.id`,
    // `track.name` and `track.artists[].name`), and the record is then run
    // through countTracks ITSELF. Measured before being relied on
    // (probe-statsfm-play-resolution.yml, run 52342797734): 594 of 594 plays
    // resolved, 17 of 17 distinct songs, 0 unresolved, with the tracked songs
    // coming out as jump=463, ddududu=12, shutdown=12, rockstar=11.
    //
    // CALLED THROUGH countTracks ON PURPOSE, one synthetic item at a time,
    // rather than lifting its predicate out into a second function. There is
    // then exactly ONE copy of the rule and it cannot drift. This repo already
    // has the other version of that story: four title matchers that agreed
    // when written and silently disagreed a month later, so that the same play
    // counted or not depending on how the fan listened.
    const idToRecord = new Map();
    for (const list of [items, todayItems, weekItems, sinceItems]) {
      for (const i of (list || [])) {
        const rec = (i && typeof i.track === 'object' && i.track) ? i.track : i;
        if (rec && rec.id != null && !idToRecord.has(rec.id)) idToRecord.set(rec.id, rec);
      }
    }
    let playsResolved = 0, playsUnresolved = 0, playsUntracked = 0, playsBadDuration = 0;
    // ── STATS.FM STAMPS THE END OF A PLAY. EVERYTHING ELSE STAMPS THE START. ──
    //
    // Read off the code of each path, not assumed: the extension sets
    // `startedAt = floor(now/1000) - leadIn` (scrobbler-multi background.js),
    // Last.fm and Libre.fm give `date.uts`, and Chartsfy relays Last.fm's
    // `date.uts` -- three play STARTS. Stats.fm's per-play item carries
    // `endTime`, which is the instant the play finished.
    //
    // SO THE RAW FIELD CANNOT BE COMPARED WITH ANY OF THEM. A Stats.fm play and
    // its Last.fm scrobble of the same listen sit however much of the song was
    // played apart -- minutes, not seconds -- so at SFM_DEDUP_TOL_S (15) the
    // pair matches essentially nothing, reports `ran: true` with zero twins and
    // reads exactly like "this fan has no overlap". Nothing was miscounted only
    // because that gate has never been open.
    //
    // THE FIX IS A CONVERSION, NOT A WIDER TOLERANCE, and widening is the
    // irreversible direction: a ~4-minute window makes almost any two plays of
    // one song pair up, which deletes real plays, and a deleted play cannot
    // afterwards be told from a play never made. Both fields are already on
    // every item we fetch (measured in probe-statsfm-play-resolution.yml:
    // albumId, artistIds, contextId, endTime, id, importId, playedMs, trackId,
    // trackName, userId), so the start is arithmetic on data in hand.
    //
    // RESIDUAL, named rather than smoothed over: a PAUSED play makes
    // `endTime - playedMs` earlier than the true start, because `playedMs`
    // counts time listened and not wall-clock. That is bounded jitter in one
    // direction, not a systematic offset, and it is why the tolerance still has
    // to be measured rather than set to zero.
    //
    // INDEPENDENT CONFIRMATION that the other three really are starts: the
    // Chartsfy<->extension dedup, which is start against start, measured a 1s
    // median and a 6s widest on a settled window. Two clocks do not agree to the
    // second by accident.
    const PLAY_MS_MAX = 2 * 3600_000;
    const startOfPlay = (p) => {
      const end = Date.parse(p?.endTime);
      if (!Number.isFinite(end)) return null;
      // NOT `Number(p?.playedMs)`: Number(null) is 0, and so are Number(''),
      // Number([]) and Number(false). Every one of those would pass a finite
      // check, produce `start = end - 0`, and stamp the play with its END time
      // -- the quiet fallback this whole function exists to refuse, arriving
      // through a coercion rather than through a decision. Caught by the test,
      // not by review. A number stays a number and a non-empty string is
      // parsed, because a provider may send either; everything else is NaN.
      const raw = p?.playedMs;
      const played = typeof raw === 'number' ? raw
        : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
      // A MISSING OR ABSURD DURATION DROPS THE PLAY; it never falls back to the
      // end time. A play stamped minutes late is not merely unmatched -- in a
      // playlist that repeats one song, it can land on a DIFFERENT real play of
      // the same song and cancel it. Dropping costs a candidate, which finds
      // fewer twins and over-counts, and an over-count is recoverable because
      // the plays are still at both sources. The ceiling covers a nonsense
      // value for the same reason; `playsBadDuration` reports the population
      // rather than leaving it to be inferred from a low match rate.
      if (!Number.isFinite(played) || played < 0 || played > PLAY_MS_MAX) return null;
      return { start: end - played, end };
    };
    const buildPlayTimes = (pick) => {
      const out = {};
      // Keyed by each play's OWN id first. offset/page are ignored upstream so
      // one call cannot repeat itself today, but a repeated play presenting as
      // two cancellable candidates is the irreversible failure, and this costs
      // nothing. A play with no id of its own is dropped rather than keyed on
      // its timestamp: two real plays CAN share a second.
      const seen = new Set();
      let resolved = 0, unresolved = 0, untracked = 0, badDuration = 0;
      for (const p of playItems) {
        const pid = p?.id ?? p?.streamId;
        if (pid == null || seen.has(pid)) continue;
        seen.add(pid);
        const rec = idToRecord.get(p?.trackId);
        if (!rec) { unresolved++; continue; }
        const tid = sfmTrackIdOf(rec);
        if (!tid) { untracked++; continue; }
        const t = startOfPlay(p);
        if (!t) {
          // Not finite at all is an unidentifiable play; a usable end time with
          // an unusable duration is a different fact and gets its own name. A
          // label must not assert a cause the code did not check.
          if (!Number.isFinite(Date.parse(p?.endTime))) unresolved++;
          else badDuration++;
          continue;
        }
        (out[tid] ||= []).push(pick(t));
        resolved++;
      }
      for (const k of Object.keys(out)) out[k].sort((a, b) => a - b);
      return { out, resolved, unresolved, untracked, badDuration };
    };
    const playTimes = playItems === null ? null : (() => {
      const r = buildPlayTimes(t => t.start);
      playsResolved = r.resolved; playsUnresolved = r.unresolved;
      playsUntracked = r.untracked; playsBadDuration = r.badDuration;
      return r.out;
    })();
    // The RAW end times, for the calibration probe only (?playsEnd=1). The
    // probe has to show the conversion was applied and that it moved the
    // offsets the predicted way -- raw clustering near one song length, the
    // converted near zero -- and it cannot do that from the converted figures
    // alone. Part of the cache key, so a caller asking for it is never served a
    // payload cached without it. Nothing in production asks for this.
    const playTimesEnd = (playItems === null || !wantPlaysEnd)
      ? null : buildPlayTimes(t => t.end).out;
    // HOW BIG IS THE CONVERSION, measured from the durations themselves. The
    // first pooled Stats.fm/Last.fm run came back with the raw and converted
    // columns almost IDENTICAL -- 268 pairs against 279 at 15s, medians 5.9s
    // against 6s -- when the whole premise was that they sit a song length
    // apart. Two very different things produce that, with opposite
    // consequences: `playedMs` being near zero (the conversion is a no-op, and
    // `endTime` is effectively the start already), or the shift being real but
    // landing on the NEXT play of the same song, which a campaign playlist on
    // repeat does constantly and which makes a constant offset invisible.
    //
    // Neither can be told from the offsets, because both produce small ones.
    // The durations settle it, and they cost nothing: they are already on the
    // items. Diagnostic only, behind the same flag.
    const playedMsStats = (playItems === null || !wantPlaysEnd) ? null : (() => {
      const ms = [];
      for (const p of playItems) {
        const raw = p?.playedMs;
        const n = typeof raw === 'number' ? raw
          : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
        if (Number.isFinite(n)) ms.push(n);
      }
      if (!ms.length) return { count: 0 };
      ms.sort((a, b) => a - b);
      const at = (p) => ms[Math.min(ms.length - 1, Math.floor((p / 100) * ms.length))];
      return {
        count: ms.length,
        // A count of plays whose duration is absent or unusable, named
        // separately: "no duration" and "a duration of zero" are different
        // facts and only the second makes the conversion a genuine no-op.
        missing: playItems.length - ms.length,
        zero: ms.filter(x => x === 0).length,
        p10Ms: at(10), p50Ms: at(50), p90Ms: at(90),
        minMs: ms[0], maxMs: ms[ms.length - 1],
      };
    })();

    const payload = {
      customId, displayName,
      playcount: artistPlays || Object.values(tracks).reduce((s, v) => s + v, 0),
      artistPlays, bpGroupPlays, memberPlays, tracks,
      // Present only when Stats.fm handed us a record merged across artists
      // (see MEMBER_BY_SPOTIFY above). Omitted entirely when there are none,
      // so its presence is the signal; a caller that ignores it is unaffected.
      // This is what keeps `memberPlays` from being quietly short: the plays
      // are named and the reason is named, rather than vanishing.
      ...(mergedRecords.length ? { mergedArtistRecords: mergedRecords } : {}),
      // `today` keeps its name whatever window was asked for, so every existing
      // caller reads the same field. `day` says which window it actually is:
      // null for today, the YYYY-MM-DD asked for otherwise. A backfill that
      // silently got today's numbers for every date would look like it worked.
      today: tracksToday,
      // ── EVERY OTHER BLACKPINK PLAY IN THE WINDOW, BY ARTIST ───────────────
      //
      // For the daily to-do list, where "any song by that artist" counts. See
      // countNonCampaignArtists above: disjoint from `today` by construction,
      // and attributed with the shared credit rule rather than this file's
      // case-insensitive one, because here the artist name is the only
      // condition and case is what separates BLACKPINK's LISA from `LiSA`.
      //
      // null means NOT READ -- the window call was throttled -- never "played
      // nothing by anyone". Its consumer writes these into a per-day store
      // whose figures only ever rise, so a confident zero would be the one
      // value it could not take back.
      artistsToday: todayRead ? countNonCampaignArtists(todayItems) : null,
      artistsWeek: weekItems ? countNonCampaignArtists(weekItems) : null,
      // HOW WIDE THE WINDOW WAS, because `limit=100` caps it at 100 DISTINCT
      // songs and a very broad listener's tail falls off the end. A count that
      // cannot say it is short gets quoted as complete; CLAUDE.md records that
      // costing a wrong finding more than once (the hour-concentration figure,
      // the sampled visitor panel). `truncated` is what the store keeps so the
      // shortfall is legible later rather than inferred from a round number.
      artistsCoverage: {
        songsSeen: todayRead ? todayItems.length : null,
        truncated: todayRead && todayItems.length >= 100,
      },
      day: win.dayKey,
      windowFrom: new Date(win.afterMs).toISOString(),
      windowTo:   new Date(win.beforeMs).toISOString(),
      // null unless ?weekFrom= was given, and null if Stats.fm throttled that
      // one call. Never {} — see the note where weekItems is read.
      week: weekItems ? countTracks(weekItems) : null,
      // Per-track plays since ?since=. null unless asked for, and null if that
      // one call was throttled — same contract as `week`. `sinceFrom` echoes
      // the window actually used, so a caller can check it got the window it
      // asked for rather than assuming, the way `day` works above.
      since: sinceItems ? countTracks(sinceItems) : null,
      sinceFrom: sinceMs ? new Date(sinceMs).toISOString() : null,
      // ── per-play timestamps, null unless ?plays= was given ────────────────
      // { <our track id>: [epoch ms, ...] }, ascending. null means NOT READ —
      // not asked for, or that one call was throttled. {} means read and this
      // fan played none of the tracked songs in the window. A dedup must treat
      // those two differently or it either counts every shared play twice or
      // deletes plays nobody can get back.
      playTimes,
      // WHICH INSTANT THESE ARE, stated in the payload rather than left to a
      // comment. The whole defect this replaced was a timestamp field that
      // never said what it measured, so its one consumer read an end time as a
      // start and the dedup it feeds silently matched nothing. The consumer
      // REQUIRES this value, so a payload that stops carrying it stands the
      // dedup down and says so, instead of being read as starts again.
      playTimesMeans: playItems === null ? null : 'play-start',
      // Diagnostic, present only when ?playsEnd=1 -- the same plays stamped at
      // their END, i.e. what playTimes used to hold. Nothing in production asks.
      ...(playTimesEnd ? { playTimesEnd } : {}),
      ...(playedMsStats ? { playedMsStats } : {}),
      playsFrom: playsFromMs ? new Date(playsFromMs).toISOString() : null,
      // How the window went, so a caller never has to infer it from the shape
      // of playTimes. `playsRead` is what Stats.fm returned, `playsResolved`
      // what became a usable candidate, `playsUntracked` what resolved to a
      // song we do not track (expected and fine), `playsUnresolved` what could
      // not be identified at all — the number that turns a dedup into an
      // over-count, so it is reported rather than left to be guessed.
      playsRead: playItems === null ? null : playItems.length,
      playsResolved: playItems === null ? null : playsResolved,
      playsUntracked: playItems === null ? null : playsUntracked,
      playsUnresolved: playItems === null ? null : playsUnresolved,
      // Identified, but its duration was unusable so no start could be derived
      // -- a different fact from "could not be identified at all", with a
      // different fix, so it gets its own name rather than inflating the one
      // above it. Dropping these over-counts, which is recoverable; stamping
      // them with their end time would not be.
      playsBadDuration: playItems === null ? null : playsBadDuration,
      // The window may hold more plays than one call can return. Truncation
      // finds FEWER twins and therefore over-counts, which is recoverable, so
      // this does not refuse anything — but a caller reading a suspiciously
      // low dedup rate should see it rather than hunt for it. Measured as
      // "came back exactly full", which is the only signal the API gives.
      playsTruncated: playItems === null ? null : playItems.length >= PLAYS_LIMIT,
    };
    if (!debug) await cacheSet(cacheKey, { payload, at: Date.now() });
    return json(payload);
  } catch (e) {
    return stale({ error: e.message }, 500);
  }
}
