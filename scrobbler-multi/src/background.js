/*
 * Background service worker.
 *
 * Goal: capture what EVERY open SessionBox Spotify tab is playing — including
 * tabs sitting in the background — and scrobble each to the account(s) mapped
 * to that tab's Spotify identity.
 *
 * Why polling instead of per-tab timers: Chrome heavily throttles (and can
 * suspend) timers running inside background tabs, so a content script's own
 * setInterval only fires reliably in the foreground tab. Instead, an alarm in
 * this worker fires on a schedule and injects a one-shot reader into every
 * Spotify tab. Because the injection is driven from here, it isn't subject to
 * the target tab's timer throttling, so background tabs get read too.
 *
 * State must survive the worker being unloaded between alarms, so per-tab
 * playback progress lives in chrome.storage.session (in-memory, cleared when
 * the browser closes) rather than a plain variable.
 */
import * as BU from './scrobblers/blinks.js';
import { refreshBadge, noteLive, noteServerVersion } from './update-check.js';

const POLL_ALARM = 'poll';
const POLL_MINUTES = 0.5; // 30s (Chrome clamps to its minimum if lower)
const DEFAULT_ACCT = '__default__';

const DEFAULT_SETTINGS = {
  lastfm: { apiKey: '', secret: '' },
  librefm: { apiKey: '', secret: '' },
  // A connection here is used by any profile that has no connection of its own.
  defaults: { lastfm: null, librefm: null, listenbrainz: null },
  // blinksunited direct target: one profile token for the whole browser
  // install; every Spotify account funnels to it. Additive, off by default.
  // Endpoints are derived from `site` (so login-linking can set both at once).
  blinks: { site: 'https://blinksunited.com', token: '', enabled: false },
};

// ---------- storage ----------

async function getStore() {
  const s = await chrome.storage.local.get(['settings', 'profiles']);
  const settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
  settings.defaults = { ...DEFAULT_SETTINGS.defaults, ...(settings.defaults || {}) };
  settings.blinks = { ...DEFAULT_SETTINGS.blinks, ...(settings.blinks || {}) };
  return { settings, profiles: s.profiles || {} };
}

async function setProfiles(profiles) {
  await chrome.storage.local.set({ profiles });
}

// Serialize the read-modify-write of stored profiles, the same way recordScrobble
// serializes stats. A single poll calls ensureProfile for EVERY open tab at once;
// without a chain each concurrent call reads the same snapshot, adds only its own
// account and writes it back, so the last writer clobbers the others and the
// "Spotify accounts" list collapses to one profile. (Pre-existing race; only
// visible on a fresh install where the list has to build up from empty.)
let profilesChain = Promise.resolve();
function ensureProfile(account) {
  if (!account || !account.id) return Promise.resolve();
  profilesChain = profilesChain.then(async () => {
    const { profiles } = await getStore();
    if (!profiles[account.id]) {
      profiles[account.id] = {
        id: account.id,
        label: account.name || account.id,
        enabled: true,
      };
      await setProfiles(profiles);
    } else if (account.name && profiles[account.id].label !== account.name) {
      profiles[account.id].label = account.name;
      await setProfiles(profiles);
    }
  }).catch((e) => console.warn('ensureProfile failed:', e.message));
  return profilesChain;
}

// ---------- scrobble dispatch ----------

function trackKey(t) {
  return t ? `${(t.artist || '').toLowerCase()}${(t.title || '').toLowerCase()}` : '';
}

async function dispatch(kind, account, track, timestamp, meta) {
  if (!account || !account.id) return;
  const { settings, profiles } = await getStore();
  const profile = profiles[account.id];
  if (profile && profile.enabled === false) return;

  const jobs = [];

  const track_ = () => `"${track.artist} - ${track.title}" (${account.name || account.id})`;
  const targets = [];
  const run = (label, promise) => promise
    .then(() => true)
    .catch((e) => { console.warn(`[${label}] ${kind} failed for ${track_()}:`, e.message); return false; });

  // blinksunited direct — the ONLY scrobble target. Scrobble only (no now-playing),
  // install-wide token; every Spotify account funnels to the one blinks profile.
  const bu = settings.blinks;
  if (kind === 'scrobble' && bu && bu.enabled && bu.token) {
    const endpoint = `${(bu.site || 'https://blinksunited.com').replace(/\/$/, '')}/api/ingest-scrobble`;
    targets.push('blinksunited');
    const buPromise = BU.scrobble(endpoint, bu.token, track, timestamp, account.name || account.id);
    // Piggyback both signals the server returns on each accepted scrobble, for
    // free (no extra request): the live "blinks streaming now" count AND whether a
    // newer extension build exists. update-check.js owns the toolbar badge and
    // shows the ↑ update arrow over the live count when one is pending.
    buPromise.then((data) => { noteServerVersion(data); noteLive(data); }).catch(() => {});
    jobs.push(run('blinks', buPromise));
  }

  const results = await Promise.all(jobs);
  if (kind === 'scrobble') {
    const okTargets = targets.filter((_, i) => results[i]);
    if (!jobs.length) {
      console.warn(`⚠️ Not connected to blinksunited — open the extension and connect your account.`);
    } else if (okTargets.length) {
      console.log(`✅ Scrobbled ${track_()} → ${okTargets.join(', ')}`);
      recordScrobble(account, track, okTargets, meta);
    } else {
      console.warn(`❌ Scrobble rejected for ${track_()} (see the failure line above)`);
    }
  }
}

// ---------- scrobble stats (per-account counters + recent history) ----------

const EMPTY_STATS = { total: 0, counts: {}, history: [] };

// Writes are serialized so concurrent scrobbles in one poll don't clobber
// each other's read-modify-write on the stored stats.
let statsChain = Promise.resolve();
function recordScrobble(account, track, targets, meta = {}) {
  const id = account.id;
  const label = account.name || id;
  statsChain = statsChain.then(async () => {
    const { stats = EMPTY_STATS } = await chrome.storage.local.get('stats');
    stats.total = (stats.total || 0) + 1;
    stats.counts = stats.counts || {};
    if (!stats.counts[id]) stats.counts[id] = { label, count: 0, tracks: {} };
    stats.counts[id].count += 1;
    stats.counts[id].label = label;
    // Per-track tally for this account, so the options page can break each
    // account down track-by-track (to compare against a playlist).
    stats.counts[id].tracks = stats.counts[id].tracks || {};
    const trackKey = `${track.artist} — ${track.title}`;
    const tr = stats.counts[id].tracks[trackKey] || { title: track.title, artist: track.artist, count: 0 };
    tr.count += 1;
    stats.counts[id].tracks[trackKey] = tr;
    stats.history = stats.history || [];
    stats.history.unshift({
      n: stats.total,
      t: Date.now(),
      artist: track.artist,
      title: track.title,
      account: label,
      accountId: id,
      targets,
      played: meta.playedS != null ? meta.playedS : null,
      pct: meta.pct != null ? meta.pct : null,
    });
    if (stats.history.length > 400) stats.history.length = 400;
    await chrome.storage.local.set({ stats });
  }).catch((e) => console.warn('recordScrobble failed:', e.message));
  return statsChain;
}

// Count threshold: 40s of playback — a safety margin above Spotify's 30s stream
// minimum, still well below Skipper Pro's ~64-81s skip point. A play counts once
// it has been played for 40s, once per track (the per-track guard is the
// `scrobbled` flag + trackKey). Songs shorter than 30s never count.
//
// Why not 60: paired with Skipper Pro (auto-skips every song at ~64-81s), a 60s
// bar left only a ~6s window (60s→skip) for our 30s poll to catch the song
// before it was skipped, so genuine streams were dropped (observed: 15 Skipper
// skips vs 12 of ours). 40s keeps a solid margin over Spotify's 30s stream floor
// while giving the poll a much wider window; combined with the finalize-on-skip
// safety net below, songs skipped at 70s+ (the vast majority) are always caught.
// The only softness is the occasional fast skip (64-69s), where an unlucky poll
// phase can miss one — an accepted trade for the extra conservatism of 40s.
const COUNT_THRESHOLD_S = 40;
function scrobbleThresholdMs(duration) {
  if (duration && duration > 0 && duration < 30) return Infinity;
  return COUNT_THRESHOLD_S * 1000;
}

// ---------- per-tab progress (advances a persisted record) ----------

function advance(prev, msg, now, jobs) {
  const rec = prev || { account: null, cur: null };
  if (msg.account) {
    rec.account = msg.account;
    jobs.push(ensureProfile(msg.account));
  }

  // A scrobble needs both title and artist; skip ads and artist-less items.
  const t = msg.track;
  const isAd = t && t.title && /^(advertisement|spotify|spotify ad)$/i.test(t.title.trim());
  const track = t && t.title && t.artist && !isAd ? t : null;
  if (!track) {
    if (rec.cur) rec.cur.playing = false;
    return rec;
  }

  const key = trackKey(track);
  const sameTrack = rec.cur && rec.cur.key === key;
  const domPos = typeof msg.domPos === 'number' ? msg.domPos : 0;
  const mediaPos = typeof msg.mediaPos === 'number' ? msg.mediaPos : 0;

  if (!sameTrack) {
    // Finalize the OUTGOING track before we replace it. A poll may never have
    // observed it cross the threshold if it was skipped between polls — Skipper
    // Pro skips every song at ~64-81s, and if our last poll for it landed early
    // (e.g. we first saw it late, past the lead-in window) the credited counter
    // can still be under the bar when it vanishes. Use the last REAL playhead
    // position we saw (lastDomPos) as proof of the stream: if it was still
    // playing and had already reached the threshold on screen, scrobble it now.
    // Gated on `playing` so a paused-then-changed track never counts.
    const out = rec.cur;
    if (out && !out.scrobbled && out.playing) {
      const outDur = out.track.duration || 0;
      const outThr = (outDur && outDur < 30) ? Infinity : COUNT_THRESHOLD_S;
      const reachedS = Math.max(Math.round(out.playedMs / 1000), out.lastDomPos || 0);
      if (reachedS >= outThr) {
        out.scrobbled = true;
        const pct = outDur ? Math.min(100, Math.round((reachedS / outDur) * 100)) : null;
        jobs.push(dispatch('scrobble', rec.account, out.track, out.startedAt, { playedS: reachedS, pct }));
      }
    }
    // Credit the lead-in. Polling latches onto a track mid-play, so the first
    // poll usually catches it a few seconds in (e.g. domPos=8). Those seconds
    // were genuinely played from the top, but the old code started the counter
    // at 0 and only credited advances AFTER the first poll — silently dropping
    // that lead-in. On a real 60s+ listen that loss pushed the play-time just
    // under the 60s scrobble threshold: a first song caught at 0:08 reached the
    // bar 8s "late" and could be skipped to the next track before any poll saw
    // it cross 60s, so it never scrobbled (exactly what happened to JUMP in the
    // wild). If we catch the track early in its runtime (within ~1.5 poll
    // cycles of the start), seed playedMs with the seconds already on its clock.
    // Caught later than that window we can't assume play-from-start (tab opened
    // mid-song, a seek, or a missed poll), so start at 0 — conservative, exactly
    // the old behaviour, never over-credits.
    const LEAD_IN_MAX_S = 45;
    const leadIn = (domPos > 0 && domPos <= LEAD_IN_MAX_S) ? domPos : 0;
    rec.cur = {
      key,
      track,
      startedAt: Math.floor(now / 1000) - leadIn,
      playedMs: leadIn * 1000,
      lastTs: now,
      lastDomPos: domPos,
      lastMediaPos: mediaPos,
      maxDomPos: domPos,   // furthest REAL (on-screen) position reached, for end-of-track detection
      domMoved: false,     // whether the real timer advanced this poll (recovery uses it)
      playing: true,
      nowPlayingSent: true,
      scrobbled: false,
    };
    jobs.push(dispatch('nowplaying', rec.account, track));
    return rec;
  }

  const cur = rec.cur;

  // Credit real listened time by how far the position ADVANCED, using whichever
  // source moved — the on-screen player timer (domPos, always the real track)
  // or the media element (mediaPos). This avoids trusting a "paused" flag that
  // Spotify often reports wrong, and ignores the Canvas loop (which doesn't
  // advance the real timer). Cap to wall-clock so a seek isn't counted as play.
  const wall = (now - cur.lastTs) / 1000;
  let progressed = 0;
  if (typeof cur.lastDomPos === 'number' && domPos > cur.lastDomPos) {
    progressed = domPos - cur.lastDomPos;
  } else if (typeof cur.lastMediaPos === 'number' && mediaPos > cur.lastMediaPos) {
    progressed = mediaPos - cur.lastMediaPos;
  }
  const playing = progressed > 0;
  // Did the REAL on-screen timer move? Used by the reload-recovery to confirm the
  // track actually resumed — the media element can be Spotify's Canvas loop, whose
  // clock ticks even while the real track is frozen, which otherwise made recovery
  // think a paused tab had resumed and abort before ever clicking Play.
  const domMoved = typeof cur.lastDomPos === 'number' && domPos > cur.lastDomPos;
  if (progressed > 0) cur.playedMs += Math.min(progressed, wall + 5) * 1000;

  cur.lastTs = now;
  cur.lastDomPos = domPos;
  cur.lastMediaPos = mediaPos;
  cur.maxDomPos = Math.max(cur.maxDomPos || 0, domPos);
  cur.playing = playing;
  cur.domMoved = domMoved;
  if (track.duration && !cur.track.duration) cur.track.duration = track.duration;

  if (playing && !cur.nowPlayingSent) {
    cur.nowPlayingSent = true;
    jobs.push(dispatch('nowplaying', rec.account, cur.track));
  }
  if (!cur.scrobbled && cur.playedMs >= scrobbleThresholdMs(cur.track.duration)) {
    cur.scrobbled = true;
    const playedS = Math.round(cur.playedMs / 1000);
    const dur = cur.track.duration || 0;
    const pct = dur ? Math.min(100, Math.round((playedS / dur) * 100)) : null;
    jobs.push(dispatch('scrobble', rec.account, cur.track, cur.startedAt, { playedS, pct }));
  }
  return rec;
}

// ---------- the poll ----------

// Injected into each Spotify tab's MAIN world. Self-contained (no closures):
// reads the now-playing track from mediaSession, and — only when asked — the
// tab's own Spotify account via its isolated cookies.
async function readState(needAccount) {
  function clock(sel) {
    const el = document.querySelector(sel);
    if (!el) return 0;
    const p = el.textContent.trim().split(':').map(Number);
    if (!p.length || p.some(isNaN)) return 0;
    return p.reduce((a, n) => a * 60 + n, 0);
  }

  // Pick the REAL track element, not the short looping "Canvas" visual.
  // Spotify pages can have several <video>/<audio> elements; the Canvas loop is
  // a few seconds long and often paused/stuck, which previously made played=0
  // for songs that were actually playing. Prefer a playing element with a
  // track-length duration (>30s), then any long element, then anything.
  const medias = Array.from(document.querySelectorAll('video, audio'));
  const longPlaying = medias.find((m) => !m.paused && isFinite(m.duration) && m.duration > 30);
  const anyLong = medias.find((m) => isFinite(m.duration) && m.duration > 30);
  const anyPlaying = medias.find((m) => !m.paused && (m.currentTime || 0) > 0);
  const media = longPlaying || anyLong || anyPlaying || medias[0] || null;

  const mediaPos = media ? Math.floor(media.currentTime || 0) : 0;
  const mediaDur = (media && isFinite(media.duration) && media.duration > 0) ? Math.floor(media.duration) : 0;
  // The on-screen player timer reflects the REAL track (never the Canvas loop).
  const domPos = clock('[data-testid="playback-position"]');
  const domDur = clock('[data-testid="playback-duration"]');
  const duration = domDur || mediaDur;

  // Track: prefer mediaSession, but fill any missing field from the DOM. Many
  // (free/web-player) tabs don't populate mediaSession, and Last.fm rejects a
  // scrobble with no artist, so the artist fallback matters most.
  const md = navigator.mediaSession && navigator.mediaSession.metadata;
  let title = md && md.title ? md.title : '';
  let artist = md && md.artist ? md.artist : '';
  let album = md && md.album ? md.album : '';

  const widget = document.querySelector('[data-testid="now-playing-widget"]');
  if (!title) {
    const t = document.querySelector('[data-testid="context-item-link"]')
      || document.querySelector('[data-testid="context-item-info-title"]');
    if (t) title = (t.textContent || '').trim();
  }
  if (!artist) {
    // Artist links are language-independent (the name text, not "by"/"di").
    const scope = widget || document;
    const links = Array.from(scope.querySelectorAll('a[href*="/artist/"]'))
      .map((a) => (a.textContent || '').trim()).filter(Boolean);
    if (links.length) {
      artist = Array.from(new Set(links)).join(', ');
    } else {
      const a = document.querySelector('[data-testid="context-item-info-artist"]')
        || document.querySelector('[data-testid="context-item-info-subtitles"]');
      if (a) artist = (a.textContent || '').trim();
    }
  }

  const track = title ? { title, artist, album, duration } : null;

  // End-of-playlist vs stuck-tab signals. A finished playlist and a frozen tab
  // both stop advancing the position, so the watchdog needs to tell them apart:
  // only a genuine freeze should be reloaded+restarted; a playlist that ran to
  // its end must be LEFT IDLE (not looped back to the top).
  //  - paused      : the bottom play/pause control shows "Play" (localized) → not playing.
  //  - nextDisabled: skip-forward has no next track → nothing left in this context.
  //  - atEnd       : the current track reached its end (media ended, or the timer
  //                  is within 2s of the duration).
  const playRe2 = /play|riprod|reprodu|lectur|abspiel/;
  const ppBtn = document.querySelector('[data-testid="control-button-playpause"]');
  const ppLbl2 = ((ppBtn && ppBtn.getAttribute('aria-label')) || '').toLowerCase();
  const paused = ppBtn ? playRe2.test(ppLbl2) : (media ? !!media.paused : false);
  const nextBtn = document.querySelector('[data-testid="control-button-skip-forward"]');
  const nextDisabled = !!(nextBtn && (nextBtn.disabled || nextBtn.getAttribute('aria-disabled') === 'true'));
  const atEnd = !!(media && media.ended)
    || (domDur > 0 && domPos > 0 && domPos >= domDur - 2)
    || (mediaDur > 0 && mediaPos > 0 && mediaPos >= mediaDur - 2);
  // Best-effort name of the CURRENTLY PLAYING context, for the "completed" label.
  // Scoped to the now-playing widget so we don't grab a random sidebar playlist.
  let playlistName = '';
  try {
    const npCtx = document.querySelector('[data-testid="now-playing-widget"] a[href*="/playlist/"]')
      || document.querySelector('[data-testid="now-playing-widget"] a[href*="/album/"]');
    if (npCtx) playlistName = (npCtx.textContent || '').trim();
  } catch (e) { /* label is optional */ }

  // Spotify's React error boundary: the web player crashes a view into a
  // "Something went wrong — Try reloading the page" dialog (usually a
  // ChunkLoadError — a JS bundle failed to load). The app SHELL survives (left
  // nav + bottom bar stay), so this isn't caught by the "no player" heuristics;
  // we detect it from the dialog's own text so the watchdog can reload the tab
  // even if it never started playing. Require BOTH the error heading AND the
  // reload action (localized) so a page merely containing the word "reload"
  // can't trip it.
  let errorBoundary = false;
  try {
    // Primary signal: a real ChunkLoadError was caught by the content-script hook
    // (window.__buChunkError timestamp). This is language-independent and fires
    // even when the page is too broken to render the dialog text. Treat it as live
    // for 2 minutes; it's re-stamped on every new crash.
    const chunkErrAt = (typeof window.__buChunkError === 'number') ? window.__buChunkError : 0;
    const recentChunkErr = chunkErrAt && (Date.now() - chunkErrAt < 120000);
    // Fallback: scrape the dialog text (covers a crash that didn't surface as a
    // catchable ChunkLoadError), across a few locales.
    const bt = (document.body && document.body.innerText || '');
    const reHead = /something went wrong|something’s not right|qualcosa è andato storto|si è verificato un (errore|problema)|algo salió mal|algo deu errado|une erreur|etwas ist schiefgelaufen|etwas ist schief/i;
    const reAction = /try reloading|reload page|ricarica la pagina|prova a ricaricare|vuelve a cargar|volver a cargar|recarregar|recharger|neu laden|erneut laden/i;
    errorBoundary = !!recentChunkErr || (reHead.test(bt) && reAction.test(bt));
  } catch (e) { /* detection is best-effort */ }

  // Account detection is DOM-ONLY — no network. Earlier builds called
  // open.spotify.com/get_access_token and api.spotify.com/v1/me to fetch a nice
  // display_name, but get_access_token requests the same transport token the
  // web player uses to authorize DRM/playback. Hitting it every poll (and
  // indefinitely whenever the account never resolved) added token-request
  // pressure on the account and could get Spotify to throttle license grants —
  // showing up as 403s on /v1/audio/license and "Spotify can't play this right
  // now" skips. We only need a stable per-tab label to scrobble, and the
  // user-widget name gives that with zero requests.
  // Per-tab account label from the user widget. NOTE: we deliberately do NOT
  // scrape /user/ links from the page for a "unique handle" — the only such link
  // on a playlist page is the PLAYLIST AUTHOR, identical across every tab, which
  // would merge all accounts into one. The current account's own id isn't exposed
  // as a link (the widget is a button), so a correct unique id needs a one-time
  // network lookup, which is intentionally not done here.
  // Resolve a stable per-tab account label, DOM-only. The avatar image's `alt` is
  // the real display name, so it's tried FIRST; the bare textContent of the widget
  // (often just the avatar initial "D", or a stray "Update available" pill) is a
  // last resort. Junk strings are rejected outright so they never become an
  // identity, and a real (multi-char) name always beats a single-letter initial.
  // If only junk is present we return null and retry next poll rather than latch it.
  let account = null;
  if (needAccount) {
    const junkRe = /^(update available|what'?s? new|upgrade|install( app)?|get( the)? app|download|premium|account|profile|log ?in|sign ?up|menu|user|new)$/i;
    const strip = (s) => (s || '').replace(/^\s*(account|profile)[\s,:–—-]+/i, '').trim();
    const cand = [];
    const add = (v) => { const s = strip(v); if (s) cand.push(s); };
    // Highest-confidence first: the avatar's alt text = the display name.
    add((document.querySelector('img[data-testid="user-widget-avatar"]') || {}).alt);
    add((document.querySelector('button[data-testid="user-widget-link"] img') || {}).alt);
    add((document.querySelector('figure[data-testid="user-widget-avatar"] img') || {}).alt);
    const btn = document.querySelector('button[data-testid="user-widget-link"]') || document.querySelector('[data-testid="user-widget-link"]');
    if (btn) add(btn.getAttribute('aria-label'));
    // Text nodes last — this is where the bare initial / "Update available" leak in.
    add((document.querySelector('[data-testid="user-widget-name"]') || {}).textContent);
    if (btn) add(btn.textContent);

    const clean = cand.filter((s) => !junkRe.test(s));
    // First clean candidate with ≥2 non-space chars (a real name), else the first
    // clean one (a lone initial — best we can do without a network lookup).
    const chosen = clean.find((s) => s.replace(/\s+/g, '').length >= 2) || clean[0] || null;
    if (chosen) account = { id: `name:${chosen.toLowerCase()}`, name: chosen };
  }

  // Best-effort playlist row index of the track that's currently playing, so we
  // can resume EXACTLY there after a reload even when the playlist has duplicate
  // tracks (title alone can't disambiguate). Spotify tags each rendered row with
  // a true aria-rowindex even in its virtualized list. The playing row is the
  // one whose in-row control shows "Pause" (all other rows say "Play <track>").
  let rowIndex = 0;
  try {
    const pauseRe = /pause|pausa|mettre en pause|anhalten|pausar/i;
    for (const r of document.querySelectorAll('[role="row"][aria-rowindex]')) {
      let hit = false;
      for (const b of r.querySelectorAll('button[aria-label]')) {
        if (pauseRe.test(b.getAttribute('aria-label') || '')) { hit = true; break; }
      }
      if (hit) { rowIndex = parseInt(r.getAttribute('aria-rowindex'), 10) || 0; break; }
    }
  } catch (e) { /* index is best-effort; title match is the fallback */ }

  // Row index of the CURRENT track by TITLE (works even when paused/parked, when
  // no row shows "Pause"). Lets the watchdog tell an end-of-playlist wrap (Spotify
  // parks TRACK 1 at 0:00) from a mid-playlist song stuck at 0:00 (a much higher
  // row). Spotify's tracklist is 1-based with a header, so track 1 ≈ rowindex 2.
  let curRowIndex = rowIndex;
  if (!curRowIndex && title) {
    try {
      const want = title.trim().toLowerCase();
      for (const r of document.querySelectorAll('[role="row"][aria-rowindex]')) {
        const link = r.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]');
        const rt = link && (link.textContent || '').trim().toLowerCase();
        if (rt && rt === want) { curRowIndex = parseInt(r.getAttribute('aria-rowindex'), 10) || 0; break; }
      }
    } catch (e) { /* best-effort */ }
  }

  return { account, track, domPos, mediaPos, duration, rowIndex, curRowIndex, paused, nextDisabled, atEnd, playlistName, errorBoundary };
}

// Injected after a stuck-tab reload to resume playback hands-free — this is the
// "capture and resume" recovery. We PREFER to resume the track Spotify restored
// in the player bar (bottom play/pause showing "Play"): pressing it continues
// the playlist IN ORDER from where the tab froze, instead of restarting from the
// top. Spotify restores that bar from its own (localStorage) session, so this
// works whenever storage is healthy. Only if the bar never comes back — e.g. an
// in-memory-storage tab that loses it on reload — do we fall back, after a
// couple of attempts, to the playlist's top Play button (a fresh restart).
// `attempt` is the resume-try count so early tries wait for the bar to reappear
// before giving up on resuming. Only called on a tab we just reloaded.
async function resumePlay(attempt, resume) {
  const q = (s) => document.querySelector(s);
  const norm = (s) => (s || '').trim().toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const adRe = /advertis|pubblicit|publicidad|publicidade|anuncio|anúncio|publicit|werbung|reklam/i;
  const playRe = /play|riprod|reprodu|lectur|abspiel/;
  const wantTitle = resume && resume.title ? norm(resume.title) : '';
  const wantIndex = resume && resume.rowIndex ? resume.rowIndex : 0;

  // 1) If Spotify happened to restore the player bar, just resume it (fastest,
  //    keeps our place). Often the bar is empty after an ad-freeze reload, so
  //    this usually falls through to the row search below.
  const pp = q('[data-testid="control-button-playpause"]');
  const widget = q('[data-testid="now-playing-widget"]');
  const barEl = widget && (widget.querySelector('[data-testid="context-item-link"]') || widget.querySelector('a[href*="/track/"]'));
  const barTitle = (barEl && barEl.textContent || '').trim();
  const ppLbl = ((pp && pp.getAttribute('aria-label')) || '').toLowerCase();
  if (pp && barTitle && !adRe.test(barTitle) && playRe.test(ppLbl)) {
    pp.click();
    return { clicked: 'resume-bar', track: barTitle };
  }

  // 2) Self-capture resume: click the saved track's row so the playlist keeps
  //    going IN ORDER from where it froze. Prefer the exact aria-rowindex (so
  //    duplicate tracks resolve correctly); fall back to the first title match.
  //    The tracklist is virtualized, so scroll it until the row renders.
  const rowByIndex = () => (wantIndex ? q('[role="row"][aria-rowindex="' + wantIndex + '"]') : null);
  const rowByTitle = () => (wantTitle ? Array.from(document.querySelectorAll('[role="row"]')).find((r) => {
    const l = r.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]');
    return l && norm(l.textContent) === wantTitle;
  }) : null);

  if (wantTitle || wantIndex) {
    const scroller = q('[data-overlayscrollbars-viewport]') || q('.main-view-container__scroll-node') || document.scrollingElement || document.body;
    let row = rowByIndex() || rowByTitle();
    for (let i = 0; i < 16 && !row; i++) {
      if (scroller && scroller.scrollBy) scroller.scrollBy(0, 900);
      await sleep(150);
      row = rowByIndex() || rowByTitle();
    }
    if (row) {
      row.scrollIntoView({ block: 'center' });
      await sleep(140);
      const btn = row.querySelector('[data-testid="tracklist-play-button"]')
        || Array.from(row.querySelectorAll('button')).find((b) => playRe.test((b.getAttribute('aria-label') || '').toLowerCase()));
      if (btn) { btn.click(); return { clicked: 'resume-row', track: resume && resume.title, idx: wantIndex }; }
      // No per-row button found — double-clicking a row plays from there.
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
      return { clicked: 'resume-row-dblclick', track: resume && resume.title, idx: wantIndex };
    }
  }

  // 3) Couldn't resume in place. After a couple of tries (or if we never had a
  //    saved position — e.g. a tab that only ever saw ads), restart from the top.
  if (attempt >= 2 || !wantTitle) {
    const ctx = q('[data-testid="action-bar-row"] [data-testid="play-button"]') || q('[data-testid="play-button"]');
    if (ctx) { ctx.click(); return { clicked: 'context-restart', label: ctx.getAttribute('aria-label') || '' }; }
  }
  return { clicked: null, waiting: true, attempt };
}

// Stuck-tab watchdog: Spotify-Free ad freezes (and hung players) leave a tab
// where the position never advances and play/pause won't recover it — only a
// reload does. If a tab hasn't advanced for STUCK_LIMIT consecutive polls
// (~2 min, well past a normal 30–60s ad break so we don't reload mid-ad), we
// reload it and then click Play to resume, self-healing unattended farming.
const STUCK_LIMIT = 4;   // polls with no position advance before we reload
const RESUME_MAX  = 6;   // resume-click attempts after a reload before giving up

// Progressive backoff between reload ATTEMPTS for a tab that keeps failing to
// recover. A normal stall recovers on the first reload; but during a network
// outage (Spotify CDN unreachable) a reload can't succeed, so without a backoff
// the watchdog would re-reload every ~2 min for the whole outage — noisy, and
// repeatedly yanking a tab mid-load actually makes it HARDER to reconnect once
// the network returns. After each failed reload we wait longer before the next:
// first retry at the usual ~2 min, then 5, 10, capped at 15. The counter resets
// to 0 the instant the tab plays again, so a one-off stall is unaffected.
const RELOAD_BACKOFF_MS = [0, 120000, 300000, 600000, 900000]; // extra wait by consecutive fails
function reloadBackoffMs(fails) {
  return RELOAD_BACKOFF_MS[Math.min(fails || 0, RELOAD_BACKOFF_MS.length - 1)];
}

// True when a tab is showing a Spotify ad (localized). We watch ad-parked tabs
// for freezes too, not just tabs that have played a song — a tab that opens
// straight into a frozen ad never establishes a `cur`, so without this it would
// be invisible to the watchdog and sit stuck forever.
function looksLikeAd(track) {
  const t = ((track && track.title) || '').toLowerCase();
  const a = ((track && track.artist) || '').toLowerCase();
  // en/it/es/pt/fr/de ad labels, plus the "N of M" / "N di M" counter Spotify
  // puts in the artist slot during an ad break.
  return /advertis|pubblicit|publicidad|publicidade|anuncio|anúncio|publicit|werbung|reklam/.test(t + ' ' + a)
      || /\b\d+\s*(?:of|di|de|von)\s*\d+\b/.test(a);
}

// A single unresponsive tab must never hang the whole poll. `executeScript`
// against a tab that is network-dead, mid-reload, or showing a Chrome error
// page can block indefinitely (no built-in timeout) — and because one such
// call sits inside the shared poll, it stalls EVERY other tab behind it. That's
// what produced multi-minute "[poll] skipped — previous run still in progress"
// bursts: while one call hung, no other tab was read or scrobbled, and the
// stuck-watchdog couldn't even advance its freeze counter (it only ticks on a
// completed poll), so genuinely frozen tabs were never reloaded. Racing every
// injection against a timeout bounds a bad tab's cost to READ_TIMEOUT_MS.
const READ_TIMEOUT_MS = 7000;   // per-tab state read
const RESUME_TIMEOUT_MS = 9000; // per-tab post-reload resume click
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

let polling = false;

async function poll() {
  // Prevent overlapping runs: a slow poll must not race a second one on the
  // shared pbState, which caused the same track to scrobble repeatedly.
  if (polling) { console.log('[poll] skipped — previous run still in progress'); return; }
  polling = true;
  try {
    await pollOnce();
  } finally {
    polling = false;
  }
  // Keep the toolbar badge honest between scrobbles: update-check.js shows the ↑
  // arrow when a newer build exists, otherwise the live count, otherwise clears it
  // once the count goes stale (streaming stopped) or after a worker restart.
  try { await refreshBadge(); } catch (e) { /* badge is best-effort */ }
}

async function pollOnce() {
  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: 'https://open.spotify.com/*' });
  } catch (e) { return; }

  const { pbState = {} } = await chrome.storage.session.get('pbState');
  const now = Date.now();
  const alive = new Set();
  const jobs = [];

  console.log(`[poll] ${tabs.length} Spotify tab(s)`);

  // Read every tab in PARALLEL, each capped by a timeout. Sequential reads let a
  // single hung tab block all the ones behind it; reading concurrently makes the
  // read phase cost ~the slowest tab (bounded by READ_TIMEOUT_MS), not the sum,
  // so one network-dead tab can't starve the rest or the watchdog.
  const reads = await Promise.all(tabs.map(async (tab) => {
    const prev = pbState[tab.id] || null;
    const needAccount = !(prev && prev.account);
    try {
      const inj = await withTimeout(chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: readState,
        args: [needAccount],
      }), READ_TIMEOUT_MS, `read ${tab.id}`);
      return { tab, result: inj && inj[0] ? inj[0].result : null, error: null };
    } catch (e) {
      return { tab, result: null, error: e.message };
    }
  }));

  // Process results SEQUENTIALLY so pbState mutation + logging stay single-file
  // and in tab order (no change to the scrobble/watchdog logic itself).
  for (const { tab, result, error } of reads) {
    alive.add(String(tab.id));
    if (error) {
      console.log(`[poll] tab ${tab.id}: unreadable (${error}) — loading/discarded/frozen`);
      // A tab that has gone to a Chrome error page / crashed frame stays
      // unreadable forever (executeScript keeps throwing) and would never be
      // recovered by the watchdog below, which only runs on a readable tab. If a
      // tab that HAS played before goes unreadable for STUCK_LIMIT straight polls,
      // reload it once (then wait — the reloadedAt guard stops a reload loop while
      // it comes back or stays down). A brief unreadable blip during a normal
      // reload won't reach the threshold.
      const rec = pbState[tab.id];
      if (rec) {
        rec.recover = rec.recover || { stuck: 0, reloadedAt: 0, resumeTries: 0 };
        if (!rec.recover.reloadedAt) {
          rec.recover.unreadable = (rec.recover.unreadable || 0) + 1;
          const backoff = reloadBackoffMs(rec.recover.fails);
          const backoffOk = now - (rec.recover.lastTriedAt || 0) >= backoff;
          if (rec.recover.unreadable >= STUCK_LIMIT && backoffOk) {
            const hard = (rec.recover.fails || 0) >= 1;   // escalate to a cache-bypassing reload once a soft one failed
            console.warn(`[recover] tab ${tab.id} unreadable ${rec.recover.unreadable} polls (error page / crashed frame) — ${hard ? 'HARD ' : ''}reloading`
              + `${rec.recover.fails ? ` (attempt ${rec.recover.fails + 1})` : ''}`
              + `${rec.lastSong ? ` (will resume "${rec.lastSong.title}"${rec.lastSong.rowIndex ? ` @row ${rec.lastSong.rowIndex}` : ''})` : ''}.`);
            rec.recover.unreadable = 0;
            rec.recover.reloadedAt = now;
            rec.recover.resumeTries = 0;
            rec.recover.lastTriedAt = now;
            rec.recover.fails = (rec.recover.fails || 0) + 1;   // backs off the NEXT reload if this one fails
            rec.recover.resume = rec.lastSong || null;
            jobs.push(withTimeout(chrome.tabs.reload(tab.id, { bypassCache: hard }), RESUME_TIMEOUT_MS, `reload ${tab.id}`).catch(() => {}));
          } else if (rec.recover.unreadable >= STUCK_LIMIT && !backoffOk) {
            rec.recover.unreadable = STUCK_LIMIT;   // armed; waiting out the backoff
          }
        }
      }
      continue;
    }
    if (!result) continue;
    const prev = pbState[tab.id] || null;
    const acct = (result.account && result.account.name) || (prev && prev.account && prev.account.name) || '?';
    pbState[tab.id] = advance(prev, result, now, jobs);
    const c = pbState[tab.id].cur;
    const tr = result.track || {};
    console.log(`[poll] tab ${tab.id}: acct=${acct} track="${tr.title || '—'}" artist="${tr.artist || '—'}" `
      + `domPos=${result.domPos}s mediaPos=${result.mediaPos}s playing=${c ? c.playing : false} `
      + `played=${c ? Math.round(c.playedMs / 1000) : 0}s${c && c.scrobbled ? ' [scrobbled]' : ''}`
      + ` maxDom=${c ? (c.maxDomPos || 0) : 0}s row=${result.curRowIndex || 0}`);

    // ---- stuck-tab watchdog (auto-recover frozen ad / hung player) ----
    const rec = pbState[tab.id];
    rec.recover = rec.recover || { stuck: 0, reloadedAt: 0, resumeTries: 0 };
    rec.recover.unreadable = 0;   // tab read fine → clear any unreadable streak
    // Remember the last REAL song (+ its playlist row index) this tab showed, so
    // that after a reload we can resume from there instead of the top. Ads are
    // skipped so we never try to "resume" an ad.
    if (tr.title && !looksLikeAd(tr)) {
      rec.lastSong = { title: tr.title, artist: tr.artist || '', rowIndex: result.rowIndex || 0 };
    }
    const advancing = !!(c && c.playing);

    // Once this tab has actually played (any track advanced), remember it — that's
    // what tells a playlist that RAN then ended apart from a fresh tab that just
    // needs a Play click. (Set on "advanced", not "scrobbled": at end-of-playlist
    // the last track scrobbles during the transition, so its scrobble flag isn't on
    // the current track by the time the next one parks.)
    if (advancing) rec.playedSomething = true;
    // Real playback → recovery succeeded (or never needed): clear the reload
    // backoff so the next stall starts fresh at the short interval.
    if (advancing) { rec.recover.fails = 0; rec.recover.lastTriedAt = 0; rec.recover.errStreak = 0; }
    if (!result.errorBoundary) rec.recover.errStreak = 0;   // only a live crash screen accrues
    // Playback resumed → clear any "completed" flag so a new playlist re-arms.
    if (advancing && rec.completed) { rec.completed = null; rec.parkedStreak = 0; }

    // ---- did the PLAYLIST end? ----
    // Determined from the REAL on-screen timer only (domPos / maxDomPos), never the
    // media element — a paused tab's picked <video>/<audio> is often Spotify's short
    // "Canvas" loop, whose .ended / duration are meaningless.
    //
    // At end-of-playlist (repeat off) Spotify rolls the context over and PARKS a
    // fresh track at 0:00 — the current track is loaded but its real timer never
    // moved (maxDom=0, not advancing), confirmed over TWO polls (so a track merely
    // slow to start isn't mistaken for finished) and only on a tab that HAS played.
    //
    // BUT a mid-playlist song that fails to load (Spotify playback error) parks at
    // 0:00 the SAME way — and that one must be RELOADED, not left idle. The two are
    // told apart by WHICH track it is: end-of-playlist wraps to TRACK 1, a stuck
    // song is a middle track. Spotify's tracklist is 1-based with a header, so
    // track 1 ≈ rowindex 2; a known higher rowindex means a stuck mid-playlist song
    // → fall through to the watchdog, which reloads + resumes it. rowindex 0 means
    // we couldn't read the row (rare — Spotify scrolls the active row into view);
    // we then treat it as end-of-playlist to avoid ever restarting a whole playlist.
    const maxDom = (c && c.maxDomPos) || 0;
    const parkedAtZero = !!c && !advancing && maxDom <= 3;
    rec.parkedStreak = parkedAtZero ? (rec.parkedStreak || 0) + 1 : 0;
    const curRow = (result.curRowIndex || 0);
    const looksLikeFirstTrack = curRow <= 2;   // 0 = unknown, 1/2 = first track
    const finished = !!rec.playedSomething && parkedAtZero && rec.parkedStreak >= 2 && looksLikeFirstTrack;

    // Recovery only ever resumes the EXACT track it reloaded. If the tab is now on
    // a different track, the context moved on (advanced, or wrapped to track 1 at
    // end-of-playlist) — recovery must bail so it never restarts the playlist; the
    // end-of-playlist detector below then leaves a wrapped/parked track idle.
    const resumeTitle = rec.recover.resume && rec.recover.resume.title
      ? String(rec.recover.resume.title).toLowerCase() : '';
    const onResumeTrack = !resumeTitle || !!(c && c.track && String(c.track.title).toLowerCase() === resumeTitle);

    if (rec.recover.reloadedAt) {
      // We recently reloaded this tab — keep clicking Play until it plays again.
      // Success = the REAL timer moved (c.domMoved). We do NOT accept a bare media-
      // clock tick (a Canvas-loop tick used to falsely clear recovery before Play
      // was clicked). Bailing on a different track (below) covers the "resumed onto
      // a new song" case without re-clicking an already-playing track.
      if (result.errorBoundary) {
        // The reload produced ANOTHER "Something went wrong" crash. Don't click
        // resume (nothing to resume) and don't mistake it for "context moved" —
        // hand it back to the error-boundary handler next poll, keeping the
        // backoff counter intact so repeated crashes space out.
        rec.recover.reloadedAt = 0; rec.recover.resumeTries = 0;
      } else if (c && c.domMoved) {
        rec.recover.reloadedAt = 0; rec.recover.resumeTries = 0;
        rec.recover.fails = 0; rec.recover.lastTriedAt = 0;   // recovered → reset backoff
      } else if (!onResumeTrack) {
        // Context moved off the track we were resuming → stop; don't restart it.
        console.log(`[recover] tab ${tab.id}: context moved to "${c && c.track ? c.track.title : '—'}" — stopping recovery (won't restart playlist).`);
        rec.recover.reloadedAt = 0; rec.recover.resumeTries = 0;
        rec.recover.fails = 0; rec.recover.lastTriedAt = 0;   // moved on, not a failure → reset backoff
      } else if (now - rec.recover.reloadedAt > 4000 && rec.recover.resumeTries < RESUME_MAX) {
        rec.recover.resumeTries += 1;
        const n = rec.recover.resumeTries;
        jobs.push(withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: resumePlay, args: [n, rec.recover.resume || null] }), RESUME_TIMEOUT_MS, `resume ${tab.id}`)
          .then((r) => console.log(`[recover] tab ${tab.id}: resume try #${n} →`, r && r[0] && r[0].result))
          .catch(() => {}));
      } else if (rec.recover.resumeTries >= RESUME_MAX) {
        console.warn(`[recover] tab ${tab.id}: couldn't auto-resume after reload — autoplay may be blocked; click Play once to prime it.`);
        rec.recover.reloadedAt = 0;
      }
      rec.recover.stuck = 0;
    } else if (result.errorBoundary && !advancing) {
      // Spotify crashed this view to its "Something went wrong" screen (e.g. a
      // ChunkLoadError). The app shell survives so the normal "frozen" path only
      // catches it if the tab had already played; this catches it either way —
      // including a tab that loaded straight into the error. Confirm over 2 polls
      // (so a momentary crash mid-navigation isn't over-eagerly reloaded), then
      // reload, gated by the same backoff as any other failing tab.
      rec.recover.errStreak = (rec.recover.errStreak || 0) + 1;
      const backoff = reloadBackoffMs(rec.recover.fails);
      const backoffOk = now - (rec.recover.lastTriedAt || 0) >= backoff;
      if (rec.recover.errStreak >= 2 && backoffOk) {
        console.warn(`[recover] tab ${tab.id} (acct=${acct}) crashed ("Something went wrong") — HARD reloading (bypass cache)`
          + `${rec.recover.fails ? ` (attempt ${rec.recover.fails + 1})` : ''}`
          + `${rec.lastSong ? ` (will resume "${rec.lastSong.title}"${rec.lastSong.rowIndex ? ` @row ${rec.lastSong.rowIndex}` : ''})` : ''}.`);
        rec.recover.errStreak = 0;
        rec.recover.reloadedAt = now;
        rec.recover.resumeTries = 0;
        rec.recover.lastTriedAt = now;
        rec.recover.fails = (rec.recover.fails || 0) + 1;
        rec.recover.resume = rec.lastSong || null;
        // A ChunkLoadError means the cached web-player bundle points at chunk
        // files a newer Spotify deploy has removed — a NORMAL reload reuses that
        // stale bundle and crashes the same way (an endless loop). bypassCache
        // forces fresh HTML + fresh chunk hashes, which is the actual fix.
        jobs.push(withTimeout(chrome.tabs.reload(tab.id, { bypassCache: true }), RESUME_TIMEOUT_MS, `reload ${tab.id}`).catch(() => {}));
      }
      rec.recover.stuck = 0;
    } else if (finished) {
      // Playlist is over — leave the tab idle. Record it once (for the popup's
      // "completed" marker) and reset the freeze counter so the watchdog never
      // reloads a tab that simply finished.
      if (!rec.completed) {
        rec.completed = { playlist: result.playlistName || '', at: now };
        console.log(`[complete] tab ${tab.id} (acct=${acct}) playlist finished`
          + `${result.playlistName ? ` ("${result.playlistName}")` : ''} — leaving idle (no restart).`);
      }
      rec.recover.stuck = 0;
    } else if ((c || looksLikeAd(result.track)) && !advancing) {
      // Watch tabs that have played a song (c exists) OR are parked on an ad —
      // a tab that opened straight into a frozen ad has no `cur`, so the `c`-only
      // guard used to ignore it forever. A truly idle non-ad tab is still left
      // alone. Normal 30–60s ad breaks won't reach STUCK_LIMIT, so we only fire
      // on a genuine multi-minute freeze.
      rec.recover.stuck += 1;
      const backoff = reloadBackoffMs(rec.recover.fails);
      const backoffOk = now - (rec.recover.lastTriedAt || 0) >= backoff;
      if (rec.recover.stuck >= STUCK_LIMIT && backoffOk) {
        const hard = (rec.recover.fails || 0) >= 1;   // escalate to a cache-bypassing reload once a soft one failed
        console.warn(`[recover] tab ${tab.id} (acct=${acct}) frozen ${rec.recover.stuck} polls — ${hard ? 'HARD ' : ''}reloading to unstick`
          + `${rec.recover.fails ? ` (attempt ${rec.recover.fails + 1})` : ''}`
          + `${rec.lastSong ? ` (will resume "${rec.lastSong.title}"${rec.lastSong.rowIndex ? ` @row ${rec.lastSong.rowIndex}` : ''})` : ''}.`);
        rec.recover.stuck = 0;
        rec.recover.reloadedAt = now;
        rec.recover.resumeTries = 0;
        rec.recover.lastTriedAt = now;
        rec.recover.fails = (rec.recover.fails || 0) + 1;   // backs off the NEXT reload if this one fails
        rec.recover.resume = rec.lastSong || null;   // snapshot position for post-reload resume
        jobs.push(withTimeout(chrome.tabs.reload(tab.id, { bypassCache: hard }), RESUME_TIMEOUT_MS, `reload ${tab.id}`).catch(() => {}));
      } else if (rec.recover.stuck >= STUCK_LIMIT && !backoffOk) {
        // Armed, but still backing off after repeated failures — wait, don't spam.
        rec.recover.stuck = STUCK_LIMIT;   // hold at the threshold
      }
    } else {
      rec.recover.stuck = 0;
    }
  }

  for (const id of Object.keys(pbState)) if (!alive.has(id)) delete pbState[id];

  await chrome.storage.session.set({ pbState });
  await Promise.all(jobs);
}

function ensureAlarm() {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: POLL_MINUTES });
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();

chrome.alarms.onAlarm.addListener((a) => { if (a.name === POLL_ALARM) poll(); });

// ---------- message router (options page) ----------

async function saveConnection(profileId, svc, value) {
  const { settings, profiles } = await getStore();
  if (profileId === DEFAULT_ACCT) {
    settings.defaults[svc] = value;
    await chrome.storage.local.set({ settings });
  } else {
    const p = profiles[profileId];
    if (!p) throw new Error('Profile no longer exists.');
    p[svc] = value;
    await setProfiles(profiles);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'getState':
          sendResponse(await getStore());
          break;

        case 'getStats': {
          const { stats = EMPTY_STATS } = await chrome.storage.local.get('stats');
          // Attach live per-account playback state so the popup can show, per
          // account, whether it's still playing, finished (idle), or stopped —
          // and WHERE it stopped (track + position) — so a finished playlist can
          // be told from a tab that stalled and didn't restart.
          const { pbState = {} } = await chrome.storage.session.get('pbState');
          const rank = { playing: 3, stopped: 2, completed: 1, idle: 0 };
          const status = {};
          for (const rec of Object.values(pbState)) {
            const id = rec && rec.account && rec.account.id;
            if (!id) continue;
            const cur = rec.cur;
            let state = 'idle';
            if (cur && cur.playing) state = 'playing';
            else if (rec.completed) state = 'completed';
            else if (cur) state = 'stopped';
            const cand = {
              state,
              track: cur && cur.track ? cur.track.title : '',
              artist: cur && cur.track ? cur.track.artist : '',
              pos: cur ? (cur.lastDomPos || 0) : 0,
              dur: cur && cur.track ? (cur.track.duration || 0) : 0,
              playlist: rec.completed ? (rec.completed.playlist || '') : '',
            };
            const prev = status[id];
            if (!prev || rank[state] >= rank[prev.state]) status[id] = cand;
          }
          // Back-compat map for the ✓ chip marker.
          const states = {}; const completedPlaylists = {};
          for (const [id, s] of Object.entries(status)) {
            states[id] = s.state;
            if (s.state === 'completed' && s.playlist) completedPlaylists[id] = s.playlist;
          }
          sendResponse({ ...stats, states, completedPlaylists, status });
          break;
        }

        case 'clearStats':
          await chrome.storage.local.set({ stats: { total: 0, counts: {}, history: [] } });
          sendResponse({ ok: true });
          break;

        case 'saveBlinks': {
          const { settings } = await getStore();
          const site = (msg.site || DEFAULT_SETTINGS.blinks.site).trim().replace(/\/$/, '');
          settings.blinks = { site, token: (msg.token || '').trim(), enabled: !!msg.enabled };
          await chrome.storage.local.set({ settings });
          let check = { valid: null };
          if (settings.blinks.enabled && settings.blinks.token) {
            check = await BU.validateToken(`${site}/api/ingest-scrobble`, settings.blinks.token);
          }
          sendResponse({ ok: true, check, site });
          break;
        }

        case 'toggleProfile': {
          const { profiles } = await getStore();
          const p = profiles[msg.profileId];
          if (p) { p.enabled = msg.enabled; await setProfiles(profiles); }
          sendResponse({ ok: true });
          break;
        }

        case 'removeProfile': {
          const { profiles } = await getStore();
          delete profiles[msg.profileId];
          await setProfiles(profiles);
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  })();
  return true;
});
