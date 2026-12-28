# Blinks United — architecture handover

Written 2026-12-15 for a developer joining to work on the Last.fm restriction.
It answers: what the stack is, where it runs, which external services it
depends on, how the database is laid out, where the sync routines live, and
where the extension is.

Everything described here is in **one private repository**:
`altroindirizzoaltracorsa-hash/BLACKPINK-PROJECT-`. There is no second repo
for the backend or the extension.

---

## 1. Technologies

| Layer | What it is |
|---|---|
| Frontend | A single-page app in **plain HTML/CSS/vanilla JS**. No framework, no build step, no bundler. `index.html` is ~2 MB and contains the markup, the styles and ~11 inline `<script>` blocks. Routing is client-side (`showPage()` + `history.replaceState`). |
| Backend | **Node (ESM) serverless functions** under `api/`, 37 endpoints. No server framework — each file exports `default async function handler(req, res)`. |
| Database | **Postgres via Supabase**, accessed with `@supabase/supabase-js` using the service key, plus the Supabase Auth user session on the client. |
| Cache / KV | **Upstash Redis** (REST client, `@upstash/redis`). |
| Scheduled work | **GitHub Actions** (220 workflows, 22 on a schedule) and **Vercel Cron** (6 jobs). Some Python under `.github/scripts/`. |
| Tests | **Playwright** driving the real `index.html`, under `.github/scripts/test_*.mjs`, run by `.github/workflows/page-checks.yml`. |
| Extension | **Chrome MV3**, `scrobbler-multi/`. |

There is deliberately no build step. What is in the repo is what is served.

## 2. Hosting

- The site runs on **Vercel**. `vercel.json` holds the rewrites, the headers
  and the cron definitions.
- `www.blinksunited.com` is the canonical host; the apex redirects to it
  preserving the path.
- **DNS and analytics are on Cloudflare**, but the Cloudflare proxy is OFF —
  requests go to Vercel directly (`server: Vercel`, no `cf-ray`).
- There is also a **Cloudflare Worker** in `cloudflare-worker/`, intended as
  a free Spotify token source. It is currently NOT wired up:
  `SPOTIFY_WORKER_URL` / `SPOTIFY_WORKER_KEY` are unset in Vercel.

**This is the part that matters for Last.fm.** Vercel functions run from
datacenter IPs. That is why Libre.fm (behind Cloudflare bot protection)
refuses our server outright but works from a fan's browser, and it is the
constraint any server-side Last.fm workaround has to live with.

## 3. External services

| Service | Used for | Where |
|---|---|---|
| **Supabase** | Postgres + Auth (the fan accounts) | everywhere |
| **Upstash Redis** | leaderboard, stream history, caches, locks | everywhere |
| **Last.fm** | scrobbles (currently Pro-gated, see below) | `api/cron-scrobbles.js`, `api/lastfm.js`, `api/artwork.js`, `api/control-ranking.js`, `index.html` |
| **Libre.fm** | scrobbles — blocked to our server by Cloudflare | browser only |
| **ListenBrainz** | scrobbles | `api/cron-scrobbles.js` |
| **Stats.fm** | scrobbles | `api/statsfm.js` |
| **Musicat** | scrobbles | `api/cron-scrobbles.js` |
| **Chartsfy** | scrobbles — built, linkable, **counting gated OFF** (`CHARTSFY_ENABLED`); their OAuth endpoint currently refuses our server with a Cloudflare JS challenge | `api/chartsfy-auth.js` |
| **Spotify** | play counts, playlists, charts | `api/streams.js` + others |
| **RapidAPI** (spotify-scraper ×2 providers, ~30 keys) | Spotify play counts | `api/streams.js` |
| **kworb** | catalogue totals (HTML scrape, current source of the headline total) | `.github/scripts/fetch-catalog.mjs` |
| **YouTube Data API** | video stats | `api/youtube-*.js` |
| **Cloudflare Web Analytics** | visitor counts | beacon in every page, read by `api/cf-analytics.js` |
| **Resend** | outbound email (feedback) | `api/feedback.js` |
| **Discord webhook** | alerting | various |

## 4. Configuration

All secrets are **environment variables in Vercel** — none are committed.
The names the code reads (values are not in the repo):

```
ADMIN_SECRET  CRON_SECRET  GH_DISPATCH_TOKEN
SUPABASE_URL  SUPABASE_SERVICE_KEY
UPSTASH_REDIS_REST_URL  UPSTASH_REDIS_REST_TOKEN  (+ _B pair)
SPOTIFY_CLIENT_ID/_SECRET  (+ _2 pair)  SPOTIFY_SP_DC  SPOTIFY_PLAYLIST_ACCOUNTS
SPOTIFY_WORKER_URL  SPOTIFY_WORKER_KEY        (currently unset)
RAPIDAPI_SHAZAM_KEY  YOUTUBE_API_KEY  RESEND_API_KEY  DISCORD_WEBHOOK_URL
CHARTSFY_CLIENT_ID  CHARTSFY_CLIENT_SECRET  CHARTSFY_ENABLED
CF_ANALYTICS_TOKEN  CF_ACCOUNT_ID  CF_SITE_TAG  CF_SITE_HOST
LASTFM_RATE_PER_SEC  SCROBBLE_RUN_BUDGET_MS   (tuning dials, not secrets)
```

**One exception you should know about:** the Last.fm API key is *hardcoded*
in five files (`api/cron-scrobbles.js`, `api/lastfm.js`, `api/artwork.js`,
`api/control-ranking.js`, `index.html`), which is served to every visitor — so
that key is already public to anyone who views source. It is on the list to
move into an env var. It is not a secret being withheld from you; it is a
secret that is not currently secret.

**A Vercel env var only takes effect on a BUILD.** A redeploy of the same
commit runs the Ignored Build Step (`scripts/vercel-ignore-build.sh`),
finds an empty diff and cancels — which reads like a failure and is not.
After adding a variable, push a commit touching something outside `data/`.
This has cost two separate investigations; do not lose a third day to it.

## 5. Database structure

Schema lives in `supabase/*.sql`, one file per table/concern. The ones that
matter for scrobbles:

| Table | What it holds |
|---|---|
| `profiles` | fan accounts (from 2026-06-01) |
| `linked_accounts` | which scrobbler handles a fan has linked, with `created_at` — this is the anchor for the per-source `since` cutoff |
| `user_daily_counts` | per-fan, per-day, per-track play counts (from 2026-08-13). One column per tracked track |
| `user_daily_counts_by_source` | same, split by scrobbler |
| `user_stamps` | per-fan, per-day, per-track-id activity stamps (from 2026-06-03) — the longest per-fan history we hold |
| `extension_scrobbles` | raw plays from the browser extension (from 2026-08-09) |
| `chartsfy_tokens` | OAuth tokens, keyed `(app_user_id, chartsfy_username)` — one row per linked account, not per fan |
| `leaderboard_archive` | daily board snapshots (from 2026-11-18) |

Stream (not scrobble) data: `artist_tracks` + `track_daily_stats` for
BLACKPINK and the members, `group_tracks` + `group_track_daily_stats` for
other girl groups. The two pairs are deliberately separate.

The live leaderboard itself is **not** in Postgres — it is a single Redis key
`bu_leaderboard_v1` (~235 KB, downloaded by every visitor, edge-cached).

## 6. Synchronization routines

| Routine | Where | Trigger |
|---|---|---|
| **Scrobble refresh** | `api/cron-scrobbles.js` | Vercel cron + `refresh-scrobbles.yml`, roughly hourly |
| Spotify play counts | `api/streams.js` | visitor-triggered with a canary gate, + `0 21 * * *` Vercel cron |
| Artist/track catalogue | `.github/scripts/fetch_artist_streams.py` | `fetch-catalog.yml`, 14 slots 13:23→05:19 UTC |
| Girl-group catalogues | `.github/scripts/fetch_group_streams.py` | same workflow |
| Charts | `fetch-spotify-artists.yml` | nightly + per-type weekly slots |
| Playlist | `api/sync-playlist.js` | Vercel cron |
| YouTube | `api/youtube-snapshot.js` | Vercel cron |

`api/cron-scrobbles.js` is the one you want. Entry points: `lfmFetch`
(the Last.fm call), `refreshUser` (per fan, all sources), and
`fetchRecentScrobbles` (the windowed read).

Three behaviours in there that look like bugs and are not:

- **`lfmKeyRefused` is per-run and never persisted.** The first `error 33`
  short-circuits the rest of the run (314 calls → 3). It resets each run, so
  the pipeline heals by itself the moment the key works, with no deploy.
  Caching that verdict in Redis would make it outlive the thing it was a
  verdict about.
- **A 403 is not a 404.** `markMiss` counts 404 only. 404 means the account
  does not exist; 403 means refused. Conflating them previously retired real
  listeners and told them their account did not exist.
- **The call budget is one key at ~5 req/sec for the whole site.** A fix that
  works but triples the call count brings back `error 29`, a different
  outage with the same symptom.

## 7. The extension

`scrobbler-multi/` — Chrome MV3. `src/background.js` is the dispatcher; it
sends every qualifying Spotify play to `/api/ingest-scrobble`.

Note the open issue: it has no filter for "Last.fm already has this play", so
a fan who runs both the extension and a Last.fm connection on the same
Spotify account is double-counted on the overlap. It is invisible today only
because Last.fm contributes nothing while the Pro gate is on. It is dormant,
not fixed.

## 8. The Last.fm restriction itself

Measured, so you do not have to re-measure:

- Every method returns `HTTP 403 {"error":33,"message":"Pro Required..."}`.
- A **nonsense key** returns `error 10`; **no key** returns `error 6`. So our
  key is recognised and specifically gated — not a blanket refusal.
- A **username that cannot exist** also returns 33, so the Pro gate fires
  *before* the user lookup. A 403 therefore says nothing about any account,
  and no per-account approach can get past it.
- Headers are `server: openresty`, JSON, no WAF banner — their application
  layer, not a bot wall. (Libre.fm fails differently: a Cloudflare challenge
  page. Different problem.)
- It is **not** `error 29` (rate limiting). 29 lifts by itself; 33 does not.

Current mitigations: the site-wide banner pointing fans at other scrobblers,
and an exemption request sent to Last.fm on 2026-12-05 (no reply yet).

## 9. Where to start

1. `api/cron-scrobbles.js` — `lfmFetch`, `refreshUser`, `fetchRecentScrobbles`.
2. `index.html` around line 12766 — `LASTFM_KEY`, `LASTFM_BASE`, `lfmFetch`
   (the browser's own Last.fm client) and `librefmFetch` near 16231.
3. `postScoresOnce` near `index.html:19595` — how a browser's computed scores
   reach the board.

(2) and (3) are worth reading before designing anything server-side: the
browser path already exists and already carries Libre.fm for exactly the
reason Last.fm is now a problem.

## 10. Running it

There is no local dev setup to hand you — the site expects live Supabase,
Upstash and ~20 env vars. In practice:

- The **Playwright tests run offline** against `index.html` with mocked
  `/api/*`. `node .github/scripts/test_targets.mjs` works with no
  credentials. That is the fastest feedback loop.
- For anything needing the live site, the read-only probe workflows
  (`.github/workflows/probe-*.yml`) run from Actions and print results.
- Note CI is currently red on `main` for ~15 pre-existing failures unrelated
  to scrobbles (mostly date-expired fixtures).
