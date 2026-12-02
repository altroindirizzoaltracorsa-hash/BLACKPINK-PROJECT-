# SessionBox Multi-Account Scrobbler

A Manifest V3 browser extension that scrobbles **every SessionBox Spotify tab**
— foreground *and* background — straight to your **blinksunited.com** profile.
Every Spotify account in the browser funnels to the one blinksunited profile the
extension is linked to; each play is tagged with the Spotify account it came from.

> Last.fm / Libre.fm / ListenBrainz support was removed in v1.5.6 (Last.fm's
> policy change made its username/password scrobbling path unreliable). The
> extension now targets blinksunited only. The removed code is in git history if
> a public-scrobble target is ever needed again.

## How it works

SessionBox isolates each tab's Spotify login, but extensions are shared across
tabs, so the extension routes by the Spotify identity each tab reveals (read
from inside the tab) rather than by SessionBox internals.

The key detail is **how** tabs are read. Chrome heavily throttles and can
suspend timers inside background tabs, so a script polling from *within* each
tab only works for the foreground one. Instead, an **alarm in the background
worker** fires on a schedule (~every 30s) and injects a one-shot reader into
every Spotify tab. Because the read is driven from the worker, it isn't subject
to the target tab's throttling — so background tabs get scrobbled too.

```
alarm (~30s) ─▶ background worker
                  │  for each open.spotify.com tab:
                  │    inject reader → { account, now-playing, playing? }
                  │    advance that tab's play-time (persisted in
                  │      chrome.storage.session so it survives worker restarts)
                  ▼
        apply timing rule (40s played) ──▶ POST /api/ingest-scrobble
                                           (blinksunited, install-wide token)
```

- `src/background.js` — the alarm, the poll/inject, per-tab play tracking, the
  40s timing rule (skip < 30s tracks), the stuck-tab watchdog, and dispatch.
- `src/scrobblers/blinks.js` — posts each accepted play to blinksunited's
  `/api/ingest-scrobble` (idempotent, with retry/backoff on transient failures),
  and reads the server's advertised latest build for the update check.
- `src/update-check.js` / `src/options/update-bar.js` — unpacked extensions never
  auto-update, so the server's ingest reply carries `ext: { latest, url }`; this
  shows a toolbar badge + a popup bar when a newer build exists.
- `src/link-receiver.js` — runs on the blinksunited `/extension-link` page; after
  you log in there it relays the minted profile token to the extension and
  auto-configures the target (no token to copy).
- `src/spotify-storage-shim.js` — injected into Spotify tabs at `document_start`.

## Install (unpacked)

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick
   this `scrobbler-multi/` folder. Works in any Chromium browser (incl. Kiwi).
2. Open the extension's options.

## Setup

1. **Connect blinksunited** (section 1): click **Connect blinksunited account**,
   log in on the page that opens, and the extension links automatically — no
   token to copy. The toggle must be **On**.
2. **Spotify accounts** (section 2): play a track in each SessionBox tab once so
   its account appears. All accounts scrobble to the connected blinksunited
   profile; toggle an account **off** to stop scrobbling that tab.

(Advanced: a site URL + profile token can be entered manually under
"Advanced" in section 1 — for testing or a non-default deployment.)

## Caveats

- **Poll cadence ~30s**, so scrobbles can lag up to a minute. For full plays
  that's fine; very short skips may be missed.
- **A tab must stay alive to be read.** Chrome does not freeze tabs that are
  actively producing audio, so simultaneously *playing* tabs are read. But a
  tab that is **muted and long-backgrounded can be frozen/discarded** by Chrome,
  and then neither this extension nor any other in-browser scrobbler can see it.
  For that scenario a server-side scrobbler is the only reliable option.
- **Spotify DOM changes.** Track title/artist come from `mediaSession` (stable);
  account detection and duration use `data-testid` elements that Spotify
  occasionally renames — update the selectors in the `readState` function in
  `src/background.js` if detection stops working.
- Only the blinksunited **profile token** is stored (in `chrome.storage.local`),
  on this machine. Counts sent to blinksunited are self-reported.
- Driving play counts across many accounts is against Spotify's terms of service;
  this tool only attributes plays you already make.

## Privacy

What it reads: the Spotify now-playing widget in `open.spotify.com` tabs —
track, artist, duration, and which account the tab is signed into. Nothing
else on the page, and no cookies.

Where it sends: only your blinksunited profile. The manifest's
`host_permissions` are the complete list of hosts it can reach at all —
`open.spotify.com` and `blinksunited.com` (plus `www.blinksunited.com`,
`*.vercel.app` and localhost for preview/local testing) — and Chrome enforces
it. As of v1.5.6 there are no Last.fm / Libre.fm / ListenBrainz hosts, because
those targets were removed.

Permissions: `storage`, `scripting`, `alarms`, `tabs`. No `cookies`, no
`history`, no `webRequest`. `tabs` is used to find which Spotify tabs are
open, which is how background tabs get scrobbled at all.

Telemetry: none. There is no analytics of any kind. The only thing sent beyond
a scrobble is the extension's own version number, included in each ingest POST
so the site can tell you when a newer build exists (see `update-check.js`).

The source ships unminified in the download, so none of the above has to be
taken on trust — it can be read in the folder you load.

## Licence

MIT — see [LICENSE](LICENSE). That covers this directory only; the rest of
the repository is not licensed for reuse.
