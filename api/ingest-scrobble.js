// POST /api/ingest-scrobble
//
// Direct scrobble ingest for the SessionBox Multi-Account Scrobbler extension.
// The extension posts each accepted scrobble here with a per-profile token; we
// resolve the token to a blinksunited profile (app_user_id) and log the play in
// `extension_scrobbles`, which the leaderboard aggregation can then count as an
// 'extension' source (see NOTE at the bottom for the wiring step).
//
// This is intentionally self-reported: it bypasses Last.fm's verification, so
// the token IS the only trust boundary. Keep tokens secret and per-profile.
//
// Env required: SUPABASE_URL, SUPABASE_SERVICE_KEY.
// Schema: supabase/extension_scrobbles.sql

import { createClient } from '@supabase/supabase-js';
import { Redis } from '@upstash/redis';

// Campaign tracks the leaderboard cares about (mirror of cron-scrobbles.js).
// Fallen Angel EP tracks (fallenangel, heaven) get their OWN ids here so the
// extension attributes plays per-song (instead of the generic solo_jennie
// bucket). matchTrack runs before classifyArtist, so these win.
const TRACKS = [
  { id: 'jump',        artist: 'blackpink', track: 'jump' },
  { id: 'shutdown',    artist: 'blackpink', track: 'shut down' },
  { id: 'ddududu',     artist: 'blackpink', track: 'ddu-du ddu-du' },
  { id: 'ltal',        artist: 'jennie',    track: 'less than a lover' },
  { id: 'go',          artist: 'blackpink', track: 'go' },
  { id: 'sawadika',    artist: 'lisa',      track: 'sawadika' },
  { id: 'click',       artist: 'jisoo',     track: 'click' },
  { id: 'fallenangel', artist: 'jennie',    track: 'fallen angel' },
  { id: 'heaven',      artist: 'jennie',    track: 'heaven' },
  { id: 'newtrick',    artist: 'rosé',      track: 'new trick' },
  // PRESS PLAY EP (LISA). SaWaDiKa is track 1 and already has its own entry
  // above — it keeps the id and the history it had as a September single.
  { id: 'v12',         artist: 'lisa',      track: 'v12' },
  { id: 'cobra',       artist: 'lisa',      track: 'cobra' },
  { id: 'tarantino',   artist: 'lisa',      track: 'tarantino' },
  { id: 'cutuoff',     artist: 'lisa',      track: 'cut u off' },
  { id: 'sweat',       artist: 'lisa',      track: 'sweat' },
  // JISOO solo single (2026-10-30). Added late: every extension-scrobbled
  // ADDICTED play before this fell through matchTrack to the generic
  // solo_jisoo bucket, so the song read near-zero on My Badges for anyone
  // scrobbling through the extension. The plays were stored with their real
  // artist/title, so they are recoverable by re-classifying those rows.
  { id: 'addicted',    artist: 'jisoo',     track: 'addicted' },
  // JENNIE for the Netflix film "Steps" (2026-11-06). BARE TITLE on purpose:
  // keyName() runs norm() first, which strips (...) and [...], so Spotify's
  // "Someone to Hold (From the Netflix Film ...)" collapses to the same key.
  // Added on release day rather than a week later, which is what left every
  // extension-scrobbled ADDICTED play in the generic solo_jisoo bucket.
  { id: 'sth',         artist: 'jennie',    track: 'someone to hold' },
  // LISA for the documentary ALWAYS LALISA (2026-11-18). BARE TITLE, like the
  // entry above and for the same reason: keyName() runs norm() first, which
  // strips (...) and [...], so Spotify's "Leave With Me (Featured in Always
  // Lalisa)" collapses to the same key. The full title belongs in
  // cron-scrobbles, where the lookup is exact; here it would never match.
  { id: 'lwm',         artist: 'lisa',      track: 'leave with me' },
  // JENNIE on Grand Theft Auto VI: The Album (2026-11-20). LOWERCASE AND BARE,
  // like every entry here: keyName() runs norm() first, which lowercases and
  // strips (...) and [...], so Spotify's "Power Trip (from GTAVI: The Album)"
  // and Last.fm's stylised "pOwEr tRiP" both collapse to this key. The full
  // title belongs in cron-scrobbles, where the lookup is an exact string;
  // here it would never match.
  { id: 'powertrip',   artist: 'jennie',    track: 'power trip' },
  // JISOO for THE ANGRY BIRDS MOVIE 3 (2026-11-20). Lowercase and bare like
  // its neighbours: keyName() norm()s first, stripping (...) and [...], so
  // whatever soundtrack suffix the scrobbler sends collapses to this key.
  { id: 'sunshowers',  artist: 'jisoo',     track: 'sun showers' },
  // LISA (2026-12-04). Lowercase and bare like its neighbours. Spotify's
  // title carries no "This Year" even though the artwork does.
  { id: 'ccety',       artist: 'lisa',      track: 'christmas came early' },
  // The four 1 Billion Project targets, promoted to tracked songs 2026-12-16.
  // Lowercase and bare like their neighbours -- this matcher lowercases both
  // sides, so 'rosé' here is the NFC form of the same name.
  { id: 'flower',      artist: 'jisoo',     track: 'flower' },
  { id: 'solo',        artist: 'jennie',    track: 'solo' },
  { id: 'ttte',        artist: 'rosé',      track: 'toxic till the end' },
  { id: 'rockstar',    artist: 'lisa',      track: 'rockstar' },
];

function norm(s) {
  return String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/\s+/g, ' ').trim();
}

// Tighter key for title equality: drop ALL spaces and punctuation so stylized /
// re-spaced titles still match the campaign entry. "SaWaDiKa", "SAWADIKA" and
// "Sa Wa Di Ka" all collapse to "sawadika"; "DDU-DU DDU-DU" → "dududududu".
// Still a FULL-title match (not a prefix), so "GO" never catches "Good", etc.
function keyName(s) {
  return norm(s).replace(/[^a-z0-9]/g, '');
}

// Accent-insensitive artist compare — ROSÉ scrobbles as "Rosé" or "Rose"; a plain
// includes('rosé') misses non-accented plays (new trick is ROSÉ's only campaign
// track, so it was the only one this dropped — such plays fell through to the
// generic solo_rose bucket). Strip diacritics on both sides.
const deAccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');

// ── REMIXES AND LIVE VERSIONS DO NOT COUNT ──────────────────────────────────
//
// Instruction, 2026-11-29: "from now on, don't count the remixes or live
// versions unless they are merged by spotify itself".
//
// THIS PATH WAS MISSED WHEN THAT LANDED, and the miss was invisible because
// each path is only ever read on its own. The note in CLAUDE.md said the rule
// "had to go into BOTH matchers" — the cron and the badges page — and there
// were never two. A play reaches the board down FIVE paths carrying FOUR
// title matchers, which test_scrobbler_track_lists.mjs has listed all along:
// this file is one of them, and api/statsfm.js is another. So a fan on the
// browser extension kept counting DDU-DU DDU-DU (Remix) toward the campaign
// track while a Last.fm fan did not — the same number meaning two different
// things depending on how the fan listens, which is the exact failure
// test_artist_credit_parity.mjs exists to prevent.
//
// keyName() must keep stripping brackets: 'Power Trip (from GTAVI: The
// Album)' and 'Sun Showers (From "The Angry Birds Movie 3")' are the same
// recording under a longer release name, and excluding those would undo the
// Power Trip work. So the bracket content is EXAMINED, not discarded, and
// only a different-recording marker disqualifies it.
//
// A REFUSAL HERE IS NOT A LOST PLAY. matchTrack returning null sends the
// scrobble on to classifyArtist, which files it in the generic BLACKPINK or
// member bucket — so a remix still counts toward the fan's total BP
// scrobbles, exactly as Pink Venom does on the Last.fm side. It just does not
// count toward a campaign track.
const DIFFERENT_RECORDING = /\b(?:remix(?:es|ed)?|live|ver|version|instrumental|acoustic|karaoke|a\s*cappella|demo|reprise|sped\s*up|slowed|music\s*video|performance\s*video|dance\s*practice|mv)\b/i;
// Spotify's merges override the exclusion: when it folds versions into the
// original every id returns the identical play_count, so it is one product.
// Empty because nothing is merged — measured across all nine tracked DDU-DU
// DDU-DU variants on 2026-11-29, every count distinct. Keep in step with the
// copies in api/cron-scrobbles.js, api/statsfm.js and index.html.
const SPOTIFY_MERGED_VARIANTS = new Set([]);
// Bracketed segments plus a Spotify-style ' - Remix' suffix. The dash half is
// only load-bearing in api/statsfm.js (a PREFIX matcher); here keyName keeps
// the suffix's letters, so 'ddududduduremix' never equalled 'ddududdudu' and
// a dash form was already refused. Carried anyway so all four copies are one
// text. Split on a SPACED dash, so 'DDU-DU DDU-DU' survives intact.
function variantText(s) {
  const str = String(s || '');
  const brackets = (str.match(/\(([^)]*)\)|\[([^\]]*)\]/g) || []).join(' ');
  const parts = str.split(/\s+[-–—]\s+/);
  return (brackets + ' ' + (parts.length > 1 ? parts.slice(1).join(' ') : '')).trim();
}
function isDifferentRecording(name) {
  const v = variantText(name);
  if (!v || !DIFFERENT_RECORDING.test(v)) return false;
  return !SPOTIFY_MERGED_VARIANTS.has(String(name || '').trim().toLowerCase());
}

function matchTrack(artist, title) {
  // Applied to the SCROBBLED title only, never to our own x.track — a tracked
  // song whose official title one day contains "Version" would otherwise stop
  // matching itself.
  if (isDifferentRecording(title)) return null;
  const a = deAccent(norm(artist));
  const tk = keyName(title);
  for (const x of TRACKS) {
    if (tk === keyName(x.track) && a.includes(deAccent(x.artist))) return x.id;
  }
  return null;
}

// Non-campaign classification. The extension sends every play it sees; beyond
// the 5 campaign tracks we also want to record ALL other BLACKPINK-group songs
// and ALL four members' solo songs, so the profile's "Total BP Scrobbles" and
// "Solo Scrobbles" totals accumulate from the extension too (not just from a
// linked Last.fm). Everything else (non-BP artists) is still dropped.
//
// These land in category buckets rather than per-song ids:
//   'bp_group'    → any BLACKPINK-group song that isn't a campaign track
//   'solo_<name>' → any JISOO/JENNIE/ROSÉ/LISA solo song that isn't a campaign track
// The real song is still preserved in the artist/title columns. Bucketing keeps
// extension_counts small and needs no schema/RPC change; dedup stays correct
// because one Spotify account plays one song per second, so (account, second)
// already identifies a single play regardless of the bucket.
const MEMBER_MAP = {
  'jisoo': 'jisoo', 'kim jisoo': 'jisoo', 'kim ji-soo': 'jisoo', '지수': 'jisoo',
  'lisa': 'lisa', 'lalisa': 'lisa', 'lalisa manobal': 'lisa',
  'rosé': 'rose', 'rose': 'rose', 'roseanne park': 'rose', 'roseanne': 'rose',
  'jennie': 'jennie', 'kim jennie': 'jennie', '제니': 'jennie',
};

// Resolve an artist string to a category bucket, or null if not BP/member.
// BLACKPINK-group wins first; otherwise the primary/credited artist parts are
// checked against the member map (so "ROSÉ, Bruno Mars" → solo_rose).
function classifyArtist(artist) {
  const a = norm(artist);
  if (!a) return null;
  if (a.includes('blackpink')) return 'bp_group';
  const parts = a.split(/,|&|\/|feat\.?|featuring|with/).map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (MEMBER_MAP[p]) return 'solo_' + MEMBER_MAP[p];
  }
  if (MEMBER_MAP[a]) return 'solo_' + MEMBER_MAP[a];
  return null;
}

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// Read-only, used only to map active profiles to their PUBLIC leaderboard handle
// (see liveSnapshot). Guarded the way leaderboard.js does it — Redis.fromEnv()
// throws when the env vars are absent, which must not take the ingest endpoint
// down.
const LB_KEY = 'bu_leaderboard_v1';
let redis = null;
try { redis = Redis.fromEnv(); } catch (e) { redis = null; }

// ── Ingest debug ring buffer ──────────────────────────────────────────────
// Diagnoses under/over-counting: records the last 200 *campaign-relevant* ingest
// attempts — every campaign-track play (whether stored fresh or skipped as a
// duplicate) plus any play we couldn't match to a campaign track. This is what
// tells us, when a fan says "I played it 5× but it counted once", whether the
// extension sent 5 POSTs (and 4 hit the dedup) or only ever sent 1. Best-effort
// and capped, so it can't slow or break ingest. Read via ?reclass=peek.
// SECOND DATABASE (optional) — see the note in api/streams.js. Reads
// UPSTASH_REDIS_REST_URL_B/_TOKEN_B when both are set, otherwise the primary.
const storeUrl = () => process.env.UPSTASH_REDIS_REST_URL_B || process.env.UPSTASH_REDIS_REST_URL;
const storeToken = () => process.env.UPSTASH_REDIS_REST_TOKEN_B || process.env.UPSTASH_REDIS_REST_TOKEN;

const DEBUG_KEY = 'bu_ingest_debug';
const CAMPAIGN_IDS = new Set(TRACKS.map(t => t.id));
async function debugLog(entry) {
  const url = storeUrl(), tok = storeToken();
  if (!url || !tok) return;
  try {
    await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['LPUSH', DEBUG_KEY, JSON.stringify(entry)], ['LTRIM', DEBUG_KEY, '0', '199']]),
    });
  } catch { /* never break ingest over a debug write */ }
}
async function debugRead(n = 80) {
  const url = storeUrl(), tok = storeToken();
  if (!url || !tok) return [];
  try {
    const r = await fetch(`${url}/lrange/${DEBUG_KEY}/0/${n - 1}`, { headers: { Authorization: `Bearer ${tok}` } });
    const d = await r.json();
    return (d.result || []).map(s => { try { return JSON.parse(s); } catch { return s; } });
  } catch { return []; }
}

// ── Telling an unpacked extension that a newer build exists ───────────────
//
// The extension is installed with Load unpacked, which Chrome never
// auto-updates, and a self-hosted update_url is not honoured for ordinary
// installs on Windows or macOS. So the only way a fan learns about a new
// build is for something they already talk to to mention it — and they talk
// to THIS endpoint on every scrobble. The extension compares `latest` with
// its own manifest and badges its toolbar icon; see
// scrobbler-multi/src/update-check.js.
//
// KEEP IN LOCKSTEP WITH scrobbler-multi/manifest.json. If this number falls
// behind the manifest nothing breaks and nobody is ever told — a silent
// failure of the one thing this exists to do — so
// .github/scripts/test_extension_version.mjs pins the two together along
// with the published zip and the download link on the guide page.
const EXT_LATEST = '1.7.6';
const EXT_URL = 'https://www.blinksunited.com/extension';
const extInfo = () => ({ latest: EXT_LATEST, url: EXT_URL });

// ── Live "blinks streaming now" pulse ─────────────────────────────────────
// Distinct blinksunited profiles (app_user_id) with a scrobble in the last
// LIVE_WINDOW. Deliberately counts PROFILES, not Spotify accounts — "how many
// blinks", one fan = one, however many tabs they run. Cached in-process per
// warm instance so embedding it in every ingest response (for the toolbar
// badge) and answering GET ?live=1 (for the popup) costs at most one Supabase
// read per instance per LIVE_TTL, never one per play. Approximate by design.
const LIVE_WINDOW_MS = Number(process.env.LIVE_WINDOW_SEC || 300) * 1000;
const LIVE_TTL_MS = 30 * 1000;
const LIVE_MAX_NAMES = 100;        // cap the "who" list so the payload stays small
let liveCache = { blinks: 0, streamers: [], at: 0 };

// { blinks, streamers } for the toolbar badge and the popup. `streamers` are
// PUBLIC leaderboard handles ONLY: we map each active app_user_id to its board
// entry's displayName/username and show NOTHING for a profile that isn't on the
// public board. We deliberately do NOT use scrobble_tokens.label — extension-link
// .js falls that back to the fan's email / real name, which must never be
// published. A profile with no public board entry is still COUNTED, just not
// named. Cached in-process per warm instance (one Supabase read + one Redis read
// per TTL), so embedding it in every ingest response costs nothing per play.
async function liveSnapshot(sb) {
  if (liveCache.at && Date.now() - liveCache.at < LIVE_TTL_MS) {
    return { blinks: liveCache.blinks, streamers: liveCache.streamers };
  }
  const last = { blinks: liveCache.blinks, streamers: liveCache.streamers };
  try {
    const cutoff = new Date(Date.now() - LIVE_WINDOW_MS).toISOString();
    const { data, error } = await sb
      .from('extension_scrobbles')
      .select('app_user_id')
      .gte('listened_at', cutoff)
      .limit(20000);
    if (error) return last;                         // keep last-known on a blip
    const ids = data ? [...new Set(data.map((r) => r.app_user_id).filter(Boolean))] : [];
    const blinks = ids.length;

    // Name only the profiles already public on the leaderboard. Best-effort: if
    // Redis is unavailable the count still stands and the list is simply empty.
    let streamers = [];
    if (ids.length && redis) {
      try {
        const board = (await redis.get(LB_KEY))?.users || {};
        const nameByAppUser = new Map();
        for (const entry of Object.values(board)) {
          if (entry && entry.appUserId) {
            const name = entry.displayName || entry.username;
            if (name) nameByAppUser.set(entry.appUserId, name);
          }
        }
        const seen = new Set();
        for (const id of ids) {
          const name = nameByAppUser.get(id);
          if (name && !seen.has(name.toLowerCase())) {
            seen.add(name.toLowerCase());
            streamers.push(name);
            if (streamers.length >= LIVE_MAX_NAMES) break;
          }
        }
        streamers.sort((a, b) => a.localeCompare(b));
      } catch (e) { streamers = []; }               // naming is best-effort
    }

    liveCache = { blinks, streamers, at: Date.now() };
    return { blinks, streamers };
  } catch (e) { return last; }
}

// Count-only accessor, kept for back-compat with existing call sites.
async function liveBlinks(sb) { return (await liveSnapshot(sb)).blinks; }

async function resolveToken(sb, token) {
  if (!token) return null;
  const { data, error } = await sb
    .from('scrobble_tokens')
    .select('app_user_id, label')
    .eq('token', token)
    .maybeSingle();
  if (error || !data) return null;
  return data;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const sb = supabase();
  if (!sb) return res.status(500).json({ ok: false, error: 'server not configured' });

  // ── GET ?live=1 — "N blinks streaming now" for the popup. No token, aggregate
  // count only. The extension also gets this on every scrobble response (below),
  // so the popup only needs it when opened without a fresh scrobble in hand. ──
  if (req.method === 'GET' && req.query.live) {
    const snap = await liveSnapshot(sb);
    return res.status(200).json({ liveBlinks: snap.blinks, liveStreamers: snap.streamers });
  }

  // ── Admin: reclassify mis-bucketed plays (POST ?reclass=1&key=ADMIN[&dry=1]) ──
  // A campaign track added AFTER plays already accumulated leaves those earlier
  // plays in the generic solo_<member> / bp_group bucket (they still counted
  // toward the member's Solo total, but not toward that track's board / community
  // goal). This re-runs matchTrack over the generic buckets and moves any row
  // that NOW matches a campaign track to its real track_id — recovering e.g.
  // SaWaDiKa plays sitting in solo_lisa. Idempotent: rows already on a campaign
  // id aren't scanned, so re-running is a no-op. dry=1 previews without writing.
  if (req.query.reclass) {
    const adminSecret = process.env.ADMIN_SECRET;
    const key = req.headers['x-admin-secret'] || req.query.key;
    if (!adminSecret || key !== adminSecret) return res.status(401).json({ ok: false, error: 'Unauthorized' });

    // peek — diagnostic: what is the extension actually recording? Returns the
    // most recent rows, the per-track_id row counts, and a sample of the LISA /
    // "sawadika"-looking titles seen, so we can tell whether SaWaDiKa plays are
    // arriving at all (and under what artist/title) vs never reaching ingest.
    if (req.query.reclass === 'peek') {
      const { data: recent } = await sb
        .from('extension_scrobbles')
        .select('artist, title, track_id, listened_at')
        .order('listened_at', { ascending: false })
        .limit(40);
      // Any row whose title looks like SaWaDiKa, whatever bucket it's in.
      const { data: swLike } = await sb
        .from('extension_scrobbles')
        .select('artist, title, track_id, listened_at')
        .ilike('title', '%sawa%')
        .order('listened_at', { ascending: false })
        .limit(40);
      // Distinct LISA-bucket titles (what LISA songs ARE being captured).
      const { data: lisaRows } = await sb
        .from('extension_scrobbles')
        .select('title')
        .eq('track_id', 'solo_lisa')
        .limit(1000);
      const lisaTitles = {};
      for (const r of (lisaRows || [])) lisaTitles[r.title] = (lisaTitles[r.title] || 0) + 1;
      const lisaTop = Object.entries(lisaTitles).sort((a, b) => b[1] - a[1]).slice(0, 30);
      return res.status(200).json({
        ok: true, peek: true,
        recent: recent || [],
        sawadika_like: swLike || [],
        solo_lisa_distinct_titles: lisaTop,
        ingest_log: await debugRead(80),   // live: what the extension is POSTing (insert vs dup vs no-match)
      });
    }

    const dry = req.query.dry === '1' || req.query.dry === 'true';
    const BUCKETS = ['bp_group', 'solo_jisoo', 'solo_jennie', 'solo_rose', 'solo_lisa'];

    // Paginate the generic buckets, remapping each row through matchTrack.
    const moves = {};                 // newId -> [row id, …]
    let scanned = 0, from = 0;
    const PAGE = 1000;
    try {
      for (;;) {
        const { data, error } = await sb
          .from('extension_scrobbles')
          .select('id, artist, title, track_id')
          .in('track_id', BUCKETS)
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) return res.status(500).json({ ok: false, error: error.message });
        if (!data || !data.length) break;
        scanned += data.length;
        for (const r of data) {
          const newId = matchTrack(r.artist, r.title);
          if (newId) (moves[newId] ||= []).push(r.id);
        }
        if (data.length < PAGE) break;
        from += PAGE;
      }
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    const summary = Object.fromEntries(Object.entries(moves).map(([k, v]) => [k, v.length]));
    const totalMoved = Object.values(moves).reduce((s, v) => s + v.length, 0);
    if (dry) return res.status(200).json({ ok: true, dry: true, scanned, wouldMove: summary, total: totalMoved });

    // Apply, chunked so the id list per request stays small. A moved row could in
    // theory collide with the unique index (same play already on the target id) —
    // impossible in practice (one play is stored once), but tolerate per-chunk
    // errors so one bad row can't abort the whole recovery.
    let moved = 0; const errors = [];
    for (const [newId, ids] of Object.entries(moves)) {
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { error } = await sb.from('extension_scrobbles').update({ track_id: newId }).in('id', chunk);
        if (error) errors.push(`${newId}[${i}]: ${error.message}`); else moved += chunk.length;
      }
    }
    return res.status(200).json({ ok: true, scanned, moved, byTrack: summary, errors: errors.slice(0, 10) });
  }

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

  const body = req.body || {};
  const token = (body.token || '').trim();

  const profile = await resolveToken(sb, token);
  if (!profile) return res.status(401).json({ ok: false, valid: false, error: 'invalid token' });

  // Options-page connectivity check.
  if (body.validate) {
    return res.status(200).json({ ok: true, valid: true, profile: profile.label || null, ext: extInfo() });
  }

  // Campaign track first (keeps its stable id → cards/badges/leaderboard);
  // otherwise fall back to a BP-group / solo-member category bucket.
  let trackId = matchTrack(body.artist, body.title);
  if (!trackId) trackId = classifyArtist(body.artist);
  if (!trackId) {
    // Not BLACKPINK or a member — accept but don't store, so the extension doesn't
    // error. Logged so a campaign play arriving under an unrecognized artist string
    // (which would otherwise vanish here) is still visible in the peek.
    await debugLog({ t: Date.now(), a: body.artist, ti: body.title, ts: body.timestamp ?? null, r: 'no-match' });
    return res.status(200).json({ ok: true, counted: false, reason: 'not a tracked artist', ext: extInfo(), live: await liveSnapshot(sb) });
  }

  const listenedAt = body.timestamp
    ? new Date(Number(body.timestamp) * 1000).toISOString()
    : new Date().toISOString();

  const row = {
    app_user_id: profile.app_user_id,
    track_id: trackId,
    artist: String(body.artist || '').slice(0, 200),
    title: String(body.title || '').slice(0, 200),
    spotify_account: String(body.account || '').slice(0, 200),
    listened_at: listenedAt,
  };

  // Idempotent write. The unique index on
  // (app_user_id, spotify_account, track_id, listened_at) makes one real play =
  // one row, so a re-sent scrobble (a second extension, a poll-overlap race, or
  // a reload/resume) hits the conflict and is skipped instead of duplicated.
  // .select() so we can tell an INSERT (row returned) from a deduped no-op
  // (ON CONFLICT DO NOTHING returns nothing) — the signal the debug log needs.
  const up = await sb.from('extension_scrobbles').upsert(row, {
    onConflict: 'app_user_id,spotify_account,track_id,listened_at',
    ignoreDuplicates: true,
  }).select('id');
  let inserted = !up.error && Array.isArray(up.data) && up.data.length > 0;
  if (up.error) {
    // Safety fallback: if the unique index isn't in place yet (code deployed
    // before the migration), upsert's ON CONFLICT target is missing and errors
    // (Postgres 42P10). Never drop a real play over deploy ordering — insert
    // plainly. Any duplicates from that window are removable later; a lost
    // scrobble is not. Other errors are surfaced as-is.
    const missingConstraint =
      up.error.code === '42P10' || /on conflict/i.test(up.error.message || '');
    if (!missingConstraint) return res.status(500).json({ ok: false, error: up.error.message });
    const ins = await sb.from('extension_scrobbles').insert(row);
    if (ins.error) return res.status(500).json({ ok: false, error: ins.error.message });
    inserted = true;
  }

  // Log campaign-track plays only (skip the high-volume generic solo_/bp_group
  // buckets) so the ring buffer stays focused on what we're diagnosing.
  if (CAMPAIGN_IDS.has(trackId)) {
    await debugLog({ t: Date.now(), id: trackId, a: row.artist, ti: row.title, acct: row.spotify_account, la: listenedAt, r: inserted ? 'insert' : 'dup' });
  }

  return res.status(200).json({ ok: true, counted: true, trackId, deduped: !inserted, ext: extInfo(), live: await liveSnapshot(sb) });
}

// NOTE — leaderboard wiring (do this deliberately, it touches production):
// To make these show on the leaderboard, refreshUser() in api/cron-scrobbles.js
// (and the client submission path in api/leaderboard.js) must add, for each
// profile, the count of extension_scrobbles rows in the current day/week window
// per track_id — treated as its own 'extension' source so it doesn't double
// count with a Last.fm link of the same account.
