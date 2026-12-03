/* UPDATE CHECK — "there is a newer build, go and get it".
 *
 * WHY THIS EXISTS. This extension is installed unpacked (Load unpacked from a
 * folder), and Chrome never auto-updates those. A self-hosted `update_url` is
 * not honoured for ordinary installs on Windows or macOS either, so short of
 * publishing to the Chrome Web Store there is no mechanism that updates a fan
 * silently. The only remaining option is to TELL them, and the only channel
 * that reaches an installed extension is a request it already makes.
 *
 * SO IT COSTS NOTHING. blinks.js POSTs every scrobble to /api/ingest-scrobble
 * already; the server answers with `ext: { latest, url }` and this module
 * compares that against our own manifest. No polling, no alarm, no extra host
 * permission, no `notifications` permission — the badge comes from the
 * `action` the manifest already declares.
 *
 * WHAT A FAN SEES: an arrow on the toolbar icon, and a bar across the top of
 * the popup with a link. Deliberately not a desktop notification: this is not
 * urgent enough to interrupt anyone, and `notifications` would be a new
 * permission to grant.
 *
 * THE LIMIT, WHICH IS REAL: a build that does not contain this file cannot
 * learn anything. Whatever is installed before this ships has to be told
 * through the website instead. From this version on, the extension announces
 * itself.
 */

const STORE_KEY = 'buUpdate';
const STORE_LIVE = 'buLive';
// The live count is a pulse: if no fresh reading arrives for this long (the fan
// stopped streaming, or went offline), the number is dropped from the badge.
const LIVE_STALE_MS = 6 * 60 * 1000;

// Dotted numeric compare. Returns >0 if a is newer than b.
// Not a general semver implementation on purpose: these versions are plain
// dotted numbers, and a string compare would rank "1.5.10" BELOW "1.5.9",
// which is the one mistake this function exists to avoid.
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export function currentVersion() {
  try { return chrome.runtime.getManifest().version; } catch (e) { return '0.0.0'; }
}

async function setBadgeRaw(text, color) {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    if (text) await chrome.action.setBadgeBackgroundColor({ color: color || '#ff0066' });
  } catch (e) { /* no action surface (or called too early) — the popup bar still shows */ }
}

// ONE owner of the toolbar badge, so the update arrow and the live count can't
// fight over it. A pending update wins — it is rare and actionable; otherwise
// show the live "blinks streaming now" count; otherwise clear it.
export async function refreshBadge() {
  const up = await pendingUpdate();
  if (up) { await setBadgeRaw('↑', '#ff0066'); return; }   // ↑ = update available
  let live = null;
  try { live = (await chrome.storage.local.get(STORE_LIVE))[STORE_LIVE]; } catch (e) { /* no storage */ }
  if (live && live.count > 0 && (Date.now() - (live.at || 0)) < LIVE_STALE_MS) {
    await setBadgeRaw(live.count > 999 ? '999+' : String(live.count), '#1DB954');   // green = activity
    return;
  }
  await setBadgeRaw('', '#1DB954');
}

/* Record the live "blinks streaming now" count carried on an ingest response
 * (data.live.blinks) and reflect it on the badge. Like noteServerVersion, this
 * rides the request the extension already makes, so it costs nothing extra. */
export async function noteLive(data) {
  const n = data && data.live && typeof data.live.blinks === 'number' ? data.live.blinks : null;
  if (n == null) return;
  try { await chrome.storage.local.set({ [STORE_LIVE]: { count: n, at: Date.now() } }); } catch (e) { /* no storage */ }
  await refreshBadge();
}

/* Called with the parsed JSON body of an ingest response. Tolerates a server
 * that says nothing about versions, which is every server older than this
 * feature and also the failure mode if the field is ever dropped: no field
 * means "no opinion", never "you are up to date". */
export async function noteServerVersion(data) {
  const ext = data && data.ext;
  if (!ext || !ext.latest) return;

  const mine = currentVersion();
  const behind = compareVersions(ext.latest, mine) > 0;

  try {
    if (behind) {
      await chrome.storage.local.set({
        [STORE_KEY]: {
          latest: String(ext.latest),
          url: String(ext.url || 'https://www.blinksunited.com/extension'),
          current: mine,
          seenAt: Date.now(),
        },
      });
    } else {
      // Clear it once the fan has updated, so the badge does not outlive the
      // reason for it. Also clears if we are somehow AHEAD of the server.
      await chrome.storage.local.remove(STORE_KEY);
    }
  } catch (e) { /* storage unavailable — fall through to the badge anyway */ }

  await refreshBadge();
}

/* For the popup: what to show, or null. */
export async function pendingUpdate() {
  try {
    const got = await chrome.storage.local.get(STORE_KEY);
    const u = got && got[STORE_KEY];
    if (!u || !u.latest) return null;
    // Re-check against the running manifest rather than trusting the stored
    // flag: the fan may have updated since it was written, and a stale banner
    // telling someone to install the version they are already running is
    // worse than no banner.
    if (compareVersions(u.latest, currentVersion()) <= 0) {
      try { await chrome.storage.local.remove(STORE_KEY); } catch (e) {}
      return null;   // badge is set by refreshBadge (its caller), not here — avoids recursion
    }
    return u;
  } catch (e) { return null; }
}
