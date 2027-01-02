# BLACKPINK Project — Claude Context

## Slash Commands

### `/update-streams`
Triggers the **BLACKPINK Spotify Catalog** GitHub Actions workflow (`fetch-catalog.yml`, workflow ID `316054383`) on `altroindirizzoaltracorsa-hash/BLACKPINK-PROJECT-`, dispatched to `main` branch with `run_artist_fetch: "true"`.

This updates:
- The 17.5B catalog total on **blinksunited.com/streams**
- The four campaign track cards (JUMP / Shut Down / DDU-DU DDU-DU / GO)
- Artist member stream counts (JISOO / JENNIE / ROSÉ / LISA) via Supabase

To trigger via GitHub Actions MCP:
```
mcp__github__actions_run_trigger
  owner: altroindirizzoaltracorsa-hash
  repo: BLACKPINK-PROJECT-
  workflow_id: 316054383
  ref: main
  inputs: { run_artist_fetch: "true" }
```

---

### `/update-tracks`
Triggers the **Update Streams** GitHub Actions workflow (`update-streams.yml`, workflow ID `326700649`) on `altroindirizzoaltracorsa-hash/BLACKPINK-PROJECT-`, dispatched to `main` branch.

Fires **only the RapidAPI Spotify-scraper keys for the campaign track cards** on blinksunited.com — all eight since 2026-12-15 (primary: JUMP, FLOWER, SOLO, toxic till the end, Rockstar; secondary: Shut Down, DDU-DU DDU-DU, GO). The list it sweeps is `TRACKS` in `api/streams.js`, so it follows that file rather than needing an edit here.

Under the hood it calls `/api/streams?force=1&tracks_only=1&key=ADMIN_KEY` — `force=1` bypasses the canary gate and immediately sweeps every track in `TRACKS` (eight since 2026-12-15), and `tracks_only=1` skips the catalog-total recompute. Does NOT update the catalog total or artist member stream counts. Use `/update-streams` for a full refresh.

To trigger via GitHub Actions MCP:
```
mcp__github__actions_run_trigger
  owner: altroindirizzoaltracorsa-hash
  repo: BLACKPINK-PROJECT-
  workflow_id: 326700649
  ref: main
```

---

### `/update-charts`
Triggers the **Fetch Spotify Charts** GitHub Actions workflow (`fetch-spotify-artists.yml`, workflow ID `345354131`) on `altroindirizzoaltracorsa-hash/BLACKPINK-PROJECT-`, dispatched to `main` branch with `type: "floor"`.

Full manual refresh of the **/spotify-charts** page (official charts.spotify.com data for BLACKPINK + members, all countries):
- **Top Songs** — daily + weekly
- **Top Artists** — daily + weekly
- **Top Albums** — weekly

Under the hood the job triggers the Vercel `charts=fetch-songs` / `charts=fetch-artists` / `charts=fetch-albums` handlers (the fetch must run on Vercel — Spotify blocks GitHub IPs). `type=floor` sweeps everything, spacing each 74-country pass apart so each starts with a fresh Spotify rate budget (avoids the 429 country-skips) — so the run takes **~13 min**. Charts already refresh automatically (daily songs+artists nightly + a 2-hourly canary; weekly songs/artists/albums each on their own Fri+Sat slot), so this is only for an on-demand "refresh now."

Lighter variants (same workflow, different `type` input): `daily` (daily songs+artists only, ~2½ min), `weeklyfloor` (weekly songs+artists+albums only), or per-type `weekly-songs` / `weekly-artists` / `weekly-albums`.

To trigger via GitHub Actions MCP:
```
mcp__github__actions_run_trigger
  owner: altroindirizzoaltracorsa-hash
  repo: BLACKPINK-PROJECT-
  workflow_id: 345354131
  ref: main
  inputs: { type: "floor" }
```

---

## Branch Rules (CRITICAL)

- **Shazam work** → branch `claude/shazam-import-setup-8zdbzs` ONLY. Never push Shazam code to `main`.
- **Battle prototype** → branch `claude/battle-prototype`. Do NOT merge to `main` without explicit user confirmation.

---

## Key API / Infra Context

- **`/api/streams`** — powers campaign card stream counts. Supports `?force=1&key=ADMIN_SECRET`, `?force=1&tracks_only=1&key=…` (campaign tracks only, skips catalog), `?cron=1`, `?catalog=1`, `?action=set-entry`.
- **Day boundary = 00:00 UTC. Never a local hour.** Spotify's streaming day resets worldwide at 00:00 UTC, and the whole site — leaderboard, badges, scrobblers, campaign-track labels — resets on that same boundary. Do NOT express it as a Rome hour, in code or in copy: **00:00 UTC is 2AM Rome only in summer, and 1AM in winter.** This is not theoretical. All six copies of the boundary computed `Date.UTC(y, m, d, 2 - offset)` — 2 AM Rome, DST-aware — which is right from late March to late October and wrong the rest of the year. When DST ended on 2026-10-25 the boundary slid to 01:00 UTC and the site's day stopped matching the day its numbers come from; in the 00:00–01:00 UTC hour it filed plays under the **previous** date. Fixed by anchoring to UTC midnight. **A seventh copy** hid in `api/statsfm.js` as `dayBoundaryUTC('Europe/Rome', 2)` — an accurate conversion of a wrong hour, so searching for the arithmetic never found it. `test_day_boundary.mjs` pins all seven across both changeovers and fails any server file that reads a named timezone at all, because every instance of this bug has reached a local hour by a different route.
  - **The reset is DISPLAYED in the reader's own clock** (`localResetLabel`), which is why no hour is hardcoded anywhere: the same instant reads 1AM in Rome in winter, 2AM in summer, and the right hour in Manila or São Paulo. If you find yourself writing "resets at 2am Italy time" into a page, a comment or a variable name, that is the bug returning.
- **A midnight-local release lands in TWO Spotify days, and the first one is a few hours long.** Spotify's day is the UTC day and it finalizes worldwide at once, but a "midnight local time" release reaches each market at its own instant — so every market ahead of UTC streams the record inside the *previous* UTC day. PRESS PLAY, out 2026-10-23 local, measured: Auckland 13h, Sydney 11h, Seoul/Tokyo 9h, Bangkok/Jakarta 7h, Kolkata 5.5h, Dubai 4h, **Rome 2h, London 1h** — all inside Spotify's **Oct 22**; São Paulo, New York and LA fall in Oct 23 and contribute nothing to Oct 22. This is not Asia-only, and it is not a bug in anything.
  - **So the first row is a partial day over a partial map, and it is not "day one".** Reading it as a first-day figure understates the release; reading the *next* row as "day two" overstates it, because that is the first day with the Americas in it. A **span** rate is immune, as always — the figures are cumulative, so the endpoints bracket the same real streams however they were labelled (same rule as `merged_with` and `scope_growth` rows).
  - **Nothing in the pipeline misreads it**, verified rather than assumed: `snapshot_date_for()` labels the next write from the last recorded day, so the row is dated Oct 22; the seeded tracks have no prior row, so `daily_delta` is **null, not 0** — there is no fake zero-delta day; and `publish_unfinished()` only compares tracks that *have* a previous value, so five brand-new tracks cannot trip the mid-publish hold.
  - **The counter will show streams for songs that are on no chart yet, and that is correct.** /streams reports cumulative play counts; /spotify-charts reports charts.spotify.com ranks, which have their own release-eligibility window. A track with real Oct 22 streams and no Oct 22 chart entry is the two pages measuring different things, not a disagreement to reconcile.
- **TODAY'S PUBLISH CARRIES YESTERDAY'S NUMBERS. A card showing yesterday's date is not behind.** Spotify finalises a streaming day and publishes it during the NEXT day, so on 20 Nov the newest day that can exist anywhere is 19 Nov — and 19 Nov only appears once that day's publish lands, somewhere in the watch window below. So /streams reading "18 Nov" at 18:52 on the 20th is **one day pending, not two days missed**, and reading "19 Nov" on the 20th is fully caught up. The current date NEVER appears on a card: 20 Nov is not over, so there is no 20 Nov figure to have.
  - **Do not "fix" this.** Counting the gap from today's date rather than from yesterday's is how a healthy pipeline gets read as broken and then changed. Compare the newest recorded day against YESTERDAY, and see the note below: a slot that finds nothing is not a late publish.
  - **"YESTERDAY SHOULD BE THERE BY 05:00 UTC" WAS WRONG, AND IT IS THIS FILE THAT RAISED THE FALSE ALARM.** That is what this line used to say. Asked on 2026-12-06 at 05:30 UTC: *"why are we failing fetching the streams for the 4 campaign tracks and for the 5 artist catalogues for dec 5?!"* Nothing was failing. Measured:

    | when (UTC) | what the fetch saw |
    |---|---|
    | 2026-12-05 14:32 | every track still at its **2026-12-03** value |
    | 2026-12-05 **20:40** | **wrote all five artists, labelled 2026-12-04** — 15/15, 45/45, 19/19, 39/39, 113/113, zero errors |
    | 2026-12-06 00:03 → 03:53 | every track still at its 2026-12-04 value |

    `/api/streams` agreed exactly: all four campaign cards held 01/12–04/12 and no 05/12.
    - **ONE WATCH WINDOW DELIVERS ONE DAY, and the window that closes at 05:19 is the one that delivered the day before yesterday's.** The 13:23 → 05:19 span that had just closed is the span in which **Dec 4** arrived, at 20:40 on Dec 5. The day labelled Dec 5 arrives in the NEXT one. So at 05:00 on day D+1 the newest day that can exist is **D−1**, not D, whenever the publish lands in the evening — and this file's own observed range is "~19:00 to ~01:30 UTC", so the old rule was satisfiable only at the very early tail of it and raised a false alarm across the rest.
    - **Judge it against the LAST OBSERVED LANDING, never against a clock hour.** The publish wanders by hours and the window is a span to sweep, not a deadline to miss. The real alarm is **no new day written for appreciably more than 24h after the previous one landed**, or two distinct dates missing at once. At 05:30 on Dec 6, Dec 4 had landed 9h earlier and Dec 5 was ~15h away: healthy, and the quietest possible reading of it.
    - This is the same trap as the line above it, arriving as the rule written to prevent it. A deadline expressed as a clock hour outlives the behaviour it was measured from, exactly as the local-hour annotations did.
  - **FOUR SCHEDULED SLOTS WERE DROPPED BY GITHUB THAT DAY, AND THE CANARY IS WHAT CAUGHT THE PUBLISH.** On 2026-12-05 the schedule ran 13:10 and 14:29 and then nothing until 21:21 — `15:57`, `17:09`, `18:11` and `19:27` never fired. The run that actually caught Dec 4, at 20:36, was a **`workflow_dispatch`**: the canary→catalog trigger in `api/streams.js`. So the redundancy documented below is not belt-and-braces, it is load-bearing — on this day it was the only thing covering a six-hour hole. Check the `event` field before concluding the schedule is healthy; every run reads `success` either way.
- **Watch window: 13:00 → 05:00 UTC.** Extended overnight to catch Spotify's daily refresh, which lately lands in the small hours *after* the 00:00 UTC reset — an earlier cutoff was the main cause of "2-day gap" entries. Quiet 05:00–13:00 UTC. In-window cache TTL = 15 min (visitor-triggered, NOT automatic cron). **Stated in UTC because it used to read the `Europe/Rome` clock** (quiet 7AM–3PM local): accurate, and therefore an hour adrift against the publish for half the year. On 2026-10-25 it slid to 06:00–14:00 UTC and stopped matching `fetch-catalog.yml`'s 13:23 → 05:19 UTC slots, which this file documents as deliberately the same span. Do not re-express it in anyone's local hours.
- **Canary gate:** while waiting for the daily bump, only ONE campaign track (`CANARY = 'jump'` in `api/streams.js`) is polled with the scraper keys; the moment it shows new streams, the handler fans out and fetches the rest once. They all move in lockstep, so this cuts waiting-phase quota by the length of the list — ~8× at eight targets, and that ratio grows with it. `?cron=1` / `?force=1` bypass the gate and sweep every track (guaranteed daily floor). The 11PM Vercel cron is that floor.
- **Canary → catalog trigger:** the moment the canary catches today's bump (`canaryCaughtBump` in `api/streams.js`), it fires **two** downstreams fire-and-forget: (1) the catalog-total refresh (`?catalog=1&force=1`), and (2) a `workflow_dispatch` of `fetch-catalog.yml` (`run_artist_fetch:true`) via `dispatchCatalogFetch()` — so the **per-member/per-track artist streams are captured the instant the campaign tracks move**, not only at the fixed nightly GitHub run (which recently missed a small-hours publish and merged Sep 17+18 into one entry). Spotify updates all counters together, so the whole catalog is fresh when the tracks move. The GitHub dispatch is deduped by a 30-min Redis NX lock (`catalog_fetch_dispatch_lock`) so concurrent visitor requests fan in to one run, and is a **no-op unless `GH_DISPATCH_TOKEN` is set** (fine-grained PAT, Actions: write). It fires **only on a real canary bump — never on `force`/`cron`** (fetch-tracks.mjs itself calls `?force=1`, so dispatching there would make `fetch-catalog.yml` re-trigger itself). The 14 `fetch-catalog.yml` slots (below) are the floor for the cron/force cases. Manual kick: `GET /api/streams?action=dispatch-member-fetch&key=ADMIN_SECRET` (bypasses the lock, returns the GitHub dispatch status).
- **Vercel cron:** `0 21 * * *` UTC → `/api/streams?cron=1` — campaign tracks only. (It was annotated "11PM Italy", which stopped being true on 2026-10-25; the cron itself is UTC and never moved. Annotations like that are how a UTC schedule gets re-expressed as a local hour and then mis-edited.)
- **`fetch-catalog.yml` schedule — 14 slots, 13:23 → 05:19 UTC (15:23 → 07:19 Rome), ≤78-min gaps.** Deliberately the **same span as the site's watch window** (3PM Rome → 7AM) rather than a guess: the publish lands "way after 3PM Rome" and wanders from there (~19:00 to ~01:30 UTC observed), so a fixed nightly slot kept catching a day hours after it landed, or missing one and merging two days into one entry. The 05:19 → 13:23 UTC hole is the documented quiet stretch. Every slot runs `fetch-artist-streams` + `fetch-group-streams`; **only three** (`53 21`, `49 2`, `19 5`) also run the `fetch` job.
  - **A slot that finds nothing is not a late publish.** At 06:00 Rome the day isn't due yet. Every timing inference drawn from a handful of empty or late samples in this repo has been wrong; go by the watch window, not by one run's log.
  - **Why fourteen slots don't cost quota:** *all* RapidAPI spend in the workflow is in the **`fetch` job**, which is gated by an `if:` to those three cron strings *verbatim* — **renumber a cron in the schedule and that slot silently becomes a full one.** The other eleven run only `fetch_artist_streams.py` / `fetch_group_streams.py` (spotifyscraper + Supabase, zero quota), and both hold when the total is unchanged, so a slot firing pre-publish writes nothing (verified in run `36520505572`: all five artists `100.0% unchanged … NOT UPDATED YET, skipping`). This is the point: the per-member/per-track artist streams are the thing that needs to follow the publish, and recording them is free.
  - **Don't move the catalog-total step onto the cheap slots.** `fetch-catalog.mjs` *looks* free (Worker-first) but **`SPOTIFY_WORKER_URL` / `SPOTIFY_WORKER_KEY` are not set in Vercel**, so it falls through to 1 RapidAPI request per provider and then **scrapes kworb** — that's where the site total currently comes from. Verified in run `36520222919`: `worker: … not set; rapidapi: spotify-scraper: HTTP 429; spotify-scraper-api: HTTP 403; … source: kworb`. Once the Worker is configured it becomes free *and* quota-saving (a Worker hit side-caches the 4 campaign tracks in Redis for 4h as `bp_worker_*`, which `fetchTrackMetadata` reads *before* RapidAPI). Re-check that log line before relying on it.
  - **Minutes are deliberately never `:00` or `:30`.** GitHub queues scheduled runs behind the top-of-the-hour crush, and on this repo that delay measured **2h10m–5h on every run** — `0 22` was firing at 00:06–01:24 and `0 5` at 07:24–09:58, which is most of why the old "small-hours floor runs" were actually landing mid-morning.
  - **`concurrency: catalog-fetch`** (`cancel-in-progress: false`) serializes the workflow, so two bunched runs can't both read the same "last recorded day" and write it twice.
  - Sweeping ~5× more often means meeting Spotify mid-publish more often — that's what `publish_unfinished()` + the provisional/open-row path handle, with `checks/sweep_split_publishes.sql` (weekly, every tracked artist) as the backstop. Also workflow_dispatched on demand by the canary (above).
- **`GH_DISPATCH_TOKEN` (Vercel env):** fine-grained GitHub PAT with **Actions: Read and write** on `BLACKPINK-PROJECT-`, used by `dispatchCatalogFetch()` so the Vercel canary can trigger the GitHub artist fetch. If unset, the canary→member-fetch path is silently skipped (the 14 `fetch-catalog.yml` slots still cover it).
- **RapidAPI providers:** `spotify-scraper` (14 keys) + `spotify-scraper-api` (16 keys) = 30 total. Keys rotate but can exhaust on high-traffic afternoons.
- **`SPOTIFY_WORKER_URL` / `SPOTIFY_WORKER_KEY` (Vercel env) are UNSET — open gap.** The Cloudflare Worker is the intended primary catalog source: Cloudflare IPs can mint a fresh Spotify anon token, so it's free, needs no RapidAPI key, and side-caches per-track counts into `bp_worker_*`. With it unset, `/api/streams?catalog=1` burns a request on each provider and then scrapes **kworb** for the 17.5B total — i.e. the headline number on /streams depends on a third-party HTML scrape. Setting these two env vars is the single biggest scraper-quota win available.
- **Network:** Direct HTTP to `blinksunited.com` is blocked in Claude Code sessions — always use GitHub Actions workflows to make HTTP calls against the Vercel deployment.
- **SINCE THE PAY-AS-YOU-GO UPGRADE, THE BILL IS COMMANDS, NOT BANDWIDTH.** Read off the console on 2026-10-28 and checked rather than assumed: across the five billed days, cost ÷ commands is flat at **~$0.20 per 100K commands** (10.7% spread, which is the error in reading bar heights off a chart), while cost ÷ GB swings 43% — so the command count is what the money tracks and the byte count is not. Bandwidth reads **"11 GB / Unlimited"**; storage reads **"1 MB / 100 GB"**, i.e. 0.001% of the allowance, so storage is not a constraint and never will be at this size.
  - **So optimise the NUMBER of round trips, not the size of them.** Fewer, fatter reads now beat more, smaller ones — the reverse of what the free plan taught. A pipelined batch of five commands costs five commands whether it moves 1 KB or 400 KB.
  - **This does not retire the work already done**, because every fix so far cut both: the YouTube read went from 6 blocks to 5 *and* stopped dragging the full hourly series along, and the leaderboard TTL halves origin reads as well as bytes. The measured effect, daily bandwidth: **954 MB (Sat 24) → 520 → 390 → 300 → 130 MB** (Wed 28, part-day), with daily cost $0.10 → $0.02 over the same span.
  - **It does make the compression question moot for cost.** `bu_yt_live_*` gzips 6.9×, and on this plan that is worth nothing on the bill — bandwidth is unlimited and unbilled. `upstash-bandwidth-probe.yml` still answers it (it costs ~700 commands, under a cent) but the answer no longer changes a decision. Revisit only on a plan where bandwidth is capped or billed.
- **Upstash bandwidth — how to find out where it goes** (the method, which still stands; the free plan's 10 GB cap is what made it urgent). The free plan's 10 GB ran out on 2026-10-24 and the database was suspended, taking `/api/streams`, `/api/leaderboard`, `/api/playlist` and `/api/shazam-stats` down with it. Nothing could say *what* had spent it: Upstash reports one number for the whole database and Redis keeps no per-caller accounting. Bandwidth is **SIZE × HOW OFTEN**, and the two halves are found in different places.
  - **Size — `What is in Redis` (`redis-report.yml` → `api/redis-report.js`).** Lists every key family by weight. Read-only and cheap by construction: SCAN plus STRLEN/LLEN/HLEN, which return integers, and one sampled element per container. It never reads values — a diagnostic that pulled everything to measure it would become part of the bill it is explaining. Measured 2026-10-26: **210 keys, ~1.3 MB total** — `bu_yt_live_*` 687 KB (12,933 entries over 7 videos), `bu_leaderboard_v1` 235 KB in ONE key, `bu_yt_hist_*` 154 KB, `bu_yt_ms_*` 90 KB, everything else under 25 KB. So ~1.1 MB of the 1.3 MB is YouTube + the board: the whole 10 GB was 1.3 MB of data moved back and forth, never a storage problem.
  - **Frequency — the Upstash console's usage page.** Per-day commands and bandwidth. It cannot attribute them to code, but the shapes differ: the board tracks visitors (spikes on releases), YouTube tracks whoever has `/vs.html` open (flat on days nobody does).
  - **Known readers, to cross-reference:** `bu_leaderboard_*` → `/api/leaderboard` + `cron-scrobbles`, every visitor, edge-cached 30s. `bu_yt_*` → `/api/youtube-history` + `/api/youtube-stats`, every 45s while `/vs.html` is open. `bp_hist_*`/`bp_live_*` → `/api/streams`, cached 60s. `shazam:*` → `/api/shazam-stats`, cached 1h.
  - **Is the traffic compressed? Measure, do not read a setting.** Note the bandwidth figure in the console, generate a known amount, read it again. **Use `Generate known Upstash bandwidth` (`upstash-bandwidth-probe.yml`)**: it makes a counted number of `/api/youtube-history?live=1` reads and prints the bytes it actually received, so the comparison is against a measurement rather than an estimate. Safe to hammer because every write on that read path is NX (`HSETNX`) — the first call freezes whatever crossing or 24h pin was ready and the rest are no-ops — and it is `no-store`, so every call really does reach Redis. It spends bandwidth on purpose (20 calls ≈ 9 MB) and is capped at 100. The manual version is leaving `/vs.html` open: it polls every 45s, so **10 minutes is ~13 polls × ~450 KB ≈ 6 MB** (an earlier note here said "9 polls × 458 KB ≈ 6.5 MB", which is neither the right poll count nor that multiplication — 600s ÷ 45s is 13, and 9 × 458 KB is 4.1 MB). Roughly the raw figure → uncompressed, and compression is worth asking their support about; a fraction of it → already compressed, nothing to gain. The SDK does not appear to request gzip, but whether Upstash *bills* compressed bytes is theirs to confirm. `redis-report.yml` with `gzip: 1` reports raw vs gzipped for the largest family. It used to handle plain strings only, so it skipped `bu_yt_live_*` — a list, and the one family the question is about — and said so in its own output ("largest family is not a plain string; skipped"). It now samples the last 200 entries with one `LRANGE` and gzips those: a bulk read is how these are really fetched, so the ratio has to come from a run of rows (a single 54-byte row compresses to a *loss*), while reading the whole 687 KB to measure it would put the diagnostic into the bill it exists to explain. **The ratio is measured; the family-level figure printed under it is arithmetic on top of an assumption only Upstash can confirm, and is labelled so.**
    - **Measured 2026-10-27: `bu_yt_live_*` gzips 6.9× — 12.7 KB of sampled rows down to 1.8 KB, so the family's 687.5 KB would move as ~100 KB.** That is high because the rows are timestamped numbers and almost entirely repetition; expect the leaderboard's 235 KB of JSON to be similar. It answers *what there is to gain* and nothing else. **Two separate conditions stand between that and a saving: whether the transport compresses at all (the SDK does not appear to ask for gzip), and whether Upstash bills the compressed figure if it does.** The console-delta test above is what settles both at once, because it measures billed bytes against a known generated amount.
  - **Per-request sizes** come from `bandwidth-budget.yml` (daily), which fails when a route grows or loses its edge cache. Measured 2026-10-25: leaderboard 235 KB, streams 8.9 KB, collabs 7.0 KB, kcharts 0.5 KB, playlist 0.1 KB; `/api/youtube-history?live=1` 458 KB and the hourly poll 241 KB (via `probe-page.yml` with `admin: 1`).
  - **The leaderboard TTL, now taken: 30s → 60s (`LB_TTL` in `api/leaderboard.js`).** At 30s the 235 KB board was bounded at ~2 origin reads/minute × 235 KB ≈ 20 GB/month under continuous traffic, per Vercel edge region — most of an allowance that was 10 GB. 60s halves it, and costs a reader at most another half-minute of a board that is already a snapshot. 120s would quarter it, which is why the test bounds `LB_TTL` at both ends rather than pinning one number: the floor is the bandwidth, the ceiling is a rank change going unseen for minutes.
    - **The reset is unaffected at any TTL, and that is the part worth not breaking.** `s-maxage` and `stale-while-revalidate` **add up** — a copy is fresh for the first and servable for the second on top — so the stale window gets only what is left after the fresh one. Clamping each to "seconds until reset" separately looks right and is not: at 90s out it gives 60 + 90 and serves yesterday's board a minute and a half into the new day. `test_leaderboard_cache.mjs` sweeps every second of the last two hours rather than sampling round numbers, because that failure lives only in the band where the reset is closer than the two windows summed.
- **ONE Last.fm API key serves everything, and its budget is ~5 requests/second.** The key is hardcoded in five places — `api/cron-scrobbles.js`, `api/lastfm.js` (the per-visitor proxy), `api/artwork.js`, `api/control-ranking.js` and `index.html` — so the scrobble refresh never has the whole allowance to itself. Last.fm answers over-budget requests with **error 29**, which is not an outage and not a flake: it is the key being spent.
  - **It silently froze three quarters of the leaderboard for days** (reported 2026-10-30, found 2026-11-03). `refreshUser()` fired **18 calls per account** inside one `Promise.all` — `artist.getInfo` + one `track.getInfo` per campaign track + the week's scrobbles — three accounts at a time with no pacing. That is ~54 requests in flight and **~70/s against a 5/s ceiling**, so the key was exhausted seconds into every run:

    | run (UTC) | refreshed | failed | of which error 29 |
    |---|---|---|---|
    | 2026-11-03 10:08 | 46 | 155 | 152 |
    | 2026-11-02 20:31 | 88 | 112 | 99 |

  - **The 46 were a strict subset of the 88 — a prefix, not a scatter.** `Object.values(data.users)` is insertion order and the board is the same JSON reloaded each run, so the walk order never changed: the same users were served every time and the same tail never was. That shape is the diagnosis. A flaky API fails scattered users; a drained bucket fails everyone after a cut-off.
  - **Why nobody noticed: a failed user keeps their row.** `refreshUser` throws, the caller catches it, and only *seeded skeletons* are dropped — an established user keeps their last successful values. So the board stayed fully populated with stale numbers, the endpoint answered `200 {ok:true}`, and `refresh-scrobbles.yml` went **green every run while printing all 155 failures into a log nobody opens**. A report that can only be read by counting lines is not a report; the workflow now exits 1 on *any* error 29 and on a majority-failed run.
  - **The fix is fewer calls, not a longer sleep.** 201 users × 18 ≈ 3,600 requests cannot be paced into any single invocation. `user.getInfo` gives the account's whole-library scrobble count in one call, and **if that has not moved, nothing else can have**: not the 16 per-track all-time totals, not the week's scrobble list. So an idle account costs **1 request instead of 18**. Day/week counts are still re-derived when the *window* rolls over, because a scrobble can fall out of a window with no new one arriving — which no playcount change would ever show. Cached in its own key (`bu_lfm_cache_v1`), deliberately **not** as a field on `bu_leaderboard_v1`: that key is 235 KB and every visitor downloads it, so hanging ~40 KB of cache off it would bill every reader for the cron's convenience.
  - **The per-track fetch is now driven off `TRACKS`,** not a parallel hand-written list that had to be edited in lockstep on every release. The cache is invalidated when it predates a track in `TRACKS`, or a new release would be served to every idle fan as a cached **0**, indefinitely — the same failure mode the auto-discovery note above describes on the Spotify side.
  - **The walk order rotates (`bu_scrobble_cursor_v1`).** A run that runs out of budget records the first user it did not reach, and the next run starts there. This is what makes starvation impossible rather than merely unlikely: on a release day nobody is idle, every user costs a full read, and a budget-limited run reaches a fixed prefix and no further — which is exactly the outage again. `test_scrobble_rate.mjs` drives that case specifically, with every account scrobbling so the idle gate cannot rescue the prefix; the coverage check passes without the rotation when most of the board is idle, which is why the kind test is not the one that counts.
  - `LASTFM_RATE_PER_SEC` (default 4) and `SCROBBLE_RUN_BUDGET_MS` (default 180000) are the two dials. The response body now carries `lastfmCalls`, `rateLimited`, `startedFrom`, `stoppedAt` and `tookMs` — `lastfmCalls` is the number to watch.
  - **IT TIGHTENED AGAIN ON 2026-11-19, AND THE LEVER NAMED BELOW WAS THE WRONG ONE.** Reported as "the scrobbles take a while to sync and don't update if I don't open the website". Not error 29 — that fix held (`rateLimited: 0`, `failed: 0` on every run since). The run was out of **clock**: at 4/sec × 180s the ceiling is ~720 calls, and two consecutive runs spent 715 and 642 of them without finishing the board.

    | run (UTC) | users | calls | per user | finished? |
    |---|---|---|---|---|
    | 2026-11-18 19:03 | **22** | 715 | **32.5** | no — stopped at `faceondemand` |
    | 2026-11-18 22:56 | 107 | 642 | 6.0 | no — stopped at `Hz` |
    | 2026-11-19 03:09 *(after the fix)* | **163** | 785 | **4.8** | **yes — whole board** |

    **The idle gate is binary, and that is the whole story.** Scrobbled, or didn't. Scrobble once and you fall all the way back to the full path, so on a quiet day a run covers 107 people and looks healthy, while on a comeback week *nobody* is idle, every account takes the expensive branch, a run covers 22, and ~210 accounts need ten runs ≈ most of a day. In that window the only thing that moves a fan's row is them opening the site, where the client posts its own scores. **This failure is seasonal: it is invisible except during a release, which is the one time it matters.**
    - **The 32 was never the 18 `track.getInfo` calls** — which is what the "next lever" note below assumed, and why it sat unused. It was `fetchRecentScrobbles` re-pulling THE WHOLE WEEK, 200 scrobbles a page, ~12 pages for an active fan, **every run**. Runs are an hour apart; only the last hour is ever new. Nobody saw it because the 2026-11-03 work measured *calls per run* against the key's budget and never divided by *users*. `715 ÷ 22` is the number that made it visible, and it only exists because `refresh-scrobbles.yml` was made to print `lastfmCalls`.
    - **This did NOT replace the older per-day → per-week collapse, which was never removed.** Three steps, three different axes, all three now in the file: (1) one paginated week range instead of seven per-day fetches *within one refresh* — predates the repo's import, still at the `// instead of re-fetching/re-paginating once per day` comment; (2) the playcount idle gate, 18 calls → 1 when *nothing* scrobbled (2026-11-03, which **moved** that week fetch under the new gate rather than dropping it — the diff shows the identical call relocated); (3) the delta below, for when *something* scrobbled. A fix on one axis reads as a fix on all three until the traffic changes shape.
  - **The fourth case: scrobbled, same day and week.** Read forward from `ts`, a watermark of the newest scrobble already counted, and ADD — one page, not twelve. And since a Last.fm track playcount rises when you scrobble *that track* and at no other time, re-read only the titles the delta names: one song played is one read, not eighteen. **~32 calls → ~4.**
    - **`tFull` bounds the risk and is not optional.** "Which titles were played" is OUR matcher (`trackKey`, which strips parentheticals); the totals come from Last.fm's **exact-title** lookup. The two can disagree on a stylized scrobble, and a total skipped on that basis would sit stale forever. So the cache records when all 18 were last read *together*, and the delta path refuses once that is a day old. Worst case: one day of drift on one figure.
    - **`artistPlays` is not gated on the tracked titles**, and this was got wrong first. It counts every BLACKPINK-credited play, so "Pink Venom" moves it while touching nothing in `TRACKS`. It is gated on the artist appearing in the delta instead.
    - **The test that matters feeds the same five scrobbles one-at-a-time and all-at-once and requires all 55 figures to match**, because the only real risk of accumulating instead of re-deriving is silent drift. Pink Venom is deliberately **last** in that plan — anywhere earlier and a later campaign track refreshes the artist total by accident and the check passes while the bug is present. Both halves were confirmed by re-introducing the bug (fails 504 vs 505) and by asserting the mock's artist total really moved, so the comparison cannot pass by comparing two `undefined`s.
  - **It now just fits.** 785 calls against ~960 the 240s budget buys, i.e. ~200–240 active accounts. Past that, runs start stopping short again — but at 4.8 calls/user that is two runs, not ten, and the rotating cursor means nobody sits in a starved tail. `SCROBBLE_RUN_BUDGET_MS` went 180s → 240s at the same time; it stays an env-var default so it can be put back without a deploy if a run is ever killed mid-write.
  - **ONE DEAD LINKED ACCOUNT USED TO ZERO THE FAN ENTIRELY, AND THAT — NOT THE CALL BUDGET — IS WHY THE COMMUNITY GOAL WENT UNREACHED FROM 2026-10-30.** Reported as "how is it possible that the last time we reached the goal was on oct 30? i think it's because you keep failing to fetch scrobbles unless people get on the website." Correct, and the mechanism is one line in `index.html`: `if (s.daily_date !== todayLabel) return sum;` — a fan the cron did not reach contributes **zero, not a stale number**. So "the goal is short" and "the refresh did not finish" are the same sentence.
    - **Measured rather than reasoned** (`probe-goal-coverage.yml`, read-only): **76 of 212 entries counted (36%)**, goal reading 8,738 against a 15,000 bar, while a live Last.fm recount of ten ignored fans found 146–200 plays *each* on four of them. The bar was showing a little over half of real activity.
    - **The cause was `refreshUser`'s per-account loop having no `try`/`catch`**, so the first unreachable account threw out of the whole function. `probe-dead-handles.yml` over the whole board: **83 of 353 linked handles answer 404/403, across 44 of 212 entries** — a fifth of the board contributing nothing, every day. `blackpinkshazam` had 146 BLACKPINK plays and scored zero because a second, Libre.fm handle 403s. **This does not clear by itself**, unlike a slow sweep, which is why it outlasted three separate call-budget fixes.
    - **Count ENTRIES, not handles.** A failing handle costs one call and throws; what it destroys is the whole fan. The first version of that probe reported "15 failures" and read as minor — it had a 250-handle cap hiding four fifths of them, and it was counting the wrong unit. One entry holds 38 of the 83: board key `remspot3`, display name **`nxusrem`**, handles `remspot3`…`remspot40`. The handle names read as test data and that was wrong — `probe-dead-handles.yml` with `entry: remspot3` shows a **signed-in owner attached**, last successful refresh **2026-10-31**, `lastScrobbleAt: null`, and **two Stats.fm accounts** (`Remspot1`, `Remspot2`) alongside the 38. So it is a real account that is still refreshable via Stats.fm, not a test row and not an instance of the all-dead guard. Thirty-eight linked accounts on one row is either a badly misread form or an attempt to multiply a score; the two are indistinguishable from here, and since none of the 38 exist they contribute nothing either way. Nothing has been deleted.
    - **A well-formed handle does NOT prove the account was deleted.** The failures include `Kat`, `CAMILA`, `Mahi`, `Faith`, `JOSEPHINE`, `Nusrat`, `ain` — first names typed into the Last.fm field, never accounts at all — plus `babyblink_lastfm`, `Userlast.fm` and `User1last.fm` (the field label typed back), a pasted profile URL, a pasted page title, two email addresses and a Spotify user id. A string cannot tell "deleted" from "never entered correctly", so the probe reports that case as **undecidable** instead of guessing. The signup field never validated this.
    - **The line-658 display-name fallback was NOT the cause**, though it looks like it: `entry.linkedAccounts || [{ type: 'lastfm', username: entry.username }]` fires for **zero** entries, because an empty array is truthy. It is dead code, and `'Humah kim'` is a *stored* handle. Also settled: entries with **no** server-side scrobbler = **0** — all 36 non-Last.fm entries have Stats.fm, ListenBrainz or Musicat, each of which the cron polls. Nobody is reachable only by opening the site.
    - **The fix isolates ONLY 404/403, and the three limits matter more than the fix.** (1) A **500 still fails the fan** — Last.fm answered HTTP 500 for twelve consecutive accounts on 2026-11-26, a bad morning upstream, and isolating that would publish a total with an account missing merely because it was unreachable, i.e. cut scores during someone else's outage. (2) A fan with **nothing readable left still fails**, so the row keeps last-known numbers instead of republishing a fresh zero — `kat` (two handles, both 404) and `izz` are the real instances, and the guard is gated on having no *other* pollable source so a fan whose Last.fm died but whose Stats.fm works is still refreshed. (3) A dead account's all-time totals are **carried forward** from its own cache (cumulative, only climb — zeroing shortens badges), but its **daily and weekly counts are carried only while the window key still matches**: it is a *daily* goal, so a count cached under yesterday's day key is yesterday's plays and must contribute 0 today.
    - **The all-dead case rethrows the ORIGINAL error, never a synthetic one.** `markMiss` only counts a miss matching `/HTTP (404|403)/`, which is what retires a name after `DEAD_AFTER`. A message of our own wording ("all 1 account(s) unavailable (404/403)") does not match, so the skip list silently stopped accumulating — a regression the first version of this fix shipped, caught by `test_scrobble_rate`. `test_dead_account_isolation.mjs` now pins it next to the throw, mutation-tested six ways (no isolation, isolate everything, no all-dead guard, carry the daily count across the boundary, zero the carried totals, synthetic message).
    - **A 403 IS A REFUSAL, NOT AN ABSENCE — and treating them alike skipped a real listener while telling them their account did not exist.** Reported as: *"Why do you say 'SKIPPED (Last.fm has no such account): blackpinkshazam' when the account literally exists?!"* It does exist. Three errors stacked, and the message was wrong in all three:
      1. **`.dead` holds the BOARD ROW, not a handle** (`dead.push(entry.username)`), so the label read as though `blackpinkshazam` were a broken Last.fm username.
      2. **The failure was not on Last.fm.** It was `librefm/souralis` — a Libre.fm handle on the same row, a different service.
      3. **It was a 403, not a 404.** `markMiss` counted `/HTTP (404|403)/`, so a refusal retired the row, and `isDead` then short-circuited the whole fan *before* the account loop — which pre-empted the isolation fix for exactly the fan it was built for.
      - **404 means "no such user" (a fact about the account); 403 means refused (a fact about the request)** — a private profile, an edge block, or a service declining wholesale. **Both** Libre.fm handles on the board answer 403, which fits libre.fm refusing far better than two accounts having been deleted. `markMiss` now counts **404 only**. A 403 is still isolated by the catch in `refreshUser`, so it cannot abort the fan; it contributes nothing that run and is retried the next.
      - **A label must never assert a cause the code did not check.** "Last.fm has no such account" was a conclusion from "a fetch for this row failed", which does not support it. The report now says *row skipped this run* and names the handle separately in `deadAccounts` as *account not read (404/403)*. Same class of problem as the "a report nobody can read is not a report" note above, arriving as a report that was readable and false.
      - **`LFM_DEAD_KEY` went `bu_lfm_dead_v1` → `v2` deliberately.** Every retirement in v1 was recorded under the wrong rule *and* under the pre-isolation whole-fan throw, so none of it is evidence. Leaving it would have kept real listeners skipped up to 24h each with the fix deployed and ineffective. Cost of starting fresh: one retry per affected row.
      - Mutation-tested in `test_scrobble_rate.mjs` §9c: putting 403 back reproduces the report exactly (`hits: 3`, `0 calls` on the fifth run, row listed as skipped), and retiring on any error also fails §9b.
    - **LIBRE.FM IS BLOCKED BY CLOUDFLARE, NOT BY THE ACCOUNTS — the 403s say nothing about the fans.** Settled 2026-11-29 with `probe-librefm.yml`, which exists because a 403 on one account is indistinguishable from a 403 on all of them unless you ask about an account that *cannot* exist. **Every** request answered **403**: `souralis`, `ttwieo`, a nonsense username (the control), a call with no user, a call with no method, and **`https://libre.fm/` itself**. Headers: `server: cloudflare`, `cf-ray: …-IAD`, and an HTML block page rather than a JSON API error.
      - So `souralis` and `ttwieo` are **not evidenced as gone**, and nothing about the API or usernames is involved — Cloudflare refuses the datacenter IP outright. **Vercel is a datacenter too**, so `/api/cron-scrobbles.js` can never read a Libre.fm account.
      - **The fan's BROWSER can, though** (`librefmFetch`, `index.html:14243`), from a residential IP Cloudflare probably allows. So a Libre.fm fan's plays reach the board **only when they open the site** — a residual instance of the original *"you keep failing to fetch scrobbles unless people get on the website"*, this time caused by Cloudflare rather than by our code. **Unverifiable from here**: every machine available to a session is a datacenter IP, so confirming it needs a real browser on a home connection.
      - **The report no longer gives it the same label as a missing Last.fm handle.** `refresh-scrobbles.yml` prints librefm 403s as *"LIBRE.FM UNREACHABLE (Cloudflare blocks our IP — says NOTHING about this account)"*. Grouping it with genuinely absent handles was the same error as *"Last.fm has no such account"*: a label asserting a cause nobody checked.
      - **Nothing was changed about counting.** A 403 was already isolated and already not grounds for retirement, so the behaviour is correct; only the wording and this note were wrong/missing. Retrying every run is deliberate — the block could lift.
      - **"WHY DID IT WORK BEFORE?" — THE CHANGE IS ON THEIR SIDE, AND IT IS NOT OUR USER-AGENT.** Asked 2026-11-29, and the obvious suspect was tested first *because* it was the fixable one: Cloudflare bot protection is a dial a site owner turns up, and turning it up breaks exactly the callers sending an unusual UA — `librefmFetch` is a bare `fetch(url)` with **no headers at all**, so it sends Node's default. If that were it, the fix was one line. **It is not.** Same IP, same URL, same second, only the UA differing: `blinks-united-probe`, curl's default, `node`, Chrome-on-macOS and Firefox-on-Linux **all 403**, as does Chrome's UA with its `Accept`/`Accept-Language` too. `alpha.libre.fm` and `turtle.libre.fm` 403 identically, so the API has not simply moved.
        - **The page names which refusal it is, and the number was the point of looking.** `403` alone covers four situations with opposite fixes, and the first probe only ever printed the leading 160 bytes — boilerplate shared by all of them. The body is Cloudflare's **"Sorry, you have been blocked · You are unable to access libre.fm"** WAF page, with *"this website is using a security service…"*, a `/cdn-cgi/challenge-platform/scripts/jsd/main.js` tag and *"Please enable cookies"*. **Not 1015** (rate limited — which would have been ours to fix by asking less often, and would have fitted "it worked before" neatly), and not a bare IP-ban page.
        - **So nothing we send gets through, and nothing in our code caused it.** `librefmFetch` has been one unchanged bare fetch since Libre.fm support landed 2026-07-24. Whoever runs libre.fm put Cloudflare in front of it and its bot protection now refuses non-browser clients outright, the homepage included.
        - **IT NEVER WORKED SERVER-SIDE IN THE WINDOW WE CAN SEE — measured 2026-11-29, and the answer is the absence, not a date.** No server-side log or board field records a per-source Libre.fm success: the client folds a fan's Libre.fm plays into their combined totals before submitting, and `providerScores` carries only Musicat and Stats.fm. The one piece of our own data that carries it is `bu_lfm_cache_v1`, where an entry is written **only** after a successful read and **only** by the cron. Read with `redis-report.yml`'s new `account:` input (`GET /api/redis-report?account=…`):

          | handle | service | all titles last read together |
          |---|---|---|
          | `souralis` | librefm | **no cache entry at all** |
          | `ttwieo` | librefm | **no cache entry at all** |
          | `ilyanav` | lastfm | **no cache entry at all** |
          | `blackpinkshazam` | lastfm | 2026-11-28 12:51 UTC |
          | `rllyanav` | lastfm | 2026-11-29 06:08 UTC |

          **268 accounts hold a stamp; these two hold none.** So the cron has never once completed a read of either Libre.fm account, and "it worked before" cannot refer to the server path within this window — it was the fans' own browsers, or it was before the window starts.
          - **THE WINDOW IS THE LIMIT OF THE CLAIM, AND IT IS SHORTER THAN "EVER".** The evidence begins when `bu_lfm_cache_v1` first held data — the 2026-11-03 call-budget fix that introduced it — so this shows **~4 weeks** of never working, not "never". `git log -S` cannot confirm that date either: the oldest commit touching the key is `6f2ff29b` (2026-11-20), which is the repo's **import boundary**, not the introduction. Before early November there is no evidence in either direction and there is no way to make any.
          - **`ilyanav` has no entry either, and it is a LAST.FM handle** — so an empty entry is not a Libre.fm signature, it is the signature of a handle that never answers. It fits: `yana` carries two Last.fm handles, `rllyanav` works and `ilyanav` is one of the 83 dead ones. That it lands the same way on a different service is a consistency check on reading absence this way, not a hole in it.
          - **A stamp is a LOWER BOUND** — `tFull` advances only on a full read, so a healthy but idle account also sits at an old one, which is why the report prints the whole cache's spread (oldest / median / newest, and counts within 24h and 7 days) underneath. Judge one account against the others, never alone. Today's spread is compressed by the `also:` additions above: a `TRACKS_SIG` change invalidates every entry's all-time coverage and forces a full read, so every account read since that deploy carries a fresh stamp.
          - **The cache key is NOT type-prefixed** (`ukey = u.toLowerCase()`), so a present entry would be ambiguous if a Last.fm handle shared the name. An **absent** one is not, which is what made this reading safe here.
        - **The stakes are two rows, and neither fan is invisible.** Measured with `probe-dead-handles.yml`: `librefm` appears on exactly 2 of 212 entries, and both carry working sources besides — `yana` has `lastfm/rllyanav`, `lastfm/ilyanav`, `musicat/moneyonmymind`, `listenbrainz/bponrepeat` *and* `librefm/ttwieo`, refreshed that day (`daily_date 29/11`, `weekly_all 24`); `blackpinkshazam`'s Last.fm handle works. What the block costs is only what those two scrobbled **exclusively** to Libre.fm — not their rows.
        - **The browser claim above is now more plausible but still NOT verified, and there is a second unknown behind it.** The block page ships a JS challenge, which a real browser can clear and curl can never fake — that fits "a home browser gets through". But a page-side read also needs libre.fm to send CORS headers for a cross-origin fetch, and a Cloudflare block page does not carry them, so "the browser path works" requires *both* the challenge clearing *and* the API allowing the origin. Neither is testable from any machine a session has. Do not write it up as established.
    - **The skip list had a second, separate bug — FIXED 2026-12-28 (`bu_lfm_dead_v3`), and the owner's one-line correction is what made the fix the opposite of the obvious one.** `markMiss` filed under the fan's **display name** while the end-of-run prune kept only linked **handles** (`live.add(a.username.toLowerCase())`), so for any fan whose display name differs from their handle the record was deleted in the same run and `hits` never reached `DEAD_AFTER = 3`. That is why `dead: []` appeared alongside ten 404s. It worked only via the fallback `[{ username: e.username }]`, i.e. only for a fan with no linked accounts — the one case where it is not needed.
      - **"MIS-KEYED, SO MAKE THE PRUNE KEEP THE ROW KEY" WAS THE WRONG FIX, AND IT WOULD HAVE ARMED THE BUG.** Written up here as *"hits never reaches DEAD_AFTER"*, which implies the goal is for it to reach it. The owner's reply: ***"1 display name can have multiple scrobbling accounts."*** One row on this board carries **38 Last.fm handles plus 2 Stats.fm accounts** (`nxusrem`). `isDead(entry.username)` returned **before the account loop**, so three 404s on ONE handle would have silenced every working account on the row — the `blackpinkshazam` failure (a Libre.fm 403 on a different handle killing a working Last.fm account) arriving by a second route.
      - **So the broken prune was failing SAFE, by accident.** Nothing accumulated, so nothing was wrongly retired. Retirement fired only where a row key happened to equal its single handle — the ~38 mistyped-handle rows — i.e. only the case that cannot do this damage. **A bug that has never once done harm is not evidence the behaviour behind it is sound.**
      - **The fix: key on `type:handle`, skip the ACCOUNT, never the row.** The skip moved inside `refreshUser`'s account loop, keeping the budget saving it was built for (no call, no time off the run's clock) while the owner is still refreshed from everything else they have linked. `.dead` now carries `<row>: <type>/<handle>`, and `refresh-scrobbles.yml` says **ACCOUNT SKIPPED**, not `ROW SKIPPED` — a row is no longer skippable, so the old label would assert something untrue.
      - **THE EVIDENCE HAD TO MOVE TOO, and that was a second reason `hits` never grew.** `refreshUser` isolates each account and does **not** rethrow for a fan who still has something readable, so the only place the handler ever learned of a 404 was the **all-dead rethrow**. Per-account outcomes now travel out in `lfmAcctFail`/`lfmAcctAlive`, applied **once after the loop** (fans refresh three at a time, so draining a shared array mid-flight would file one fan's marks under another's name) and **before the prune**, or a handle marked this run is pruned before it is ever written.
      - **The real error text travels with the mark, never a synthetic one.** The first draft passed `markMiss(key, 'HTTP 404')` — a string built to satisfy the regex that owns the 404-only rule, which would have put a second copy of that rule in the file. It is the mirror image of the all-dead rethrow, which must carry the **original** error for the same reason: a message of our own wording silently stopped matching and the list stopped accumulating. So a 403 is pushed too and `markMiss` declines it.
      - **ONE KEY BUILDER (`acctKeyOf`), BECAUSE THE FIRST DRAFT OF v3 RE-CREATED v2 IN A NEW COSTUME.** The prune hand-spelled the handle as `.trim().toLowerCase()` and missed `normHandle`'s **leading-`@` strip** — and `@hafsablink` is on the board — so a mark written under `lastfm:hafsablink` would be pruned under `lastfm:@hafsablink`, deleting the record in the run that wrote it. Silently, exactly as before. **The two prunes look like duplicated code and are deliberately not the same**: the cache prune keys on the bare handle because `lfmCache` is keyed that way, and copying it is the bug.
      - **`test_scrobble_rate.mjs` §9d is the regression test, and nothing had ever covered this case** — one fan, two Last.fm handles, one 404ing for ever. It asserts the dead handle stops being asked for **and the working one does not**, the fan stays in `refreshed`, only the dead handle is named, and the mark survives the prune. **The dead handle carries a leading `@` on purpose**: without it, the mutation that reintroduces the hand-spelled prune passes every check.
      - **THE CENTRAL MUTATION IS A NO-OP ON ITS OWN, which is the finding.** Restoring the row-level short-circuit alone fails **nothing** — under v3 keying nothing ever writes a row-named key, so `isDead(entry.username)` is always false. **The fix has two independent halves (what gets marked, and what gets skipped) and reverting either alone changes no behaviour**, so no single-line regression can bring this bug back.
      - **AND REVERTING BOTH REPRODUCES v2'S *HARMLESS* FORM, NOT ITS DAMAGE — THE MUTATION THAT MATTERS IS THE FIX I ALMOST MADE.** Row-keyed marks + row-level skip + the row-keyed prune (`M5`) fails 5 checks but **not** *"still asks for the fan's WORKING handle"*, because that is v2 exactly: the prune eats the row-keyed mark, nothing ever retires, and the fan is fine. Keeping row keys in the prune as well (`M6` — *"mis-keyed, so make the prune keep the row key"*) is the version with teeth, and it fails **7**, among them **`and still asks for the fan's WORKING handle (0 calls)`** and **`so the fan is refreshed, not skipped (["real"])`** — `twin` gone from the board's refreshed list over one dead handle, which is the damage the owner's correction predicted, reproduced. **A mutation that reproduces the historical bug is not the same as one that reproduces the harm**, and here they are different edits. Removing the per-account skip fails 5, the bare-handle prune 7, the hand-spelled prune 3.
      - **The two tests are not supersets.** §9d passes trivially under a row-keyed list that cannot accumulate, so §9 (which proves the list *does* retire, after exactly three misses, and lets go after a day) is what makes §9d mean anything. §9 in turn says nothing about granularity.
      - **The test read the Redis key as a literal and that is what caught the bump**, failing two checks the moment the key went to `v3` — a real failure against the test, not the code. It reads `LFM_DEAD_KEY` and `acctKeyOf` from the module now, so the mark's spelling cannot be checked against a copy of itself.
    - **OUTCOME, measured 2026-11-29: the goal has been reached twice since the fix — 2026-11-26 (15,656) and 2026-11-28 (15,442).** Oct 30 (15,682) is no longer the last time. Neither new day is flagged `derived`, so both were captured live. Read with `probe-goal-coverage.yml`, which now prints `GET /api/leaderboard?action=goal-history` first.
      - **Coverage went 36% → 80%** (170 of 212) and **calls/user 61 → 4.2** (478 ÷ 113 refreshed, run `45956940185`), which is the ~4.8 steady state this file documents. 113 refreshed per run covers the 212-row board in about two hourly runs. `dead` (rows skipped) is **empty** after the `v2` key reset, and a run isolates ~**72** unreadable accounts while still counting their owners — the first live confirmation that the isolation path does its job.
      - **Coverage is no longer the limiting factor, so a short day is now real activity.** 2026-11-27 fell short (6,500 at 11:31 UTC) and 11-29 read 9,780 at 17:41 UTC. Do not re-diagnose the pipeline on a short day; check `calls/user` and the coverage percentage first, and if those hold, the day was simply quieter.
      - **The 42 uncounted rows are NOT proven inactive, and the probe cannot prove it either.** Its live recount walks the fan's *linked Last.fm/Libre.fm handles* — which for these rows are the dead ones — so it reports 0 for the same reason the cron does. Their real activity is **unknown, not zero**. (On 2026-11-22 the sample found 146–200 plays each because those fans had *working* handles and were merely unrefreshed; the remaining 42 are the broken-handle population, so the two samples are not comparable.) ~30 of them have a single mistyped handle (`Faith`, `Mahi`, `ain`, `blackPink@gmail.com`, `Userlast.fm`, …) which **no backend fix can reach** — the handle has to be corrected, or the signup field validated.
    - **`?action=goal-history` derives from FOUR tracks while the live bar counts TWENTY.** `aggregateGoalDaysFromCounts` sums `jump + shutdown + ddududu + go` from `user_daily_counts`, but `computeDailyCommunityTotal` sums all of `CAMPAIGN_TOTAL_IDS`. So a **`derived: true`** day is a 4-track figure judged against the same 15,000 bar and will under-report badly — the same list-drift shape as the `MILESTONE_TRACK_IDS` banner and the `*_all` sums that stopped at `lwm`. It did not affect the two new days (both captured live, not derived). Not fixed; the `user_daily_counts` columns for the other 16 tracks do exist, so the sum is wideable.
    - **The goal history records only days that CROSSED 15,000** (`GOAL_HISTORY_KEY`, gated on `goalTotal >= GOAL_PRIMARY`), so a near-miss stores nothing. There is no way to tell whether Nov 1–21 were 14,900 or 8,000, and no baseline to measure a fix against. The absence since Oct 30 is the only evidence there is.
  - **ONE SONG CAN BE SEVERAL LAST.FM TRACKS, AND THE ALL-TIME FIGURE SAW ONLY ONE OF THEM — Power Trip was 46% short.** Reported as *"some fans reported issues with tracking jennie's power trip and i think it's because on spotify you can find two different credits"*. Exactly right. Measured 2026-11-29 with `probe-lastfm-title.yml` (two runs, one per credit):

    | Last.fm artist | title | listeners | plays |
    |---|---|---|---|
    | `Jennie` | `Power Trip` | 23,931 | **114,938** ← the only one counted |
    | `Jennie` | `Power Trip (from GTAVI: The Album)` | 11,362 | **83,925** |
    | `JENNIE, Grand Theft Auto VI` | `Power Trip (from GTAVI: The Album)` | 551 | **11,811** |
    | `JENNIE, Grand Theft Auto VI` | `Power Trip` | 1 | 1 |

    114,938 of 210,675 — **95,737 plays and ~12,000 listeners invisible**. Fixed by giving a `TRACKS` entry an optional `also: [{artist, track}]` list that `fetchTrackPlaysAll` sums.
    - **Two Spotify releases are the root cause.** `1cyE4XiRueT0ANCp3CuJOK` is credited *"JENNIE, Grand Theft Auto VI"*, `66owIEhGwAjAi2yPmwa2dU` just *"JENNIE"*, so what a fan scrobbles depends on which they played. **On the Spotify side those two ids report the IDENTICAL `play_count` (5,333,737)** — a merged count, the `merged_with` signature documented above — so **/streams must keep counting one id and summing them would double count.** The split is a Last.fm-side problem only; the stream counter was never wrong.
    - **Only the all-time figure was ever affected.** `trackKey()` strips the parenthetical and the artist compare is `includes`, so today/this week matched every variant all along. The fan-visible symptom is therefore specific: **all-time low while daily looks right.** That asymmetry is the fingerprint of this bug.
    - **THE DEDUP IS THE DANGEROUS PART, NOT THE SUM.** Last.fm autocorrects: `pOwEr tRiP` returns `name='Power Trip' artist='Jennie'` with the **same mbid**. Querying every spelling and adding them up counts one track twice and **invents plays nobody made** — worse than the undercount, because it flatters and nobody reports it. So the sum dedups on Last.fm's **resolved** identity (mbid when present, else resolved artist+name), which also makes a redundant `also` entry harmless instead of harmful. The stylization itself needed no entry.
    - **`also` is part of `trackSig`**, or adding a spelling leaves every cached entry valid and idle fans keep the old low figure forever — precisely how the Sun Showers title correction failed to reach anyone who had stopped scrobbling.
    - **Cost: one request per spelling on a FULL read only** (20 songs → 23 requests). The idle gate and the delta path are untouched for 19 of 20 songs; a fan who actually played Power Trip re-reads 4 titles instead of 1. Runs are already budget-bound at ~113 of 212 rows, so this trims coverage per run slightly — drop the 1-play variant first if it ever needs the room.
    - **The comment on the old entry named this exact trigger and was wrong by then:** it claimed the suffixed forms *"do not exist on Last.fm at all"*, probed hours after release before anyone had scrobbled one, and said to re-probe *"if the all-time figure ever looks low against the daily one"*. It did, and nobody re-probed until fans complained. **A probe result about a brand-new release has a shelf life; record when it was taken and re-run it, don't inherit it.**
    - **It was not only Power Trip. `audit-track-spellings.yml` (read-only) checks all 20 songs and found four more splits**, measured 2026-11-29. It does **not guess spellings** — guessing is what produced the wrong Power Trip comment — it asks Last.fm what tracks it *has* whose title normalises to ours under a matching artist, using the matcher mirrored from `cron-scrobbles.js`, and prints a ready-to-paste `also:` list with plays recovered and requests cost. `TRACKS` is parsed from the module so the audit cannot drift from what the cron counts.

      | song | counted | missed | share | added |
      |---|---|---|---|---|
      | `ddududu` | 13,778,693 | 523,014 | 3.7% | **+5** (83,302) |
      | `newtrick` | 811,833 | 3,233 | 0.4% | **+2** (3,233) |
      | `lwm` | 90,801 | 3,183 | 3.4% | **+1** (3,183) |
      | `sawadika` | 2,318,046 | 2,610 | 0.1% | **+1** (549) |

      The other 15 are clean, and `powertrip` reports **missed 0** — the fix is complete for it.
    - **DIFFERENT RECORDINGS ARE DELIBERATELY NOT COUNTED**, decided 2026-11-29: `DDU-DU DDU-DU (Remix)` (326,726 plays), `(Live)` (73,801), `(Remix Version) [Live]` (20,354), `(remix)` (1,073), `(JP Ver.)` (16,973), `DDU-DU-DDU-DU (Live)` (785), and SaWaDiKa's `(Official Music Video)` (1,487) and `(Dance Performance Video)` (574). A campaign-rules call, not a technical one. So a full read is **32 requests, not 40**.
      - **THE ASYMMETRY THIS LEAVES IS INTENDED.** `trackKey()` strips parentheticals, so the **day and week counts DO include those remixes and live versions** while all-time does not. Narrowing the day/week matcher would *lower* fans' visible daily numbers, which nobody asked for. `test_track_spellings.mjs` §7 is where this was decided and it **fails if a future paste folds a remix in** — the audit's own output lists them, so that is the easy mistake.
    - **REMIXES AND LIVE VERSIONS NO LONGER COUNT AT ALL, UNLESS SPOTIFY HAS MERGED THEM.** Instruction, 2026-11-29: *"from now on, don't count the remixes or live versions unless they are merged by spotify itself"* — and **nothing already recorded was touched**. Spotify decides, not us, which is better than any taste call because it is checkable.
      - **`trackKey()` still strips brackets and must keep doing so**: `Power Trip (from GTAVI: The Album)`, `Sun Showers (From "The Angry Birds Movie 3")` and `Leave With Me (Featured in Always Lalisa)` are the same recording under a longer release name. So the bracket content is now **examined** rather than discarded, and only different-recording markers (`remix`, `live`, `ver`, `instrumental`, `music video`, …) disqualify a match. A fix that excluded the release suffixes would silently undo the Power Trip work.
      - **A Spotify-style `' - Remix'` suffix never matched anyway**, verified rather than assumed: `trackKey` keeps the suffix's letters, so `ddududduduremix` ≠ `ddududdudu`. Only the **parenthetical** forms were ever counted, which is why brackets are the only thing inspected.
      - **Applied to the scrobbled title only, never to our own `t.track`** — a tracked song whose official title one day contains "Version" would otherwise stop matching itself.
      - **`SPOTIFY_MERGED_VARIANTS` is empty because nothing is merged, measured not defaulted.** All **nine** tracked DDU-DU DDU-DU variants have distinct counts (903,916,577 / 96,008,604 / 82,306,248 / 43,300,854 / 14,269,431 / 11,076,652 / 8,708,746 / 5,689,630 / 4,103,382). When Spotify merges, every id in the group returns the **identical** play_count — `collapse_merged()` in `fetch_artist_streams.py` logs it the run it happens and `probe-track-playcount.yml` confirms it; add the Last.fm title then. Spotify re-splits too, so an entry is as removable as it is addable.
      - **IT HAD TO GO INTO ALL FOUR MATCHERS, AND "BOTH" WAS THIS NOTE'S OWN BUG — TWO PATHS WENT A MONTH STILL COUNTING REMIXES.** The line here used to read *"IT HAD TO GO INTO BOTH MATCHERS"* and named the cron and the badges page. There were never two. A play reaches the board down **five paths carrying four title matchers**, and `test_scrobbler_track_lists.mjs` has listed all five at the top of its own file the whole time — the list was one file away and never consulted. `api/statsfm.js`'s own comment even says *"one of the three matchers"*. Found 2026-11-29 when asked to confirm the other scrobblers were counting correctly.

        | path | matcher | all 20 songs | remix/live excluded |
        |---|---|---|---|
        | Last.fm / Libre.fm | `cron-scrobbles.js` `trackMatches` | ✓ | ✓ from the start |
        | ListenBrainz | **same** `trackMatches` (3 call sites) | ✓ | ✓ inherited |
        | BU browser extension | `ingest-scrobble.js` `matchTrack` | ✓ | **✗ → fixed** |
        | Musicat / Stats.fm | `statsfm.js` `countTracks` | ✓ | **✗ → fixed** |
        | the badges page | `index.html` `_scrobbleKey` | ✓ | ✓ from the start |

        So a fan on the extension, or listening on Spotify with Stats.fm linked, counted `DDU-DU DDU-DU (Remix)` toward the campaign track while a Last.fm fan did not — **the same number meaning two different things depending on how the fan listens**, which is precisely what `test_artist_credit_parity.mjs` exists to prevent. Verified before fixing by reproducing each matcher against the variants the audit found: 6 titles wrongly counted on each.
        - **STATS.FM IS THE BROADEST MATCHER, so it was counting the most.** It matches `name.startsWith(t.prefix)`, which takes the bracketed form **and** the Spotify dash form `ddu-du ddu-du - remix` that the three title-equality matchers always refused (`trackKey`/`keyName` keep the suffix's letters). Hence `variantText` now inspects **the bracket content and a spaced-dash suffix**; the dash half is load-bearing only in `statsfm.js` and is carried by the other three so the rule is **one text in four places** rather than two that drift. Split on a **spaced** dash, or `DDU-DU DDU-DU` splits on its own hyphens — asserted.
        - **The prefix match itself must stay.** It is what makes `power trip (from GTAVI: The Album)`, `sun showers (from "the angry birds movie 3")` and `leave with me (featured in always lalisa)` match without that list carrying each suffix. The test pins `name.startsWith(t.prefix)` as still present for that reason.
        - **A refusal on the extension path is not a lost play.** `matchTrack` returning null sends the scrobble to `classifyArtist`, so a remix still counts toward the fan's total BP scrobbles — as Pink Venom does on the Last.fm side — just not toward a campaign track.
        - **`statsfm.js`'s `countTracks` is declared INSIDE its request handler and cannot be imported**, so the test drives its rule directly *and asserts in source that the filter calls it*. Without that, a file declaring `isDifferentRecording` and never calling it passes every behavioural check while counting remixes — the "no-op patch reports as a passing mutation" trap, one level up.
        - **A test that checks two of four paths and reports parity is worse than no test**, because it reports the absence of what it did not look at. That is how this passed green through the whole month. Mutation-tested: unwire the Stats.fm rule (2 failures), drop the extension's exclusion (7), revert the dash half (3); earlier, server exclusion removed (12), client exclusion removed (6), marker list neutered (12).
      - The client's own comment used to offer `"SaWaDiKa (Thai Ver.)"` as an example of something that matches. It no longer does, and the comment was corrected rather than left to mislead.
    - **STATS.FM SPELLS HER `LiSA` AND WE COMPARED WITH `===`, SO EVERY LISA TRACK READ ZERO ON THAT PATH FOR EVERY FAN.** Reported 2026-12-04 as *"I think you're having issues fetching scrobbles from stats.fm in particular about leave with me and cce"*. The whole bug was one character of casing in `api/statsfm.js`:

      ```js
      artists.some(a => a.name === t.artist)   // 'LiSA' === 'LISA'  →  false
      ```

      Eight tracks — `sawadika`, `v12`, `cobra`, `tarantino`, `cutuoff`, `sweat`, `lwm`, `ccety` — counted **0** for every fan with a Stats.fm account, for as long as that matcher has existed. Fixed with a helper that lowercases and trims both sides; the other four artists are spelled as we spell them, so nothing else on the board was affected.
      - **IT WAS INVISIBLE BECAUSE THE ENDPOINT ANSWERS `0`, WHICH IS ALSO WHAT "NEVER PLAYED IT" LOOKS LIKE.** And the *same account's* BLACKPINK/JENNIE/JISOO/ROSÉ figures matched Stats.fm's own screen to the digit — JUMP 12, Shut Down 6, DDU-DU 4, GO 3, new trick 11, Power Trip 16, Sun Showers 16 — so the path looked healthy. **One artist's casing differing is not something anyone spots by eye**, and the fan-visible symptom is specific: *this one member's songs are zero while everyone else's are right.*
      - **The four-matcher parity test could never have caught it.** `test_scrobbler_track_lists.mjs` compares the paths on **titles**; this was an **artist string**, and `statsfm.js` held the only `===` of the four (the other three lowercase already). A parity test tells you the paths agree, not that they are right.
      - **BLAST RADIUS, MEASURED — `probe-lisa-gap.yml` (read-only), run `47291153799`.** It walks the board, finds every row with a Stats.fm account and asks the now-fixed `/api/statsfm` what those eight tracks come back as; since the board held 0 for all of them, that figure *is* what the fan was missing. **213 rows, 46 carry Stats.fm (51 accounts); 12 fans were short, 5,682 plays restored** (the raw total prints 5,889 — one row has the same handle linked twice and is counted twice). Biggest: `Shoji24`/`decoded` 1,798 · `Alice9629`/`demibandwout` 1,290 · `Kenn Delegencia` 621 · `lunaenbleu`/`inpinkmood` 467. **SaWaDiKa was most of it** on nearly every row.
        - **14 of the 51 accounts answered HTTP 502 and were NOT read.** They are unmeasured, not unaffected — the real figure is a floor. A 502 there is our own endpoint failing to reach Stats.fm, and says nothing about the account.
        - **`ccety` reads 0 in every lifetime breakdown, and that is NOT evidence nobody played it.** CLAUDE.md records `range=lifetime` as nulling `streams` for some free accounts, and a track hours old sits at the bottom of a lifetime ranking. The day window is where a release-day play shows: 76 plays across the affected fans came from `today`. Judge a brand-new track on the window, never on lifetime.
      - **A case-insensitive artist compare alone would be unsafe, and the title prefix is what carries it.** There is an unrelated Japanese artist also spelled `LiSA`; she would need a release whose title *starts with* one of ours before a single play could be miscounted. `test_statsfm_artist_case.mjs` asserts the bare `===` is gone, that the filter calls the helper, that the helper lowercases **both** sides, and that `name.startsWith(t.prefix)` and `isDifferentRecording()` are still there — `countTracks` is declared inside the request handler and cannot be imported, so the source assertions are what stop the behavioural half drifting. Mutation-tested three ways (restore the `===`: 2 failures; helper stops lowercasing: 1; drop the prefix guard: 1).
      - **STATS.FM HAS HER MERGED WITH THE JAPANESE SINGER LiSA. THE TRACK FIX IS RIGHT; THE SAME FIX ONE FUNCTION ABOVE WAS WRONG AND WAS REVERTED.** The user's read — *"i think it's stats fm wrongly tagging it as LiSA"* — was correct, and chasing it undid a commit of mine from twenty minutes earlier. Asked *"Why did that happen?"*, `MEMBER_MAP[n]` looked like the identical bug by a different mechanism (an exact keyed lookup, so a search for `===` never finds it) and was "fixed" case-insensitively on that reasoning alone. **Then it was measured** — `probe-statsfm-artist.yml`, run `47294346312` — and the reasoning was backwards. Stats.fm holds **several artist records whose names differ only by case, and they are different artists**:

        | Stats.fm id | name | genres | `externalIds.spotify` | this fan's streams |
        |---|---|---|---|---|
        | `164843` | `LISA` | k-pop, pop | **none**, 0 tracks | **15,986** — hers |
        | `93565` | `LiSA` | anime, j-pop, j-rock, **k-pop** | `5L1lO4eRHmJ7a0Q6csE5cT` **+** `0blbVefuxOGltDBa00dspv` | 3,251 |
        | `164844` | `ROSÉ` | — | — | 13,243 |
        | `6327319` | `Rosé` | — | — | 809 |

        That first id on `93565` is **`LISA_ID` in `fetch_artist_streams.py`**. So `93565` is BLACKPINK's LISA **merged into the Japanese singer's record**, under the Japanese spelling — two Spotify artists, one Stats.fm record, genre list carrying both. **Spotify itself credits `LISA`** (`probe-track-playcount.yml` on `391cyQGBom3dN2oCqE5r62`: *credited to LISA*), so the lowercase `i` is Stats.fm's tagging error, not a name to follow.
        - **`MEMBER_MAP['LISA']` was matching her all along, so NOTHING was ever dropped there.** Folding `'LiSA'` in does not recover her plays — it **adds a stranger's**, and for the sampled fan that was 3,251 streams walking into `memberPlays.lisa`. A merged record cannot be split from outside, so no amount of care makes that figure hers. The whole premise of that commit ("her plays fell out of `memberPlays.lisa`") was false, and the fix was net harmful.
        - **THE TWO LEVELS NOW USE DELIBERATELY DIFFERENT RULES, AND MAKING THEM AGREE IS THE REGRESSION.** `countTracks` is case-**insensitive** because a **title prefix has already matched** — the Japanese LiSA would need a song titled like one of ours before a play could land wrong. `MEMBER_MAP` is case-**sensitive** because the name is its *only* condition, so case is the one thing separating two people. Symmetry looks like quality here and costs accuracy.
        - **NFC stays at both levels; lowercasing does not.** An NFC `É` and an NFD `E`+combining-acute render identically and are different strings, so normalising them equates **two spellings of one name** — a pure win. Lowercasing merges names belonging to **different people**. That is the whole distinction, and `Rosé` (`6327319`) next to `ROSÉ` (`164844`) is the same shape waiting on another member.
        - **The map's keys are built through the normaliser rather than written out.** A hand-written `'rosé'` key is unreviewable exactly as `'DDU‐DU'` is, and the wrong form is a key that can never match with nothing in the diff. **Writing it as `'rosé'` was tried first and the editor turned the escape into the literal character** — the trap one level up — so normalising the display name at build time beats pinning its form.
        - **The tripwire's own most important check passed against broken code.** `/const n = artistExact\(item\.artist\?\.name\)/` matched as a **prefix**, so appending `.toLowerCase()` at the call site — which *is* the wrong fix being re-applied — failed nothing. Anchored to the `;`. The note-is-present check was also replaced with one requiring **both record ids and the probe name**, because a note saying "on purpose" invites disagreement while the evidence invites checking. Mutation-tested five ways, 1 real failure each.
        - **IDENTITY NOW COMES FROM THE SPOTIFY ID, WHICH IS THE ONLY KEY BOTH SIDES AGREE ON** (`MEMBER_BY_SPOTIFY` in `api/statsfm.js`, `43ac697a`). The user's steer — *"you will have to look for the artist AND the title since we have the titles on our own"* — is right about where the authority lies, and the artist half of it is an **id**, not a string: Stats.fm's own id is their internal key and the display name is a label they got wrong. Each `top/artists` record carries `externalIds.spotify`, so that decides, and the name is only a fallback for a record carrying none.
          - **THREE RECORDS CARRY TWO SPOTIFY IDS AND ONLY ONE IS A MERGE — resolving them first is what saved the group.** A rule keyed on *"holds an id I don't recognise"* was the obvious design and would have condemned BLACKPINK, JENNIE and ROSÉ alongside the one real merge. Resolved against Spotify's own artist pages (`probe-statsfm-artist.yml` run `47296482898`):

            | Stats.fm | name | extra id | resolves to | verdict |
            |---|---|---|---|---|
            | `124584` | BLACKPINK | `2CRHmeDQ6WBHh49Q13wLgu` | *blackpink* | duplicate of itself → **trusted** |
            | `164850` | JENNIE | `24f9YAxoloZseZHLz4iwrz` | *JENNIE* | duplicate → **trusted** |
            | `164844` | ROSÉ | `5w3DbhjT2puejcmZa2Eejn` | *Rosé* | duplicate → **trusted** |
            | `93565` | LiSA | `0blbVefuxOGltDBa00dspv` | **LiSA** (Japanese) | **merged → set aside** |

            Spotify keeps duplicate artist pages for the same person, so two ids on one record is the normal case and a merge is the exception. The three duplicates are in the map **by id**; the foreign one is in `FOREIGN_SPOTIFY` by name, so it reads as *looked up and deliberately not ours* rather than *not yet looked at*.
          - **A merged record is attributed to NOBODY and reported** as `mergedArtistRecords` — live, verified: `[{name:'LiSA', statsfmId:93565, streams:3253, wouldBe:['lisa'], with:['LiSA (the Japanese singer)']}]`, with `memberPlays` holding at `jisoo 23792 · lisa 15986 · rose 13245 · jennie 16232` and BLACKPINK's full 198,465. A short member split now says why instead of vanishing.
          - **The tracked songs were never at risk either way**, which is what makes setting the record aside cheap: `countTracks` matches **title AND artist** on the *track* list, so every tracked song counts whichever artist record it hangs off. The campaign numbers are exact; only the all-plays split is affected by the merge.
          - **"HOW CAN THEY BE WITHOUT ID?" — AND THE ANSWER OVERTURNS THE EXCLUSION ABOVE FOR LISA.** Asked 2026-12-04. `164843` reports **14.5M followers and `spotifyPopularity: 74`** — figures that can only come *from* Spotify — while `externalIds.spotify` is `[]` and `/artists/164843/tracks` returns **zero tracks**. Spotify stats, no ids, no tracks is the signature of a record Stats.fm **merged away**, leaving a shell that still holds historical attributions. Measured (`probe-statsfm-artist.yml` run `47380114504`):

            | window | records carrying her plays |
            |---|---|
            | last 24h | **`93565` only** — 32 |
            | last 7d | **`93565` only** — 138 |
            | last 30d | **`93565` only** — 661 |
            | all time | `164843` 15,986 **and** `93565` 3,253 |

            And **every one of her track credits carries id `93565`**: `LALISA`, `MONEY`, `Rockstar`, `SaWaDiKa`, `Tarantino`, `Leave With Me`, `Christmas Came Early` → `artists=[(93565, 'LiSA')]`. `93565`'s own top-20 reads as Japanese songs because those outrank hers *for the general population*, not for a BLINK.
            - **So excluding `93565` freezes her member split at a stale figure and drops every new play.** On a release week — the one week it matters — her recent plays contribute **nothing**, exactly the shape of failure this file keeps recording.
            - **BUT THE ARITHMETIC CLOSES ON NEITHER SIDE, so no exclusion rule and no inclusion rule is right.** Her tracked-and-known titles alone sum to **10,897** all-time (`LALISA` 3,590 + `MONEY` 3,035 + `Rockstar` 2,980 + `SaWaDiKa` 719 + `Tarantino` 573) under a record whose whole aggregate reads **3,253**. A track list and an artist aggregation that disagree by 3× cannot both be describing the same plays, so `top/artists` is **not** the sum of the track credits beneath it and neither record's figure equals her plays. Including `93565` adds an unknown amount of the Japanese singer; excluding it freezes her. **`memberPlays` on the Stats.fm path is therefore unsound for LISA in both directions, and that is a vendor-data fact, not a bug we can patch.**
            - **The only sound design, not built, needs a decision:** compute her split from the **track** list using artist id **AND** title — the one place where the two together give certainty, since the Japanese LiSA has no song called SaWaDiKa. Restricted to `TRACKS` it loses `LALISA`/`MONEY`/`Rockstar` from the split; done properly it wants a per-member title list, and `FIXED_TRACKS` in `fetch_artist_streams.py` already holds each member's whole kworb catalogue. Cost: that list shipped into the handler. **Do not implement it without asking** — it changes what the member split means, and the campaign numbers (which are already exact) do not need it.
            - **What is NOT affected, re-stated because it is the part that matters:** `tracks`, `today` and `week` match title AND artist on the track list, so **Christmas Came Early, Leave With Me and every campaign song count normally** — 24h shows `Leave With Me` 18, `Christmas Came Early` 12, `Tarantino` 2 for the sampled fan. The merge costs the all-plays member split and nothing a fan's badges or the goal depend on.
          - **THE RESIDUAL, named rather than smoothed over.** Records with **no** Spotify id can only be matched on the string: `164843` 'LISA' (15,986 — hers) and also `29679207` 'LISA' (281), which is counted as hers **on the strength of the name alone** and may be another artist entirely; `6327319` 'Rosé' (809) is counted for nobody for the same reason in reverse. Unavoidable without an id, and small — do not read this path as exact.
        - **FOUR VERIFICATION RUNS READ A PRE-DEPLOY COPY AND I TOOK THE ABSENT FIELD AS A FACT.** `/api/statsfm` holds its own Upstash cache, `CACHE_FRESH_MS` = **20 minutes**, and `const cached = debug ? null : await cacheGet(cacheKey)` — so a plain probe after a deploy is served the old payload, with every figure byte-identical and the new field simply missing. Absence of a conditional field cannot tell *not deployed* from *nothing to report*, which is the trap this file already records on the visitor counter (*"the `s-maxage` I had put on the stats response served both reads from Vercel's edge"*).
          - **`debug=3` is the probe to use** — any truthy value bypasses the cache, but `debug=1` and `debug=2` are their own **early returns** (`user_ok` and `today_top_tracks`) and never reach the payload. `debug=1` also prints the fan's **entire Stats.fm profile** — bio, pronouns, linked Discord id — into the Actions log; use `3`.
        - **The probe's own verdict column was false until it carried the duplicates.** Holding only the five primary ids, it labelled BLACKPINK, JENNIE and ROSÉ *"MERGED → set aside"* — which reads as the handler misbehaving when it is the probe that is wrong, the **fourth** instance in this file of a label asserting a cause nobody checked. Its map must stay in step with `MEMBER_BY_SPOTIFY`.
        - **Two mutations passed against broken code, again for the same reason.** The behavioural checks **mirror** the rule rather than importing it (both `countTracks` and this loop live inside the handler), so neutering the guard to `if (false)` sent the merged record down the trusted path and failed nothing, and a bare search for the foreign id was satisfied by the id appearing in a **comment** two lines above. Both are anchored in source now. **A mirrored test cannot detect the removal of the branch it mirrors** — that needs a source assertion next to it.
        - **What the wrong commit cost, stated plainly:** `f711f52c` was live for about twenty minutes. It did not touch the board (the cron reads only `sfm.tracks`/`today`/`week`), only the client's member split, and no refresh ran against it. **The lesson is the order**: the first fix was measured before shipping and was right; the second was *reasoned by analogy* with it and was wrong. A bug's shape is not evidence about its neighbour.
    - **THE LIVE DAY'S CACHE KEY WAS THE LITERAL STRING `'today'`, SO FOR 20 MINUTES AFTER EVERY UTC MIDNIGHT EVERY STATS.FM FAN WAS SERVED YESTERDAY'S WHOLE DAY AS TODAY'S.** Reported 2026-12-29 from a screenshot taken at **00:10 UTC**, ten minutes into the new day: the badges breakdown read `demibandwout · Stats.fm · JUMP 114` while the fan's own Stats.fm app read **"Today: 1 stream"**. 114 was their JUMP count for the 28th, a 349-stream day — and **every track was wrong, not just JUMP** (Shut Down 50, DDU-DU 30, GO 57), because one stale payload carries them all.
      - **THE WINDOW WAS ALWAYS RIGHT. ONLY THE KEY WAS FROZEN.** `dayWindow(null)` computes `afterMs` from `siteDayStartISO()`, which is UTC midnight, so the question asked of Stats.fm moved at the rollover exactly as it should. The key was spelled `` `…:${win.dayKey || 'today'}:…` `` — and the live day's `dayKey` is **`null` by contract**, because the payload's `day` field promises *"null for today"* so a backfill cannot silently pass today's numbers off as another date. So it fell through to one literal that is the same string for every live day there has ever been. **Two individually defensible decisions that disagreed with each other**, which is the shape no single-sided check can see.
      - **IT CANNOT CLEAR ITSELF, and that is why it was worth more than the 20 minutes it lasted.** Daily counts are high-water marks (`Math.max` at `api/cron-scrobbles.js:3334`), so a fan who opened the site in that window had their browser submit yesterday's figures as today's **floor**, permanently. The card and the breakdown then disagree for the rest of the day — measured at 02:20 local: the breakdown correctly read Stats.fm `0` (the stale entry had expired and been re-fetched) while the card still read `JUMP 115`. **That disagreement is the fingerprint.**
      - **THE CRON COULD NEVER HIT IT; ONLY A FAN COULD.** Checked rather than assumed: the hourly job is a **Vercel cron at `'50 * * * *'`**, so the run after the rollover is at 00:50, a full hour after 23:50 — the entry is 60 minutes old and misses. The `refresh-scrobbles.yml` backstop slots (04:23, 10:41, 16:17, 23:58) miss it too. **The only way in is a browser opening the site in the first 20 minutes of the UTC day** — which is the one moment fans deliberately *do* open it, because it is the reset. The cron and the browser also poison *different* keys and cannot contaminate each other: the cron sends `weekFrom`/`since`/`plays` and the browser sends none, so their keys differ.
      - **THE `stale()` FALLBACK WAS THE WORSE HALF.** It serves `cached.payload` with **no age limit at all**, up to the 7-day Redis TTL, under that same frozen key — so a Stats.fm 502 (measured at **14 of 51 accounts** in one probe) just after midnight could serve figures from days earlier as today's. Keying on the date bounds it to the same day, which is what a last-good fallback is supposed to mean.
      - **Fixed with a SECOND field, `cacheDay`, never by changing `dayKey`** — whose null-means-today contract the backfill depends on. `dayWindow` and a new `sfmCacheKey` are **exported and driven by the test**, because the defect lives in the *relationship* between the window and the key and a test holding its own copy of either would agree with the original right up until somebody edited one. `test_statsfm_day_cache.mjs`, mutation-tested five ways; reverting to `dayKey || 'today'` reproduces it as `today vs today`. It also pins that **the cache still works inside a day**, since a "fix" that gave every request its own key would remove the bug and the caching together, and nothing else would notice.
      - **CLEANUP: `clear-today-counts.yml` → `?action=clear-today`.** Zeroes both stores for the matched rows and recomputes. **Both stores or neither** — the board (Redis) and `user_daily_counts` (Supabase) max-merge against each other through the cron, so clearing one lets the survivor put the figure back on the next run and the cleanup reads as having silently failed. Clearing is safe because **neither store is a source of truth**: both are recomputed from the scrobblers every run, the plays stay at Stats.fm and in `extension_scrobbles`, and the floor only ever prevents a *decrease*, so a source that is unreachable during the recompute is restored by the run after it. Dry by default. Applied 2026-12-29: **2 rows, 254 plays, largest row 253.**
        - **THERE ARE TWO FLOORS AND "BOTH STORES" IS ONLY THE SERVER'S HALF. THE SECOND ONE LIVES IN THE FAN'S BROWSER AND NO CLEAR CAN REACH IT.** `applyTodayFloor` (`index.html`) keeps today's counts for the **core five** (`jump`, `shutdown`, `ddududu`, `ltal`, `go`) in `localStorage`, guarded by the day key and the linked-account fingerprint. The 2026-12-29 midnight cache fault wrote yesterday's whole day onto the page; this floor stored it; and from then on **every load re-applied it AND re-submitted it to the server**. So the cleanup above cleared correctly three times and the figures came back within minutes each time.
          - **MEASURED, which is the only thing that settled it** (`2026_12_probe_today_floor.sql`, read-only, figures not handles): the row was cleared at **08:45** UTC and every row on the board was recomputed at **08:51:44** — then that one row was rewritten at **09:06:34** carrying `115/50/30/57`, the pre-clear figures, **all four identical**. Real streaming cannot reproduce four numbers to the digit, and a write stamped 15 minutes after the recompute is not the recompute.
          - **THE FINGERPRINT IS "STUCK ABOVE THE BREAKDOWN, AND NOT MOVING."** The card sat at 115 for seven hours while the breakdown underneath climbed 0 → 81. A real figure rises; a replayed one does not. And because the floor covers exactly the core five, the stuck tracks are always the same five.
          - **THE ONLY REMEDY IS TO CHANGE THE KEY** (`bu_today_floor_v1` → `v2`, 2026-12-29), which drops every poisoned floor on the next load for **every** affected fan — not just the one who reported it. The cost is one day of floor protection, which exists to stop a partial fetch lowering a number mid-day; the server floor still covers that, and both stores are recomputed from the scrobblers every run anyway. `test_today_floor_key.mjs` pins the bump and the two guards, mutation-tested three ways (v1 restored: 1; either guard dropped: 2).
          - **ORDER MATTERS WHEN UNDOING IT:** deploy the key bump, THEN clear the server, THEN reload. A reload between the two lets the server's stale figure poison the fresh key, and the whole thing looks unfixed again.
          - **I DIAGNOSED THIS WRONG TWICE AND REPORTED THE FIRST CLEANUP AS VERIFIED.** First reading: a leftover server floor — cleared it, said it held, it had not. Second: a stale tab holding the number in memory — asked for a clean reopen, it came back anyway. Both were reasoning from the symptom; one query against the write timestamps answered it. **When a figure survives a clear, read when the row was written before theorising about why.**
        - **Its own recompute step shipped broken and reported success.** It called `/api/cron-scrobbles?key=ADMIN_KEY` when that endpoint is gated on **`CRON_SECRET` as a Bearer header**, and **`curl` exits 0 on a 401** because the HTTP transaction succeeded even though the request did not. So the clear landed, the refresh was refused, and the job went green — leaving the rows at zero and looking exactly as though the cleanup had wiped them. The wrong auth alone would have "worked" silently had `CRON_SECRET` been unset.
    - **STATS.FM STAMPS THE END OF A PLAY; EVERY OTHER SOURCE STAMPS THE START.** Read off the code of each path, not assumed:

      | source | field | the instant it marks |
      |---|---|---|
      | extension | `startedAt = floor(now/1000) − leadIn` | **play START** |
      | Last.fm / Libre.fm | `date.uts` | **play START** |
      | Chartsfy | `playedAt`, relayed from Last.fm | **play START** |
      | **Stats.fm** | **`endTime`** | **play END** |

      So a Stats.fm play and its Last.fm scrobble of one listen sit **however much of the song was played apart — minutes, not seconds**. At `SFM_DEDUP_TOL_S = 15` the pair matches essentially nothing, reports `ran: true` with zero twins, and reads exactly like *"this fan has no overlap"*. Nothing was miscounted only because that gate has never been open.
      - **THE FIX IS A CONVERSION, NOT A WIDER DIAL, and widening is the irreversible direction.** A ~4-minute window makes almost any two plays of one song pair up, which deletes real plays, and a deleted play cannot afterwards be told from one never made. `start = endTime − playedMs`; both fields are on every item already (`probe-statsfm-play-resolution.yml` lists them). **Residual, named rather than smoothed over:** a **paused** play makes `endTime − playedMs` earlier than the true start — bounded jitter in one direction, not a systematic offset, which is why the tolerance still has to be measured rather than set to zero.
      - **THE LIVE DEDUP'S OWN NUMBERS ARE THE PROOF OF THAT TABLE.** Chartsfy↔extension is start against start, and it measured a **1s median and 6s widest** on a settled window. Two clocks do not agree to the second by accident — far better evidence than Last.fm's API contract alone, which is all the `date.uts` row otherwise rests on.
      - **A MISSING OR ABSURD DURATION DROPS THE PLAY, never falls back to the end time.** A play stamped minutes late is not merely unmatched: in a playlist that repeats one song it can land on a **different real play of the same song and cancel it**. Dropping costs a candidate, finds fewer twins and over-counts — recoverable. Reported as `playsBadDuration`, its own name, because *"could not be identified at all"* and *"identified, but its duration is unusable"* are different facts with different fixes.
        - **`Number(null)` IS `0`, AND SO ARE `Number('')`, `Number([])` AND `Number(false)`.** Every one passed the finite check, produced `start = end − 0`, and stamped the play with its **END** time — the exact fallback the function exists to refuse, arriving through a coercion rather than through a decision. **Caught by the test, not by review.** A number stays a number and a non-empty string is parsed; everything else is NaN.
      - **The cache key went to `v4`** because `playTimes` changed meaning without changing its name, so every pre-existing payload had to become a miss rather than a wrong answer. The payload now **declares its own instant** (`playTimesMeans: 'play-start'`) and the probe refuses a verdict without it — a deployment predating the conversion returns end times under the same field name, and the figures would look perfectly reasonable and mean the opposite.
      - **`probe-statsfm-calibration.yml` → `?sfmcal=1` IS THE MEASUREMENT, AND IT NEEDS NO LAST.FM.** That is the point: the extension stamps a start and is a table we own, so it calibrates Stats.fm on its own while the key is Pro-refused. **It has to run before `SFM_DEDUP` could ever be flipped.** It sweeps both the **raw end times and the converted starts** against the extension — **the comparison is the result, not either column**, because a conversion that did nothing and a tolerance wide enough to hide it produce the same "converted" numbers. Prediction: raw near one song length, converted near zero.
      - **AND IT ANSWERS THE LOCAL-MIDNIGHT QUESTION IN THE SAME RUN.** Raised by the owner 2026-12-29: *"i think that stats.fm resets at midnight local, so maybe we need to calibrate that better."* Their **app** does show days in the fan's local time — that is a display choice. The **API** takes explicit epoch bounds, and the question is whether it honours them or snaps to its own day; a snap would fold an hour of yesterday into today, every day, for every Stats.fm fan.
        - **ASKED OF THE RAW END TIMES, NEVER THE CONVERTED ONES.** A converted start can legitimately precede the bound — a play that **ended** just inside the window **began** outside it — so measuring the conversion's output here would **manufacture the very finding it is looking for**. An end time cannot: if any returned play *ended* before the instant asked from, the bound was widened, with no inference in it.
        - **The giveaway is the SIZE of the overshoot**: a local-day snap costs the fan's **UTC offset** (60 min for Rome in winter), not a few seconds.
        - **THE TWO APPS DISAGREE ABOUT WHICH DAY A PLAY BELONGS TO, BOTH ARE RIGHT, AND THAT IS NOT WHAT THIS QUESTION IS ABOUT.** Stats.fm's app buckets by the fan's **local** midnight; the site buckets by **00:00 UTC**, which in winter is 01:00 Rome. So a Rome fan streaming between 00:00 and 01:00 local (00:00–02:00 in summer) sees their app say *today* and our site count it *yesterday*. **Correct on both sides, and the mismatch must NOT be "fixed"** — the boundary is 00:00 UTC because that is when Spotify's streaming day resets worldwide, which is the whole of the note at the top of this file. Expect the support question; the answer is the reset label the page already shows in the reader's own clock.
        - **A SEPARATE QUESTION FROM WHETHER THE *API* HONOURS AN EPOCH BOUND, and running the two together is how the note below got written misleadingly.** The owner's correction, 2026-12-29: *"since it was registered BEFORE 1am Rome time, shouldn't it be normal to not be on today's count? It's still part of yesterday's count on our website."* Exactly so. Nothing was unexpected and nothing was wrong.
        - **Weak evidence the bound IS honoured, not yet confirmed by the probe, and the 0 is the CORRECT answer either way:** at 01:20 UTC our breakdown read Stats.fm `0` for JUMP while their app showed 1 stream "today" — the play at 00:37 Rome is 23:37 UTC, our yesterday, so **0 is right**. The inference is only this: *had* the API widened our `after=00:00 UTC` to the fan's local-day start (23:00 UTC), that play would have been inside the window we asked for, and `top/tracks` returns per-track **aggregates** rather than individual plays, so we cannot re-filter it out — today's JUMP would have read **1**. It read 0. **Confounded** by import lag, which gives 0 for an unrelated reason.
          - **Do not read the earlier wording as "we expected 1 and got 0".** It said the play *"would have come back had the bound been snapped"*, which is true of the hypothesis and reads as a prediction that failed — sending the next person to debug a day boundary that is working. Same family as every *label asserting a cause nobody checked* in this file, arriving as a hedge that hedged the wrong clause.
          - Settled only by `?sfmcal=1`, which asks the question with no inference in it: whether any returned play *ended* before the instant asked from.
      - **`probe-statsfm-title.yml` is the tool for the next zero.** When a count comes back 0 the response cannot say *which* of the three conditions refused — a prefix we spelled wrong, an artist string differing by a character or by case, a title the different-recording rule excluded, or nothing to count. It prints the exact `name` and `artists[].name` Stats.fm returns, so the answer is read rather than guessed. **Ask it before touching the matcher**, which is how this one was found: the user's own Stats.fm screenshot, not the code, is what showed eight tracks right and two LISA tracks at zero.
    - **ADDING A RELEASE IS SIX FILES AND A COLUMN, AND THE COLUMN HAS A SEVENTH STEP THAT REPORTS SUCCESS WITHOUT DOING ANYTHING.** Done for LISA's **Christmas Came Early** (`ccety`, `391cyQGBom3dN2oCqE5r62`, out 2026-12-04T00:00:00Z) within the hour, against Sun Showers' five and a half hours. The lists: `cron-scrobbles.js` TRACKS (Last.fm/Libre.fm + ListenBrainz), `ingest-scrobble.js` matchTrack, `statsfm.js` prefix matcher, `leaderboard.js` (`rankTids`, both `TIDS`, `empty()`, the `daily_*` sum, the carry-forward list), `index.html` (TRACKS, `CAMPAIGN_TOTAL_IDS`, the per-member counting branch, DAILY_TIERS, WEEKLY_TIERS, the posted scores literal, a sub-tab), and the `user_daily_counts` migration.
      - **THE MIGRATION'S `\ir ../vma_user_votes.sql` DOES NOT PICK THE COLUMN UP.** That re-apply exists so a new track joins the voting board's streamed-ever eligibility gate — but the gate's two sums **list every column by hand**, and they stopped at `sunshowers`. The first `apply-sql` run went green: `ALTER TABLE`, `CREATE FUNCTION`, `done.` under `ON_ERROR_STOP=1`, and the new single counted **zero** toward eligibility. Nothing logs that. Found by reading `vma_user_votes.sql` after the green run; both sums now carry `ccety` and the file says so at the sums.
      - **The browser test is the one that caught the client half.** `test_scrobbler_track_lists.mjs` (text parsing, five server paths) passed while `test_track_wiring.mjs` (Playwright) failed on *"one listen counts onto its own track (ccety=0)"* and *"every track is in the posted scores"* — the card rendered in the daily grid and nothing counted onto it. Run both; they cover different halves and neither is a superset.
      - **THREE TITLES WERE IN CIRCULATION AND ONLY ONE IS SCROBBLED.** The artwork and the lnk.to landing title say *"Christmas Came Early This Year"*; the official meta tags say *"Christmas COME Early This Year"* (their typo); **Spotify shipped `Christmas Came Early`**. The card's own comment had said in advance to take Spotify's string after release, and it was read off Spotify's discography by `discover-tracks.yml`, not off the artwork. **Not yet audited for Last.fm variants** — `audit-track-spellings.yml` needs the key, which is Pro-gated. `trackKey()` strips brackets but **not trailing words**, so a *"This Year"* scrobble would NOT collapse onto this id and would need its own `also` entry; the Stats.fm prefix matcher already catches both forms.
    - **A look-alike character goes in as an escape, never a literal.** `'DDU‐DU'` (U+2010) and `'DDU-DU'` (U+002D) are indistinguishable in an editor, so a literal would be unreviewable and an ordinary-hyphen typo would duplicate the primary, be silently dropped by the dedup, and never recover its 4,038 plays. The test asserts the real codepoint is present.
    - **THE AUDIT RE-REPORTED PLAYS IT WAS ALREADY COUNTING, AND WOULD HAVE FOREVER.** Re-run 2026-11-29 to confirm every song counts, it flagged three songs — and every flagged play was either already counted or deliberately excluded, with the arithmetic closing exactly: `ddududu` 463,662 = 439,712 excluded + 23,950 already counted; `newtrick` 3,233 all already counted; `sawadika` 2,610 = 2,061 excluded + 549 already counted. **Nothing was missing.** Two defects, both fatal to the one job the audit has — telling fixed from broken:
      - **A `\uXXXX` in the source is six characters, not one.** The `also:` entries spell look-alikes as escapes on purpose (`'DDU‐DU DDU‐DU'`, `'Rosé'`, `'리사(Lisa)'`), Node decodes them at runtime, and the audit's parser read the raw text — so **every escaped alternate looked absent**. The same trap as the mutation that "passed" because its `\u001f` anchor never matched the file. Decoded with a targeted `re.sub` rather than `unicode_escape`, because the same literal can also hold *real* non-ASCII (`'ROSÉ'` is literal in the primary entry and escaped in its `also`) and `unicode_escape` mangles that through latin-1.
      - **It printed remixes inside the ready-to-paste `also:` block** — 439,712 plays of `(Remix)`/`(Live)`/`(JP Ver.)` and SaWaDiKa's two video entries, offered as plays to recover, against a standing rule that they do not count. This file warns the test *"fails if a future paste folds a remix in"*; **the audit was generating that paste.** A tool whose output has to be hand-filtered against a rule it does not know is a trap, not a check. They are still printed — the remix's 326k is worth seeing and a Spotify merge would make it countable — in their own *"do NOT paste these"* section, out of the totals and pointing at `check-spotify-merges.yml`.
      - **After both fixes: 19 of 20 report `missed 0`.** `ddududu` and `sawadika` are clean with their variants listed separately.
      - **THE ONE RESIDUAL IS NOT EXPLAINED AND IS RECORDED AS SUCH.** `newtrick` still flags **2,569 plays / 200 listeners** under `'Rosé' / 'new trick'` — a spelling **already declared in its `also:` list**, while the sibling entry `'ROSÉ • Recommended for you'` (664) now dedups away correctly. 0.3% of the song. Either those plays sit on a separate Last.fm listing that `track.getInfo` autocorrects away (making the `also` entry a documented no-op and the plays unreachable — `track.search` finds them because it returns raw listings), or the audit resolved the same query to two identities. **Not settled; do not write it up either way.** `probe-lastfm-title.yml` on both spellings is what would decide it, by showing whether they share an mbid.
    - `test_track_spellings.mjs`, mutation-tested five ways. One mutation initially "passed" because my `\u001f` anchor never matched the source (Python turned it into the control character while the file holds six literal characters) — **a no-op patch reports as a passing mutation, so assert the anchor matched before believing a mutation.**
  - **Next lever if it tightens again:** `user.getTopTracks` returns per-track play counts in bulk, so the 16 `track.getInfo` calls for an *active* account could become ~2–5. Still not done — it changes how titles are matched, which is its own risk, and the delta above should make it unnecessary for a while. **Measure calls ÷ users before reaching for it**, which is the lesson of the entry above.
  - **THE API WENT PRO-ONLY ON 2026-12-01 AND NO CODE CHANGE RECOVERS IT. Error 33, and it is the KEY, not the accounts.** Reported by a fan ("Ultimateblinkk" — streams stopped counting). Every method answers **HTTP 403 + `{"error":33,"message":"Pro Required - The owner of this API key must have an active Pro subscription to call this method"}`**. Settled by `probe-lastfm-pro.yml` (read-only, run `47026419245`), which exists because **a 403 cannot be told from a 403 by looking at it** — three causes fit and they have opposite responses:

    | asked | answer |
    |---|---|
    | `user.getInfo` / `user.getRecentTracks` / `track.getInfo` / `artist.getInfo` | **all 403 error 33** |
    | our key | 403 **error 33** |
    | a nonsense key | 403 **error 10** "Invalid API key" |
    | no key at all | 400 **error 6** "Invalid parameters" |
    | a username that **cannot exist** | 403 **error 33** |
    | `www.last.fm` / `/api` | **200** |

    - **Our key is recognised and specifically gated** — a nonsense key gets a *different* error. Not a blanket refusal, not our address: headers read `server: openresty`, `content-type: application/json`, i.e. Last.fm's own application layer, **no WAF banner**, so this is nothing like the Libre.fm/Cloudflare case. `rateLimited: 0`, so **not error 29** either — which matters, because 29 lifts by itself and 33 never will.
    - **THE PRO GATE FIRES BEFORE THE USER LOOKUP**, which is the finding that changed the code. A username that cannot exist also answers 33 instead of "no such user", so **a 33 carries no information about a handle — not even whether it exists.** Any report that files these as accounts which "answered 404 or 403" is asserting a cause nobody checked, for the **third** time in this file (after "Last.fm has no such account" and the Libre.fm block). They now go in their own `proRequiredAccounts` list and are **counted, never itemised** — 316 identical lines is not a report. `test_dead_account_isolation.mjs` §6 pins the split, mutation-tested three ways (no split, inverted split, `lfmError` not attached).
    - **`markMiss` tests `/HTTP 404/` only, so NOTHING is being retired by the outage** — verified, not assumed. No fan is being silently dropped from the board while this lasts.
    - **THE REAL DAMAGE WAS STARVATION OF THE WORKING SCROBBLERS, AND THAT IS FIXED.** `lfmFetch` retried every doomed call twice with backoff, so a run spent ~7.5s per fan and died after 18 rows — meaning the ~55 fans whose Stats.fm / ListenBrainz / Musicat / extension still work **were not being refreshed either.** Setting `err.noRetry` on 33 (`547e331a`) fixed it, measured across two real runs:

      | run | rows reached | lastfmCalls | took | ended |
      |---|---|---|---|---|
      | `46964651979` before | **18** of 213 | 216 | 135s | stopped at `pinkspookie` |
      | `47026631525` after | **213 — all of them** | 314 | 120s | **finished** |

      So the fans on other scrobblers are counted every run again. The 119 who depend on Last.fm cannot be, by anything on our side.
    - **A fan reachable ONLY through Last.fm keeps their last-known row** (the all-dead guard rethrows), and all-time totals are carried from cache, so badges do not shorten. A fan with a second source is republished from that source alone — honest, since those are the plays that can actually be seen today.
    - **TWO SIDE EFFECTS OF REACHING THE WHOLE BOARD AGAIN, both checked before being believed.** (1) `dead (skipped)` went **0 → 38** within three runs, which looks like the outage retiring rows and is not: the 38 names are exactly the mistyped-handle population recorded below (`Faith`, `Mahi`, `ain`, `Userlast.fm`, `blackPink@gmail.com`, a pasted profile URL, a Spotify user id), i.e. real 404s on strings that were never accounts. They surfaced now only because a run reaches all 213 rows instead of 18, so three consecutive misses take three runs instead of ~35. The skip list is working, not misfiring — and it now saves the calls those rows were wasting. (2) **The outage had been hiding the genuinely broken handles.** With the 314 key-refused accounts summarised instead of itemised, the log's `ACCOUNT NOT READ` lines drop **317 → 2**, and those 2 are the ones actually worth looking at. 317 identical lines is how a real finding goes unread.
    - **THE KEY IS NOW ASKED ONCE PER RUN, NOT ONCE PER ACCOUNT.** Error 33 is a fact about the key, so the second call of a run already knows the answer to the three-hundredth. A per-run flag (`lfmKeyRefused`) trips on the first 33 and short-circuits every later `lfmFetch`, throwing the same shape with the code attached so the isolation path, the all-dead guard, `markMiss` and the `proRequired` counter all behave identically. Measured live, run `47032147852`: **314 calls → 3, 97s → 27s**, with the outcome unchanged (55 refreshed, 119 failed, whole board finished). The 3 is the concurrency width — that many requests are in flight before the first refusal returns.
      - **PER-RUN AND NEVER PERSISTED. Do not "improve" this by caching it in Redis.** The flag resets at the top of every run, so the first call of the next run goes out for real and the pipeline heals **by itself** within one run of the key working — no deploy, nothing to remember. A cached "Last.fm is off" would survive an exemption landing, which is the failure this file already records twice (the Sun Showers title; the `bu_lfm_dead_v1` key): a cached verdict outliving the thing it was a verdict about.
      - **It also means no other handle is classified that run**, which is an improvement, not a loss: once the key is refused a later account is never asked, so calling it a dead handle would assert a cause nobody checked. With the key off a genuine 404 is undetectable anyway and `markMiss` tests `/HTTP 404/`, so no row is retired either way. `test_scrobble_rate.mjs` §10 pins the cost (a 40-fan board costs the same 3 calls as a 10-fan one, derived from `VARIANTS` rather than a magic number, because the first version asserted "≤ 2", read 3, and would have needed re-guessing whenever the concurrency changed) **and the healing half** (the next run reads all 40 again). Mutation-tested three ways; `test_dead_account_isolation.mjs` §6a–6c carries the classification.
    - **TWO SCROBBLERS ON ONE SPOTIFY ACCOUNT DOUBLE-COUNT THE SAME PLAYS, AND WE HAVE JUST INVITED THE BOARD TO CREATE THAT SITUATION.** `refreshUser` adds every source into one `totalPlays`; Stats.fm contributes `top/tracks?range=lifetime` and Last.fm contributes `track.getInfo` userplaycount, also lifetime. Answered exactly by `test_source_overlap.mjs` (2026-12-03): one fan, both sources reporting 1,000 plays of JUMP → **`overall_jump` = 2,000**, with each source alone giving 1,000. Not a theory; not read off the code.
      - **Exposure, measured by `probe-source-overlap.yml` (read-only) on 2026-12-03:** 213 rows — **157 Last.fm ONLY**, 29 Stats.fm only, **15 carrying both**. The 157 are exactly the fans being told to switch, so the both-linked population grows from 15 toward most of the board as they act.
      - **In practice the inflation is partial, not a clean 2×**, because Stats.fm lifetime covers only what Stats.fm has imported. Expect anywhere between no change and a doubling per fan.
      - **The extension is a different case and SHOULD add** — its plays go to blinksunited precisely because Last.fm filtered them out, so they are not also on the Last.fm account. That is reasoned about in the source and `test_source_overlap.mjs` §3 pins the comment, so a future dedup cannot be applied indiscriminately to every source pair. **No such justification exists for Stats.fm.**
        - **THAT DISJOINTNESS IS AN ASSUMPTION ABOUT A FAN'S SETUP, NOT A PROPERTY OF THE CODE — raised by the owner 2026-12-11 and confirmed by reading `scrobbler-multi/src/background.js`.** `dispatch()` sends **every** qualifying play of every enabled Spotify account to `/api/ingest-scrobble`. Its only gate is `profile.enabled === false`. There is no filter for "Last.fm rejected this", no dedup, and no mention of Last.fm anywhere in the extension — its outbound hosts are `blinksunited.com`, `www.blinksunited.com` and `open.spotify.com` only. So the sentence above describes **why fans install it**, not what it sends.
        - **So a fan whose Spotify ALSO scrobbles to Last.fm (Spotify's own Last.fm connection, Pano, Web Scrobbler) is already double counted on the overlap**, extension + Last.fm, and has been all along. It is invisible today only because the Pro gate means Last.fm contributes nothing. **It is not fixed; it is dormant.**
        - **`test_source_overlap.mjs` §3 could never have caught this.** It asserts that the justifying COMMENT is present in the source — not that the claim is true. A check on the existence of a sentence cannot detect that the sentence is wrong, which is the "a check that passes on nothing" shape one level up.
        - **IT IS NO LONGER DORMANT-AND-UNADDRESSED — THE DEDUP IS WIRED AND GATED OFF (`LFM_DEDUP`, default OFF), 2026-12-28.** Asked for in those words after the owner challenged the claim that double counting was already handled across all scrobblers: *"I thought we were detecting the double count across all the scrobbles, not just extension and chartsfy"*. They were right to ask and the answer was no. **There is exactly ONE play-level dedup and it was Chartsfy ↔ extension**; eight sites add into today/week (Last.fm live, Last.fm cached, ListenBrainz, Chartsfy, Stats.fm, the extension, Musicat, the client's posted scores) and only that one pair was ever compared.
          - **Two things that DO exist and are not cross-service dedup**, because mistaking either for one is how the gap stayed invisible: the `sfmCountedHere` rollback (line ~2654) subtracts Stats.fm when the client's payload already carried it *and* the server fetched it — the same source by two routes **into us**; and the 2026-12-03 `since` windowing stops Stats.fm's **all-time** re-counting Last.fm's frozen all-time — a scope cut, and **all-time only**, so the day and week were untouched by it.
          - **ON SINCE 2026-12-28 (`LFM_DEDUP` now defaults ON, an OFF-allowlist mirroring `CFY_DEDUP`), AND THE UNLOCK CONDITION WAS MET BY A MEASUREMENT ALREADY TAKEN.** The owner's instruction, asked of the sequencing rather than the code: *"Then flip it if i need to do ir before i get lastfm"* — yes, before.
            - **THE "NO EQUIVALENT MEASUREMENT CAN BE TAKEN" CLAUSE BELOW IS FALSE, and the timestamp audit is what showed it. CHARTSFY'S `playedAt` IS LAST.FM'S `date.uts` RELAYED** — Chartsfy reads the fan's Last.fm — so the 40-of-40 Chartsfy run **was** a measurement of this very clock pair: a Last.fm-stamped play time against an extension-stamped one. Both sides stamp the play's START, so **1s median / 6s widest against a 15s tolerance is this pair's number, obtained without the key.** What Chartsfy adds is latency in handing us the play, not an offset inside the timestamp. The reasoning that held it back — *dropping on an unmeasured tolerance is the one direction that cannot be undone* — still stands; the tolerance simply is not unmeasured. Re-measuring directly once the key works is a confirmation, not a precondition.
              - Caveat that travels with it: those were the owner's own test accounts, and **a clock offset is a property of the two sources rather than of the fan**, so it transfers — the density caveat on `?overlap=1` applies to the **matching**, not to the offset.
            - **LANDED BEFORE PRO ON PURPOSE, which is the whole reason it could go in ahead of the key.** While the key is refused there are no Last.fm plays to dedup against, so the flip is a **no-op today** and becomes live in the first run the key works (`lfmKeyRefused` is per-run, never persisted). Flipping it afterwards races a deploy against that run, and **an inflated DAY keeps its floor for good** — so the gap is the one cost here that cannot be taken back.
            - **CONFIRMED LIVE, run `52375744104`: `lastfm dedup: extension ON · statsfm off`.** That line is new in the same change, and it exists because **nothing printed either gate** — `.lfmDedup` is empty when a gate is shut *and* when there was nothing to drop, which under the Pro gate is every run, so absence read as "off" either way. Exactly the drift this file records costing ten days on the Chartsfy gate. **A `?` means the deploy predates the fields**, never that a gate is shut; the jq was checked against both payload shapes so the two cannot render alike. **Read that line, never this prose.**
              - The same run read `refreshed: 60 · failed: 155 · last.fm calls: 3 · rate-limited: 0`, finishing the board in 57s — i.e. the Pro gate exactly as documented, with `lfmKeyRefused` short-circuiting at the concurrency width. **The run exits 1 on those 155, so a red run says nothing about this change.**
            - **NOT FIXED BY THIS:** the dedup runs at the day/week counting sites only. **All-time still double counts** for a both-linked fan, because Last.fm hands us one `userplaycount` integer with no breakdown and there is nothing to subtract from it. ~11 fans; their badge figures will read high once Pro lands.
            - **FOUR FACTS FROM THE OWNER, 2026-12-28. ONE RETIRES THE HISTORICAL HALF OF THIS; ANOTHER GIVES THE WHOLE PAIR A THREE-DAY SHELF LIFE.**
              1. **THE EXTENSION WAS PUBLISHED ONLY AFTER THE PRO GATE — before 2026-12-01 it was admins only.** *"we published the extension only after lastfm went pro gated, before that it was just us admins using it."* **Corroborated** (`2026_12_probe_ext_prepro_population.sql`, run `52393954322`): first-play month is **2026-08 → 3 fans, 2026-12 → 9 fans, and NOTHING in September, October or November.** A two-bucket distribution with a three-month hole is a publication date, not organic adoption. The 3 early ones hold 225,876 plays with the top two at 96.7%, and **all 3 carry Last.fm** — so the exposed historical set is 3 admin accounts.
                 - **So my own write-up one message earlier was wrong where it mattered.** I had it as *"the double count ran for four months and every inflated daily row keeps its floor"* — true of the mechanism, and the population was **admin rows, not fans**. After 12-01 Last.fm contributes nothing, so the overlap cannot exist whoever runs it: **a real fan has never had the extension and a live Last.fm at once.**
                 - **That INVERTS what today's flip is for.** It reads as resuming protection against something that had been running; it is not. Buying Pro would create this overlap **for the first time**, on ~11 fans. Load-bearing from the first run the key works, rather than precautionary.
              2. **ALL TIME IS A HEADLINE FIGURE ON THE FAN'S OWN PAGE** — *"We need all time for this"*, against a screenshot reading `TOTAL BP SCROBBLES (ALL TIME) 368,983` · `SOLO SCROBBLES (ALL TIME) 104,161` · `CAMPAIGN TRACKS 232,490`. So *"the dedup covers day and week only"* is **not an acceptable resting place**: it is the number a fan looks at first.
              3. **THE WRAPPED WINDOW IS JUNE 2026 → 31 DECEMBER 2026**, fixed. *"for the wrapped only from june (when the first account was connected) till December 31st."* Earliest `linked_accounts.created_at` is 2026-06-30.
              4. **FROM 1 JANUARY 2027 LAST.FM IS NOT COUNTED DIRECTLY — only through Chartsfy.** *"starting January 1st we won't count lastfm anymore (not directly i mean)."*
            - **THE 1-JANUARY DECISION MAKES BOTH GATED DEDUPS NO-OPS, AND PROMOTES A PAIR THAT IS NOT BUILT.** Read off the code, not reasoned: `lfmDropSfmTwins(scrobbles)` and its extension sibling both drop from **`scrobbles`, the LAST.FM list**, and both open `if (!…length) return scrobbles`. With Last.fm unread there is nothing to drop *from*, so `LFM_DEDUP` and `SFM_DEDUP` both do nothing. **They are gated on a source that is going away.**
              - **The overlap does not go away with the direct read; it changes its name.** Those plays still arrive, as Chartsfy. **Chartsfy ↔ extension** is the live dedup and keeps working (it drops *Chartsfy* plays). **CHARTSFY ↔ STATS.FM IS THE PAIR THAT MATTERS FROM 1 JANUARY AND IT IS NOT BUILT** — the Stats.fm↔Last.fm pair with one source swapped. Its population is **unmeasured**: Chartsfy is on 5 fans today against Last.fm's 184, and it grows only as fans migrate, so do not size it from the 16 that `SFM_DEDUP` was built for.
              - **The end-vs-start conversion transfers unchanged**, because Chartsfy relays Last.fm's `date.uts` (play START) while Stats.fm stamps `endTime` (play END). The arithmetic done for `SFM_DEDUP` is reusable; the gate it sits behind is not.
            - **AND FACT 4 COLLIDES WITH FACT 2: A CHARTSFY-ONLY FAN'S ALL-TIME FREEZES ON 1 JANUARY.** `CHARTSFY FEEDS TODAY AND THIS WEEK ONLY — NEVER ALL TIME` is this file's own heading, and the reason given there is still correct (summing an import would re-count Last.fm's frozen figure). The frozen Last.fm all-time keeps contributing by itself, from `bu_lfm_cache_v1` rather than from a live call — so history is preserved and **nothing adds to it after 1 January**. The headline number the owner just named as the one that matters stops moving for every fan whose route is Chartsfy.
              - **It is buildable, and what makes it buildable shipped today.** `chartsfy_scrobbles` stores the raw plays, so all-time becomes *frozen Last.fm baseline + stored Chartsfy plays since the link date* — exactly the `since`-windowed shape the 2026-12-03 decision already uses for Stats.fm, and it cannot re-count the frozen figure because the window starts after it. **Not built. Do not build it without asking**: it changes what the biggest number on a fan's page means.
              - **CHARTSFY HAS LIBRARY ENDPOINTS AND THEY REFUSE US FOR WANT OF A SCOPE WE CHOSE NOT TO ASK FOR — measured 2026-12-28, `?endpoints=1`, runs `52397216894` / `52398179622`.** The owner named the condition that retires the screenshot fallback: *"This IF chartsfy doesn't change things and allows us to see directly the all time scrobbles."* Asked of the server rather than the docs, with a path that **cannot** exist as the control:

                | path | status |
                |---|---|
                | `/v1/me/profile`, `/v1/me/plays` (we hold these scopes) | **200** |
                | **`/v1/me/library/tracks`** | **403** |
                | **`/v1/me/library/artists`** | **403** |
                | `library`, `tracks`, `artists`, `albums`, `top/tracks`, `top/artists`, `scrobbles` | 404 |
                | **CONTROL: `/v1/me/bu-probe-no-such-endpoint`** | **404** |

                - **`server: Kestrel` on EVERY row, `cf-mitigated: null`, no challenge page** — so this is Chartsfy's own application answering, not the Cloudflare block that once refused this host. That pair is indistinguishable in a status column and already cost one wrong diagnosis here, which is why the headers are collected.
                - **The control is what makes it mean anything.** A server that 404s everything and one that 403s everything produce identical-looking tables. 404 for an impossible path and **403 for exactly the two paths matching `library.read`** — the documented scope `SCOPES` omits — is the app saying *these exist and you may not*.
                - **The 403s carry NO BODY**, so `mentionsScope` is false and the scope is inferred from which paths were refused, not read off a message. That inference is strong and it is still an inference.
                - **SETTLED THE SAME DAY, AND FROM THEIR OWN DOCS RATHER THAN BY GRANTING ANYTHING. THEY CARRY PLAY COUNTS.** The open question was whether these are play counts or a saved-items list; the owner asked *"what if we try this?"* about granting the scope, and the cheaper answer turned out to be one `probe-page.yml` run. The docs site is a **client-rendered JS app**, so `curl` of the root returns a 1,688-byte shell — the prose is in `/assets/index-*.js` (470 KB), and the session proxy refuses `developers.chartsfy.com.br` outright, so it is read **from a GitHub runner**:

                  | endpoint | Chartsfy's own words |
                  |---|---|
                  | `/v1/me/library/tracks` | *"Tracks in the user's library, ordered by play count."* |
                  | `/v1/me/library/artists` | *"Artists in the user's library, ordered by play count."* |
                  | `/v1/me/library/albums` | *"Albums in the user's library, ordered by play count."* |

                  and the consent screen's own text, `scopeLibrary`: *"See the library of tracks, albums, and artists"*.
                  - **A THIRD ENDPOINT EXISTS AND MY GUESS LIST MISSED IT.** `library/albums` answered 404 under the name I guessed (`/v1/me/albums`) and the real path was never asked for — which is exactly why that probe's own body says a clean sweep of 404s is evidence about twelve paths and **never** proof of absence. The guessed-path method found the right two and would have left the third undiscovered indefinitely.
                  - **`library/artists` IS THE HEADLINE FIGURE** — artist-level all-time is what `TOTAL BP SCROBBLES (ALL TIME)` needs — and **`library/albums` is a source the Wrapped's album chart does not currently have for a Chartsfy fan**, which this file records a few sections down as having none.
                  - **The meta description was the first clue and it is worth the reading habit**: *"OAuth, plays e **totais por faixa**"* — totals per track, in their own one-line summary of the API. Visible in the 1,688-byte shell before any JS ran.
                  - **GRANTED AND READ, 2026-12-28/29 — THEY RETURN REAL PER-ARTIST AND PER-ALBUM PLAY COUNTS, so the 1-January freeze is solvable.** The owner re-linked one account with `library.read` and all three endpoints answer **200**. Read with `?library=artists|albums|tracks` (admin, read-only; **aggregates and our own five artists only**, because this repo is public and a library is a fan's listening history — same rule as `?overlap=1`'s separate `&titles=1`).

                    | | `/v1/me/library/artists` |
                    |---|---|
                    | BLACKPINK | **213,568** |
                    | ROSÉ | 27,298 |
                    | JISOO | 24,818 |
                    | LISA | 20,038 |
                    | JENNIE | 17,105 |

                    Albums come back with real titles and their own counts — `BORN PINK` 60,449 · `JUMP` 38,918 · `THE ALBUM` 37,926 · `DEADLINE` 15,548 · `R` 14,330 · `ME` 11,374 · `rosie` 7,663 · `SQUARE UP` 7,062 · `KILL THIS LOVE` 6,649 · `LALISA` 6,062 — **49 of the first 100 rows ours, 296,618 plays between them.**
                    - **`library/artists` IS `TOTAL BP SCROBBLES (ALL TIME)`**, which is the figure the owner named as the one that matters and the one that otherwise stops moving on 1 January for every Chartsfy-routed fan. `library/albums` is a source the Wrapped's album chart has for no Chartsfy fan today.
                    - **Shape, read rather than assumed:** `{items, nextCursor}`, cursor-paged, **50 per page — `limit=100` returns 50**, so the limit is capped. Item keys are `{artist, cover, plays}`, `{album, artist, cover, plays}`, and the count is **`plays`**. Because the list is server-sorted by plays, **the top of page one already is the chart** — no deep paging needed for a ranking.
                    - **`scopeOnThisRow` EARNED ITS KEEP IMMEDIATELY.** The first probe went to `Lovesickblink16` and read `plays.read profile.read` with three 403s — i.e. *that link was never widened*, not *the scope did not help*. The widened account was `Alice9629`. Without that field the two are one status column and indistinguishable.
                    - **THE STORED SCOPE CAN UNDERSTATE A REAL GRANT**, so it is a label and not the authority: the callback writes `tok.body.scope || SCOPES`, so a token response that omits `scope` is recorded narrow however wide the consent actually was. **The endpoint's own 200/403 is the ground truth.**
                    - **STILL NOT SETTLED, and do not quote it as settled: whether the count is lifetime or windowed.** "Ordered by play count" names the sort, not the span. The magnitude is the only evidence and it is strong but indirect — 213,568 against a `/v1/me/plays` log that measured ~5 days deep, so it is plainly far deeper than the play log. **Confirm against the fan's own Last.fm artist page**, which is a web page and therefore not Pro-gated. Depth is also unmeasured past 200 rows (`complete: false` says so rather than reporting a capped read as a whole library).
                    - **Two defects the first live runs exposed, both fixed and both the same shape — a value that reads as an answer.** 400ms between pages drew a **429** that ended the read at 100 items; now paced at `PACE_MS` with one backed-off retry per page. And a single ordered name-field list headed by `name`/`artist` reported the **artist** as each album row's name, so the first album read returned fifty rows reading `BLACKPINK` and not one album title — the whole point of asking. Each endpoint's own subject field comes first now.
                - **THE SCOPE IS NOW GRANTABLE PER LINK, AND DELIBERATELY NOT A NEW DEFAULT** (`scopesFor()`, `?cfyLibrary=1`, 2026-12-28). `?cfyLibrary=1` on the account URL makes **one** link also ask for `library.read`; every other consent screen is byte-identical, and the default needs no deploy to restore because it never moved. Adding it to `SCOPES` would ask every future fan for a permission nothing reads yet — the same objection the `tracks.read` comment makes one line above it.
                  - **SCOPE IS PER GRANT, which is what makes "one test account" real rather than hoped for.** A refresh token minted under the narrow scope stays narrow however often it is refreshed, so no existing link is affected and no fan is asked for anything new until this becomes the default on purpose.
                  - **`?endpoints=1` now reports `scopeOnThisRow`**, because after a re-authorization a 403 has two causes with opposite fixes — the re-link did not finish, or the scope did not help — and a status column cannot tell them apart.
                  - **The suite ALREADY guarded the narrow default** (a tripwire from the 2026-12-03 overlap decision asserting `SCOPES` holds no `library.read`), which is why two of the four mutations trip it as well as the new sections. When this becomes the default on purpose, **that check is the one to change, and its stated reason — "all-time totals would double count" — expires with the direct Last.fm read**, not before.
                  - Mutation-tested four ways, each anchor asserted applied exactly once: wide scope as the default (9 failures), `scopesFor` always widening (4), `buildAuthorizeUrl` defaulting wide (3), the page asking unconditionally (3).
                  - **AND THE FLAG COULD NEVER HAVE FIRED, BECAUSE I TOLD THE OWNER TO VISIT A PAGE THAT DOES NOT EXIST AND READ A QUERY THAT IS ALREADY DELETED.** Reported as *"Blinksunited.com/account?cfyLibrary=1 just brings me to blinks United homepage"*. Correct on both counts, and they are two separate faults:
                    - **`/account` IS NOT A ROUTE.** It is in neither `PAGE_PATHS` nor `pathToPage`'s special cases, so it resolves to `home` — the homepage is the right answer, not a bug. **Connect Chartsfy lives in the settings panel on `/badges`**; `/account` has only ever been where the OAuth callback lands.
                    - **THE ROUTER DELETES THE QUERY, AND THE FILE'S OWN FIRST COMMENT SAYS SO.** `showPage` replaceStates to `PAGE_PATHS[page]`, which carries no query, whenever the current path does not already resolve to the page being shown. So the flag is gone on `/account` (rewritten to `/`) and *happens* to survive on `/badges` (already its own route) — a distinction nobody should have to know. The head script at the top of `index.html` exists for exactly this, for the callback's `linked`/`error`, and I read that comment as being about the callback instead of applying its lesson to my own flag.
                    - **A PARSE-TIME VARIABLE IS STILL NOT ENOUGH — the service worker reloads the document on `controllerchange`, one to two seconds after load on a FRESH BUILD**, i.e. on precisely the load somebody uses to try a change out. The query is gone by then and the window variable dies with the first document. So it is persisted in `sessionStorage` (`bu_cfy_library_v1`), which also carries it from `/account` to `/badges` — the route the owner actually takes.
                    - **THE FAILURE IS SILENT AND MISATTRIBUTES ITSELF.** A link that quietly asks for the narrow scope is, from outside, indistinguishable from Chartsfy refusing the wider one — so the next person debugs Chartsfy's 403s. Eighth instance in this file of a label asserting a cause nobody checked.
                    - **`test_chartsfy_library_flag.mjs` drives it in a BROWSER, and no source check could have caught it**: the flag was read, the body was built correctly, the whole chain was in the file — what was wrong is that the value had been deleted before anything read it. Mutation-tested four ways: the handler reading the live query again, i.e. the shipped bug (2 failures), the window variable with nothing persisted (4), the capture never firing (6), any value widening instead of only `1` (2). The click itself is **not** driven and the test says so — `sb` is a module-level const in a classic script, unreachable to stub, and no session can be obtained offline.
                    - **EVERY READ IN THAT TEST RETRIES, because the page navigates under it** (the service-worker reload, plus an auth re-sync on `/badges`). `page.evaluate` throws *"Execution context was destroyed"*, and `waitForFunction` is no better — the handle it returns is invalidated before `.jsonValue()` can read it. **One of my own mutation runs crashed and my runner, counting `FAIL` lines, scored it 0 and read it as a pass** — this file's own rule, broken again, so the runner reports the absence of a `FAILURES:` line as a crash now.
                    - **Two of my own checks were wrong before they were right.** §1 filtered visible pages on `style.display !== 'none'` and matched **all 17** — visibility here is `.page.active`, so it passed while asserting nothing. And the auth suite's cross-reference anchored on a window starting *at* the fetch call while the assignment sits above it, so it failed on correct code.
                - **Adding the scope costs every linked fan a re-authorization**, so it is not a one-line change; and `/v1/me/profile` already returns a whole-library `playCount` / `trackCount` / `albumCount` with the scope we hold, which is an all-time figure but **not per-artist**, so it does not serve `TOTAL BP SCROBBLES` by itself.
                - **The paths are GUESSED, and the response body says so** rather than a comment: a clean sweep of 404s would be evidence about twelve paths, never proof that Chartsfy exposes nothing.
            - **SEQUENCING THE WRAPPED AGAINST FACT 4, because the two deadlines are the same one.** The Wrapped covers June → 31 December and needs **dated** plays; `user.getRecentTracks` is the only source that has them for that span and it is Pro-gated; Chartsfy holds ~5 days. So **the backfill has to run while Pro is active**, and "we stop Last.fm on 1 January" is therefore a deadline on the backfill, not only on the counting.
            - **TWO TEST SECTIONS WERE INVERTED, NOT DELETED, and the second was the dangerous one.** `test_lastfm_ext_dedup.mjs` §2 asserted `unset means OFF`; §3's `withGate(false)` **deleted** the env var, which under the new default means **ON** — so every "gate shut" section would have silently measured the deduped path and §3 would have asserted the opposite of its own name. Both states are set explicitly now. Same in `test_statsfm_lfm_dedup.mjs`, where `LFM_DEDUP: null` meant off and now means on, and where the independence check `lfmDedupEnabled({ SFM_DEDUP: '1' }) === false` **passed on the default rather than on the gate**: it is `{ SFM_DEDUP: '1', LFM_DEDUP: '0' }` now, which is the same claim with teeth. Mutation-tested both ways, anchor asserted as matching exactly once: gate reverted to default-OFF fails §2 twice; `withGate(false)` left as `delete` fails §3 twice (`daily=0`, `queries=1` — the trap, reproduced). The Stats.fm harness is a **no-op** for the default and does not cover it.
          - **(THE ORIGINAL DECISION, kept as the record.) WHY OFF, and this is the whole of the decision.** The Chartsfy dedup shipped ON only after `?overlap=1` sized it (40 of 40 twins, median 1s, widest 6s). **No equivalent measurement can be taken for this pair while the key is refused**, because the offsets come from Last.fm plays we cannot read. Dropping on an unmeasured tolerance is the one direction that cannot be undone: a deleted real play is afterwards indistinguishable from a play that never happened. So the wiring lands now and the arithmetic waits for the number — the same order, and the same reasoning, as `CHARTSFY_ENABLED`.
          - **THE EXPOSED POPULATION IS 11 FANS, NOT 184 — and I had called this "the pair with the most fans behind it", which was inferred from the Last.fm count without checking the extension's.** Measured read-only (`2026_12_probe_lastfm_ext_overlap.sql`): 184 fans have Last.fm linked, but **only 12 run the extension at all**, and **11 of those 12 also have Last.fm** (5 active in the last 7 days). Small in people, large in plays: those 11 run **91 Spotify accounts between them, one of them 56 on its own**.
            - **That 56 is the danger, not a detail.** `extensionTimesByTrack` filters on `app_user_id` only, so matching pools every account the fan runs — at 56 accounts a Last.fm play will almost certainly find *some* extension play of the same song within 15s whether or not it is the same event. The same unscoped-density problem CLAUDE.md already records on the Chartsfy side, an order of magnitude worse. **Measure before widening, and scope before measuring.**
          - **THE ORDER MATTERS AND IS THE OPPOSITE OF THE OBVIOUS ONE.** Asked: *"So i need to activate the pro first?"* No. (1) ship this gated off — changes nothing today; (2) buy Pro, which starts counting within one run because `lfmKeyRefused` is per-run and never persisted; (3) measure the offsets, only possible once Last.fm answers; (4) set `LFM_DEDUP=1`, which needs a **COMMIT, not the redeploy button**.
            - **The gap between (2) and (4) cannot be engineered away** and is live double counting. Day and week are **recoverable** (raw plays sit in `extension_scrobbles`, Last.fm re-reads on request). **All-time is not**: both sources add into `totalPlays`, so Last.fm's own authoritative all-time lands on top of extension plays it already contains — and that is the badge number. Keep the gap short, or open at a deliberately tight tolerance (under-dedup over-counts, which is recoverable) and widen once measured.
              - **THAT SENTENCE IS BACKWARDS, AND THE CORRECTION CHANGES WHEN TO BUY PRO.** Read off the code 2026-12-28, after it was about to be quoted to the owner as a reason the all-time figures were the urgent part. **The day and week figures are HIGH-WATER MARKS**, so an inflated one can never be lowered:

                ```js
                api/cron-scrobbles.js:3035  todayCounts[t.id] = Math.max(todayCounts[t.id] || 0, _prev[`daily_${t.id}`] || 0);
                api/cron-scrobbles.js:3038  weekCounts[t.id]  = Math.max(weekCounts[t.id]  || 0, _prev[`weekly_${t.id}`] || 0);
                api/cron-scrobbles.js:3894  const total = Math.max(goalTotal, prevTotal);
                ```

                And `user_daily_counts` — the durable store the voting board, the badges history and `/api/user-week` all read — is written max-merged from both the cron and the client. So **every day inside the gap keeps its inflated floor for good**, which is the one genuinely irreversible cost of switching Last.fm back on before the dedups are ready.
              - **All-time, by contrast, self-corrects**, which is the opposite of what the line above says. It is recomputed from source on every refresh and is **not** floored (the `Math.max` guards are on daily/weekly/goal only), so the next run after a dedup lands publishes the right figure. **Badges are derived from the live figure, not stored**, so an inflated badge disappears with it.
              - **Checked and ruled out, because it would have made this urgent:** the `bu_src_base_v1` baseline cannot bank the inflation. It is `Math.max(0, published − new)`, measured **once** per row and only on a run where every source answered — so a double-counted run makes `new` *larger* and the baseline comes out *smaller*, or zero. It fails in the safe direction.
                - **THE OTHER DIRECTION IS NOT SAFE, AND IT IS THE ONE A DEDUP CREATES.** An over-dedup makes `new` *smaller*, so `base` comes out *larger* — and `if (!base && sourcesComplete)` measures it **once** and adds it for ever, so that row's all-time is permanently inflated. This is the mirror image of the note above and does **not** follow from it: *a bug's shape is not evidence about its neighbour*, which this file records costing a reverted commit. The exposure is narrow (only a row that has never had a baseline measured, and only on its first complete run after a gate opens) and, unlike a floored daily figure, **recoverable** — the baseline lives in its own key, so deleting `bu_src_base_v1` re-measures it. Check whether a row already holds one before reading a bad all-time as this.
              - **What my dedup does NOT cover, said plainly:** it runs at the `countByTrack` sites, i.e. **day and week only**. All-time still double counts for every both-linked fan, and that one cannot be repaired by re-deriving — Last.fm hands us a single `userplaycount` integer with no breakdown, so there is nothing to subtract without knowing which Spotify account feeds which Last.fm account. The same missing binding as the Chartsfy case.
          - **Where it goes, and the two bugs that placing it created.** The dedup runs at the `countByTrack` call sites, because **the Last.fm cache stores COUNTS, not plays**: whatever is counted in the delta path is added onto `cached.d`/`cached.w` and can never be revisited. Only the full-week path re-derives both figures, so that is the self-healing one — a delta run that deduped against extension rows which had not arrived yet is corrected next time it runs.
            - **THE WATERMARK MUST ADVANCE OVER WHAT WAS READ, NOT WHAT WAS COUNTED.** Replacing `fresh` with the deduped list silently left `seenTs` behind a dropped newest play, so the next delta re-reads it — and if *that* run's extension read fails, the dedup passes it through and it is counted after all. **A dedup that leaks on a later run's luck is worse than none, because the leak is invisible.** Same for the newest-BLACKPINK stamp: a play already counted via the extension is still a play the fan made, and reading `lastScrobbleAt` off the deduped list makes an actively streaming fan look **idle** — which is the gate deciding whether next run reads anything at all, so that one compounds.
            - **`lfmTrackIdFor` is now ONE resolver shared by the dedup and the counting.** Two copies could disagree about which song a scrobble is, dropping a play as a twin of one song while counting it toward another — a figure short by a few with nothing anywhere to say so. The Chartsfy side has `cfyTrackIdFor` for exactly this reason, and this file records four title matchers that drifted apart.
            - **`dropExtensionTwins` took an optional `msOf` accessor** rather than gaining a second copy per shape: Last.fm states a time as `date.uts` (Unix **seconds**, as a string), Chartsfy as an ISO `playedAt`. The default is unchanged, so every existing call behaves identically. **Seconds passed to the millisecond reader asks about 1970, finds nothing, and looks exactly like "this fan has no twins"** — asserted off the query the reader really sent, not trusted to review.
          - **A FALSE JUSTIFICATION WAS WRITTEN INTO THE SOURCE AND CAUGHT BY ITS OWN TEST.** The single week-wide pass was explained as preventing one extension row being claimed twice, "once by a week pass and once by a day pass". Worked through: today is a **subset** of the week and the two buckets are counted independently, so a row re-claimed by a day pass drops the same play the week pass already dropped and **both designs agree on every figure**. The one-to-one rule is load-bearing only *within* a bucket. One pass is still right — half the work, and one definition of which plays survived — and the comment now says so, with the wrong reason recorded next to it. Found because the test fixture built to prove the claim failed against correct code.
          - **THE MEASUREMENT IT IS GATED ON NOW EXISTS AND IS ONE DISPATCH AWAY — `/api/cron-scrobbles?overlap=1&user=…`, via `probe-lastfm-ext-overlap.yml`, 2026-12-28.** Built so the gap between buying Pro and switching the dedup on is minutes rather than however long before somebody remembers. Read-only, aggregates only (counts, percentages, second-offsets — never a title, an artist, a timestamp or any handle but the one asked for), and **outside the refresh lock**: a diagnostic that can block the hourly refresh, or answer *"another refresh is already running"* to a question about data, is one nobody can use at the moment they need it.
            - **IT MEASURES THE REAL PAIRING RULE.** `dropExtensionTwins` gained an `offsets` array and the probe calls it with the production accessor and production resolver, rather than reimplementing the pairing. **A mirrored rule cannot detect a change to the rule it mirrors**, and the number this produces is the one a tolerance gets tuned against — it has to transfer to the live path or it is worth nothing.
            - **IT SWEEPS 5 / 15 / 45 / 90s rather than reporting one figure.** One run says "90% matched"; the sweep says whether the remaining 10% sit at 16s or at ten minutes — the difference between a tolerance that needs widening and a population that is not twins at all. **A fresh candidate map per tolerance**, because claims are one-to-one and a shared map would let an earlier pass shrink what a later one can match.
            - **SEVEN REFUSALS, each because the alternative READS AS AN ANSWER**, and every one learned on the Chartsfy side: the key is Pro-gated (**named, never folded into "no plays"** — error 33 fires before the user lookup, so it says nothing even about whether a handle exists); either side empty; the Last.fm read hit its 12-page cap; the extension read failed; **several Spotify accounts pooled** (`ext_account` scopes it, and that parameter really filters the query rather than only silencing the warning); and a **window ending at `now`**, which cannot measure this at all because the newest minutes hold extension plays whose Last.fm twin has not arrived yet.
            - **The one-fan-one-window caveat is in the RESPONSE BODY, not in a comment.** This file already records a measurement that *"became a quoted fact the moment it was summarised"* because its hedge lived where the reader never saw it.
            - **TODAY IT ANSWERS `NO VERDICT` with `lastfmProGated: true`, and that is the probe working rather than failing.** It is also the only state observable before Pro, so it is the whole of the end-to-end confirmation available now.
            - **Mutation-tested ten ways, and TWO PASSED AGAINST BROKEN CODE on the first pass — both my test's fault, both the same shape.** (1) The lock check compared SOURCE OFFSETS, so a probe that took the lock inside its own `if` condition passed with its position unchanged and its semantics inverted; it now asserts the probe block never references `CRON_LOCK_KEY` at all. (2) `lastfmProGated` is read two lines below where it is written, so deleting the ASSIGNMENT left the name in the file and a bare `.test()` passed; it counts the assignment now. **Both are this file's own rule — assert the anchor matched, and count it — broken while writing the test that enforces seven other rules.**
          - **Mutation-tested seven ways, and the seventh exposed a test that proved nothing.** Gate defaulting ON (5 failures), watermark from the deduped list (3), seconds passed as ms (8), the `msOf` accessor dropped (6), day deduped separately (2), `countByTrack` given its own matcher again (2) — and **a failed extension read allowed to drop: 0 failures, a NO-OP mutation.** `dropExtensionTwins` guards `!extByTrack` itself, so the wrapper's guard changes no count; what it uniquely decides is whether the run **reports** the stand-down (`ran: false`), which is the difference between *"this fan had no twins"* and *"we never managed to ask"*. §5 now reads `lfmDedupLog` and asserts it, and the re-run mutation fails properly. **A guard duplicated downstream makes its upstream copy untestable by behaviour alone.**
        - **STATS.FM ↔ LAST.FM IS THE BIGGEST PAIR ON THE BOARD, AND IT IS WIRED AND GATED OFF (`SFM_DEDUP`, default OFF), 2026-12-28 — `fc4a1bcd`.** Built second, and the ordering was wrong: **16 fans carry Stats.fm and Last.fm against 11 carrying the extension and Last.fm**, so the pair shipped first was the second biggest. Full board reach, measured (`2026_12_probe_source_pairs.sql`): lastfm 184 fans / 356 handles, statsfm 48/70, musicat 12/13, listenbrainz 9/10, chartsfy 5/8, librefm 4/4; paired against Last.fm — **statsfm 16**, extension 11, listenbrainz 7, musicat 5, chartsfy 4, librefm 3.
          - **MY REASON FOR EXPECTING OTHERWISE WAS ALSO WRONG, and it is the kind that sounds safe:** *"Last.fm reaches 86% of the board, so any intersection is mostly that source's own size."* Only **16 of 48** Stats.fm fans have Last.fm at all. **Fans largely pick ONE scrobbler**, so these intersections are far smaller than reach suggests and have to be counted, never inferred from a percentage.
          - **OFF for the same reason as `LFM_DEDUP`, and with its own dial (`SFM_DEDUP_TOL_S`, default 15).** The offsets between a Stats.fm play and its Last.fm scrobble have never been measured and cannot be while the key is Pro-refused, because half of every pair is a Last.fm play we cannot read. Three different clocks now (Stats.fm's import lag, Chartsfy's hourly re-read, a player-stamped scrobble), so three dials — sharing one would mean tuning an unmeasured pair silently retunes the measured one.
            - **THE DIAL WAS THE WRONG QUESTION: THIS PAIR COMPARES AN END TIME TO A START TIME, SO AT ANY SMALL TOLERANCE IT DROPS NOTHING.** Asked by the owner 2026-12-28 — *"we need to understand WHEN the extension count as scrobbled and WHEN lastfm/other scrobbles count as scrobbled. Like what the time stamp represent?"* — and it is the question the three tolerances were hiding. Read off the code, every one:

              | source | field | the instant it marks |
              |---|---|---|
              | extension | `listened_at` ← `startedAt = floor(now/1000) − leadIn` (`background.js:248`) | **play START** |
              | Last.fm / Libre.fm | `date.uts` (`cron-scrobbles.js:2369`) | **play START** |
              | Chartsfy | `playedAt`, read from Last.fm | **play START** |
              | **Stats.fm** | **`Date.parse(p.endTime)`** (`statsfm.js:646`) | **play END** |

              So a Stats.fm play and its Last.fm scrobble are separated by **however much of the song was played** — minutes, not seconds. `SFM_DEDUP_TOL_S = 15` would have matched essentially nothing, reported `ran: true` with zero twins, and read exactly like *"this fan has no overlap"*. Nothing is miscounted today only because the gate is shut.
              - **THE FIX IS A CONVERSION, NOT A WIDER DIAL, and widening is the irreversible direction.** A ~4-minute window makes almost any two plays of the same song pair up, which deletes real plays. **`start = endTime − playedMs`**, and both fields are on every per-play item we already fetch — measured, in `probe-statsfm-play-resolution.yml`'s own header (`albumId, artistIds, contextId, endTime, id, importId, playedMs, trackId, trackName, userId`). Residual after converting: a **paused** play makes `endTime − playedMs` earlier than the true start, which is bounded jitter rather than a systematic bias.
              - **THE LIVE DEDUP WAS NEVER AT RISK, AND ITS NUMBERS ARE THE PROOF OF THE TABLE.** Chartsfy↔extension is start against start, and that is why it measured a **1s median and a 6s widest** on a settled window. Those tiny offsets are independent empirical confirmation that both sides are start-stamped — far better evidence than Last.fm's API contract alone, which is all the `date.uts` row otherwise rests on.
              - **AND THE MEASUREMENT IS NOT BLOCKED BY THE PRO GATE, which is the part that reorders the plan.** The extension stamps a start, so comparing extension `listened_at` against Stats.fm `endTime` on a fan carrying both **calibrates what Stats.fm's timestamp is, with no Last.fm in it at all** — the offset should sit at roughly one song length against `endTime` and near zero against `endTime − playedMs`. That is task #13's probe doing double duty, and it has to run **before** `SFM_DEDUP` could be flipped.
              - **HAD THIS NOT BEEN ASKED, THE PLAN WOULD HAVE MEASURED THE OFFSETS THROUGH THE BROKEN COMPARISON AND BELIEVED THE RESULT.** Buy Pro, sweep 5/15/45/90s, find the median at ~3 minutes, and the obvious reading is *"the tolerance needs to be 3 minutes"* — fitting the dial to an artefact, in the one direction that cannot be undone. **A sweep cannot tell a wide tolerance from a wrong comparison**; only knowing what each field means can.
          - **IT NEEDED A NEW CAPABILITY FIRST: `/api/statsfm?plays=<unix sec>` → `playTimes { <our track id>: [epoch ms, …] }`** (`74189d31`). Everything that endpoint returned was per-track TOTALS, and totals cannot be deduped — you cannot tell whether Stats.fm's 12 plays of JUMP are the same 12 the fan's Last.fm reports.
            - **`/users/{id}/streams` IGNORES `&offset` AND `&page` — page two comes back as page one VERBATIM, all ids identical** (`probe-statsfm-streams-pagination.yml`, runs `52341995548` / `52342…`). `limit` is honoured well past 1000 and returns the window's true count: asked 4000, got **2513 distinct**. So: **one fat call, never a pager.** This is the same trap `api/statsfm.js` already records for `streams/recent`, where a pager re-counted one page ~10× and turned a real 19 into 110.
              - **It matters asymmetrically, which is why the probe compares play IDS rather than counting items.** A truncated window yields fewer candidates, finds fewer twins and **over-counts — recoverable**. A repeated page makes one play look like several cancellable candidates and **deletes real plays — irreversible**, and afterwards indistinguishable from plays never made. The candidate map is keyed by each play's own id regardless.
            - **A PER-PLAY ITEM CARRIES `trackName` AND `artistIds` — ARTIST IDS, NO NAMES — so `countTracks` cannot read it** (it looks at `i.track?.name` / `i.track?.artists`). **And the artist half cannot be dropped**: our prefixes include `go`, `flower`, `solo`, `rockstar`, `heaven` and `click`, so another artist's `Rockstar` becomes a false candidate and a false candidate cancels a real play. Resolved instead through `trackId` against the `top/tracks` lists the handler already fetches (they carry `track.id`, `track.name`, `track.artists[].name`), then run through **`countTracks` itself** — one copy of the rule, which the four drifted title matchers in this file are the argument for.
              - Measured before being relied on (`probe-statsfm-play-resolution.yml`, run `52342797734`): **594 of 594 plays resolved, 17 of 17 distinct songs, 0 unresolved**, tracked songs coming out `jump=463, ddududu=12, shutdown=12, rockstar=11`. Live on the deployment (run `52343719356`): `playsRead 235 = playsResolved 199 + playsUntracked 36 + playsUnresolved 0`, `playsTruncated false` — **the arithmetic closing is the check that it partitions the plays rather than inventing any.**
              - **That fan played 17 distinct songs against a 100-song `top/tracks` cap, so the TAIL IS UNTESTED.** A fan playing more than 100 distinct songs in the window leaves some plays unresolved. An unresolved play is **not** a candidate, so the cost is under-dedup, i.e. over-count — and campaign songs sit at the top of that list by construction, so they are the last to fall off.
            - **`?plays=` IS IN THE CACHE KEY**, and the failure it prevents is worse than the two already there: without it a dedup caller is served a payload cached **without** the field, reads the absence as *"Stats.fm did not answer"*, stands the dedup down, and counts every shared play twice for 20 minutes at a time. **`playTimes` is `null` when NOT READ and `{}` when read-and-empty**, and the two decide opposite things.
          - **THREE THINGS THE WIRING HAD TO SOLVE, each of which fails silently:**
            - **ORDER.** `linkedAccounts` is walked in row order, so a Last.fm account can be reached **before** the Stats.fm account whose play times it needs. The alternatives were reordering a 200-line loop for a gated-off feature (and its order-independence is a claim nobody has checked) or fetching Stats.fm twice. Both the loop and the dedup now go through **one per-run memo**, probed with `.has()` and not `??` — with `??` a cached **failure** re-fetches on every look-up.
            - **THE CANDIDATE MAP MUST BE A REAL `Map`.** `dropExtensionTwins` tests `instanceof Map` and returns the list **UNCHANGED** for anything else, so a plain object disables the dedup **silently** and reads exactly like *"this fan has no twins"*. Mutation: 11 failures.
            - **A stand-down must be REPORTED.** `.lfmDedup` entries now carry `pair: 'extension' | 'statsfm'` — without it the two lines are told apart only by which field happens to be present, which is a shape to infer from rather than a fact to read, and this file records what inferring a label costs. `refresh-scrobbles.yml` prints each pair on its own line.
          - **MEASURED AT LAST ON 2026-12-29, AND THE ANSWER IS "THE OFFSETS CANNOT TELL A TWIN FROM THE NEXT PLAY OF THE SAME SONG". DO NOT FLIP `SFM_DEDUP` ON THIS.** Pro went live the same morning, so `?sfmlfm=1` (`probe-statsfm-lastfm-overlap.yml`) ran for the first time — Last.fm scrobbles as the list, Stats.fm `playTimes` as the candidate map, through the production `dropExtensionTwins`, sweeping raw end times against converted starts.
            - **THE EXPOSED POPULATION BARELY EXISTS IN ANY GIVEN WINDOW.** 15 of 216 rows carry both sources, and across the whole board **only 4 had BOTH sides active**, even over 48h — 8 rows had a silent Last.fm, 9 a silent Stats.fm. So most both-linked fans cannot double count on most days simply because they are not using both.
            - **AND IT WAS A HEALTHY ROW THAT PROVED THE SINGLE-FAN PROBE INSUFFICIENT.** The first run picked a row whose Stats.fm had 187 plays and whose **three** Last.fm handles returned nothing at all — successful reads, no Pro refusal, genuinely zero. That is why the pooled `&scan=1` exists, and why `rowsWithBothActive` is printed above the offsets: it is the only figure saying how many rows could have answered.
            - **THE POOLED NUMBERS, second half of the board, 48h window, 1,898 tracked Last.fm plays:**

              | tolerance | converted pairs | p50 | p90 | raw pairs | raw p50 |
              |---|---|---|---|---|---|
              | **15s (live)** | 268 (14.1%) | **5.9s** | 12.8s | 279 | 6s |
              | 45s | 624 (32.9%) | 19.1s | 39.1s | 641 | 20s |
              | 90s | 747 (39.4%) | 25.1s | 52.0s | 747 | 27s |
              | 300s | 772 (40.7%) | 136.0s | 242.6s | 773 | 136s |

            - **THE RAW AND CONVERTED COLUMNS ARE ALL BUT IDENTICAL, AND THAT IS THE FINDING.** The entire premise of `endTime − playedMs` is that the two sit a song length apart, so raw should pair almost nothing at 15s and converted most of it. Instead raw pairs **more** (279 vs 268) and the medians differ by 0.08s.
            - **IT IS NOT A NO-OP CONVERSION — MEASURED, NOT ASSUMED, AND THAT IS WHY THE PROBE NOW REPORTS DURATIONS.** The obvious explanation was `playedMs ≈ 0`, which would mean `endTime` was always effectively a start. `playedMsStats` (`?playsEnd=1`) settles it: **p50 115.6s, p10 89.7s, p90 183.3s, min 78.3s, max 213.3s, zero-length 0 of 403, missing 0.** Real song lengths. The shift is ~2 minutes and it is being applied.
            - **SO THE SHIFT LANDS ON THE NEXT PLAY OF THE SAME SONG.** A campaign streamer loops the same tracks, so a ~115s displacement is roughly the inter-play spacing: the raw column pairs play N's *end* with play N+1's scrobble and gets a small offset too. **At this listening density the offsets have almost no power to tell a correct conversion from a wrong one** — the same coincidental-pairing problem this file records for the Chartsfy side at 56 accounts, arriving from inside a single account's own repeats. Scoping cannot fix it, because the confound is the fan's own playlist.
            - **A LOW MATCH RATE IS NOT EVIDENCE THE TOLERANCE IS TOO TIGHT, and one row shows why.** 488 tracked Last.fm plays against 368 Stats.fm plays in the same 24h paired just **15 (3.1%)** at 15s. If both were reading one Spotify account nearly all of them would pair; 3% says they are largely different listening, i.e. different accounts — the binding that exists in no table we own. The probe says this in its response body, not in a comment.
            - **WHAT THE EVIDENCE DOES SUPPORT:** the pipeline works, Pro is confirmed (`rowsWhereLastfmProGated: 0` on every row read), the median real offset is ~6s and comfortably inside the current 15s, and nothing suggests the tolerance is badly wrong. **What it does not support is flipping the gate**, because a 14% drop rate would be applied on a comparison that pairs about equally well when it is wrong.
            - **THE OWNER NAMED THE BINDING AND IT OVERTURNED THE READING ABOVE: THE ACCOUNTS ARE THE SAME LISTENING, AND IT IS THE TIMESTAMPS THAT DO NOT LINE UP.** Told on 2026-12-29 that their Spotify account feeds **both** `demibandwout` (Stats.fm) and `Alice9629` (Last.fm) — the one row the probe had just read as *"largely different listening, i.e. different accounts"* on the strength of a 3.1% match rate. **That inference was wrong**, and it is the fifth time in this file a low or absent figure has been read as a fact about the fans when it was a fact about the instrument.
              - **MEASURED, with a figure built for the purpose** (`perTrackAgreementPct`, the overlap of the two per-song count distributions over the larger total — deliberately computed from the counts and **not** from the matches, since a metric derived from the pairing agrees with it by construction and could never contradict a tolerance):

                | | `Alice9629` × `demibandwout` | `Alice2996` × same |
                |---|---|---|
                | per-song agreement | **78.2%** | 25.4% |
                | pairs at 15s | 14 of 435 (3.2%) | 4 of 92 |
                | last.fm span | 24h → **21.3h** before the window end | 23.9h → 19.8h |
                | stats.fm span | 24h → **2.1h** | same |

                Per song, side by side: `jump 172/136 · shutdown 78/60 · go 59/67 · flower 36/22 · solo 29/16 · ttte 23/14 · rockstar 20/15 · ddududu 18/32`. Same songs, same order of magnitude, 78% agreement — **these are the same plays.**
              - **AND THE SPANS ARE WHY NOTHING PAIRS: THE TWO SIDES BARELY OVERLAP IN TIME.** Every one of the 435 Last.fm scrobbles in a 24-hour window carries a stamp inside a **2.7-hour band at the start of it** (24h → 21.3h before the window's end), while Stats.fm's 362 spread across **22 hours** of the same window (24h → 2.1h). Two sets that occupy almost disjoint stretches of the day cannot pair however wide the tolerance, and the 3% that do are the sliver where the band and the spread meet.
                - **NOT AN ARTEFACT OF OUR OWN PAGING, checked before being believed.** `fetchRecentScrobbles` reads every page up to its cap, breaking on `page >= totalPages`, and the run reported `lastfmTruncated: false` with 464 plays over three pages. So the band is Last.fm's own stamps, not the first slice of a truncated read — which is exactly what this would look like if the cap had been hit, and is the reading that had to be ruled out first.
                - **WHY the band exists is NOT established and must not be written up as though it were.** 464 plays in 162 minutes is ~2.9 a minute, which one Spotify account cannot produce at a two-minute song length, so either several accounts feed that Last.fm handle or the scrobbles arrive batch-stamped by a caching scrobbler. **Both fit; nothing here distinguishes them**, and the distinction does not change what follows.
              - **SO THE DOUBLE COUNT IS REAL AND LARGE, AND `SFM_DEDUP` AS BUILT CANNOT CATCH IT.** This is a worse finding than "the tolerance may be off": on this row ~78% of ~400 plays a day are counted twice, and a timestamp-matching dedup — at **any** tolerance, converted or raw — finds 3% of them. **The mechanism does not fit the data.** Flipping the gate would deliver almost none of the benefit while taking all of the risk.
              - **MEASURED 2026-12-29, SIMULATED AND APPLIED NOWHERE — IT WOULD REMOVE 597 PLAYS A DAY FROM 4 FANS, AND ONE OF THEM IS 316 OF IT.** Asked for as *"Let's try and see what we get"*, and built as a report rather than a behaviour because a daily figure is a high-water mark: a day composed wrongly cannot be lowered afterwards. `countDedup` / `countDedupPooled` on `?sfmlfm=1` print `now → proposed` and the difference; the payload states `appliedAnywhere: false` in its own body.

                | | rows 0–7 | rows 8–14 | both halves |
                |---|---|---|---|
                | now (lastfm + statsfm) | 205 | 1,242 | **1,447** |
                | proposed (max per song) | 176 | 674 | **850** |
                | would remove | 29 (14.1%) | 568 (45.7%) | **597 (41.3%)** |
                | rows it would touch | 2 | 2 | **4** |
                | largest single row | 26 | **316** | — |

                On the owner's own confirmed same-account row, over 24h: **agreement 88.6%, now 714 → 395, removing 319 (44.7%)** — `jump 149/132 · shutdown 66/58 · go 47/66 · flower 30/22 · solo 21/16 · ddududu 16/32 · rockstar 16/14 · ttte 15/14`. A pair reporting the same listening sums to roughly twice it and maxes to roughly it, so **~45% is the signature of two sources carrying one set of plays**, which is what makes 44.7% a confirmation rather than a surprise.
                - **IT FINDS THE OVERLAP WHERE TIMESTAMPS FIND 3%, which is the whole case for it.** Same rows, same window: the 15s sweep pairs 98 of 637 tracked plays (15.4%) and 300s reaches 45.2%, while the count method reads 41.3% without looking at a single instant. `test_statsfm_lfm_dedup.mjs` drives the shifted fixture that pairs **nothing** at any tolerance and requires the count figure to be unchanged — a metric that moved with the tolerance would be a second opinion on it rather than evidence about the accounts.
                - **POOLED PER ROW, NEVER PER HANDLE**, and that bug passed every check until the fixture gained a second Last.fm handle ordered **before** the pairing one. The loop stops at the first handle that pairs, so with the pairing handle first a sibling is never measured and a per-handle sum cannot show — exactly the owner's own row, where `Alice9629` carries the listening and `Alice2996` a fifth of it. Adding both overlaps counts one person's listening twice, which is the fault being measured.
                - **`rowsAffected` COUNTS PEOPLE AND `worstRowRemoved` TRAVELS BESIDE THE TOTAL.** 597 across 4 fans with one at 316 is a different fact from 597 spread thinly, and this file already records the hour-concentration figure going wrong for exactly that reason. Mutation-tested six ways (proposed summing instead of maxing: 2 failures; removing the larger side: 1; claiming it is applied: 1; pooling per handle: 1; `rowsAffected` counting plays: 1; `worstRowRemoved` dropped: 1).
                - **WHAT IT IS NOT: a daily figure.** The window is the probe's own 24h, and `countDedup.windowHours` says so in the payload rather than in a comment. The site's day is 00:00 UTC and a fan's plays do not distribute evenly across either, so read it as the scale of the overlap, not as the exact number a given day would lose.
                - **"WHAT IF SEVERAL SPOTIFY ACCOUNTS FEED ONE LAST.FM?" — THAT CASE IS THE SAFE ONE, AND ASKING IT EXPOSED THAT THE MEASUREMENT SAMPLED THE RARE SHAPE.** Owner's question, 2026-12-29. Taking `max` per song is exactly right when the two sides describe one set of plays, and several accounts on one row break that three ways — only one of which is a problem:
                  - **Several Spotify accounts → one Last.fm: `max` is EXACTLY RIGHT.** Last.fm holds the union of all of them while Stats.fm reads one, so Last.fm is the **superset**: truth is the Last.fm figure, today's count is `lastfm + statsfm`, and `max` returns the Last.fm figure. The removal is bounded by the smaller side, so it can only ever take back the one account Stats.fm duplicates.
                  - **Several LAST.FM handles, one Stats.fm — the modal multi case, and the max-over-pairs heuristic holds.** A removal is `min(statsfm, lastfm_k)`, so as long as *any* handle on the row carries at least as many plays of that song as Stats.fm reports, taking the largest pair removes exactly Stats.fm's worth, which is correct whichever handle is really the mirrored one. It does not need to identify the right handle, which is what makes it sound without the binding we do not have.
                  - **SEVERAL STATS.FM ACCOUNTS: THE SIMULATION IS A FLOOR, NOT A MEASUREMENT.** Production reads and **adds** every one of them (`for (const [, sfm] of statsfmFetched)`), while the probe compares against **one** (`la.find(a => a.type === 'statsfm')`). So those rows understate the overlap — which removes too little and therefore over-counts, the recoverable direction, but a floor quoted as a figure is how a measurement gets read past what it measured. Reported as `rowsWhereSimUnderstates`, its own count, never folded into the total.
                  - **THE ONE IRREVERSIBLE SHAPE: Stats.fm reading a Spotify account that feeds no Last.fm on the row.** The two sides are then genuinely **disjoint** and should be added; `max` deletes real plays, bounded by the smaller side. **No table we own can rule it out** — nothing joins a Spotify account to a Last.fm account, so only the fan knows, which is the same missing binding the Chartsfy pair ran into.
                - **MEASURED (`2026_12_probe_handles_per_row.sql`, read-only): ONLY 6 OF THE 16 BOTH-LINKED ROWS ARE ONE HANDLE EACH — the shape every figure above was taken from.**

                  | lastfm handles × statsfm accounts | fans |
                  |---|---|
                  | 1 × 1 | **6** |
                  | 2 × 1 / 3 × 1 / 7 × 1 / 18 × 1 | 3 / 2 / 1 / 1 |
                  | 1 × 2 | 1 |
                  | **22 × 17** | 1 |
                  | **38 × 2** | 1 |

                  Board-wide: **lastfm 184 fans / 356 handles (1.93 each, 33 fans with several, max 38)** and **statsfm 48 / 70 (1.46 each, 7 with several, max 17)**. So **several handles is the norm, not the exception**, and the per-fan average was already in this file's own source-pairs table without anyone dividing it out.
                  - **Several Spotify accounts per fan is CONFIRMED, not hypothetical**, from the only table that records them: **12 extension fans run 106 Spotify accounts between them, 7 of them several, one of them 56.** That is the premise of the owner's question, and it holds.
                  - **THE DAILY CAP IS WHY, and it means the shapes above are not independent.** Last.fm refuses scrobbles past a daily limit (error 5), which is exactly why a heavy streamer runs several Last.fm accounts — so "several Spotify accounts" and "several Last.fm handles" arrive **together**, and the clean one-Last.fm-superset case is the one a capped fan cannot stay in. It also means Last.fm can be **short** of the union on a heavy day, which `max` handles by picking Stats.fm for that song.
                  - **3 rows understate and 9 carry several Last.fm handles**, so the figure stands as a floor rather than an estimate, and the 597 is more likely low than high.
                - **MEASURED 2026-12-29 ON THE OWNER'S OWN QUESTION — *"measure where the overlapping and disjoint rows separate"* — AND THE ANSWER IS THAT THEY DO NOT, BECAUSE THE METRIC IS VOLUME ASYMMETRY WEARING AN AGREEMENT LABEL.** This retires the agreement floor proposed one message earlier (*"an agreement floor is the likely gate"*), which was mine and was wrong.

                  | agreement | its CEILING | headroom | would remove | last.fm vs stats.fm |
                  |---|---|---|---|---|
                  | 100% | 100% | **0** | 5 | 5 vs 5 |
                  | 91.1% | 91.1% | **0** | 647 | 710 vs 647 |
                  | 67% | 69.7% | 2.7 | 655 | 978 vs 682 |
                  | 23.2% | 23.2% | **0** | 59 | 254 vs 59 |

                  **`shared` is a sum of per-song MINIMA, so it can never exceed the thinner side's total, and agreement divides it by the thicker one — therefore `agreement ≤ thinner/thicker` BY ARITHMETIC, however perfectly the plays match.** A row whose sides differ fourfold cannot read above 25% whatever it played. **Three of the four rows sit exactly AT that ceiling and the fourth is 2.7 points under it**, so the 23–100% spread is almost entirely the ratio of the two sides' volumes and carries nearly no information about whether the plays are the same.
                  - **SO 23.2% IS NOT A DISJOINT ROW — IT IS A THIN ONE, AND AT ITS CEILING IT IS THE *OPPOSITE* OF DISJOINT:** every play on its thin side has a same-song counterpart on the thick one. Reading it as "different listening" is the **sixth** instance in this file of a low figure being taken as a fact about the fans when it was a fact about the instrument — and it would have been the most expensive, because a floor at 50% would have exempted exactly the rows whose thin side is fully matched.
                  - **The probe reports `ceilingPct`, `headroomPts`, `atCeiling` and `rowsAtCeiling` rather than leaving that as arithmetic in a chat message**, because the ceiling is the thing a future reader needs and a percentage without it reads as an answer. Mutation-tested three ways (ceiling dropped: 3 failures; computed thicker-over-thinner: 3; `rowsAtCeiling` not counted: 1).
                  - **A CAMPAIGN BOARD IS THE WORST POSSIBLE PLACE FOR THIS METRIC, which is the deeper reason.** Every fan streams the same 24 songs, so two *unrelated* accounts both running the campaign playlist agree closely on the per-song distribution. High agreement is therefore **necessary and not sufficient** — stated in the probe's own response body, not in a comment — and no threshold on it can separate a shared account from two accounts doing the same thing.
                  - **WHAT THE DAMAGE ACTUALLY LOOKS LIKE, and it is bounded.** `max` removes `shared`, which is at most the thinner side, so a genuinely disjoint row can lose **no more than its thinner side's whole contribution** — 59 plays on the thin row here, against 647 on the owner's confirmed shared one. The cost is **not** monotonic in agreement either: the 67% row would lose 655 and the 91.1% row 647, so a floor at 75% spares the *larger* removal.
                  - **Four rows, and two carry their own confounds** (one is 5 plays against 5; one is the owner's own test account), so this is the shape of the population rather than a measurement of it. It cannot be improved on from here: the board holds 15 both-linked rows and only 4 had both sides active over 48h.
                  - **THE BINDING IS STILL THE ONLY THING THAT WOULD SETTLE IT, and it exists in no table we own.** Either ask the fan which of their accounts are the same Spotify login (a dropdown of their own `spotify_account` values, which this file already proposes for the Chartsfy side), or accept the bounded damage above and apply it to every both-linked row. **That is a decision, not a measurement, and it is the owner's.**
                - **DECIDED 2026-12-29: LET IT EXPIRE. NOT FIXED, DELIBERATELY — DO NOT RE-OPEN THIS PAIR.** The owner's call, in their words: *"Can we pretend we don't have this issue? We won't be using lastfm in a couple of days anyway"*. Correct, and it is the cheaper decision rather than the lazy one: the direct Last.fm read stops on **1 January** (fact 4 above), `lfmDropSfmTwins` drops from the **Last.fm** list, so from that date `SFM_DEDUP` is a no-op whatever it is set to. Three days of exposure against shipping an unvetted rule that changes how a published figure is composed.
                  - **WHAT IT COSTS, stated rather than waved past:** the ~15 both-linked rows carry inflated day and week figures until 1 January, by roughly their overlap — up to ~45% on the heaviest. Those are **high-water marks**, so **those days keep their floors for good**; there is no later recompute that lowers them. All-time is not floored and self-corrects. On today's measurement that is on the order of 597 plays a day across 4 active rows, one of them 316 of it.
                  - **NOTHING WAS LEFT HALF-APPLIED.** `SFM_DEDUP` defaults off, `SFM_DEDUP_TOL_S` is untouched at 15, and the simulation reports `appliedAnywhere: false` in its own body. The probe (`?sfmlfm=1`), the count arithmetic and the ceiling reporting all stay — they cost nothing idle and they are what the next pair needs.
                  - **TWO FINDINGS SURVIVE THE PAIR AND ARE THE REASON THE WORK IS NOT WASTED.** (1) **The ceiling is a property of the METRIC, not of Last.fm**: `agreement ≤ thinner/thicker` holds for any two count-based sources, so the next person reaching for an agreement threshold on any pair has the answer already. (2) **The count-based arithmetic transfers with one source swapped.**
                  - **AND THE PAIR THAT REPLACES IT IS NOT BUILT: CHARTSFY ↔ STATS.FM.** Chartsfy relays Last.fm's plays, so the overlap does not go away on 1 January — it changes its name, and the live dedup (Chartsfy↔extension) does not cover it. Its population is **unmeasured** and small today (Chartsfy on ~6 fans against Last.fm's 184) and grows only as fans migrate, so do not size it from the 15 this pair had. **That is the thing to watch, not this one.**
                - **STILL NOT APPLIED, and the decision is the owner's.** What shipping it would mean: for a both-linked fan every day/week figure drops by roughly their overlap, which on the heaviest row is ~45%. Those figures are floored, so the drop is one-way in the *safe* direction (a recompute can raise a depressed day, never lower an inflated one) — but it is a visible cut to real fans' numbers and the fans whose two accounts genuinely carry different listening must not be caught by it, which is the next thing to measure.
              - **THE SHAPE THAT WOULD WORK IS THE ONE THE DIAGNOSTIC ITSELF USES: dedup on COUNTS, per tracked song, per window — not on instants.** Take the larger of the two sides for a song, or subtract the measured overlap from one of them, which is exactly the shape this file already anticipates for the extension↔Stats.fm pair (*"both sides contribute aggregate counts, so a play cannot simply be dropped from either"*). **NOT BUILT, and do not build it without asking**: it changes how a published figure is composed, and the daily floor makes an inflated day permanent.
            - **THE DIRECTION TO ERR IS THE OPPOSITE OF WHAT THIS FILE SAYS ELSEWHERE, AND THE FLOOR IS WHY.** The note above reads *"dropping on an unmeasured tolerance is the one direction that cannot be undone"*. Daily and weekly figures are **high-water marks** (`Math.max` at `api/cron-scrobbles.js:3334`/`:3337`), so a day inflated by a dedup that was too **tight** keeps its floor for ever, while one depressed by a dedup that was too **wide** is raised again by the next recompute once the tolerance is fixed — the raw plays are never deleted, they sit at Stats.fm, at Last.fm, in `extension_scrobbles` and in `chartsfy_scrobbles`. **Over-dedup is recoverable by recomputation; under-dedup is not.** All-time is not floored and self-corrects either way. That argues for erring wide, not tight — but not for erring on a measurement that cannot discriminate.
          - **THE THREE-WAY RESIDUAL: PAIR RULES DO NOT COMPOSE, and it is 3 fans, counted** (`2026_12_probe_three_way_overlap.sql`, run `52341483456`): all three routes **3**, Last.fm+Stats.fm only **13**, Last.fm+extension only **8**, **Stats.fm+extension with no Last.fm 0**, single route 193. One play down three routes counts 3; dropping its single Last.fm copy leaves **2**, whichever pair drops it. `test_statsfm_lfm_dedup.mjs` §10 pins that as a **record of a limit, not a requirement** — when a third rule lands that section SHOULD fail, and the right response is to change the expectation.
            - **THOSE 3 FANS ARE DOUBLE COUNTING TODAY, PRO GATE OR NOT**, because extension↔Stats.fm contains no Last.fm and both sources are live. One active this week, all three within 30 days, the heaviest carrying 156,601 extension plays — landing in daily rows the floors cannot lower. **Not built**, and it has a real design question: both sides contribute aggregate counts, so a play cannot simply be dropped from either; the likely shape is subtracting a per-track overlap count from one side's aggregate rather than recomputing a count from a possibly-truncated per-play list.
              - **THAT SENTENCE OVERSTATES IT, AND "DOUBLE COUNTING" WAS INFERRED FROM LINKAGE.** The probe behind it counted who has both routes **linked**. A fan can run the extension on one Spotify account and have Stats.fm reading another; then the two sources report different listening, nothing is counted twice, and there is nothing to build. **Linkage is not overlap** — the same gap as reading `LastFMUser` 200 / `SpotifyUser` 404 as "Last.fm connected", and the same one that made the Chartsfy pair unverifiable for every fan but the owner.
              - **MEASURED 2026-12-28 (`2026_12_probe_ext_statsfm_pair.sql`, run `52367567649`): 3 fans, 0 confirmed same-account, 3 UNDECIDED.** Aggregates only; the names are a commented-out block for the Supabase editor, because the Actions log is public.

                | fan | ext plays | ext 7d | ext accounts | sfm accounts | handle match |
                |---|---|---|---|---|---|
                | 1 | 157,372 | **16,469** | **56** | 1 | no |
                | 2 | 11,070 | 0 | 1 | 2 | no |
                | 3 | 81 | 0 | 2 | 17 | no |

                - **THE TEST IS ASYMMETRIC AND ITS SILENCE MEANS NOTHING.** Stats.fm signs in with Spotify, so a handle matching one of that fan's extension `spotify_account` values **proves** one account and a real double count. Stats.fm also allows a custom handle, so a non-match is **not** evidence of separate accounts. Zero matches therefore settles nothing in either direction — which is why the output says `undecided` rather than reporting a clean bill of health. **A probe that cannot distinguish its two answers must name the one it cannot reach**, or its silence is read as the reassuring one.
                - **THE LIVE EXPOSURE IS ONE FAN, NOT THREE.** Fan 2 has recorded **no extension play in 7 days** and fan 3 has 81 plays in total — neither can be double counting much of anything this week, whatever their accounts are. Fan 1 is the whole of it, and is the 56-account fan the Chartsfy notes already name as the density problem.
                - **SQL IS EXHAUSTED HERE.** Whether the two sources carry the same PLAYS needs timestamps from both sides — `/api/statsfm?plays=` on one, `extension_scrobbles.created_at` on the other — which is a probe endpoint, not a query. `?plays=` now exists, so that measurement is buildable; it is the Chartsfy `?overlap=1` shape with one source swapped.
            - Reassuring half: `statsfm_extension_no_lastfm = 0` and 13+3=16 / 8+3=11 reconcile exactly with the pair table, so no population was hiding outside the Last.fm-paired set.
          - **Mutation-tested 13 ways, and FOUR of those results were lessons about the test rather than the code.** Gate defaults ON (7), unread `playTimes` read as empty (4), Last.fm seconds not converted to ms (3), candidate map a plain object (11), `plays=` asked unconditionally (2), memo probed with `??` (1), week site dedups only the extension (9), `pair` label dropped (4), delta site dedups only the extension (2), tolerance shared with the extension pair (1), gate ignored inside the wrapper (1).
            - **TWO SCORED ZERO BY CRASHING THE HARNESS, which prints no `FAIL` line** — so my mutation runner, which counted `FAIL` lines, read a crash as a clean pass. **That is this file's own rule** (*a run that asserts nothing looks exactly like a run that passed*) broken inside the runner written to enforce it. `run()` now turns a throw into a `FAIL`, and the runner reports the exit code.
            - **THE DELTA PATH WAS NOT COVERED AT ALL, and only a mutation showed it.** Removing the dedup from the week site failed seven checks; removing it from the delta site failed **none** — because `lfmCache` is `refreshUser`'s **fifth argument** and the harness passed a fresh `{}` per call, so no cache ever survived and every section took the full-week read. **The delta path is the one that matters most**: it ADDS onto the cached counts, so a play counted twice there can never be revisited, while the full read re-derives and heals. §11 now drives it, **asserts which `from` was sent** to prove which path ran, and **fails loudly rather than passing** if the fixture ever stops reaching it.
              - The fixture then needed one more fix for a real reason: run two sends `?since=`, and **`fetchStatsfmDay` discards the WHOLE payload — `playTimes` included — when `since` comes back null**. So a throttled since-window stands the dedup down as well. Safe direction, and worth knowing.
            - **One mutation is a genuine NO-OP and the comment now says so:** removing the candidate sort fails nothing, because `dropExtensionTwins` scans **every** unclaimed candidate for the nearest. The sort buys determinism across merged accounts, nothing more — a comment claiming it keeps *"nearest"* meaningful would assert something the code does not do.
          - **THE TEST TOOK 70 SECONDS AND I READ THAT AS A HANG.** The module paces Last.fm at `LASTFM_RATE_PER_SEC` (default 4), read once at load, and a full `refreshUser` is ~28 calls — so ten sections against a fake answering instantly spent 70s **sleeping**. A 25s or 40s timeout looks identical to an infinite loop, and it cost a real investigation (including instrumenting the fetch stub for a runaway loop that was not there). The harness sets the rate to 100000; the pacing protects a shared API key and there is no key in a test. **0.1s now.**
          - **`test_lastfm_ext_dedup.mjs` needed two updates and both were it doing its job**: a fixed 400-character window over the report entry (my four lines of comment pushed the later fields out of it) and the week-pass source anchor (now the composed form). Neither was weakened — the window strips comments first and targets the entry by its own `pair` label, which is this repo's own rule applied one file late.
        - **THE CHARTSFY CONSEQUENCE, which is what surfaced it.** If Chartsfy ingests from a linked Last.fm account — not confirmed; their docs never say where plays come from, and reading `LastFMUser` 200 / `SpotifyUser` 404 as "Last.fm connected" was a status-code inference that did not hold up — then connecting Chartsfy hands us the Last.fm set directly, and the dormant double count goes live **while Last.fm itself is still gated**. Settle it with data, not inference: `/v1/me/plays` returns UTC timestamps and `extension_scrobbles` stores them too, so the same window from both sides shows whether the events coincide to the second. **Do not link Chartsfy for a fan who runs the extension on the same Spotify account until that comparison has been made.**
        - **THE DEDUP RETIRED THE GATE'S CONDITION RATHER THAN SATISFYING IT, AND COUNTING WENT BACK ON 2026-12-27.** The owner's words: *"if we can easily detect the duplicates, then yes push it live"*. `dropExtensionTwins()` in `api/cron-scrobbles.js` removes a Chartsfy play the extension already carried, per fan, per run, so a fan whose Spotify feeds both routes is counted once **whether or not anybody ever measured them** — which is what made *"run it across the other four fans"* stop being a precondition. Six of the eight linked Chartsfy accounts are still unmeasured and that is now acceptable rather than outstanding.
          - **DETECTION IS EASY ON THE DATA WE HAVE, and the measurement that says so is the SETTLED window.** `?overlap=1&ending_hours_ago=2` on 2026-12-27: **40 of 40 extension plays matched a Chartsfy play**, median offset **1s**, widest **6s**, against a 15s tolerance; 11 pairs landed on the same second. The same accounts read **58%** over a window ending at *now* — that was the window, not the data, demonstrated by running the lag zone as its own control (`29 = 100% of chartsfy`). **A window ending at now cannot measure this**, which is why the probe now refuses a verdict there (`UNSETTLED`, `windowSettled: false`).
          - **THE SKIPPER-ON REGIME IS MEASURED NOW, AND THE OFFSETS DID WIDEN — 15s MISSES ~9% OF THE TWINS.** This entry used to say *"STILL UNMEASURED"* and to watch `dedupMaxOffsetMs` creeping toward `CFY_DEDUP_TOL_S`. The owner reactivated the skipper at 2026-12-27 17:13 UTC; settled window 17:21–19:21 (`windowSettled: true`), `ext_account=Snetilw`, 33 Chartsfy plays against 35 extension rows:

            | tolerance | matched | missed |
            |---|---|---|
            | **15s — live** | 30 (90.9%) | **3** |
            | 45s | 32 (97.0%) | 1 |
            | 90s | 33 (**100%**) | 0 |

            Against the skipper-OFF baseline of 40/40 with the widest at 6s, i.e. everything comfortably inside 15s. The cron agrees from the other side, two independent post-flip windows landing on the same figures: dedup share **93% → 76%** and widest offset **2s → 10s** (`read 53, DEDUPED 42` straddling the flip; `read 45, DEDUPED 34` on a window entirely after it). So the tail now reaches somewhere between 45s and 90s.
            - **AND THE TOLERANCE CANNOT BE FIXED ON ITS OWN, WHICH IS THE FINDING.** That 100% is measured against **one** Spotify account — 35 extension rows in two hours. `extensionTimesByTrack` filters on `app_user_id` **only**, so production matches against every account the fan runs: **610 rows in the same two hours, ~17× the density**. Widening the window to 90s against candidates 17× denser is a far bigger change than the table suggests, and the extra matches it buys are exactly the coincidental same-playlist ones the probe refuses to count. **Scope first, widen second** — and scoping needs a fact we do not hold (below).
            - **SO 15s STAYS, AND STAYING IS THE CONSERVATIVE CHOICE RATHER THAN THE LAZY ONE.** At 15s the failure is a duplicate surviving: an over-count, recoverable because the raw plays are still in `extension_scrobbles` and Chartsfy re-reads on request. Widening while unscoped risks deleting a real play — the direction that cannot be undone and cannot later be told apart from a play that never happened. 9% of one fan's plays counted twice is the smaller problem.
            - **`&ext_account=` IS REQUIRED FOR A VERDICT, AND NOT KNOWING IT COST TWO PROBE CYCLES.** Pooled, the same window reads 92% at 15s and 100% at 90s with the verdict **refused** (`NO VERDICT — 12 Spotify accounts pooled on the extension side`). The parameter was built 2026-12-26 and was not recorded here, so it was re-found in a code comment after two pooled runs had already been taken. Scoping dropped the extension side 610 → 38 and turned a refusal into a number.
            - **WHICH SPOTIFY ACCOUNT FEEDS A GIVEN LAST.FM ACCOUNT IS NOT IN OUR DATA, NOT IN CHARTSFY'S API, AND ONLY THE FAN KNOWS.** `extension_scrobbles` holds the Spotify account, `chartsfy_tokens` holds the Chartsfy/Last.fm account, and **no column joins them**; `/v1/me/profile` carries no source field at all. `Snetilw → Lovesickblink16` is known only because the owner said so in a DM, for an overlap they set up deliberately as a test. **For every other fan the binding does not exist anywhere**, so the probe cannot reach a verdict for them and the dedup cannot be scoped for them.
              - **Inference is not the way out.** A true duplicate should show a tight, near-complete offset distribution against one account while in-step manual streaming should be looser — but the signal is weakest exactly where it matters, since twelve accounts on one playlist all match well. That is the probe's own stated reason for refusing. Do not build counting on it. What IS detectable is the **list of choices**, not the answer: the distinct `spotify_account` values give a fan a dropdown of their own accounts instead of a text box, which also sidesteps the casing fault (`snetilw` vs `Snetilw`).
            - **THE FAILURE NEEDS BOTH CONDITIONS AT ONCE, so it is narrow in logic — and whether any real fan is in it is UNMEASURED, not known to be common.** The dedup is one-to-one and extension rows within a (track, ±tolerance) bucket are interchangeable for counting, so if Chartsfy's source account IS one the extension covers, it does not matter which row absorbs the cancellation and the total is right regardless of pooling. If Chartsfy reads an account the extension does **not** cover, usually nothing is within tolerance and nothing is dropped — the dedup self-protects. Real plays are deleted only when Chartsfy reads an uncovered account **and** the fan's other accounts play the same song within tolerance, which is precisely what a campaign streamer running one playlist across several accounts does.
            - **THE DEDUP HAS NEVER BEEN OBSERVED FIRING FOR ANYONE BUT THE OWNER, AND THIS ENTRY CLAIMED THE OPPOSITE FOR AN HOUR.** It read *"the live data already disagrees"* with the fairness assumption, on the strength of `Alice9629 — read 250, DEDUPED 220` being a fan who had done this without being told. **`Alice9629` is the owner's account too**, as is `Lovesickblink16` — so both overlapping rows are the same person's deliberate test, and nothing has been measured about any real fan. **Ownership was inferred from a username**, which is the label-asserts-a-cause-nobody-checked fault yet again, committed in the same edit that records three earlier instances of it.
              - **The observable non-owner sample is ONE ACCOUNT AT ONE PLAY, so the assumption is untested, not upheld.** Of the eight linked Chartsfy accounts, five returned **0 plays** in the post-flip windows and `yana` returned **1**. A zero says the fan was not listening, never that their routes are separate — the same zero-cannot-tell-working-from-broken shape this file keeps recording. So "no fan overlaps" has exactly as little evidence behind it as the claim it replaced.
              - **The mechanism is still real and still unmeasurable from here.** Spotify's own Last.fm connection scrobbles by itself, so a fan who enabled it months ago and later installed the extension has both routes on one account **without ever deciding to**, and would have no idea. The help sheet asks fans to know which services their Spotify account already feeds, which many will not. That is an argument for keeping the dedup, not evidence that it is currently carrying anyone.
              - **So the dropdown is NOT warranted on today's evidence.** Two overlapping rows, both the owner's, is not a population. Watch for a third and fourth as more fans link Chartsfy; at five or six it earns its keep, and `DEDUPED > 0` on a row nobody owns is the signal to look for.
          - **LIVE AND CONFIRMED THE SAME DAY**, which is the half a test cannot give: `chartsfy counting: ON · accounts skipped by the gate: 0`, and the dedup firing on the two accounts that carry the extension too — **both of them the owner's own test accounts, which is the whole observed population** — `Lovesickblink16 — read 237, DEDUPED 216 (widest 9s)` and `Alice9629 — read 250, DEDUPED 220 (widest 13s)`, then `read 54, DEDUPED 50 (widest 2s)` on the next run once the watermark had caught up. **The wide spans are where the tail lives**: 2s on a settled hour against 13s on a catch-up read, so judge the tolerance on a catch-up run, never on a quiet one.
            - **The first live line read `read 21, DEDUPED 216` and was impossible.** `playsRead` was taken after `plays = r.kept`, so it reported the survivors — two individually correct numbers forming a sentence that cannot happen, which tells a reader only that one of them is lying. Fixed so the line satisfies `playsRead = counted + skipped + deduped + untracked`, and `dedupTolMs` now travels with the offset, because "widest 13s" is either comfortable or two seconds from the edge depending on a constant the log did not carry.
            - **The run still exits 1, and it is the Pro gate, not this.** 117 fans get error 33 every run and the workflow is built to fail on that. Read `chartsfy counting:` and the `CHARTSFY WINDOW` lines; a red run says nothing about either.
          - **`?overlap=1` is now a CHECK, not a gate to unlock.** Run it per account when a fan's figures look wrong; widest-offset against the tolerance is the thing it answers. **Always pass `&ext_account=` AND `&ending_hours_ago=2`** — without the first the verdict is refused (pooled accounts), without the second the window sits in the lag zone and the figure is meaningless. A tolerance sweep (15 / 45 / 90) tells you more than one run does, because it shows where the tail ends rather than only that there is one.
        - **(THE OFF PERIOD, 2026-12-26 → 27, kept because the lesson is about this file.) CHARTSFY COUNTING WAS OFF, AND THIS ENTRY SAID OTHERWISE FOR A DAY.** It read *"CHARTSFY NOW COUNTS — `CHARTSFY_ENABLED` DEFAULTS **ON** SINCE 2026-12-16"*, and on 2026-12-27 that sentence was quoted back to the owner as a live fact — that their figures were "being counted twice right now, not hypothetically". **Nothing was being doubled.** A refresh that day printed `chartsfy counting: off · accounts skipped by the gate: 8`.
          - **The owner turned it off on 2026-12-26 for a reason this file never recorded**: a refresh read **EIGHT Chartsfy accounts across FIVE board rows**, so the blast radius stopped being the single row the switch-on was justified on — six of them belong to four fans nobody has measured. Their words: *"run it across the other four fans but don't make it live yet"*. The decision lives in `test_chartsfy_auth.mjs` §4c as a single constant (`DECIDED_ON`) with the whole flip history beside it, which is why the TEST was right while this file was wrong.
          - **A state recorded in two places drifts, and the one that is read is the one that misleads.** The test asserts the gate's behaviour on every run and cannot go stale; this file is prose and went stale in ten days. **Check `DECIDED_ON` before stating whether Chartsfy counts** — do not quote this paragraph for it.
        - *(The 2026-12-16 switch-on, kept because the measurement behind it stands.)* On the owner's decision ("Turn it on") and on the overlap measurement below.** The gate had done its job: it existed to hold the arithmetic back until the double count could be sized, and `?overlap=1` sized it at **zero coincident plays**. The owner's reasoning for going now rather than waiting for more data: one fan has Chartsfy linked, so the blast radius is a single row and it switches back in one commit. **Re-run `?overlap=1` as more fans link** — one fan and one window does not settle the board.
          - **CHARTSFY FEEDS TODAY AND THIS WEEK ONLY — NEVER ALL TIME, and that is right rather than an omission.** Asked 2026-12-16 the evening it was turned on: *"Should i unlink and relink? Cause right now it's not adding up"*. The Chartsfy branch adds into `weekCounts` and `todayCounts` and appears nowhere among the eight `totalPlays[t.id] +=` sites (Last.fm live and cached, ListenBrainz, Stats.fm, the extension, Musicat, `providerScores`, the baseline). **So an All Time figure will not move however many times a fan re-links**, and watching that column is the likeliest reason counting looks dead when it is working.
            - **Summing it into all-time would DOUBLE COUNT by construction.** Chartsfy reads the fan's **Last.fm**, and that account's all-time figure is already frozen into the board from before the Pro gate. `/v1/me/plays` is a play list, not a counter, so the only way to make an all-time figure from it is to sum the import — which is the same plays again. The window figures are safe because they are bounded to a span Last.fm's frozen figure does not re-report.
          - **IT COUNTS — MEASURED END TO END, 2026-12-16.** Reported as *"on the account connected to my chartsfy i am streaming a addicted focused Playlist but nothing is adding up to addicted count"*. Chased in three steps rather than guessed at, and the first hypothesis was wrong:
            1. **The field names were an ASSUMPTION.** `countCfyByTrack` reads `p.track` and `p.artist`, and no raw item had ever been printed — wrong names would match nothing and count 0, indistinguishable from "played nothing". `?shape=1` (**key names only, never values**) settled it: `["artist","playedAt","track"]`, all present and non-empty. **Refuted.**
            2. **The strings, then** (`&titles=1`, behind its own flag because these are the fan's listening): `17× JISOO — ADDICTED`, `9× JISOO — CLICK`, `5× JISOO — FLOWER`… The plays are there and correctly credited.
            3. **The real matcher, driven on those exact strings** (the module staged, not mirrored): `JISOO / ADDICTED` → `addicted: 1`. So the path was sound at every step.
            - **THE PROOF IS A BEFORE AND AFTER ACROSS ONE REFRESH.** `probe-board-field.yml` on `daily_addicted`: **sum 480 → 497 (+17 exactly)** and non-zero rows **19 → 20**. Seventeen is precisely what Chartsfy reported. Weekly moved 1,908 → 1,932.
            - **So "nothing is adding up" was LAG, and there are two hourly stages.** Chartsfy re-checks Last.fm hourly and drops `nowplaying` tracks (their own words, above); our cron is hourly too. **Up to ~2h is normal**, and a manual `refresh-scrobbles` dispatch collapses it.
            - **The expensive mistake available here was believing step 1.** "The matcher reads the wrong field" is a satisfying story that fits the symptom perfectly, and printing the keys cost one probe and killed it.
            - **AND THEN THE BADGES PAGE STILL READ `ADDICTED 0 / 40`, WHICH WAS NOT LAG — THE PAGE WAS THE ONE SURFACE THAT COULD NOT SEE IT.** Reported minutes later as *"that clearly shows it's not counting"*, and it would have been right to disbelieve the paragraph above on that evidence. **Every store held the figure**, measured read-only (`2026_12_probe_badges_daily.sql`): `user_daily_counts.addicted` = **17** for that owner id for today, **0** recovery-keyed rows on the whole day, and the board at 17 as well. One ternary in `index.html` was the whole thing:

              ```js
              mergeWeekDay(_breakdown, i, ds < _todayFrom ? _serverDays[…] : null)
              ```

              Past days were reconciled against `/api/user-week`; **today was deliberately handed `null`**, on the reasoning that it is "still climbing". `mergeWeekDay` applies a **MAX**, which satisfies that reasoning exactly — so the exclusion bought nothing and cost a fan every play from a source the **BROWSER** cannot read. Chartsfy is read in `api/cron-scrobbles.js` and **nowhere else**, so `fetchSingleAccountStats` falls through every branch and returns a row of zeros for it.
              - **IT WOULD HAVE FIXED ITSELF OVERNIGHT, WHICH IS THE WORST POSSIBLE VERSION OF WORKING.** The moment today became a past day the server row was max-merged in and the number appeared — so the symptom is *visible only on the day it matters*, clears without anyone touching it, and reads as "it caught up eventually". The same seasonal shape as the idle-gate starvation.
              - **THE DAILY CARDS ARE A SECOND NUMBER FROM A SECOND PLACE, and fixing the week cell alone leaves the tile the fan is looking at at zero.** The grid reads `todayCounts`; the week row reads `weekDays`. `combined.todayCounts` is now floored against the same server row, before `persistTodayStamp` and `submitToLeaderboard`, so the stamp and the submit carry what the page shows.
              - **A row must add up to its own cells, in both directions.** `combined.weekCounts` is a plain sum of each account's own week figure and knew nothing about any server floor — not today's and not the past days' that `mergeWeekDay` had been applying all along. It is floored against the sum of the rendered cells, and today's cell against the card beside it. The mirror-image fault is already on the record in that function's own comment (*"a play showed up in the Total column and in no day cell"*).
              - **A LINKED ACCOUNT THE BROWSER CANNOT READ NOW SAYS SO, instead of showing a bare 0** — the seventh instance in this file of a label asserting a cause nobody checked, and this one was the fan's own account list telling them Chartsfy had sent nothing. It is the **`else` of the branch chain**, never a list of server-only sources: an unhandled source is server-only by definition, so the next scrobbler added server-first is labelled with nothing to edit.
              - **`test_today_server_floor.mjs` FAILED ITS OWN FIRST RUN AGAINST CORRECT CODE, for the reason this file keeps recording.** §1 looks for the removed ternary coming back, and `index.html` quotes that ternary verbatim in the comment explaining why it went — **the anchor matched prose**. Deleting the comment is the wrong half to change, so comments are stripped before every source-shape check, with a check that the strip works. **The same trap then caught the verification probe**: a `forbid:` on that string matches the comment too, because comments ship to the browser. Mutation-tested seven ways, every anchor asserted (3/2/1/1/3/2/2).
          - **THE LAST HOUR OF EVERY DAY WAS BEING LOST, AND NO CRON SLOT COULD
            EVER HAVE CAUGHT IT.** Raised by the owner 2026-12-17: *"if we get
            data every 2 hours… that's an issue, especially when a day ends"*.
            Correct. Chartsfy re-checks Last.fm on its own hourly cycle and our
            cron is hourly, so a play from the end of a UTC day typically
            reaches us after midnight — by which time `todayKey` has moved and
            **nothing ever writes a previous day's row again.** The play landed
            in `weekCounts` and in no day at all, so the week stopped equalling
            the sum of its days.
            - **Measured, read-only** (`2026_12_probe_day_boundary_lag.sql`):
              **465 day rows over 7 days, 0 of them written after their own day
              ended** — the structural half, taken from the data rather than
              from reading the code. That part is solid.
            - **THE SIZE FIGURE WAS NOT, AND IT WAS QUOTED AS IF IT WERE.** The
              same probe pooled 116k extension plays over 30 days and reported
              *"3.69% of plays fall in the final UTC hour, 7.25% in the final
              two"*. The probe's own comments said to read it as "when do these
              fans listen", not as "this much was lost" — and the summary
              written from it dropped that and stated the percentage flat. The
              owner challenged it; `2026_12_probe_hour_concentration.sql`
              settled it, and the challenge was right:

              | | |
              |---|---|
              | accounts in the sample | **10** |
              | biggest account's share | **39%** (top 3 = 85%) |
              | pooled last-2h figure with that one account removed | **7.25% → 3.00%** |
              | per-account spread (6 accounts ≥200 plays) | **0% – 13.9%**, median **2.7%** |
              | accounts holding BOTH chartsfy and the extension | **1** |

              **Pooling hid a single listener's bedtime.** More than half the
              headline came from one account; another has literally zero plays
              in those hours. And it is the **extension** population, not the
              Chartsfy one, which we cannot measure at all — their plays are
              not in a table we own.
              - **The honest reading is a BETTER argument for the repair, not a
                weaker one.** It is not a small uniform tax; it is **nothing
                for a morning listener and up to ~14% of the day for a
                late-night one.** That is the kind of unfairness that averages
                away to "minor" and is not minor to the person it lands on.
              - **A hedged measurement becomes a quoted fact the moment it is
                summarised.** The caveat lived in the probe's comments, where
                the person reading the summary never sees it. If a figure
                cannot survive being quoted without its hedge, the hedge
                belongs **in the figure** — the same rule this file already
                records for `SAMPLED 1-in-N` on the visitor panel.
              - **"HOW CAN IT BE 10 ACCOUNTS WHEN I'M THE ONLY ONE WHO
                CONNECTED CHARTSFY?" — because they were EXTENSION accounts**,
                a different population entirely, and the summary never made
                that plain. So the number was wrong twice over: wrong
                population, and one listener inside it.
            - **THE "0% IN THE AT-RISK BAND" READING BELOW IS WRONG, AND THE
              OWNER CALLED IT: *"trust me, this is not a reliable number cause
              99% of the time I'm also streaming on those hours."*** Correct,
              and the read is what was broken. Re-run with diagnostics:

              | | |
              |---|---|
              | days with plays | **4 of 7** |
              | 2026-12-17 / 12-16 | 111 / 91 |
              | **12-13, 12-14, 12-15** | **absent entirely** |
              | 12-12 / 12-11 | 19 / 55 |
              | span covered vs asked | **134h of 168h** |

              **Three consecutive days hold nothing at all.** A histogram over
              four partial days cannot say which hours are empty, so the 0%
              was an artefact of a read with holes in it, not a fact about
              anyone's listening.
              - **I WROTE "CHECKED RATHER THAN ASSUMED" ABOUT A CLAIM I HAD
                ONLY REASONED.** The sentence was: *"/v1/me/plays returns
                Chartsfy's own record, which holds a play whether or not our
                cron ever counted it, so an empty hour means nobody listened
                and not that we lost it."* Every clause is plausible and the
                conclusion does not follow, because it never asked whether the
                RESPONSE was complete. That is the eighth instance in this
                file of a label asserting a cause nobody checked — committed
                in the same edit that was documenting the seventh.
              - **The obvious suspect was tested and is innocent**, which is
                the one thing that went right: Chartsfy is a Brazilian
                service, so a naive local timestamp read as UTC would rotate
                the whole histogram and drop a busy evening into an
                empty-looking bucket. Measured: `timezoneDesignator: Z (UTC)`,
                `rawNewest: 2026-12-17T05:31:14Z`. Not the cause.
              - **A COMPLETE-LOOKING READ IS NOT A COMPLETE READ.**
                `fetchChartsfyPlays` returns null rather than a short list when
                a cursor is left outstanding, so 276 plays means Chartsfy said
                it was done. It was done sending what it HAS. The gap is in
                their data, not in our pagination — which `plays: 276` alone
                could never have told anyone.
              - **I THEN RAISED AN ALARM ABOUT CHARTSFY DROPPING WHOLE DAYS.
                IT IS RETIRED, NOT OPEN.** The wording was: *"if Chartsfy can
                be missing whole days, then every figure the cron takes from
                it is missing those days too … the day-end repair is a small
                correction sitting on top of a much larger hole."* The owner
                supplied the missing fact: **the linked Last.fm/Chartsfy
                account is a TEST account.** It is not streamed every day, so
                the three absent days are days nobody used it. Chartsfy is not
                losing data, and nothing about the cron's figures is in doubt
                on this evidence.
                - **That retraction matters as much as the finding did.** An
                  unresolved "their data may be lossy" sitting in this file
                  would have had the next reader re-investigating a vendor
                  over an account that was never meant to be representative —
                  this file's own *"it is this file that raised the false
                  alarm"* failure, one page later.
              - **THREE MEASUREMENTS, THREE WRONG POPULATIONS, AND THE ANSWER
                WAS IN THE FIRST SENTENCE THE OWNER SAID.** Extension fans,
                then one heavy listener inside them, then a test account. Each
                time the fix was to go and find a better number; each time the
                number could not answer the question. **The owner streams
                daily, including the last hours of the UTC day** — they said
                so plainly, they know their own listening, and that is better
                evidence than anything measurable from here. The at-risk band
                is NOT empty for a real fan, so the repair is live rather than
                dormant.
                - **`?clock=1` only means something pointed at an account
                  somebody actually streams on.** Against a test account it
                  reports that account's idleness in the shape of a listening
                  pattern. That is not a flaw to fix in the probe; it is a
                  question about which account to ask.
                - **The lesson is about ORDER, not about rigour.** Measuring
                  was right; preferring a measurement I could take over a fact
                  the owner already held was not. When someone says "trust me,
                  I stream then", the cheap move is to ask which account is
                  linked — not to go and measure a third population.
            - **(THE READING THAT WAS WRONG TWICE OVER, kept as the record.
              It was not "the right account" at all — it is a TEST account,
              and the empty band is its idleness, not anyone's listening.)
              ASKED OF THE RIGHT ACCOUNT, THE BAND IS EMPTY — 0%.**
              `/api/chartsfy-auth?overlap=1&clock=1&account=…&hours=168`
              (admin, read-only, counts per UTC hour and nothing else) on the
              only linked Chartsfy account, **276 plays over 7 days**:

              | UTC hour | 01–05 | 15–21 | **22–23** | 00 |
              |---|---|---|---|---|
              | plays | 110 | 146 | **0** | 0 |

              `lastHourPct: 0`, `lastTwoHrPct: 0`. Their listening is 02:00–
              06:00 and 16:00–22:00 Rome, and the closest it comes to the
              boundary is UTC 21:00 — far enough clear that a 1–2h lag still
              lands inside the same day.
              - **The conclusion drawn from it — "so the repair is dormant"
                — does not survive the entry above.** The band is not known to
                be empty; the read was.
              - **The sentence that made it look safe was the error**: *"the
                measurement is valid for the question, checked rather than
                assumed … 276 plays against a 600-play page budget, so not
                truncated."* Not truncated by US, which is a fact about our
                pagination and says nothing about whether Chartsfy sent
                everything it should have.
              - **One account over one week is not a rule**, and the response
                says so in its own body (`caveat`) rather than in a comment,
                because that is exactly the mistake above.
            - **THE 23:58 SWEEP ALREADY EXISTED AND IS NOT THE ANSWER.**
              `refresh-scrobbles.yml` runs a slot two minutes before the reset
              *"so the day frozen into the archive is as complete as it can
              be"*. That makes a day complete for any source that is **fresh
              when read**; Chartsfy is **stale at source**, so reading it at
              23:58 still returns nothing for the hour about to be frozen.
              **No scheduling change can reach a play the upstream does not
              have yet** — which is why this needed a repair rather than
              another cron line, and why reaching for one more slot would have
              looked like a fix and done nothing.
            - **IT MUST BE ADDED, NOT MAX-MERGED — the owner's correction, and
              it overturned my first design.** I proposed re-deriving yesterday
              and max-merging, and offered to let the extension stand in. Their
              answer: *"chartsfy and the extension shouldn't count the same
              scrobbles. They're supposedly connected to different accounts…
              So we can't use the extension or another scrobbler to
              compensate."* Right, and it is fatal to `max()`: the stored total
              is **not an upper bound on the truth**, because these plays exist
              nowhere else, so `max(stored, chartsfy)` keeps the stored figure
              and recovers exactly nothing. Only the delta is correct.
            - **CHARTSFY'S SHARE OF THE DAY IS KEPT IN THE DAY'S OWN ROW** —
              `user_daily_counts.chartsfy_counts` — and that placement is the
              design, arrived at by the owner correcting the first one:

                  others   = stored_total − chartsfy_counts   (derived, never stored)
                  repaired = others + max(chartsfy_counts, now)

              *"look at chartsfy numbers only and keep its bigger number of the
              day; the calculation of the extension and the other scrobblers
              are already finished and should not be touched: they just need to
              be summed up to the finalised chartsfy number."*
              - **THE FIRST VERSION PUT THE SHARE IN REDIS, AND THAT WAS THE
                MISTAKE.** It is the same arithmetic — `stored + max(0, now −
                base)` and `(stored − base) + max(base, now)` are equal, so
                this was a robustness change and not a correctness fix — but it
                split the total and the share across **two stores with no
                transaction between them**. That forced a write ORDER to be
                chosen and a failure mode to be accepted: baseline-first loses
                a correction, row-first re-applies it. I wrote three paragraphs
                justifying the choice. **The right move was to remove the
                choice.** With the share in the row it is one atomic write,
                re-running is identical by construction, there is no baseline
                to advance, and nothing is skipped for want of a key.
              - **`others` IS DERIVED, WHICH IS WHAT KEEPS THE PROMISE.**
                Whatever some other source legitimately added to that day in
                the meantime — a client submit, a later extension read — is
                carried through untouched, because it is simply what is left
                after subtracting Chartsfy's part. Pinned by a test where the
                row rises 20 → 26 from elsewhere while Chartsfy goes 4 → 7.
              - **ABSENT IS NOT ZERO.** A null share **skips** the fan.
                Reading it as 0 would add the fan's whole Chartsfy day onto a
                row that already contains most of it — inventing plays nobody
                made, which this file is explicit is the worse failure because
                it flatters and nobody reports it.
              - A **lower** re-read never subtracts (that is a play deleted
                upstream, not a retraction to act on), and a day with **no
                stored row** is never conjured from one source alone.
            - **THE WINDOW DELIBERATELY DOES NOT DEPEND ON CHARTSFY'S OWN
              SCHEDULE, which is unmeasured.** Asked 2026-12-17 whether their
              hourly check runs at a fixed minute or at random: **we do not
              know.** Their reply only ever said `nowplaying` tracks are
              "re-checked hourly" — a frequency, not a schedule — and whether
              it is fixed, staggered per account or drifting is not visible
              from here. Settle it by asking them, or by sampling
              `/v1/me/plays` every ~10 minutes for a few hours and watching the
              age of the newest play (a fixed cron gives a sawtooth resetting
              on the same minute). **But it should not change the design**: the
              pass re-reads until the figure stops growing, so it needs no
              knowledge of their cadence, and a window tuned to one would
              silently stop fitting the day they changed it.
            - **`user_daily_counts` IS THE RIGHT STORE TO REPAIR, and that was
              already settled in this repo.** `api/leaderboard.js` prefers it
              over the `leaderboard_archive` snapshot in as many words — the
              snapshot *"is frozen at the rollover … so it badly undercounts a
              day's true community total"*. So repairing that row carries the
              badges grid and the week (`/api/user-week`), and the goal history
              is recoverable through the existing idempotent
              `?action=backfill-goal-history`. The frozen board snapshot stays
              short; it is already documented as the less accurate store.
            - **WIDENING THE FETCH WAS LOAD-BEARING AND NEARLY SILENT.**
              `weekFrom` is **Monday** 00:00 UTC, so a window starting there
              excludes Sunday and the repair would have done nothing one day in
              seven. It now starts at `min(weekFrom, yesterday)` — and the
              **week bucket had to be filtered to the week in the same change**,
              because it counted whatever the fetch returned, so the extra day
              would have been added to the week figure: a repair turning into
              an over-count.
              - **The behavioural check for that cannot hold it, found by
                mutation rather than by reasoning.** Reverting the widening
                fails nothing from Tuesday to Sunday, because on those days
                `weekFrom` is already further back than yesterday. **A check
                that only bites on a Monday has the same shape as the bug it
                guards**, so a source assertion sits next to it.
            - Mutation-tested eleven ways in `test_chartsfy_cron.mjs` §7–§16.
              The row-stored design: a null share read as zero (2), the share
              not written back so idempotence goes (1), `others` discarded so
              the other scrobblers are overwritten (2), a lower re-read applied
              (1), the share column not selected (1). Earlier, on the
              arithmetic itself:
              max-merge instead of the delta (1), a missing baseline read as
              zero (2), the baseline never advanced — idempotence gone (2), the
              repair window removed (2), the fetch not widened (1), the week
              bucket counting the whole fetch (1). **§1 had encoded this bug as
              correct the whole time** — `weekly 2` against `daily 1`, the
              yesterday play in the week and in no day — and nothing asked
              where the other play had gone.
            - **AND THEN IT NEVER RAN ONCE. ONE UNMIGRATED COLUMN THREW THE
              WHOLE REPAIR AWAY, ON EVERY PASS THAT HAD WORK TO DO, GREEN
              EVERY TIME.** Found 2026-12-30 by the daily Chartsfy check:
              `"chartsfyRepair":{"error":"column user_daily_counts.v12 does
              not exist"}`. The SELECT named all 25 `TRACKS` ids, PostgREST
              rejects the entire request over one of them, and the handler
              catches that into the payload — so the repair this whole section
              documents has been reporting a reason and doing nothing since
              the day it shipped.
              - **IT READ AS HEALTHY BECAUSE THREE RUNS IN FOUR NEVER QUERY.**
                Outside the 6h window the function returns at
                `CFY_REPAIR_WINDOW_S` before touching the table, leaving
                `considered: 0, atHours: null`. Those passes look clean and
                are the majority, so the payload's own history reads as a
                repair that mostly has nothing to do. **Of the runs with
                something to repair it was 1 for 1.** `atHours: null` is the
                tell: it means *never asked*, not *asked and found nothing*.
              - **Each day's loss is permanent**: Chartsfy holds about five
                days, so a last hour missed is not recoverable later. That is
                the whole reason the repair exists.
              - **THE FIX IS `select('*')`, AND THE COMMENT IT REPLACED WAS
                RIGHT ABOUT SOMETHING THIS FUNCTION DOES NOT DO.** It warned
                that `*` would carry `by_source` and `updated_at` into an
                upsert with no business rewriting them — true of a
                `{ ...stored }`, and the row is built field by field; `stored`
                is read by key only. So `*` was safe all along, and it answers
                the question for free: **the keys that come back ARE the
                table's columns**, read from the data rather than from a
                second hand-written list. A song that ships ahead of its
                migration is now skipped instead of fatal, with no list to
                edit.
              - `out.skippedTracks` is **null when the check never ran and
                `[]` when nothing was skipped** — absent is not zero, the same
                rule the baseline itself is built on. A skipped song is a day
                of its plays gone, so `repaired: 3` alone would read as a
                complete job.
              - **THE TEST PASSED AGAINST THE SHIPPED BUG, and the fake was
                why.** `fakeSb` recorded the column list and handed back the
                fixture rows whatever had been asked for, so reinstating the
                old SELECT as a mutation failed **nothing**. **A stand-in more
                forgiving than the service it stands in for cannot see the one
                failure the code exists to survive.** It now refuses a
                `TRACKS` column the rows lack, exactly as PostgREST does, and
                that mutation fails 6 checks naming the real error.
              - **The fixture carries every tracked column but one**, so the
                report is asserted as exactly `['sweat']`. A row holding only
                `jump` passes every check in §23 — including under a filter
                broken badly enough to skip all 25.
              - Mutation-tested eight ways (`test_chartsfy_cron.mjs` §23/b/c):
                old SELECT (6), merge loop over `TRACKS` (1), write loop over
                `TRACKS` (2), `skippedTracks` starting `[]` (1), cron set
                unfiltered (1), live submit unfiltered (1), cron rows emptied
                (1). The no-rows guard is a **genuine no-op** — the core
                upsert creates today's rows first — and the source says so
                rather than letting it read as load-bearing.
          - **NINE TRACKED SONGS REACHED `user_daily_counts` THROUGH NOTHING
            AT ALL, TWO WAYS THAT LOOK IDENTICAL FROM THE BADGES GRID.** Found
            while reading the writers for the repair above, then measured
            read-only (`supabase/2026_12_probe_unwritten_track_columns.sql`),
            over 1,162 rows and 15 days:

            | | column | plays | rows |
            |---|---|---|---|
            | `ccety` — **control**, migrated ten days LATER | ✓ | 13,705 | 135 |
            | `flower` `solo` `ttte` `rockstar` | ✓ | **0** | **0** |
            | `v12` `cobra` `tarantino` `cutuoff` `sweat` | **✗** | — | — |

            - **THE CONTROL IS WHAT MAKES IT READABLE.** A column of zeroes
              proves nothing on its own, because a song nobody streams sums to
              zero too. `ccety` is the same vintage and the same upsert shape
              and it is written, so the difference is the writer.
            - **THE FOUR TARGETS PASSED EVERY EXISTING CHECK FOR A FORTNIGHT.**
              Their column was applied 2026-12-16, `api/user-week.js` reads
              all four, the voting gate sums them — **and no writer ever set
              one**. Both `api/cron-scrobbles.js` and `api/leaderboard.js`
              persist each song through its own guarded upsert and both chains
              simply **stopped at `ccety`**. Nothing anywhere reports a column
              nobody writes.
            - **ONE GENERIC WRITE, NOT NINE MORE BLOCKS.** The per-song blocks
              exist so one unmigrated column cannot discard another song's
              counts, which is right and is why none was removed — but they
              buy that at two round trips per song, and only for songs
              somebody remembered to add, which is the bug. Filtering on the
              columns the table **has** gives the same isolation per column
              rather than per block, in two round trips for all of them, and
              **covers the next release with nothing to edit in either file**.
              It deliberately overlaps the older blocks; every write
              max-merges against the value just read, so writing a figure
              twice converges.
            - **`test_daily_count_columns.mjs` GAINED DIRECTION D — every
              column that exists is WRITTEN — which its own header listed as
              NOT CHECKED.** That header's reasoning was right (three write
              shapes are legitimate, pinning one would reject the next correct
              one) and its conclusion too weak: it left *no shape at all*
              indistinguishable from *some shape*. D is two checks for the
              whole file rather than one per column, because what is required
              is a generic write driven by the table's own columns — after
              which every column is covered by construction.
            - **`NO_COLUMN_YET` IS NOW EMPTY, AND A STALE ENTRY FAILS.** Six
              migrations called the PRESS PLAY absence "a bigger scope
              decision than one single … left to be taken deliberately rather
              than smuggled in beside it", and said taking it means adding a
              migration and deleting the ids "in that order". The owner took
              it on 2026-12-30. The new check is what makes the second half of
              that sentence enforceable instead of hoped for: an id excused
              from A whose column now exists is a line nobody deleted, and it
              reads as a decision somebody still stands behind.
            - **THE MIGRATION'S `\ir` IS STILL THE HALF THAT SILENTLY DOES
              NOTHING, and this time it was proved rather than assumed.**
              Applied against a real Postgres 16 carrying the production
              column shape: the migration is clean, and a fan whose only
              streams are PRESS PLAY tracks reads **`"streams": 150`** and
              sits in **`ranked`**. Reverting *only* the two hand-written sums
              reproduces the `ccety` failure exactly — **green re-apply**
              (`ALTER TABLE`, `CREATE FUNCTION`, `done.`), fan drops to
              **`unranked` with `streams: 0`**. A green apply says nothing
              about whether the gate counts.
            - **STILL OPEN: no `also:` spelling list for any of the nine.**
              `audit-track-spellings.yml` needs the Last.fm key, which works
              again as of 2026-12-29, so the audit is runnable and **has not
              been run**. These are 2018–2021 catalogue tracks with years of
              scrobbles, so splits are likely — Power Trip was 46% short from
              exactly this. The fingerprint is all-time low while daily looks
              right.
          - **UNLINKING AND RE-LINKING CAN ONLY LOSE TIME.** The `linked_accounts` row's `created_at` is the `since` anchor, preserved on a re-authorization precisely so re-linking does not discard what has been counted. **Unlinking deletes the row**, so the next link writes a *later* anchor. There is no state a re-link repairs that a wait does not.
          - **HOW DEEP IS THE IMPORT? FIRST MEASUREMENT, 2026-12-23: NO
            HISTORY BEYOND A FEW DAYS ON THE ONE ACCOUNT WE CAN ASK.** The
            owner put it as *"it IS useless cause we can't trace back to june
            or august"*, which was not established either way, so it was
            asked rather than argued. `?overlap=1&depth=1` over the **whole
            of 2026** on `Lovesickblink16`, 120 pages allowed (6,000 plays):

            | | |
            |---|---|
            | plays returned | **650** |
            | oldest day | **2026-12-11** |
            | newest day | 2026-12-19 |
            | by month | `{2026-12: 650}` — nothing else, all year |
            | ran out of pages? | **no — `complete: true`** |

            - **THE 600-PLAY CEILING WAS NOT THE LIMIT, which was my own
              story and it is now dead.** `fetchChartsfyPlays` caps at 12
              pages and returns null past that, and I had offered that as the
              reason a year could not be pulled. At 120 pages the read
              finished with a cursor spent: **what came back is everything
              Chartsfy holds for this account in 2026.** Raising our cap
              recovers nothing.
            - **The link was made ~2026-12-16 and the oldest play is
              2026-12-11**, i.e. about five days of back-history against a
              reply that said connecting pulls *"all their last.fm data"*.
              That reply is still the only basis for the deep-import claim
              and it now has a measurement against it.
            - **IT DOES NOT SETTLE IT, AND THE REASON IS THE ONE THIS FILE
              KEEPS RECORDING.** This is the **test account** — the same one
              whose idle hours were once written up as "nobody streams then".
              "No plays before 11 Dec" means EITHER Chartsfy holds nothing
              that far back OR that Last.fm account has nothing that far
              back, and nothing here tells them apart. The probe says so in
              its own response body rather than in a comment.
            - **The decisive check is the fan's own Last.fm profile**, which
              is a page not an API call and so is not Pro-gated: if June and
              August plays are visible there while Chartsfy still returns
              December only, the import is shallow and the Wrapped cannot be
              backfilled through Chartsfy. If that profile is also empty
              before December, this measurement says nothing about Chartsfy
              at all.
          - **THE IMPORT ARRIVES OVER TIME, so an early reading is a floor.** Same account, same endpoint, 50 minutes apart: **32 plays → 53**. Chartsfy's own reply (recorded above) says connecting pulls *"all their last.fm data"* and that `nowplaying` tracks are dropped and re-checked **hourly** — and our cron is hourly too, so a play can be ~2h behind before anything is wrong. **Do not read a low figure in the first hours as a broken link.**
            - **At that reading, 24h and 72h BOTH returned 53, which is not evidence the window filter is ignored** — the fan had been listening that evening, so every play Chartsfy held legitimately fell inside both. Two explanations fit and nothing here distinguishes them. The endpoint only takes "the last N hours", so settling it needs a window that EXCLUDES the recent plays. **If the filter ever is ignored, `weekCounts` would absorb the whole import** (the week figure sums `plays` as given, while `todayCounts` re-filters by timestamp), so this is worth settling before a fan's import goes deeper than seven days.
          - **THE INVERSION DESCRIBED HERE NEVER LANDED, and `git log -S` says so: no commit has ever put `'0', 'false', 'off', 'no'` into `api/chartsfy-auth.js`.** The paragraph read as though the words had been flipped so that unset means ON. The gate has always been `v === '1' || 'true' || 'on' || 'yes'`, i.e. **unset means OFF** — which is now the right default again anyway, so the code was never wrong; only this description of it was. **The real property, which does hold: it is an ALLOWLIST and not a truthiness test** (`CHARTSFY_ENABLED=false` is a non-empty string and therefore truthy in JS, and so is `disabled`), so a typo fails to the decided state rather than silently reversing it. Both word lists work whichever way the default points, because the switch somebody reaches for when the numbers look wrong is whichever one is not the default.
          - **Turning it off takes a COMMIT, not just the Vercel box.** A Vercel env var is read by a BUILD, and the redeploy button reports its refusal as "Canceled" — the fault this file records twice already. Set the var AND push something outside `data/`.
          - **The preview line is pinned to the gate, not to a word.** `?preview=1` prints `counting=ON|off`, and `test_chartsfy_auth.mjs` §7b compares it against `chartsfyCountingEnabled(process.env)` rather than a literal. The literal `counting=off` is exactly what failed on this flip — for being stale, not for being wrong — and a preview that says one thing while the cron does another is the whole reason that check exists. Mutation-tested: reporting the opposite of what the gate reads fails it.
        - **(THE ORIGINAL GATE, kept because the reasoning is what made the measurement possible.) CHARTSFY SHIPPED LINKABLE AND NOT COUNTED — `CHARTSFY_ENABLED`, default OFF (`chartsfyCountingEnabled()` in `api/chartsfy-auth.js`).** Decided 2026-12-12. The link, the token store, the refresh and the read path are all live; the cron's Chartsfy branch contributes nothing until the var is set to `1`/`true`/`on`/`yes`. That is what makes the comparison above *possible*: a linked account is readable (`/v1/me/plays`, UTC timestamps) and sits next to `extension_scrobbles` without touching a single published figure.
          - **AN ALLOWLIST, NOT A TRUTHINESS TEST.** `CHARTSFY_ENABLED=false` is a non-empty string and therefore truthy in JS; so is `enabled`, which is a plausible thing to type into a box with that name. Anything unrecognised reads as **off**, so a typo can only fail safe. Default-off matters on previews and on a fresh deploy too, where nobody has set it.
          - **GATED OFF MUST NOT MEAN "INCOMPLETE", and that is the half that is easy to get wrong.** "We chose not to read this" and "we tried and could not" are different facts and only the second may block a baseline. Marking the run incomplete would withhold every both-linked fan's source baseline for as long as the gate stayed off — a switch meant to change nothing quietly freezing the bookkeeping the dedup will be built on (the same shape as *"a throttled Stats.fm would bank its zero as permanent credit"*). The run reports `chartsfyCounting` and `chartsfyGated` instead, because **off** and **nobody has linked one** look identical from outside.
          - **Remember the env-var rule above: setting it needs a COMMIT, not a redeploy.** It has already cost two investigations.
        - **ONE CHARTSFY ACCOUNT CARRIES ONE LAST.FM (OR APPLE) ACCOUNT, so `chartsfy_tokens` is keyed on `(app_user_id, chartsfy_username)`.** The first version keyed on the fan alone, and under it a fan's **second** link silently **overwrote** the first: the first account stopped being read, its plays stopped arriving, and nothing reported a row displaced by one the fan expected to be *added*. A fan with two Last.fm handles is the normal case, not an edge.
          - **The username stopped being cosmetic, which REVERSED an earlier decision in this same file's code.** It used to be treated as a nameplate — a failed `/v1/me/profile` kept the tokens, on the reasoning that burning a working authorization over a display name is wasteful. With several rows per fan the name is the **only** thing that tells their links apart, so a nameless row cannot be attributed, cannot be removed from the account page, and a second nameless link is indistinguishable from the first. A failed lookup now **fails the link** (`error=chartsfy_no_profile`). Cost: one more click. `test_chartsfy_auth.mjs` §7 asserts the opposite of what it used to.
          - **The refresh lock is keyed on the PAIR** (`bu_cfy_refresh:<uid>:<account>`). A per-fan lock would serialise a fan's two accounts against each other for no reason and — worse — would not protect a fan whose two accounts refresh in different runs. Their refresh tokens **rotate**, so a token written back without the account filter overwrites the fan's *other* account with this one's credentials: the second link then presents a token minted for the first and Chartsfy answers for the wrong Last.fm account while looking perfectly healthy.
          - **The reader takes WHICH account, and refuses to guess.** `fetchChartsfyPlays` without `chartsfyUsername` returns **null (unread)** rather than "the first row for this fan" — a fallback that would read one Last.fm account's plays and file them under the other, silently, and that would look correct for every fan who has only one.
          - **The test needed a TWO-account fixture to be worth anything.** With one row the mock answers whichever filters are asked for, so a reader that had lost its account filter still gets the right row and every assertion passes. The §8 fixture holds two accounts on one fan and asserts the **query** (`sb.filters`), not the row that came back. Mutation-tested nine ways across `test_chartsfy_auth.mjs` and `test_chartsfy_cron.mjs`, 1–3 real failures each.
          - **THE GRANT IS SEPARATE FROM RLS AND WAS MISSING.** `chartsfy_tokens.sql` configured RLS exactly as intended and never granted `service_role`, which **bypasses RLS but not table grants** — so the whole read path would have been refused by Postgres on a table that looked correctly locked down. Supabase auto-grants Data API access to new public tables in some projects and not others, so it would have worked or not depending on the project. `test_sql_grants.mjs` caught it; nothing else would have, until a fan linked an account and nothing arrived.
        - **THE LINK STORED ITS TOKENS AND NO `linked_accounts` ROW, FOR EVERY LINK, AND TOLD THE FAN IT HAD WORKED.** Reported 2026-12-16: *"I connected chartsfy account but it's not sending scrobbles and nowhere on our website says connected"*. The no-scrobbles half is **expected** — `CHARTSFY_ENABLED` is off by design. The other half was three stacked faults, measured read-only (`2026_12_probe_chartsfy_link.sql`): **1 `chartsfy_tokens` row with both tokens, 0 `linked_accounts` rows with `source='chartsfy'`**.
          1. **`linked_accounts.source` carries a CHECK constraint and `'chartsfy'` was not in it**, so Postgres rejected the row (23514). The constraint had already been widened once, for librefm/musicat/statsfm — in a separate file, in SQL, that nothing in the JS half references.
          2. **`onConflict: 'app_user_id,source,source_username'` names a constraint that does not exist.** The real uniqueness is `(source, lower(source_username))` — an **expression** index, which `ON CONFLICT` cannot be pointed at by column list at all (42P10). So even with the CHECK fixed it could never have worked, and the column list reads perfectly plausible.
          3. **THE RESULT WAS NEVER READ.** A bare `await sb.from(...).upsert(...)` resolves on failure. That is why 1 and 2 survived: invisible from the browser, from the log, and from every test, with the fan redirected to *"Chartsfy connected"*.
          - **An absent row and an unrendered row look identical from the browser**, which is why this needed the database and not the page. The account list renders whatever `linked_accounts` holds; it was holding nothing.
          - **A duplicate is now decided on the error code, not assumed.** 23505 against the fan's **own** row is success and leaves `created_at` alone (it is the `since` anchor — re-linking must not discard every play counted since the first link), matched **case-insensitively** because the index is on `lower()`. 23505 against **another profile's** row gives the authorization back: keeping the tokens would have the cron read one Chartsfy account's plays for two fans, the exact double count the global unique index exists to prevent.
          - **`test_linked_account_sources.mjs` compares the two lists** rather than trusting either — every `source` the server writes against the CHECK constraint in both the table definition (what a fresh project gets) and the migrations (what a live database gets). **A superseded migration is allowed to be narrower**; the first version demanded every file be current and failed `add_statsfm_source.sql` for not knowing about a scrobbler added after it, which would mean editing history on every release. Mutation-tested four ways each across it and `test_chartsfy_auth.mjs` (3/2/1/3 and 5/2/2/1).
          - **The test cannot tell you the constraint was APPLIED.** It checks the repo is self-consistent; only `apply-sql` and the data say whether production took it. Both were done here.
        - **THE OVERLAP COMPARISON HAS RUN FOR THE FIRST TIME — `?overlap=1`, 2026-12-16, and it found ZERO coincidence.** This is the measurement `CHARTSFY_ENABLED` has been waiting for since 2026-12-12. Admin-gated, read-only, **aggregates only** (counts, percentages, second-offsets — never a title, an artist or an individual timestamp). One linked account, `Lovesickblink16`, over 72 hours:

          | | |
          |---|---|
          | Chartsfy plays | **32** (read complete) |
          | extension plays | **5,768** (paged, not truncated) |
          | matched within ±90s | **0** |
          | matched within ±600s | **0** |
          | same second | **0** |

          - **The ±600s run is the one that carries the weight.** At 5,768 plays in 72h the extension rows average one every 45 seconds, so ten-minute windows cover most of the timeline — 32 timestamps drawn from the same listening would almost certainly find partners. Zero means the Chartsfy plays fall in stretches where the extension recorded nothing at all.
          - **So for THIS fan the two sources are not reporting the same plays**, which is the case the gate exists to catch. It is **one fan and one window**, and which of their three Last.fm handles Chartsfy is bound to is not knowable from our side, so it does not settle the board. **Do not flip the gate on this alone.**
          - **The first live run said LARGELY DISJOINT off a TRUNCATED READ, and that reading was worthless.** It returned exactly **1000** extension plays — PostgREST's default select cap — against 32 Chartsfy plays and 0 matches. An arbitrary unsorted slice of one side produces a zero that is indistinguishable from a real zero and supports the opposite conclusion, the same shape as reading a capped Actions log as a complete one. The read is ordered and paged now, `extensionTruncated` travels in the response, and hitting the cap **refuses the verdict**. The round number was the clue, exactly as it was for Cloudflare's sampling.
          - **It refuses a verdict when either side is empty**, because no extension rows in the window gives `matched: 0`, which reads as "disjoint, safe to enable" and means "there was nothing to compare". An unread Chartsfy is reported as unread, never as zero plays.
          - **The match is one-to-one and reported in both directions.** One extension play cannot absorb five Chartsfy plays, or a repeat listener reads as a perfect mirror; and 40 Chartsfy plays landing inside 200 extension plays is a *subset* — still a double count — which one percentage cannot express. `test_overlap_match.mjs`, mutation-tested four ways (2/3/1/1).
          - **ADDRESSING THE ACCOUNT COST TWO PROBE CYCLES, because the page uppercases every name it draws.** The screenshot read `LOVESICKBLINKS`; the stored name is **`Lovesickblink16`** — 15 characters, and the "16" photographed as an "S". An exact compare refused it, a prefix match on the misread name correctly refused it too, and the masked diagnostic (`Lo*** (15)`) was not enough to recover it. The lookup is case-insensitive and accepts an unambiguous prefix now, and the SQL probe prints the owner's own stored spelling.
        - **`/v1/me/profile` DOES NOT SAY WHETHER A CHARTSFY ACCOUNT IS BACKED BY LAST.FM OR BY APPLE MUSIC.** Asked 2026-12-12. It returns `username`, `imageUrl`, `country`, `albumCount`, `trackCount`, `playCount`, `reviewCount` and nothing about the source. **Not detected**, decided 2026-12-12 by the owner: we have never excluded Apple Music from scrobbles — no platform gate exists anywhere in `cron-scrobbles.js`, `statsfm.js`, `ingest-scrobble.js` or `leaderboard.js`, the matchers take a title and an artist and nothing else — so the answer would not change whether a play counts. Apple plays reaching us through a fan's Last.fm have counted all along, and excluding them for Chartsfy would make the same play count or not depending on how the fan routed it, which is the fault `test_artist_credit_parity.mjs` exists to prevent.
          - **TWO CLAIMS WERE MADE HERE AND BOTH WERE WRONG.** (1) *"An Apple-backed account simply never collides during dedup"* — true only of the **extension**, which is Spotify-only by construction; it can still collide with the fan's own Last.fm row if they scrobble Apple→Last.fm. (2) The bigger one: **everything we know about Chartsfy's behaviour is LAST.FM-SCOPED and must not be generalised.** Their 2026-12-12 reply says plays are read by calling *"the last.fm API"*, that a connected Last.fm account is permanently bound and cannot be repointed, that tracks in Last.fm's `nowplaying` status are dropped and re-checked hourly, and that connecting pulls *"all their last.fm data"* — **but both questions asked were about Last.fm**, so the reply establishes the Last.fm path and nothing else. Whether an Apple-linked account returns plays at all, carries the same timestamps, imports history, or is equally locked is **unknown and unmeasured**. Reading that reply as "Chartsfy is a Last.fm mirror" is an answer generalised past its question — the same error as the `LastFMUser` 200 / `SpotifyUser` 404 inference, made again two notes below the record of it.
        - **LIFTED 2026-12-16 — CHARTSFY FIXED IT, AND IT IS MEASURED FROM VERCEL, NOT TAKEN ON TRUST.** They changed their Cloudflare rule and wrote "I tested it here and it seems it's working now" — which is exactly what a fix and no-change-for-us look like alike, since the block was never about the endpoint being down but about *our* client being refused. Re-run of both probes:

          | from | POST /oauth/token | headers |
          |---|---|---|
          | GitHub runner (`probe-chartsfy-token.yml`) | **400** `{"error":"invalid_grant"}` | `server: Kestrel`, `via: 1.1 Caddy`, no `cf-ray` |
          | **Vercel** (`/api/chartsfy-auth?probe=1`) | **400** `{"error":"invalid_grant"}` | `cfMitigated: null`, `cfRay: null`, `looksLikeChallenge: false` |

          A never-issued code MUST draw a JSON OAuth error from a reachable
          endpoint, and an HTML challenge page cannot carry one — so `400
          invalid_grant` from `server: Kestrel` is proof the request reached
          their application. `developers-api…/` answers **404 from Kestrel**
          too. The Vercel row is the one that counts: that is where the
          exchange runs.
          - **`chartsfy.com.br` (the main site) still answers 403 from
            Cloudflare with `cf-ray`.** Only the API host was exempted. We
            never call the main site, so this costs nothing — but do not
            read a 403 from that host as the block being back.
          - **The integration is unblocked; `CHARTSFY_ENABLED` stays OFF.**
            That gate is about double counting, not about reachability, and
            nothing below it has been settled. What is now possible is the
            comparison the gate was waiting for: a linked account can be
            read via `/v1/me/plays` and its UTC timestamps lined up against
            `extension_scrobbles` for the same window.
          - The note below is kept as the record of what the block looked
            like, and because the method — ask for something that *cannot*
            succeed, then read which layer answers — is what settled it in
            both directions.
        - **(HISTORICAL, LIFTED 2026-12-16) CLOUDFLARE CHALLENGED OUR SERVER, SO THE TOKEN EXCHANGE COULD NEVER COMPLETE — AND IT WAS NOT OUR CREDENTIALS.** Settled 2026-12-13 with `probe-chartsfy-token.yml` (read-only, no secret sent), after Chartsfy fixed the `CreateBridgeCode` 401 and the first non-owner link got through their authorize screen and then failed at our server-to-server exchange.

          | asked | answer |
          |---|---|
          | `POST developers-api…/oauth/token` (public client_id, a code never issued, NO secret) | **403**, `server: cloudflare`, **`cf-mitigated: challenge`**, `cf-ray: …-IAD`, HTML |
          | `GET developers-api.chartsfy.com.br/` | **403**, same |
          | `GET chartsfy.com.br/` (the host the BROWSER reaches fine) | **403**, same |

          Body: `<title>Just a moment...</title>` — Cloudflare's **JS challenge**, not an IP ban and not an application error.
          - **`cf-mitigated: challenge` is the finding.** A browser runs the JavaScript and passes; a server-to-server client cannot, by construction. That is exactly why the fan's browser clears the authorize screen and Vercel's exchange is refused one step later: same site, different kind of client.
          - **WE NEVER REACHED THEIR APPLICATION**, which is what makes this conclusive rather than suggestive. The probe sent **no secret** and a code that was never issued — a reachable OAuth endpoint must still answer with *some* JSON error (`invalid_grant`, or a complaint about the missing secret). An HTML challenge instead means the request died at the edge, so credentials, the code and the redirect URI are all untested and all irrelevant.
          - **This blocks the WHOLE integration, not just linking.** The same host serves `/v1/me/plays` and `/v1/me/profile`, so even a token obtained some other way would read nothing. Note the link now also requires the profile lookup, so this would fail the link even if the exchange succeeded.
          - **Nothing on our side fixed it** (true until 2026-12-16, when they exempted the API host) — same conclusion as libre.fm, reached the same way and for the same reason. Not the user-agent (that was the fixable suspect and it was tested and refuted on libre.fm), not headers, not retries. Only Chartsfy can exempt their OAuth and `/v1` paths from the bot challenge.
          - **The error message had to be fixed before this could even be seen.** `showChartsfyResult` collapsed every `chartsfy_token_*` into "Chartsfy refused the connection", so the server's own reason — already in the query string — was deleted before a human read it. The bracketed reason (`(403)`) is what pointed at the edge rather than at `invalid_client`. Fifth instance in this file of a label asserting a cause nobody checked.
        - **FIVE HARNESSES CRASHED FOR A MONTH'S WORTH OF A DAY AND IT DID NOT READ AS A FAILURE.** `api/cron-scrobbles.js` gained `import … from './chartsfy-auth.js'` — a **sibling module**, not an npm package — and the five harnesses that stage the module into a temp directory (`test_artist_credit_parity`, `test_track_spellings`, `test_statsfm_backfill`, `backfill_lastfm.mjs`, `backfill_statsfm_days.mjs`) could not resolve it. They threw `ERR_MODULE_NOT_FOUND` on load, so they printed **zero `FAIL` lines** and a Node stack trace: a run that tests nothing looks, to anything counting failures, exactly like a run that passes. The seven harnesses with an explicit `IMPORTS` guard said so loudly instead, which is what that guard is for. **Count what a harness asserted, not what it failed.**
          - **The gate is stubbed OPEN in every one of them**, with the reason written next to it: production defaults it closed, and a gate stubbed closed would let every assertion about that branch pass by never reaching it.
      - **DECIDED 2026-12-03: Last.fm's all-time stays frozen and untouched, and whatever a fan connects from now on is summed on top STARTING FROM THE MOMENT THEY CONNECT IT.** That makes the overlap moot by construction — a source can only ever contribute plays that happened after it was linked, so it cannot re-count what Last.fm already holds. **Implemented 2026-12-03** (`95e89a2f`); how, and the two things it got wrong on the way, below.
      - **`range=lifetime` IS PARTLY PLUS-GATED, AND THE GATE IS ON THE COUNTS, NOT THE LIST.** Suspected by the user ("i think this one is only for pro users"), and measured with `probe-statsfm-shape.yml`, which prints the raw first item of each response because the summary probe would have manufactured this reading all by itself (it summed `streams` and added zero for an item carrying only `playedMs`):

        | account | `isPlus` | `range=lifetime` | `after=0..now` |
        |---|---|---|---|
        | `dekook` | false | 50 items, **`streams: null`** | 100 items, `streams: 420` |
        | `charlottexxx` | false | 64 items, `streams: 9` | 64 items, `streams: 9` |
        | `decoded` | **true** | 100 items, `streams: 49643` | same |

        So a named range returns the ranking either way but **nulls the play counts for some free accounts** — `dekook` free and null, `charlottexxx` free and real, so it is *unreliable* for non-Plus rather than flatly unavailable. Across the wider sample (`probe-statsfm-history.yml`, 8 accounts) **3 of 5 free accounts summed to 0 on lifetime while their windows returned 1,793 / 3,962 / 3,072.**
        - **So the error has been running in BOTH directions and mostly the opposite one from the warning above.** A free fan whose `streams` come back null contributes **0** to all-time — an under-count that has been live all along. The double count is real but largely confined to **Plus** accounts (3 of 8 sampled), which also hold the deep history that makes it big: `decoded` reads 368,596 lifetime against 65,520 in the last year, so ~300k of it predates Last.fm's frozen figure entirely.
      - **ARBITRARY `after`/`before` WINDOWS WORK FOR EVERY ACCOUNT TESTED, PLUS OR NOT — 8 for 8, zero failures.** This is the load-bearing finding: it is the mechanism the decision above needs, and `api/statsfm.js` already issues windowed calls for "today" and "the week", so only the span changes. Had windows been Plus-gated the cutoff would have needed a different design, and a cutoff that silently fell back to `lifetime` would reintroduce the double count it exists to prevent.
      - **THE ANCHOR: `since` per linked account**, stamped server-side in `api/leaderboard.js` and **preserved, never re-set**. The client cannot know it (`index.html` rebuilds `linkedAccounts` from the profile on every visit, so anything it invented would read "today" every day), and that write took the submitted array as-is — so a stamp written anywhere else would be wiped on the fan's next visit, every window would collapse to one visit, and the all-time figures would quietly stop growing with nothing in any log. Precedence: a stored anchor, then `linked_accounts.created_at`, then `Date.now()`.
        - **`linked_accounts.created_at` had been recording the real link moment all along and nothing read it** (`timestamptz not null default now()`). That is what makes the anchor right for accounts linked long before this shipped, rather than dating them from whenever we noticed. The verification SELECT two lines up was widened to carry it, so it costs no extra round trip.
        - **Two field namings, and the mismatch was silent.** A board account is `{ type, username }`; a `linked_accounts` row is `{ source, source_username }`. Reading only `username` keyed every Supabase row as `statsfm/`, matched nothing, and sent every anchor to `Date.now()` — the whole improvement a no-op that looked like it worked. Caught by `test_link_since.mjs`, not by reading the diff. Its Supabase mock honours the SELECT column list for the same reason: while it did not, narrowing the query back still passed.
      - **THE CONNECT DATE ALONE IS NOT ENOUGH, which the rule as stated would have got wrong.** A fan who linked Stats.fm in June has a June connect date; Last.fm's frozen figure covers everything up to the day it was last readable; a window from June overlaps that whole stretch and double counts anyway. So the window starts at the **later** of the connect date and **`tFull`** — the moment that Last.fm account's all-time figures were last read together, which is exactly where its frozen figure stops counting. It does not weaken the case the rule was written for: anyone who connected after 1 December already has the later value. A fan with no Last.fm has no frozen figure to overlap and keeps their real connect date.
      - **AN UNANSWERED WINDOW CONTRIBUTES NOTHING, never the lifetime figure.** `fetchStatsfmDay` returns null, which every caller already treats as "not answered". Falling back would restore the double count silently, on a throttled call, with nothing in any log. The swap happens once **inside that function**, so the addition and the `providerScores` subtraction read one value and cannot drift — changing one site and not the other would leave the subtraction cancelling a figure that was never added.
      - **NOBODY'S ALL-TIME DROPPED** — the decision taken on the ~17 both-linked rows. A per-row baseline (`bu_src_base_v1`, its own key: the board is 323 KB and every visitor downloads it) holds the difference, measured **once** and **added** thereafter. Added rather than a floor on purpose: a floor would freeze a double-counted fan until their real plays overtook the inflated number, which for a heavy listener is months. Measured only on a run where every source answered, or a throttled Stats.fm would bank its zero as permanent credit — but **a silent Last.fm does NOT count as incomplete**, because its value comes from cache, which is what the published figure held; treating its silence as incomplete would mean no baseline was ever taken while the Pro gate lasts, dropping everyone.
        - **Verified live** (run `47110385698`, then the overlap probe): the six sampled both-linked rows held to the digit across the change — `basedblue` 18,127, `famciee` 277, `shoji24` 103,578, `bp4aces` 4,744, `blinkinjail` 15,103, `ot4_fourever` 237 — while their Stats.fm contribution fell from lifetime to a window (`shoji24` 49,675 → windowed). The run profile was unchanged: 55 refreshed, 119 Pro-gated, whole board in 34s.
      - **LISTENBRAINZ IS DELIBERATELY NOT WINDOWED**, decided 2026-12-03: *"only a minority of people use listenbrainz so it's ok"*. It still reports all-time, so a fan scrobbling to both it and Last.fm can double count exactly as Stats.fm did — **4 of 213 rows carry it**. Left as it is on purpose; do not "fix" it without asking, and do not re-raise it as a discovery.
      - Mutation-tested seven ways in `test_source_overlap.mjs` §4–§5: lifetime fallback on an unanswered window, window fetched but unused, `since` never sent, anchor ignored, baseline never applied, baseline from an incomplete run, baseline re-measured every run. **§3's tripwire fired on this change** — it asserted *"no such claim is made for Stats.fm; if this fails somebody has justified the sum, read it"* — which is the tripwire working; it is replaced by tests of the justification rather than an assertion of its absence.
      - **Why a test and not a probe:** `/api/redis-report?account=` returns only timestamps, so getting Last.fm's per-track contribution out of production would mean widening a diagnostic to print fans' play counts into a public log. The behaviour is deterministic, so the module answers it exactly and privately. The probe keeps the half a test cannot know: how many real rows carry both. (Its first run reported every Stats.fm figure as `?` because it asked `?username=` where `api/statsfm.js` reads `?user=` — **a missing figure must never be reported as an inconclusive measurement.**)
    - **Do not go looking for a code fix. There are three real options and two of them are not ours:** hold Pro on the `prettysavageice` account ($4.99/mo, $49.99/yr — **declined 2026-12-05; CONFIRMED as the right account 2026-12-29**, by matching the key in `api/lastfm.js` against last.fm/api/accounts while signed in as it: the application is named `https://blackpink-project.vercel.app/` and its key is the one five server files carry. That account holds **four** applications and only this one is referenced anywhere in the repo, so Pro there is the whole fix and no code change is needed. **Verify before paying rather than inferring**: Pro on the wrong account changes nothing and looks exactly like the fix having failed, and the page shows only the signed-in account's keys, so an empty list means the wrong login rather than a missing key), get an exemption (**email SENT 2026-12-05; no reply yet**), or move fans onto the scrobblers that still work, which the site-wide `lfm-notice.js` banner and the `/extension` page already do. The banner tells fans their streak freezes and **not** to unlink Last.fm.
    - **THE RECRUITING BANNER WAS TELLING CHARTSFY FANS THEIR PLAYS DID NOT
      COUNT — FOR EVER, ON EVERY VISIT.** Asked 2026-12-20 how to convince fans
      to connect their Last.fm to Chartsfy, and the first thing found was the
      opposite of persuasion: `WORKING_SOURCES` in `lfm-notice.js` was
      `['statsfm','listenbrainz','musicat','extension']` — **no `chartsfy`** —
      so the bar's dismissal logic treated a Chartsfy-connected fan as having
      connected nothing. Chartsfy has counted since 2026-12-16 (measured end to
      end: `daily_addicted` rose by exactly the 17 plays Chartsfy reported), so
      these fans had done the thing being asked and were told, every visit,
      that their plays would not add to the daily goal until they did it.
      - **A recruiting surface calling the newest recruit's choice a failure is
        worse than no surface**, and it cannot be reported by anyone: the fan
        sees a banner, concludes the link is broken, and the most likely
        response is to **unlink** — the one action that actively costs them
        time, since `linked_accounts.created_at` is the `since` anchor and
        re-linking writes a later one.
      - **It belongs there on exactly the terms the bar states.** Chartsfy
        fills **today and this week** — the streak and the daily goal — which
        are the two things that sentence promises to fix. It does **not** feed
        all-time, and does not need to: the bar already says the all-time
        numbers are safe, so all-time was never the thing at risk.
      - **The pitch is "keep the account you have", and it was absent.** Every
        other option on the bar asks a Last.fm user to **start** something — a
        new app, a new import, a new habit — when their plays are already being
        scrobbled perfectly well and are merely unreadable by us. Chartsfy is
        the only route that asks them to change nothing about how they listen,
        and the banner named it nowhere. It is now named first, with the
        extension as the computer answer and the other three as "work on both".
      - **THE MOBILE/PC SPLIT IS THE OWNER'S, AND IT IS ABOUT CAPS, NOT
        PLATFORMS.** Chartsfy for phone streamers, the extension for PC: the
        extension takes **unlimited accounts and unlimited scrobbles** because
        plays come straight to us and never through Last.fm, while Chartsfy is
        **one Chartsfy account per one Last.fm account** and Last.fm refuses
        scrobbles past a daily cap, so a heavy streamer needs several Last.fm
        accounts and a Chartsfy link for each. Both cards now say this in the
        **same terms**, because a fan chooses between them and an advantage
        printed on only one side reads as the other lacking it.
      - **THE DAILY CAP IS REAL AND ITS NUMBER IS NOT OURS TO QUOTE.** Last.fm
        documents the refusal — `track.scrobble` error **5**, *"Daily scrobble
        limit exceeded"*, and Scrobbling 2.0 lists the same code as an ignore
        filter — but **publishes no figure**. The ~2,800/day repeated in
        streaming circles traces to a third-party tool's readme, so the copy
        says "a daily limit of its own" and no number. Printing 2,800 as if we
        had checked it is the label-asserts-a-cause-nobody-checked fault in its
        cheapest form.
      - **"WE ALREADY HAVE A MECHANISM THAT DETECTS DOUBLE STREAMS" IS TRUE AND
        IS NOT A DEDUP.** `?overlap=1` is an **admin-run, read-only probe that
        reports a collision afterwards**; `refreshUser` adds every source into
        one total and nothing subtracts. So the different-accounts rule is
        **load-bearing, not a nicety** — two routes carrying the same listening
        really are counted twice, and the fan's own figures go wrong first.
        Both cards say that nothing removes it automatically, because a rule
        stated without its reason reads as fussiness and gets ignored.
      - `test_linked_account_sources.mjs` compares `WORKING_SOURCES` against
        the account page's own `ACCOUNT_SOURCE_LABELS` minus
        `CANNOT_COUNT = ['lastfm','librefm']`, so **the next scrobbler added to
        the account page fails this test until the bar learns about it** — the
        omission cannot recur silently. Its first version compared against the
        sources grepped out of the server (`chartsfy` alone) while its label
        claimed "every countable source": **a check that covers one thing and
        reports the class**, which is the shape this file keeps losing to.
        Mutation-tested three ways (drop `chartsfy`: 1 failure naming it; add
        `lastfm`: 1 on the exclusion check; rename `ACCOUNT_SOURCE_LABELS`: 2).
        That third mutation is why the coverage check carries
        `shouldCount.length >= 3` **in its condition** — with the list unread it
        printed `covering ` and a green tick, passing on nothing.
      - **AND THEN THE COPY SHIPPED IN A CLASS THAT IS 0.56rem AT 20% OPACITY.**
        Reported from a phone the same day: *"this is barely visible. Make it a
        pop up."* Five paragraphs of load-bearing explanation — which route
        suits you, why All Time will not move, the overlap rule — all set in
        `.settings-hint`, which is `font-size:0.56rem;color:rgba(245,240,240,0.2)`.
        **Not small print, invisible print.** Moved into `.sb-*`, a bottom
        sheet opened from either card (`openScrobblerHelp`), at **0.82rem /
        86%**. The words did not change; only the place they are read.
        - **THE CLASS WAS RIGHT FOR WHAT IT WAS BUILT FOR AND WRONG FOR THIS.**
          `.settings-hint` carries one line under a field (*"no username, no
          token to copy"*), where 20% is a deliberate whisper. Five paragraphs
          of instruction in it is the same mistake as a caption carrying a
          figure: the treatment was chosen for the old content and inherited by
          the new.
        - **THE CARD KEEPS ONE READABLE LINE, AND WHICH ONE IS THE DESIGN.**
          Moving every word into a popup trades invisible text for unopened
          text. What stays on the card is only what a fan can get **wrong** by
          not reading it — which route suits them, and keeping the accounts
          apart; the rest is theirs to open.
        - **BOTH CARDS OPEN THE SAME SHEET**, scrolled to that route's section.
          A fan reading either card is choosing **between** the two, so a sheet
          describing only the one they tapped answers half the question.
        - **THE FIX REPRODUCED THE FAULT ONE LEVEL DOWN, inside itself.** The
          first version set `.sb-sheet h4` in `var(--muted)` (45%) at 0.62rem —
          dimmer and smaller than every word beneath it, and those headings are
          the sheet's whole navigation. Caught by rendering it, not by reading
          it. **Render the thing whose complaint was visual.**
        - **`--text` IS DEFINED NOWHERE IN `index.html`**, and `.breakdown-*`
          (the sheet this one mirrors) sets `color: var(--text)` with no
          fallback, so those colours silently inherit. 4 bare uses, 3 with a
          fallback. Not fixed — noted so the next sheet does not copy it.
          `.sb-*` uses `--white`.
        - **`offsetTop` IS MEASURED FROM THE offsetParent, NOT THE SHEET.**
          Nothing in `.sb-sheet` is positioned, so the deep-link scroll landed
          short by however far the sheet sits down the page. Rect differences
          are the only form that is right whatever the offsetParent is.
          `scrollIntoView()` is wrong for a different reason: on mobile Safari
          it scrolls the page **behind** the overlay too, so closing the sheet
          leaves the account page somewhere the fan never scrolled to.
        - **`test_scrobbler_help.mjs` PINS LEGIBILITY, NOT PRESENCE, because
          presence is exactly what was true the whole time.** Every word was in
          the file; any check asking "is this copy there?" was green while a
          fan could not read it. It reads `font-size` and the alpha out of the
          CSS for `.sb-sheet p`, `.sb-lede` **and `.settings-hint`**, and
          requires ratios (**1.25× the size, 3× the opacity**) rather than
          absolute numbers — so the two cannot quietly converge from either
          direction. Plus: the headings are not `--muted`, both cards open the
          sheet, and no load-bearing sentence is back inside a
          `.settings-hint`. Mutation-tested four ways: overlap copy put back on
          the card as a hint (1), sheet body dimmed to 0.56/20% (2), the
          extension card's opener repointed (1), headings back to `--muted` (1).
        - **AND THE FACE WAS THE THIRD AXIS — *"please change the font"*, the
          same day, on copy that was now correctly sized and bright.**
          `body { font-family: var(--mono) }`, so **every paragraph on this
          site is monospaced unless it says otherwise**, and the sheet was
          monospaced purely by inheriting. Right for figures, labels and the
          terminal look of this site; prose in it is slower to read at any
          size, and five paragraphs of it is a wall. **Nothing about the markup
          looks wrong, which is why size and contrast were both fixed first
          while the hardest-to-read property went untouched.**
        - **`--sans` (IBM Plex Sans) WAS ALREADY BEING FETCHED and nothing in
          the sheet used it.** The `<link>` at the top of `index.html` has
          pulled it (400–700) all along for the NEW TRICK card and the
          Wrapped's `WR_SANS`, so this cost **no new font request** — the face
          was already paid for and simply never reached the body copy. Named as
          a token now; those three older sites predate it and can adopt it when
          next touched.
        - **The labels stay mono on purpose** (`h4`, the help link): short
          uppercase strings are what mono does well, and the contrast against
          sans prose is the site's own voice rather than an inconsistency.
        - **THE TEST RESOLVES THE TOKEN INSTEAD OF READING THE DECLARATION.**
          `font-family: var(--sans)` satisfies any bare "is this monospace?"
          check **however `--sans` is defined**, so the check would pass on a
          promise rather than on a face. It looks the token up in `:root` and
          tests what it holds; an unresolvable token fails rather than passing
          through. It also requires the family to be **declared at all**, since
          a missing declaration is precisely the original bug. Mutation-tested
          three ways: declaration removed so it inherits `--mono` (3 failures),
          **`--sans` redefined to `'DM Mono', monospace` with the declaration
          untouched** (2 — the one the resolver exists for), the token deleted
          (4).
        - **The fallback is `system-ui, -apple-system, sans-serif`**, so a
          device that never gets the webfont still renders prose in a
          proportional face. The property being protected is "not monospace",
          not "this exact face" — which is why no preload was added here and
          why the Anton lesson does not transfer: HTML re-renders when a font
          arrives, and only a canvas silently measures the wrong one.
    - **NEW LAST.FM LINKS ARE REFUSED SINCE 2026-12-20, AND LAST.FM HAD BEEN
      THE DEFAULT OPTION IN BOTH LINK FORMS.** Asked for as *"if people try to
      connect a lastfm account, give them an error… Use chartsfy or the BU
      extension"*. A handle linked today can never be read — the cron gets
      error 33 and `api/lastfm.js`, the per-visitor **browser** proxy, uses the
      same key, so the client path is refused too — and the row looks connected
      while counting nothing, for ever, with nothing reporting it.
      - **The worse half was not asked about and was found on the way: `lastfm`
        was the FIRST `<option>` in both selects**, so a fan who never opened
        the dropdown linked the one source that cannot work. It is last now,
        labelled `Last.fm (n/a)`, and `statsfm` is the default.
      - **The label is short because the select is 140px.** `Last.fm —
        unavailable` measures 137px against **90.4px** of room and rendered as
        `Last.fm — unav`; `Last.fm (n/a)` is 84.8px and fits. Measured in the
        page, not guessed — and only the render showed the clip.
      - **IT IS KEPT IN THE LIST RATHER THAN REMOVED OR `disabled`.** An option
        nobody can select can never explain itself, and the explanation is the
        valuable part: **Chartsfy reads the very account the fan was about to
        type.** A refusal that does not say so sends away the fan holding
        exactly what the campaign needs — so the message names Chartsfy, names
        the extension, and says existing Last.fm links still count.
      - **LIBRE.FM IS DELIBERATELY NOT BLOCKED, and making the two symmetrical
        is the regression.** Last.fm is refused on **every** path. Libre.fm is
        refused only from **datacenter IPs** (Cloudflare blocks Vercel and
        every machine a session runs on) while the fan's own browser reads it
        through `librefmFetch` — so those plays do reach the board when they
        open the site. Partly working is not dead.
      - **EXISTING ROWS ARE UNTOUCHED: the gate is on the INSERT only.** Their
        all-time figures are frozen into the board from before the Pro gate and
        still count, and the outage banner tells fans in as many words not to
        unlink.
      - **The settings form's status element was `.settings-hint`** — 0.56rem
        at 20% — so the new refusal would have been unreadable in the one panel
        that matters, the same fault as the scrobbler sheet, three days later
        and in a different element. It is `error-msg` now, and the handler
        picks the class per message because *"Checking your Stats.fm
        username…"* is progress, not a failure, and in a red box reads as one.
      - **CLIENT-SIDE ONLY, and that is proportionate rather than ideal.** Both
        forms insert straight into Supabase under RLS, so devtools can still
        write a `lastfm` row. It would count nothing, which is the status quo.
        A database CHECK is **not** the obvious upgrade: existing rows already
        carry `source='lastfm'` and would violate it on any later update.
      - **`test_lastfm_link_blocked.mjs` DRIVES THE HANDLERS IN A BROWSER
        rather than reading the source.** A source-shape check passes on a
        guard placed *after* the insert, on a guard present in only one of the
        two forms, and on a guard whose message is empty. Mutation-tested six
        ways: gate removed from both (8 failures), **gate in one form only (4)
        — the half-wired case**, Libre.fm blocked too (2), the message stripped
        of Chartsfy and the extension (6), `lastfm` restored as the default
        option (4), the refusal back in `.settings-hint` (1).
      - **A FIXED SLEEP FAILED THE TEST AGAINST CORRECT CODE.** The page's
        third-party scripts are unreachable from a sandboxed session and each
        must **time out through the proxy** before the inline scripts below
        them run, so 2.5s was not enough and the right number is
        machine-dependent. It waits on `waitForFunction` now. Its first version
        also added `page.route('**')` to abort third parties — which silently
        aborted the **main document** too, leaving a 67-byte body on which
        every check but the precondition would have passed. The other browser
        tests here use no route filter; that is why.
    - **THE HELP SHEET OPENS BY ITSELF ON HOME, LEADERBOARD AND BADGES —
      2026-12-20, asked for in those words.** Four rules keep an auto-modal
      from becoming a nag, and each fails silently in its own direction.
      - **ONLY FANS WHO STILL NEED TELLING, and `window.lfmNoticeNeeded()` in
        `lfm-notice.js` is the ONE definition of that** — the same one the
        outage banner uses, so the two surfaces cannot disagree. A fan already
        on Chartsfy or the extension IS counting, and a sheet explaining how
        to start counting tells them their choice failed. **That exact fault
        shipped in the banner four hours earlier**; in a modal it is far
        louder. It is **required**, not optional: if the script did not load we
        cannot tell who needs it, and an unwanted modal beats a missed one.
      - **ONCE PER BROWSING SESSION.** Home → leaderboard → badges is one
        ordinary visit, not three interruptions. Session-scoped rather than
        permanent for `lfm-notice.js`'s own reason: closing it means "I have
        read this", never "my plays are counting" — the permanent end
        condition is connecting something that works, which clears it through
        `lfmNoticeNeeded`.
      - **NEVER ON TOP OF ANOTHER MODAL.** The tutorial, the guided tour and
        the Recap takeover each own the screen on their own terms. The stamp
        is written **only when the sheet really opens**, so a visit blocked by
        the tutorial still gets told on the page after it.
      - **A COLD LOAD OF `/` NEVER CALLS `showPage`**, so a hook only inside
        it misses the commonest arrival on the site. `routeInitial` calls it
        explicitly for home. (It returns before that line while the Recap
        takeover is live — until **31 Dec 2026** a bare `/` renders the
        teaser, so "on home" currently means *once a fan continues past it*.)
      - **THE OVERLAY GUARD WAS WRONG BY A NAME AND ONLY THE BROWSER SHOWED
        IT.** The first version treated anything matching `[class*="overlay"]`
        as a modal — and the **home page carries a decorative `card-overlay`
        that is permanently visible**, so the sheet silently never opened on
        the one page most fans land on, with nothing reporting it. *"Owns the
        screen" is a measurement, not a word in a class name*: fixed or
        absolute, really visible, **≥50% of the viewport**. The class pattern
        is kept only to keep the scan cheap on a 2MB document, and it is why a
        new overlay needs no edit here.
      - **`test_scrobbler_help_autoopen.mjs` drives all of it in a browser**,
        because none of it is visible in the source: a grep for the page list
        passes while the hook is never called, while it is called before the
        overlay guard, and while the stamp is written whether or not the sheet
        opened. Mutation-tested six ways: the needed-check removed (1), no
        session guard (1), no overlay guard (1), **the name-only overlay test
        restored — which reproduces the home-page bug exactly (1)**, the stamp
        written when blocked (1), the page list widened (4).
      - **TWO OF THOSE SIX FIRST REPORTED `FAILURES: 0` AGAINST BROKEN CODE,
        AND THE CAUSE WAS MY OWN `perl` DELIMITER.** The batch used
        `s|…|…|` on a pattern containing `||`, so the substitution never
        applied and an unmutated file reported green — this file's own rule,
        *assert the anchor matched before believing a mutation*, ignored while
        writing the test that enforces four other rules. Re-run with `{}`
        delimiters and a `before → after` count asserted, both fail properly.
      - Two test-harness notes worth keeping: the **badges and leaderboard
        cold loads navigate** shortly after load (an auth re-sync), which
        destroys the evaluation context mid-check, so the overlay section is
        driven from `/streams` — a page that never auto-opens, hence no stamp
        to interfere. And the **tutorial legitimately blocks the sheet on a
        genuinely first visit**, so every other section marks it seen or it
        measures the tutorial instead of this feature.
      - **THAT "NAVIGATES SHORTLY AFTER LOAD" IS THE SERVICE WORKER
        RELOADING THE PAGE, AND IT WAS EATING THE SHEET.** Written up above
        as a harness quirk to work around; it is a product event, on every
        page, for every fan. `index.html` reloads itself on the service
        worker's `controllerchange` (skipWaiting + clients.claim in `sw.js`),
        which on a **fresh build** lands one to two seconds after load — the
        same window the auto-open's 1200ms timer waits out. Measured on home
        with `framenavigated`: two real `load` events, the sheet opening at
        **~1800ms** and the document torn down at **~2200ms**.
        - **The stamp was written just BEFORE opening, so it outlived the
          sheet.** `sessionStorage` survives a reload; the overlay does not.
          The fan was marked as told and then never told — **for the rest of
          the session, on all three pages**. Reported as *"i don't see the
          pop up on the pages i told you"*.
        - **IT IS A RACE, WHICH IS THE WORST SHAPE.** Two identical runs:
          one opened and stayed, one did not. So the report arrives against a
          green test, and the obvious next move — re-running the test — says
          the code is fine. It is also worst exactly **after a deploy**,
          which is when anyone checks a new feature.
        - **Dismissal is the only moment we know a fan had it in front of
          them**, so the stamp moved into `closeScrobblerHelp`. Nothing else
          needs to stamp: a sheet left alone stays up across SPA navigation,
          and the open guard already refuses to re-open one that is showing.
          A reload before anyone reads it now costs nothing — the next
          document opens it again.
        - **A HALF FIX PASSES EVERY BEHAVIOURAL CHECK BUT ONE.** Stamping at
          open *and* on close still loses the sheet to the reload; the test
          catches it only because §7 asserts the stamp is **absent** after a
          reload nobody dismissed, not merely that the sheet reopened.
        - **MY OWN FIXED SLEEP THEN REPORTED HOME BROKEN AGAINST CORRECT
          CODE.** `settle(2200ms)` was tuned to the first document, and the
          open that counts on `/` is the **second** one's, ~3.1s in. The
          repo's own rule — wait on the condition, never sleep — written into
          this very test file and then broken two sections below it.
          `waitOpen()` also survives the navigation, which `page.evaluate`
          does not.
        - Mutation-tested six ways: gate restored (1 failure), stamp back at
          open (2), stamp at both ends (2), nothing stamps ever (2), page
          list widened (2), overlay guard removed (1).
      - **THE COVERAGE GATE IS GONE — EVERY FAN, EVERY SESSION, 2026-12-21.**
        Asked for as *"show it for everyone, every time they log in until we
        get everyone on at least one of the two options"*. `lfmNoticeNeeded()`
        is false the moment any working scrobbler is linked, so the sheet was
        invisible to everyone running the campaign, which is how a shipped
        feature went a day without anyone being able to look at it.
        - **The reasoning the gate was built on was too narrow, not wrong.**
          "A fan already counting does not need telling" holds for the outage
          *banner*, whose whole message is "connect something". The sheet also
          carries **Chartsfy vs the extension** and the **don't-double-count**
          rule — so a fan with only the extension is "covered" while being
          exactly who still needs the phone-streaming half.
        - **It is a campaign push with an end condition**, not permanent site
          behaviour: it comes off when the fandom is on one of the two.
          `window.lfmNoticeNeeded` is **kept, uncalled**, with a comment
          saying so — restoring the gate is one `if`. If that comment ever
          stops matching `index.html`, the comment is the half that is wrong.
        - **The test section was INVERTED rather than deleted, and it asserts
          both halves**: a covered fan is shown the sheet, **and** the banner
          still reports that fan as needing no telling. Without the second
          half the check passes if `lfmNoticeNeeded` quietly starts returning
          true for an unrelated reason, which proves nothing about the gate.
      - **ONCE PER PAGE, NOT ONCE PER SESSION — 2026-12-21, and the old rule
        was answering a different question from the one that was asked.**
        Reported the moment the gate came off: *"i only saw it on the homepage,
        but not on my badges and on the leaderboard"*. Nothing was broken. One
        showing per **session** means whichever of the three listed pages a fan
        reaches first is the only one that ever delivers — while the feature
        was asked for as *"the pop up should already appear when you go on
        home, leaderboard and my badge pages"*, which names three.
        - **A rule that is defensible on its own terms can still be the wrong
          rule.** "Home → leaderboard → badges is one visit, not three
          interruptions" is true and was never the ask. The owner's decision:
          once per page, **three at most in a visit**, then quiet until the
          next one.
        - **The stamp holds the LIST of pages dismissed** (`SB_HELP_SEEN_KEY`,
          `bu_sb_help_seen_pages_v1`), which is what caps it at three however
          many times a fan goes back and forth — a counter or a flag cannot do
          both halves.
        - **`sbHelpOpenedFor` exists because `closeScrobblerHelp` cannot
          otherwise know which page to stamp.** An open sheet rides across SPA
          navigation, so a fan can carry it from home to badges to the
          leaderboard before dismissing it; the page it **opened for** is the
          one that has had its showing, and the two it merely travelled
          through get their own later.
        - **Still written on dismissal only**, so the service-worker reload
          still cannot consume a showing nobody read. That is the one property
          this change had to not break, and the mutation that moves the stamp
          back to open time fails §7 exactly as before.
        - **A manual open from the account cards stamps nothing**, because it
          sets no page. Deliberate while this is a campaign push: it errs
          toward one more showing rather than one fewer.
        - **New key name on purpose.** The old one stored `'1'`, which parses
          as a page list of `["1"]` and matches nothing — so the two cannot be
          confused by anything reading the data, and a fan mid-session gets one
          extra showing, which is the direction this change goes in anyway.
        - **§5 asserts BOTH halves and either alone is worthless**: *"it
          reopens on the next page"* passes on a sheet with no stamp at all,
          i.e. a modal on every navigation; *"it stops eventually"* passes on
          the behaviour being replaced. Mutation-tested seven ways — one flag
          for the session (4 failures), nothing stamped (3), the opened-for
          page not recorded (3), stamped at open time (2), close marks every
          page (3), page list widened (3), overlay guard removed (1).
        - **The first live probe failed because the deploy had not landed**,
          one minute after the push. The page was 2,107,796 bytes then and
          2,109,799 after — **the byte count is what told the two apart**, and
          a probe run too early reads exactly like a broken change.
- **HOW MANY VISITORS A DAY — TWO COUNTERS RUN AT ONCE, ON PURPOSE AND NOT FOR EVER.** Asked 2026-12-03 ("Is there a way to count how many visitors we have daily?"), then **"Let's try to go only with cloudflare"**. Cloudflare is the destination; ours is still here because the one thing that decides whether it can go has not been measured yet (below).
  - **Ours: `bu_visits_v1:<UTC day>` in `api/proxy-image.js`** (`?visit=ping`, public; `?visit=stats`, admin-only via `x-admin-secret`). A **HyperLogLog** — `PFADD`/`PFCOUNT`, a fixed ~12 KB sketch per day at ~0.81% standard error, 400-day TTL. It counts **unique browsers per UTC day**, not people and not page views: one person on a phone and a laptop is two, a shared computer is one, and the client pings **once per browser per day**, which is what keeps the bill at pennies. Alongside it, `bu_visit_pages_v1` / `bu_visit_refs_v1` / `bu_visit_geo_v1` (country from `x-vercel-ip-country`) give the top pages, referrers and countries. Read with `probe-visitors.yml`, or on the site in the admin panel's **👣 VISITORS** tile.
    - **A HyperLogLog cannot un-count**, so the write-path self test's synthetic visitors are permanent. `bu_visit_adjust_v1` holds a per-day offset that the stats read subtracts and reports as `adjustedAway` — the only way to take a known-synthetic visit back off a day.
    - **It costs money, which the user had asked it not to**, and "pennies" is not "nothing": ~5 Upstash commands per visitor per day, so on the order of a cent or two a month at today's traffic. That was the whole reason for moving to Cloudflare. Do not describe it as free.
    - **A zero cannot tell working from broken.** On a quiet day the read returns 0 either way, which is why `probe-visitors.yml` has `selftest: 1` — it drives the same write path the browser uses and checks the figure moves. Both of its reads are cache-busted: the first version reported the counter broken when it worked, because the `s-maxage` *I* had put on the stats response served both reads from Vercel's edge.
  - **Cloudflare Web Analytics is free and gives more** (referrers, countries, browser, device), and the domain is already on Cloudflare — but **Cloudflare only sees what Cloudflare serves, and it serves none of this site.**
    - **"Automatic injection" CANNOT WORK HERE, and it fails silently.** That option injects the beacon into responses **Cloudflare** returns; this site is served by Vercel with the proxy off (verified: `server: Vercel`, no `cf-ray`). Selecting it produces a dashboard that reports nothing, for ever, with no error anywhere — which is exactly what it did. It has to be the **JS-snippet install**, in the markup, which is what every page now carries.
    - **THE TOKEN DECIDES WHICH SITE GETS THE DATA — NOT THE HOSTNAME ON THE CARD.** Two sites are configured, `blinksunited.com` and `www.blinksunited.com`, each with its own token. Live token: **`c94b597554df4999a59e325a51c90831`** (the www site). The apex one (`02d3a1…`) went in first and was swapped out the same day, so the data lands in the site named after the host it comes from, and there is one live site instead of two half-filled ones. The comment on each page records which token this is, because two tokens in a dashboard say nothing about which one the site reports to.
      - **I ARGUED FOR THAT SWAP WITH A REASON THAT WAS FALSE**, and the dashboard disproved it within the hour: *"the apex only answers a 308, which renders no page and runs no script, so the apex token reads zero for ever."* The first half is true and the conclusion does not follow — Cloudflare does **not** filter by the hostname on the card. While these pages carried the apex token the apex site collected this site's traffic perfectly well: **4 page views / 2 visits** over ~20 minutes, measured 2026-12-03. Either token would have worked. **A tidier arrangement is not a broken one**, and dressing the first up as the second is how a cosmetic change gets the authority of a bug fix.
    - **`test_analytics_beacon.mjs` pins it on all 18 root pages** — present exactly once, same token everywhere, that token the expected one, and no CSP that would block the host. A page shipped without the snippet is not undercounted, it is **absent**, and nothing at either end reports that: the page works and the dashboard looks plausible.
    - **Account-level analytics is NOT this.** The Cloudflare dashboard's account traffic page (DNS queries, country counts like "Brazil 10, US 9") is resolver traffic, not visitors, and reads far lower than reality. Web Analytics is its own section with its own hostname list.
  - **CLOUDFLARE DOES COUNT SPA NAVIGATIONS — settled 2026-12-03 by reading the beacon, not by waiting.** This was the one thing standing between us and dropping our own counter: the site is one page with `pushState` routing (`showPage()` is the single choke point, which is why our ping is called from there and not on page load), so a beacon that only reported the initial document would show `/` and nothing else. `beacon.min.js` (31,853 bytes) wraps the history API and fires a view on each route change:

    ```js
    N||(yt=window.history,(wt=yt.pushState)&&(yt.pushState=function(t,e,n){const i=rt(n);…wt.apply(yt,[t,e,n])}
    window.addEventListener("popstate",function(t){O!=rt()&&(gt(O),ht(),O=rt(),E(O,{nav…
    ```

    So `/streams`, `/badges` and `/leaderboard` reach the **Paths** table as real rows. The 9 page views against 3 visits on the first day is the same fact seen from the dashboard.
    - **The answer was in a public file the whole time, and the plan had been to wait a day for traffic to imply it.** A day of path rows would have been *evidence*; the source is the behaviour itself. Worth reaching for first whenever the question is "does this third-party script do X".
    - **Reading it needs the probe workflow.** `static.cloudflareinsights.com` is refused by the session proxy (`CONNECT tunnel failed, 403`), so it goes through `probe-page.yml`'s `url:` input with a `match:` regex — the file is one minified line and dumping it is useless.
    - **OURS RUNS ALONGSIDE IT UNTIL ~2026-12-10, FOR ONE MEASUREMENT ONLY — then it goes.** Decided 2026-12-03. Not hedging: Cloudflare's beacon is fetched from `static.cloudflareinsights.com`, a host uBlock Origin, Brave and AdGuard block **by default**, while our ping is same-origin to `/api/proxy-image` and is blocked by almost nothing. So Cloudflare reads *low*, and the gap between the two daily figures is the ad-blocker share of this audience — a number obtainable no other way, and needed to read every Cloudflare figure afterwards. One week of overlap costs about half a cent. Record the ratio here when it is taken, then remove the ping, the stats endpoint, the admin tile and `probe-visitors.yml`.
    - **ITS NUMBERS COME BACK INTO OUR OWN ADMIN PANEL — `api/cf-analytics.js`, built 2026-12-03.** The 👣 VISITORS tile tries `/api/cf-analytics` first and falls back to `/api/proxy-image?visit=stats`, so removing the Redis counter costs no visible feature. It reads Cloudflare's GraphQL dataset `rumPageloadEventsAdaptiveGroups` (one request, four aggregations) and **answers in exactly the shape `?visit=stats` answers in** — that is the whole design: the tile's chart, bars and labels are untouched and only the URL moves. **Costs nothing**: no Redis, and Cloudflare's API is free.
      - **Needs three Vercel env vars**: `CF_ANALYTICS_TOKEN` (Cloudflare API token, **Account → Account Analytics → Read**), `CF_ACCOUNT_ID`, and optionally `CF_SITE_TAG`. Unset, the handler asks Cloudflare's `rum/site_info/list` which sites the account has and **reports which one it picked** — a silently wrong site would show real-looking numbers for someone else's traffic.
      - **THE TWO SOURCES DO NOT COUNT THE SAME THING, and the panel says so on screen.** Ours is **unique browsers per UTC day**; Cloudflare's `visits` are **arrivals** (a page view whose referrer is not this site), so one person returning after lunch is 1 for us and 2 for Cloudflare. That pushes Cloudflare *up*; the ad-blocker gap pushes it *down*. **Both at once, so a single ratio hides both** — which is the trap waiting for the 2026-12-10 comparison. `pageViews` is carried alongside so the comparison has a second axis.
      - **The fallback fires on `reason === 'not configured'` ONLY, never on a generic failure.** An expired token falling back silently would read as business as usual while we were in the middle of retiring the thing it fell back to. Pinned and mutation-tested.
      - **LIVE AND VERIFIED 2026-12-03** — `ok: true`, site tag `ff361cfec6014960961d53d108f831b4`, reading 81 visits / 144 page views for the day. All four dimension names (`requestPath`, `refererHost`, `countryName`, `date`) were right. Check with `probe-page.yml`: `path: /api/cf-analytics?days=7`, `admin: 1`, `show: 1600`.
      - **AND IT COUNTED OUR OWN DEVELOPMENT TRAFFIC — 45% of the first reading.** Unfiltered the day read **146 visits / 218 page views**; pinned to the live host, **81 / 144**. Every Vercel preview deployment and anything on localhost ships the same beacon and reports under the **same site tag**, so `127.0.0.1` and nine `blackpink-project-*.vercel.app` hosts sat inside the figures. The query now filters `requestHost` (override `CF_SITE_HOST`) and the response carries the host it counted, so a narrowed figure is never silent. **A daily total would never have shown this**; it was visible only because the site-tag resolver lists each candidate's hosts.
      - **`siteTag` IS A DIMENSION, which is what removed the permission problem.** The REST listing (`rum/site_info/list`) answered **403, Cloudflare error 10000**, under a token carrying Account Analytics: Read — and their docs disagree on which permission it wants. Since the dataset itself carries `siteTag`, the question is asked of the analytics API we already have access to, and no extra permission is needed. Two tags hold this host (the pages briefly reported under the apex token), so it takes the busiest and reports every candidate.
      - **THE TYPES CARRY AN `Account` PREFIX THE DATASET NAME DOES NOT** — `rumPageloadEventsAdaptiveGroups` → `AccountRumPageloadEventsAdaptiveGroupsDimensions`. The first query declared `$filter: rumPageloadEventsAdaptiveGroupsFilter_InputObject!` and would have been rejected outright. **The filter is now inlined**, naming no type at all, with the site tag and host validated because they are pasted into the query text.
      - **`?fields=1` walks the schema rather than naming types.** Its first version asked for `<DATASET>Dimensions` and got `[]` — which is what a type that does not exist looks like, indistinguishable from one with no fields, so **a diagnostic returned something that read like an answer and was not one**. It now starts at the query root, follows the fields it is given, and prints the hops plus every RUM dataset on the account.
      - **SPA routes confirmed from live data, not only from the beacon source**: `/collabs` 30, `/badges` 17, `/streams` 14, `/awards` 3 — none of which are files.
      - **CLOUDFLARE SAMPLES BY HOW WIDE THE WINDOW IS, AND THE PANEL DEFAULTED TO A SAMPLED ONE.** Reported as *"how is italy not there? i'm from italy lol"* — the country list read Mexico 70, Philippines 10, Algeria 10 and no Italy, while the owner was demonstrably on the site. Measured against the **same day's data**, 2026-12-03:

        | window | `sampleInterval` | 2026-12-03 |
        |---|---|---|
        | 2 days | **1** | 86 visits / 149 page views |
        | 7 days | **1** | 86 / 149 |
        | 30 days | sampled | **50 / 90** |

        `rumPageloadEventsAdaptiveGroups` is an **adaptive** dataset: it records a fraction of events and returns counts already scaled up, so at an interval of 10 a country with one real visitor reads **0 or 10, never 1**. A missing country means *not sampled*, not *nobody came*. **The panel's default range was 30 days, so every figure on it was an estimate** — now **7**, which measures as unsampled.
        - **The round numbers were the clue and not the finding.** Every figure being a multiple of ten says "probably sampled"; `avg { sampleInterval }` says so. It is now requested with the daily aggregation, travels in the response, and is printed on the headline line (`SAMPLED 1-in-N`) as well as in the note — a figure that is an estimate has to say so **where the figure is**, or it gets read off the top of the panel and quoted.
        - **The ad blocker was ruled out first, by measurement**: DevTools on the reporting browser showed `beacon.min.js` 200 and **two `rum` requests answering 204**. Had that not been checked, the obvious story — "uBlock eats the beacon" — fits the symptom perfectly and is wrong.
        - **The option labels deliberately claim nothing about which ranges are sampled.** 14 and 90 were never measured, and a static label outlives the behaviour it describes; the live `sampleInterval` is reported on every load instead.
        - **THE FIX IS NOT A SHORTER RANGE — A MONTH IS ASKED FOR AS WEEKS.** Sampling is driven by how much a **single aggregation** asks for, not by how much history exists, so `buildQuery` splits the range into 7-day chunks, sends each as its own alias in the **same request**, and the mapper adds them. One HTTP call, no storage of our own, and the 30-day default kept. Verified live: 30 days went **50 visits / 90 page views → 87 / 150, `sampleInterval: 1`**, and the country list went from three rounded entries to `MX 123 · DZ 11 · IT 6 · PH 4 · IN 2 · GB 2 · AR 1 · RS 1`. Sampling had understated Mexico by nearly half, overstated the Philippines 10 → 4, and dropped five countries including the owner's.
          - **One real caveat, and it is only on the breakdowns:** each chunk returns its own top N, so a value ranked just below the cut in *every* week can be absent from a monthly breakdown. That trims the long tail and cannot move the leaders. **The daily totals are unaffected** — a day belongs to exactly one chunk and comes back whole.
          - **Mutation-tested**, and the first attempt was worthless: disabling chunking failed 2 checks, but *a later chunk overwriting an earlier one* and *never reading `sampleInterval`* both **passed against broken code**, because the tests asserted the keys existed rather than what they held, and the fixture had no day in two chunks and no sampled chunk. With a straddling day and a real interval in the fixture they fail 3 and 1. **Assert the value, not the key.**
        - **`countryName` RETURNS ISO CODES, not names** (`MX`, `IT`), and the panel converts them for display via `Intl.DisplayNames`. "Mexico" on screen and `MX` in a probe are the same row — not a discrepancy to chase.
      - **THE PANEL'S EXPLANATORY NOTE WAS STATIC AND DESCRIBED THE WRONG COUNTER.** It explained HyperLogLog and unique browsers, and stayed put when the tile switched to Cloudflare — so the panel confidently explained one counter's numbers underneath another's, in exactly the place a reader goes to find out what a figure means. **A caveat attached to the wrong figure is worse than no caveat.** Written by the loader now, keyed off `d.source`.
      - **IF EXACT FIGURES EVER MATTER MORE THAN FREE, THE COUNTER IS ALREADY EXACT — ITS STORE IS WHAT COSTS.** `HINCRBY` breakdowns are exact integers and only the unique total is an estimate (~0.8%). Moving those writes from Upstash to **Supabase** (already in the stack, free tier, a `(day, vid)` table with `ON CONFLICT DO NOTHING`) would make uniques *exactly* exact — and correctable, which a HyperLogLog never is, which is why today's three synthetic test visits are permanent. **Vercel Web Analytics** is the other free exact option: Hobby allows 50,000 events/month against this site's ~4,500, no documented sampling, and its script is first-party (`/_vercel/insights`) so fewer blockers catch it. Neither is done; both are real.
      - `test_cf_analytics.mjs` pins the shared shape, the zero-filled window, the source label and the fallback guard; mutation-tested four ways (zero-fill dropped, `(direct)` label dropped, fallback widened to any error, a named timezone introduced). It also caught that **`test_analytics_beacon.mjs` had never been wired into `page-checks.yml`** — both are steps there now.
    - **Where to find the Paths table**, since it is not on the Overview tab and the tab strip clips on a phone: Web Analytics → the site → the **third tab** (past Overview and Web vitals) → *Page views by source* → **Paths**, alongside Referers, Hosts, Browsers, OS and Device types. Widen the date range first; the default can land on a five-minute window that reads 0 everywhere.
- **VERCEL ONLY BUNDLES WHAT IS UNDER `api/`, AND A SHARED MODULE AT THE REPO ROOT TOOK THE LIVE RECAP DOWN FOR ~4.5 HOURS ON LAUNCH DAY.** 2027-01-01. The artist-credit rule was extracted out of `api/wrapped.js` into `lib/artist_credit.mjs` at the repo root, reasoning that every file in `api/` becomes a route and that importing `wrapped.js` elsewhere would drag Supabase into another function's bundle. **Both of those are true and neither matters**: the next deploy could not resolve the import and `/api/wrapped` returned `FUNCTION_INVOCATION_FAILED` — a module-load failure, from ~01:15 to 05:57 UTC, covering evening in Mexico, the site's largest audience.
  - **`api/beta.js` was already the pattern and was walked straight past**: a shared module, inside `api/`, imported by `wrapped.js` rather than routed. `api/artist_credit.js` sits beside it now. **A shared module goes in `api/`.**
  - **NO LOCAL TEST COULD HAVE CAUGHT IT, which is the part worth keeping.** The harnesses stage a module into `/tmp` and resolve its imports from disk, where the repo root is perfectly reachable — so all nine suites were green against a build that could not start. **Only the deployed function can answer this.**
  - **THE METHOD FAILURE, not the placement one: `/api/wrapped` was verified BEFORE the extraction and never again after.** The probe existed and was not re-run. After any change to an import, a file's location, or anything outside a handler's own body, probe the deployed endpoint — a green suite is evidence about the repo, not about the deployment.
  - It also explains a 500 on a brand-new endpoint that never worked: check where its imports live before debugging its logic.

- **A NEW VERCEL ENV VAR NEEDS A CODE COMMIT. THE REDEPLOY BUTTON CAN NEVER DELIVER ONE, AND REPORTS ITS REFUSAL AS "Canceled".** `scripts/vercel-ignore-build.sh` is the project's Ignored Build Step (set in Vercel → Settings → Git, which is why it is not in `vercel.json` and why searching the repo for `ignoreCommand` finds nothing). It skips a build when a commit touched **only** `data/`, because those files are read by the frontend from `raw.githubusercontent.com/.../main/data/*.json` and never from the deployment — ~20 data commits a day would otherwise rebuild a byte-identical site.
  - **A redeploy runs against the SAME commit**, so `VERCEL_GIT_PREVIOUS_SHA` equals HEAD, the diff is empty by construction, the script exits 0, and Vercel reports *"canceled because the Ignored Build Step command returned exit code 0"*. That reads like a fault and is the script working exactly as written. Pressing it again never helps.
  - **Environment variables are read only by a BUILD**, so after adding one, the deploy that picks it up must be a commit touching something **outside `data/`**. If there is genuinely nothing to commit: clear the Ignored Build Step in Settings → Git, redeploy, put it back.
  - **This has now cost two separate investigations** — `CF_ANALYTICS_TOKEN` on 2026-12-03 (two cancelled redeploys while the variable sat correctly configured and unread) and `CHARTSFY_CLIENT_ID`/`CHARTSFY_CLIENT_SECRET` on 2026-12-11. Both times the reasoning went "the variables must not have saved". Both times they had. **The note existed in the script's own header the whole time**; it is here now because the header is a file nobody opens and this one is read every session. Same shape as the day-boundary annotations: a fact recorded where it cannot be found is a fact nobody has.
  - **Do not infer deploys from the commit log.** On 2026-12-11 a run of chart commits plus a live code change was read as "deploys land every few hours"; the live code change only proved that *a* deploy had happened, and every data commit since had been skipped. The deploy list is the evidence, and it is in the dashboard.
- **Admin secret:** GitHub Actions secret = `secrets.ADMIN_KEY`; Vercel env var = `ADMIN_SECRET`.
- **Supabase tables:** `artist_tracks` + `track_daily_stats` (written by `fetch_artist_streams.py`); `group_tracks` + `group_track_daily_stats` (written by `fetch_group_streams.py`). The group pair is deliberately **separate** from the artist pair rather than reusing it with a group's `artist_id`: the artist tables carry site-visible meaning (/streams lists from `tracked_artists`, the split-publish sweep walks "every tracked artist", the per-artist pages query them), so seven girl groups' rows in there would quietly widen every one of those queries — first symptom being a girl group on a BLACKPINK page.
  - `group_track_daily_stats.merged_with` = how many OTHER track ids reported this exact figure that day. Spotify sometimes serves several versions of a song as one merged count and then every id returns the same number, so summing them double counts. The group TOTAL still sums as-is (that is what reproduces kworb); this column is what lets a *per-track* read tell "Magnetic did 889.9M" from "Magnetic and four remixes all report 889.9M".
  - `stale` = the fetch failed for that track and the last-known value was carried forward. Unchanged by construction, so a 0 delta there means "not seen", not "didn't move" — rate calculations must exclude it.
  - **"Magnetic" (ILLIT) is one track ID: `1aKvZDoLGkNMxoRYgkckZG`** ([open.spotify.com](https://open.spotify.com/track/1aKvZDoLGkNMxoRYgkckZG)). Four other IDs carry "Magnetic" in the title, and **none of their streams are inside it** — they are separate songs, each with its own count. The proof is that the five figures all differ: a Spotify merge makes every ID in the group return the *identical* number (that is what `merged_with` detects), so five different numbers means five independent counts. Summing them therefore does not measure Magnetic harder, it adds four other tracks — ~32M of them, reaching 1B roughly **64 days early**. Never use the sum for a "fastest to 1B" claim. Values as of 2026-09-29, the last published day:

    | track | Spotify ID | streams | daily |
    |---|---|---|---|
    | **Magnetic** — the song, the only one that counts | `1aKvZDoLGkNMxoRYgkckZG` | 889,906,032 | +524,542 |
    | Magnetic - Sped Up | `4AcAYJr7ma4bdcni86Kp7I` | 13,183,827 | +3,133 |
    | Magnetic - Starlight Remix | `1SNbKSraeBuFBuHeSpHLis` | 7,556,000 | +3,822 |
    | Magnetic - R&B Remix | `2KYwtEX70O5wD2xEn4a42J` | 6,131,218 | +1,500 |
    | Magnetic - City Night Remix | `6vkj9UHlADo13y5eHSwdec` | 5,337,537 | +2,127 |
    | *all five summed — NOT Magnetic* | — | *922,114,614* | *+535,124* |

    Days to 1B depends on which rate you pick, and all three of these are real: **580,462/day** is the 25-day span average (4→29 Sep) → **~190 days**; **524,542** was the last observed day → **~210**; and the rate is monotonically falling (+580,979 → +549,747 → +524,542 across 27–29 Sep), so decay pushes it past both. The summed-versions figure would say ~131. The **`Check Magnetic daily streams`** workflow (`check-magnetic.yml` → `check_magnetic.py`, read-only) prints all of it three ways — kworb's per-track table with its Daily column, a live spotifyscraper fetch, and our own recorded series — and projects both ways. Verified 2026-10-02: kworb's Magnetic total and Daily equal our 28 Sep row **to the digit**, so kworb is simply a day behind us, not a second opinion.
  - **A per-track rate must come from the SPAN, never from averaging the daily deltas.** Rows written before the hold rule carry smeared labels — Magnetic's 23 Sep shows +0 with streams identical to 22 Sep and 24 Sep then shows +1,112,328, one two-day publish across two rows (17 Sep likewise). Averaging counts the 2× at full weight while the 0 pulls nothing back: on Magnetic that reads **673,471/day against a true ~580,000**, 16% high, cutting ~27 days off the 1B projection. Streams gained between two observed rows ÷ the calendar days between them is immune — a smeared label moves streams *between* rows but the endpoints still bracket the same real streams, and a missing day inside the span costs nothing because the figures are cumulative. The one thing that **does** break a span is a `merged_with` row: that is a permanent level shift of streams never played in the window, so start the span after it.

---

## Campaign Track IDs

**EIGHT SINCE 2026-12-15, IN TWO TIERS, AND ALL EIGHT ARE TRACKED SONGS AGAIN
SINCE 2026-12-16.** For one day the four new ones were targets ONLY — counted
on /streams, earning no badge and moving no daily goal — and this file pinned
that distinction because it had never existed before. The owner asked on
2026-12-16 for them to count, so the six-files-and-a-column job was done and
the distinction is gone again.
- **It is still a real distinction, and the next target will be on the wrong
  side of it the day it ships.** `SPOTIFY_TRACKS` (the /streams targets) and
  `TRACKS` (the badge/scrobble list) are separate lists, and adding to the
  first does nothing for the second.
- **THE DANGEROUS STATE IS HALF-WIRED, not target-only.** Doing this on
  2026-12-16 needed **TWELVE** sites, and five of them were missed on the
  first pass and caught only by tests: the client-side per-member counting
  branch in `index.html` (caught by `test_track_wiring.mjs`, the Playwright
  one — the text-parsing `test_scrobbler_track_lists.mjs` passed throughout),
  the nightly recompute sum in `api/cron-scrobbles.js` (caught by
  `test_community_goal_ids.mjs`), `api/user-week.js`'s tolerant query and
  day object (caught by `test_daily_count_columns.mjs`), and **the
  leaderboard sub-tab** (caught by `test_lb_song_labels.mjs`). A half-wired
  track shows on the page and counts in one place while vanishing in another,
  with no error anywhere.
  - **THE SUB-TAB IS THE TWELFTH AND IT FAILS IN ITS OWN DIRECTION: the
    ranking EXISTS AND IS UNREACHABLE.** `rankTids()`, both `TIDS` lists and
    `empty()` all carried the four, so `/api/leaderboard` was ranking them
    from the hour they were promoted — with no button on `/leaderboard` to
    open the board. Nothing about that reads as broken from either end: the
    endpoint is complete and the page is tidy. `test_lb_song_labels.mjs`'s
    last section is the guard, and it checks the pairing in **both**
    directions — every `switchLbSong()` id resolves to a track *and* every
    track has a tab. Only the second half caught this.
  - Labels are free: `LB_SONG_TITLE` is `Object.fromEntries(TRACKS.map(…))`,
    so a tab needs no hand-written title. That is the fix for the 2026-10-25
    bug where five hand-written ternary chains made the whole PRESS PLAY EP
    announce itself as LESS THAN A LOVER — do not reintroduce a label map.
  - **A new tab ships VISIBLE only if the song is out.** The `display:none` +
    `xxxLive()` treatment on NEW TRICK, SOMEONE TO HOLD, LEAVE WITH ME, POWER
    TRIP, SUN SHOWERS and CHRISTMAS CAME EARLY exists because a tab for a
    board that cannot hold a single play invites a click onto an empty list.
    These four are 2018–2024 catalogue singles, so they ship visible.
  - **I BLAMED THE PRO GATE FOR AN EMPTY BOARD AND WROTE "DO NOT INVESTIGATE
    THIS" INTO THIS FILE. IT WAS A REAL BUG, AND A FAN FOUND IT.** The note
    below is kept verbatim as the record. Everything it *measured* was true;
    the sentence it ended on was a cause nobody had checked, and it is the
    sixth instance in this file of exactly that. The reasoning went: the
    prefixes are right, `missingTracks` is empty, 117 of 213 fans are
    Pro-gated — therefore an empty board is expected. The step that was never
    taken was asking the module what it *publishes* for a fan who played the
    song. Two faults were sitting there (next section), and the file was
    telling the next reader to walk past them.
    - **"Nothing is wrong, and here is a measurement" is the most expensive
      sentence in this file.** It does not merely fail to fix a bug, it
      spends the next reader's willingness to look. Reported by the owner on
      2026-12-16 from three of their own accounts on one playlist, which is
      a far more expensive way to find it than a test.
  - **The boards start near-empty all the same, and that is the Pro gate, not
    the wiring.** *(WRONG — see above. Kept as the record.)* Measured on the
    live board right after the tabs shipped:
    `daily_*`, `weekly_*` and `overall_*` all exist as keys for all four (so
    the cron is writing them), and exactly **one** fan carried a non-zero
    figure — all-time only, `flower` 8,002 · `rockstar` 2,985 · `ttte` 2,897
    · `solo` 1,613 — with every `daily_*`/`weekly_*` at 0. The 04:51 UTC run
    that day read `refreshed: 58 · failed: 117`, all 117 error 33. So 117
    fans cannot contribute to these boards at all until Last.fm clears, and
    the all-time column for the rest is the windowed-from-link-date figure
    the 2026-12-03 overlap decision left them with. **Do not read an empty
    new board as a broken matcher** — the prefixes were checked
    (`flower`/`solo`/`toxic till the end`/`rockstar`, lowercase, ROSÉ in NFC)
    and the run reported `missingTracks: []`.
- **THE REAL CAUSE: `undefined + n` IS NaN, AND `|| 0` LAUNDERS IT INTO A
  CONFIDENT ZERO.** Found 2026-12-16 from the owner's report — same playlist,
  same extension, three accounts, and only the one account that had opened the
  site showed anything for the four. Two faults in `api/cron-scrobbles.js`,
  both silent, fixed in `96c33a04`.
  - **1. The accumulators were hand-written and stopped at `ccety`.** Every
    source does `todayCounts[t.id] += n` over TRACKS. A key the literal lacks
    makes that `undefined + n` = **NaN**, NaN survives every later `+=`, and
    the publish line's `|| 0` writes a clean **0**. No throw, no log, no
    missing field — a song reading "nobody played this" while the scrobbler
    reported real plays. Four literals: `totalPlays`, `todayCounts`,
    `weekCounts`, and `empty()` inside `extensionCountsForUsers` (where the
    damage was different and worse — `if (!(id in out.total)) continue;` meant
    the extension's plays of those songs were **dropped before counting**).
  - **2. `overall_*` and `weekly_*` were never published for the four.** Three
    ~24-line hand-written field lists in the publish object; only `daily_` was
    updated when the targets were promoted. **An absent field is not visibly
    different from a zero one** at any consumer — the board, the badges grid
    and the share card all read `s.overall_x || 0` — and because the published
    `scores` object REPLACES the row, each cron run also wiped whatever the
    client had posted. That is why All Time read a real 8,002 in the morning
    and 0 by the afternoon.
  - **ONE ACCOUNT LOOKED FINE, WHICH IS WHY IT READ AS AN ACCOUNT PROBLEM.**
    The registered-value floor (`Math.max(todayCounts[t.id] || 0, _prev[...])`)
    turns `Math.max(NaN || 0, 70)` into 70, so a fan whose **browser** had
    posted its own scores kept their daily count while every cron-computed one
    collapsed. The one working account was the one being looked at.
  - **BOTH LISTS ARE NOW DERIVED FROM `TRACKS`** — `zeroCounts()` and three
    `...Object.fromEntries(TRACKS.map(...))` spreads — so adding a song to
    TRACKS adds its accumulator keys and all three published fields at once.
    `srcZero()` is deliberately left as a 5-key literal: it is the
    per-scrobbler split for the history calendar, its fill sites **assign**
    rather than `+=`, and five is a subset somebody chose. (It is inconsistent
    — the Stats.fm row gets five keys, the extension row gets all of TRACKS —
    which is a calendar display question, not this bug.)
  - **EVERY EXISTING TEST PASSED THROUGHOUT, because they all compare LISTS to
    LISTS** — `test_scrobbler_track_lists` (five matchers),
    `test_community_goal_ids` (the goal sum), `test_daily_count_columns` (the
    Supabase columns), `test_lb_song_labels` (the tabs). Every list did contain
    the four. **Not one of them asked what the module publishes for a fan who
    played the song.** `test_published_score_fields.mjs` is that question: feed
    one source reporting plays for every track, assert each comes back non-zero
    on all three windows. Mutation-tested against the real broken code —
    restoring the accumulator literal fails 5 checks *naming the four songs*,
    restoring the hand-written publish lists fails 6.
  - **No data was lost.** `extension_scrobbles` holds the raw plays and
    Stats.fm re-reads on request, so the next refresh recomputed all three
    windows from source. Verified live: daily and all-time filled on the first
    post-fix run (`overall_flower` up to 1,006 across 14 fans — a field that
    had never been published at all), **weekly on the second** (flower 8 fans,
    ttte 7, rockstar 6, solo 4).
    - **Why weekly needed a second run is NOT established.** Two candidates,
      neither confirmed: `/api/statsfm`'s response cache is keyed
      `sfmcache:v3:<user>:<dayKey>:w<weekTag>:s<sinceTag>` with **no TRACKS
      signature**, so a payload computed before a new track existed is served
      as fresh for 20 minutes and as a last-good fallback for 7 days; or the
      weekly floor simply had nothing to carry forward on the first run. Do
      not write either up as the reason. The cache's missing track signature
      is real either way and is the same shape as `trackSig` on the Last.fm
      cache, which exists precisely because a new release would otherwise be
      served to every idle fan as a cached 0.
- **THE OTHER SCROBBLERS DO COUNT THEM — verified by feeding a scrobble in,
  not by comparing lists.** Asked 2026-12-16 (*"check the other scrobblers are
  counting them too"*). All four paths match all four songs onto their own id
  and no other: `cron-scrobbles` `countByTrack` (Last.fm/Libre.fm/ListenBrainz),
  the badges page in a real browser, the extension's `matchTrack`, and a
  Stats.fm entry whose prefix really prefixes the title under a matching
  artist.
  - **No existing test could have answered that question.**
    `test_scrobbler_track_lists` compares lists to lists (zero references to
    any matcher), and `test_artist_credit_parity` checks only that the four
    paths **AGREE** — and four matchers unanimously returning "no match" is
    perfect parity. The common failure (a song in every list, matched by
    nobody) was invisible to all of it. A new section in the parity test now
    walks `TRACKS` and asks each path *"given this song's own canonical title
    and artist, do you say it is this song?"*, so tomorrow's release is
    covered with no list to forget. Mutation-tested: dropping `flower` from
    the extension and typo-ing the `ttte` prefix each fail one named check.
  - **`test_artist_credit_parity` WAS CRASHING, SO IT ASSERTED NOTHING.**
    `api/ingest-scrobble.js` gained an `@upstash/redis` import that its
    staging block never stripped; the staged copy could not resolve it and the
    dynamic import threw uncaught on load. Now stripped, `Redis` stubbed, and
    a load failure is a FAILED CHECK rather than a dead run — the sixth
    harness in this file to hit that, and the reason the rule is **count what
    a harness asserted, not what it failed**.
  - **THE STATS.FM CHECK IS ABOUT OUR ENTRY, NOT THEIR DATA.** It proves the
    prefix *can* match our own canonical title; it says nothing about the
    strings Stats.fm actually returns. `probe-statsfm-title.yml` is still the
    only thing that answers that, and `LiSA` is the standing reminder of why.
- **THE EXTENSION'S OWN HISTORY IS A SEPARATE, OLDER GAP — 10,962 plays, and
  the same one the ADDICTED backfill repaired.** `ingest-scrobble.js` decides
  a `track_id` **at ingest time**, so a play that arrived before a song's
  matcher entry existed was filed by `classifyArtist()` under the generic
  `solo_<member>` bucket: counted toward the fan's "Solo Scrobbles" and
  toward nothing else. Measured by `2026_12_backfill_targets_preview.sql`:

  | target | bucket | plays | fans | since |
  |---|---|---|---|---|
  | `ttte` | `solo_rose` | 4,959 | 7 | 2026-08-23 |
  | `flower` | `solo_jisoo` | 4,846 | 6 | 2026-08-23 |
  | `rockstar` | `solo_lisa` | 981 | 6 | 2026-08-23 |
  | `solo` | `solo_jennie` | 176 | 4 | 2026-09-02 |

  Against the **911** those four currently carry. Near misses: **0** — exactly
  four canonical artist/title pairs match.
  - **APPLIED 2026-12-16 on the owner's go-ahead — `UPDATE 10962`, and the
    arithmetic conserves exactly.** Every song gained precisely what its
    bucket lost, which is the check that it moved counts rather than inventing
    them: `ttte` 175 → 5,134 while `solo_rose` 7,992 → 3,033; `flower`
    311 → 5,157 / `solo_jisoo` 8,598 → 3,752; `rockstar` 214 → 1,195 /
    `solo_lisa` 3,771 → 2,790; `solo` 217 → 393 / `solo_jennie` 2,002 → 1,826.
  - **ALL FOUR REACHED THE BOARD. THE "ttte IS MISSING" INVESTIGATION WAS
    CHASING MY OWN BROKEN PROBE.** Measured with `probe-board-field.yml`:
    `overall_ttte` max **2,923**, sum 10,794 — against `overall_flower` max
    3,011, sum 10,526. In line, as it should be. Nothing was ever wrong.
    - **THE READING THAT STARTED IT WAS AN ARTEFACT OF THE LOG, NOT THE
      BOARD.** `probe-page.yml`'s `match:` prints every hit as its own
      `::notice`, and GitHub **caps and collapses** them. A 213-row board came
      back as five surviving lines — `127 · 125 · 102 · 16 · 10` — which I
      read as "only five fans have a figure, and the top is 127". **"Five fans
      have one" and "five notices survived the cap" are indistinguishable from
      that log and support opposite conclusions.**
    - **I EVEN "RULED OUT" TRUNCATION — BY RE-RUNNING THE SAME CAPPED
      PROBE.** Asking for `ttte` alone returned the same five figures, which I
      took as proof the output was complete. It proves only that the cap is
      deterministic. **A second reading through the same broken instrument is
      not a second measurement**, and that is the whole lesson here.
    - It cost two false hypotheses, each built on the artefact and each
      disproved by real data: the Pro-gate all-dead guard (refuted — ttte's
      holders have *more* working sources than flower's, 3 Stats.fm to 2), and
      a refresh gap (refuted — fan `539382` holds flower 3,012 / solo 173 /
      rockstar 663 / ttte 1,874 and the board matched the first three to the
      digit, so their row plainly refreshed).
    - **`probe-board-field.yml` exists so this cannot recur.** It COMPUTES —
      rows / non-zero / max / sum per field, via jq — instead of dumping hits
      into a capped channel. Reach for it over `match:` for anything counted
      across the board.
  - **THE ONE REAL RESIDUAL: the four fields are on ~57 of 213 rows**, against
    `overall_jump`'s 175. **An absent field reads as 0 at every consumer**, so
    those four boards show only a quarter of the fandom.
    - **AND IT IS NOT SELF-CORRECTING, which I said first and had to take
      back.** The obvious reading is "the rotating cursor has not reached the
      rest yet", and a second measurement an hour later killed it: the
      per-fan figures climbed hard (`overall_flower` max 3,011 → 9,393, ttte
      2,923 → 5,210) while **`rows` moved 58 → 57**. Coverage is not
      spreading; it is pinned.
    - **57 IS THE PRO GATE, EXACTLY.** The 2026-12-16 runs read `refreshed:
      58 · failed: 117 · dead: 38 · unverified: 1` — and 58 is precisely the
      population that can be refreshed at all. A field is only written when a
      row is republished, and a Last.fm-only fan frozen by error 33 keeps a
      last-known row that predates these four columns entirely. **So the four
      boards will stay at ~57 rows until Last.fm clears**, and no amount of
      waiting or extra refreshes changes that.
    - The older tracks look fuller (`overall_jump` 175 rows) only because
      their fields were written back when those rows last refreshed — before
      1 December. Field coverage is a fossil of when a row was last written,
      not a measure of who plays what.
  - **THIS IS NOW A STANDING STEP, missed twice.** Any song added to
    `ingest-scrobble.js` after fans have already been playing it has bucketed
    history behind it. Run the preview the day the matcher entry lands —
    `probe-extension-coverage.yml` exists for the per-account version.
- **`api/user-week.js` WAS ALREADY MISSING `ccety`** — its column had been
  added and written since 2026-12-04 while nothing ever read it back, so the
  badges grid showed a flat zero for it whatever a fan played.
  `test_daily_count_columns.mjs` had been failing on exactly that the whole
  time and the failure was being carried as known. Fixed in the same pass.
- **NO `also:` SPELLING LIST EXISTS FOR THE FOUR, and that is the open gap.**
  `audit-track-spellings.yml` needs the Last.fm key, which is Pro-gated. These
  are catalogue singles with years of scrobbles, so splits are likely — Power
  Trip was 46% short from exactly this. Run the audit for all four the day the
  key works; the fingerprint meanwhile is all-time low while daily looks right.
- **The daily community goal is now summed over four more songs, and the bar
  STAYS AT 15,000 — decided by the owner 2026-12-17.** It was set when the sum
  counted twenty songs and it counts twenty-four now, so the same bar is
  easier to clear than it was before 2026-12-16. `GOAL_PRIMARY` is 15,000 in
  `api/leaderboard.js` and `api/cron-scrobbles.js`, and
  `COMMUNITY_GOAL_TIERS[0]` in `index.html`; all three must move together or
  the page and the history disagree about what was reached.
  - **So a day either side of 2026-12-16 is NOT comparable on difficulty**,
    and `GOAL_HISTORY_KEY` records only days that crossed the bar — it stores
    no total for a near miss, so there is no way to re-judge an older day
    against the wider sum. A run of newly-reached days after this date is
    partly the wider list, not only more listening. Same trap as reading a
    `derived: true` 4-track day against the same bar.

| Tier | Track | Artist | Spotify ID | Goal | Badge list? |
|---|---|---|---|---|---|
| Primary | JUMP | BLACKPINK | `5H1sKFMzDeMtXwND3V6hRY` | 1B | yes |
| Primary | FLOWER | JISOO | `69CrOS7vEHIrhC2ILyEi0s` | 1B | yes |
| Primary | SOLO | JENNIE | `2wVDWtLKXunswWecARNILj` | 1B | yes |
| Primary | toxic till the end | ROSÉ | `1z5ebC9238uGoBgzYyvGpQ` | 1B | yes |
| Primary | Rockstar | LISA | `65ZihkVQO3KqPj7ZKxmcev` | 1B | yes |
| Secondary | Shut Down | BLACKPINK | `6tCd8bPvYnceDG7W9M1RMk` | 1B | yes |
| Secondary | DDU-DU DDU-DU | BLACKPINK | `69BIczdH6QMnFx7dsSssN8` | 1B | yes |
| Secondary | GO | BLACKPINK | `0mYa3o6tlUN5HRippmKmwH` | 200M | yes |

- **THE SHARE CARD LOST ITS COMBINED-STREAMS HEADLINE AND GAINED TWO
  MILESTONE COLUMNS, 2026-12-16.** Asked for by a fan in the team DM ("should we
  add shutdown as well? and i think remove the 'combined streams', i think we
  could make all font bigger and more visible? or another column for 'days to
  next milestones'"), and confirmed by the owner, who asked for **both**
  milestone columns rather than one. Shut Down was re-tiered `secondary` →
  `primary` rather than special-cased on the card, which costs the primary tier
  its "BLACKPINK + one song per member" shape.
  - **THIS REVERSED AN EARLIER DECISION OF THE OWNER'S, with their say-so**, so
    the reasoning it overturned is kept in the source rather than deleted: the
    headline was the DAY and not the all-time pile, because a campaign card is
    read as "how did we do" and 5.3 billion is the same number tomorrow. Still
    true; it lost to the table needing the room.
  - **The one thing the headline did that nothing else does** is say when the
    day column is short a song. That moved to its own line under the goal bar
    (`DAY FIGURES FOR N OF M SONGS`), **drawn only when true** — a caveat that is
    always there says nothing.
  - **BOTH PROJECTIONS COME FROM THE SEVEN-DAY SPAN RATE, never from yesterday.**
    `avgDailyRecent()` → `daysToGoal()`, with three outcomes rendered
    differently: `—` is "we cannot say", `DONE` is past the goal, a number is a
    number. Folding null into 0 is how a song with no history announces that it
    has arrived. The single-day rate this file measured 16% high on Magnetic is
    worth ~27 days on a 1B projection, which is most of the NEXT 50M column.
  - **FIVE NUMERIC COLUMNS AT 1080 WIDE IS THE BINDING CONSTRAINT, AND ONLY THE
    RENDER EVER SHOWED IT.** Every collision in this round was invisible in the
    code and obvious in the PNG: the credit printed through the day figure (row
    type grew 20 → 26, so nine monospace characters grew 36px); `ALL TIME TO
    1BNEXT 50M` run together (columns sized to their VALUES — "3.8y" — when the
    HEADER "TO 1B" is wider); `TOXIC TILL THE E…` truncated, the exact fault a
    fan had reported; and the change figure drawn through
    `2,318,046,991` — **thirteen characters, and only the ALL-TARGETS card holds
    that row, so rendering the primary scope alone missed it**. Render both
    orientations AND both scopes, and look at them.
  - **The portrait figures went 17 → 18 → 17 in one afternoon.** The extra point
    was taken back to buy the gaps; two figures five pixels apart read as one
    longer figure and no caption fixes that. The type the team asked to enlarge
    is the song titles (20 → 26), which is where the headline's room went.
  - **AND THEN THE BAR AND THE GOAL LINE WENT TOO** — *"obviously % must be
    gone too"*. The first pass kept them, reasoning that they are the
    PROJECT's position rather than a daily figure. **That missed what the ask
    was about: a combined total and a share of a combined goal ARE the
    combined streams, arranged as a sentence, and the progress bar is the same
    percentage drawn.** Removing the number and leaving its picture would have
    been a cosmetic answer to a real request. **Every figure on the card is now
    per song**, so nothing on it can be quoted as a project-wide number the
    card never checked. The test was inverted rather than deleted, because the
    hazard returns the moment anyone reinstates a percentage — it has already
    come back once in a different costume (headline → goal line).
  - **"NEXT 50M" WAS UNREADABLE AND SHIPPED ANYWAY** — *"next to 50m what the
    hell does it mean"*. Two sentences fit that header ("next **to** 50M", "the
    next 50M") and **neither of them says DAYS**, which is what the column
    holds. Now `TO +50M`, parallel with `TO 1B` beside it, plus a legend under
    the table: `DAYS AT THE LAST 7 DAYS' PACE · +50M = THE NEXT 50M MARK`.
    - **The rate basis had been written down only in a source comment**, which
      is a fact nobody reading the card has — the same "recorded where it
      cannot be found" fault this file keeps hitting. A fan quoting a
      projection should be able to see what is behind it.
    - **A header at eleven pixels cannot carry an explanation**, so it stopped
      trying. The test pins the GUARANTEE (both columns labelled so they pair,
      the unit stated, the seven-day window named, the milestone explained)
      rather than the wording, so the copy can change and the promise cannot.
  - **The credit now stops growing before the title does** (`min(rowSize, 22)`),
    which **inverted a test** that had demanded the opposite. Both bounds are
    pinned now: at least 80% of the title (it was once a 12px watermark) and
    never larger (that is what ate the title column). Mutation-tested three ways
    — headline back: 2 failures; disclosure unconditional: 1; credit unclamped:
    1; goal line back: 2; "NEXT 50M" restored: 2; legend dropped: 3; legend
    saying "recent pace" instead of seven days: 1.
  - **"TOXIC TILL THE END" WAS CUT OFF A THIRD TIME, AND THE COLUMN WAS NEVER
    THE PROBLEM. A CANVAS DOES NOT PULL A WEBFONT IN.** Reported 2026-12-17
    ("toxic till the end got cut off again") on a card where the title had
    room: rendered with Anton loaded it measures **183px into 219px**. What
    differed was the FACE. Measured off the reported card against the same
    strings rendered here, **every string drawn in Anton — all six titles AND
    the headline — came out ~1.4× wider**, while the DM Mono columns sat at
    identical positions. `wrapNone` measures whatever is active, so it cut the
    title to fit. Confirmed in the renderer: Anton 165.5px vs fallback 239.6px
    on that string — **1.45×**, the ratio read off the screenshot.
    - **A FACE IS FETCHED WHEN SOMETHING USES IT, AND `ctx.font` IS NOT A USE.**
      **`Anton` appears in no CSS rule on this page** — grep it: every other
      mention is a `ctx.font` string — so nothing ever requests it, and
      `document.fonts.ready` resolves having waited for nothing. Asserted
      directly rather than reasoned: after `fonts.ready`,
      `document.fonts.check('24px "Anton"')` is **false** while
      `'500 14px "DM Mono"'` is **true**, because the PAGE uses DM Mono.
    - **That is why it "came back" twice.** Whether Anton happens to be there
      at draw time depends on what else the session did first, so the card is
      right on one load and clipped on the next, with nothing in any log. Three
      other cards in this file (Cinzel, Angkor, IBM Plex) already do the
      explicit `document.fonts.load()`; the targets card did not.
    - **The fix is the preload; the shrink is the belt to its braces.** A
      device that *cannot* get the font is not helped by asking earlier, so the
      row size is now derived from what the ACTIVE font measures and only below
      **72% of the row size** does the ellipsis come back. A slightly smaller
      full title beats a confident "TOXIC TILL TH…", which reads as the song
      being called that.
    - **PORTRAIT STILL CLIPS WITH NO WEBFONT AT ALL**, and that is stated
      rather than papered over: at 1080 wide the 8-row card hits the 72% floor
      and `wrapNone` takes over. Landscape got 52px of the measured dead band
      between the credit and the first number (`artX` 300 → 352); portrait has
      no such band, so it was left alone.
    - **TWO CHECKS "PASSED" AGAINST A RENDER THAT HAD THE FONT.** The §10
      precondition is what caught both. (1) Routing the font hosts on a page of
      the shared browser let the stylesheet come back from the HTTP cache
      without touching the network — its own `chromium.launch()` now. (2)
      **`document.fonts.check()` says the opposite of what it looks like when
      the stylesheet is blocked**: with no `@font-face` there is nothing to
      load, so it returns **true**. The precondition is measured instead —
      the same string in `"Anton", sans-serif` against plain `sans-serif`,
      equal widths meaning it fell back, which needs no `@font-face` and no
      magic number.
    - `test_targets.mjs` §9–§10, mutation-tested four ways: preload removed
      (5 failures, including `anton after open=false` live), shrink reverted to
      plain clipping (3), shrink floor removed (1), landscape widening reverted
      (1). The over-long-title check had to be **calibrated** — the first probe
      title was past the floor and clipped on correct code, and the second
      collided with ROSÉ's own title on a loose prefix.
  - **SHUT DOWN SITS SECOND, under JUMP** (2026-12-17, *"put shut down under
    jump"*): the two BLACKPINK songs together, then the four solos in member
    order. **It is the /streams card order too**, because the share card is
    generated from the page's own list rather than carrying a running order of
    its own — which is the same property that made re-tiering the right move
    rather than special-casing the card.
  - **BOTH PROJECTIONS SAY DAYS, AND THE OLD REASONING HAD IT BACKWARDS.**
    *"the estimate time, put it in days instead of 1.5y"* (2026-12-17). Over a
    year used to render as `1.5y`, on the stated grounds that four digits of
    days is a number nobody converts in their head. **The two columns sit side
    by side and are the same kind of figure**, so `1.5y` next to `24d` forced
    exactly the conversion that reasoning was trying to spare — 548 against 24
    is a comparison, `1.5y` against `24d` is arithmetic. `/streams` had been
    saying days with a separator all along; the card was the odd one out.
    - **NO THOUSANDS SEPARATOR, and the render is what decided it.** The first
      version had one, and in portrait `1,663d` is six monospace characters
      against a 70px column: it cleared `647,409,739` by **nine pixels** on
      four of eight rows and read as one figure. The width had nowhere else to
      come from — ALL TIME is sized for a thirteen-character figure and sits
      15px off its neighbour already, and the alternative was shrinking the
      numbers the team had asked to enlarge.
  - **THE COLUMN HEADERS WERE 0.32 ALPHA AT 11px**, i.e. the faintest and
    smallest type on a card whose entire job is the five figures they label
    (*"the columns names, could you please make it more visible?"*, same
    message). Now 0.68 at 13/15px. **Most of the fix is the alpha on purpose**:
    contrast costs no width, and every point of type size has to come out of
    the gutter to the column on its left.
  - **AND THEN THE FIGURES THEMSELVES — "make all this data more visible",
    same day, after the headers.** They were **14px in landscape** on a 1200px
    card, at 0.9 alpha, with the projections at 0.75. Now **18px landscape /
    17px portrait, drawn at full strength**, with the projections at 0.92.
    - **THE CONSTANTS COULD NOT SIMPLY BE GROWN, and measuring said why.** DM
      Mono's advance is **exactly 0.6em** (measured in the renderer, not
      assumed), so at 14px the thirteen characters of `2,318,046,991` already
      needed 109px of the 130px ALL TIME had: that column's ceiling was
      **15.1px** and landscape could not reach 16. Meanwhile TO +50M held
      **100px for a four-character value needing 34**. The width was never
      missing — it was in the wrong columns.
    - **So the columns are DERIVED from the type size now**, each asking for
      what its own worst case needs (`colW(valueChars, headerChars)`), and the
      leftovers fall where they are useful. **A HEADER IS CONTENT**: the first
      version measured values only, and at 18px `TO +50M` is 76 tracked pixels
      against a 44px `351d`, so the render read `TO 1B TO +50M` as one string —
      the same fault the five-column layout had already produced once as
      `ALL TIME TO 1BNEXT 50M`.
    - **20px between figures, 22 between headers, both measured rather than
      chosen.** 13 was tried and the render refused it twice. The 20 is the
      same bound §11 enforces, so the constant and the test move together.
    - **PORTRAIT PAID FOR IT OUT OF THE ARTWORK AND THE CREDIT, not out of the
      numbers.** 1080 wide had no spare band, and `BLACKPINK 397,544` came out
      **9px apart** — same face, same weight, one string. The sleeve is capped
      (66 → 56), the credit column moved left (`artX` 322 → 300) and its cap
      went 22 → 17. **Shrinking the credit alone would have taken it to 14px**
      to find the same clearance; the artwork is decoration on a table of
      figures, so it gave way first.
  - **`test_targets.mjs` §11 NOW CHECKS THE GEOMETRY INSTEAD OF TRUSTING THE
    EYE.** It intercepts every `fillText`, measures the box each string really
    occupies in the font and alignment active at the time, and refuses (a) any
    two that overlap on a baseline and (b) any two neighbours closer than
    **20px**. That second rule has now been wrong twice and is recorded here as
    it stood — **it said "same-face neighbours", and the entry below is how
    that failed in turn.** The first version was narrower still: it held only
    figures to the gutter,
    reasoning that a title and its credit are different kinds of thing the eye
    separates on its own. True of the title (Anton against DM Mono) and **false
    of the credit, which is DM Mono exactly like the figures beside it** — so
    `BLACKPINK 397,544` rendered as one run at 15px apart and the check said
    nothing. It is general: it costs nothing per future column and catches the
    class rather than the instance.
    - **§11 CANNOT SPEAK FOR THE FIGURES BEING LEGIBLE AT ALL**: a card whose
      numbers shrink back to 14px and dim to 0.72 has no overlaps whatever.
      Shrinking `numSize` and dimming the all-time fill each passed every check
      in the file until §12 gained floors for both. **Every one of those
      anchors asserts it matched exactly once**, which immediately caught
      `ctx.fillStyle = r.total ? …` matching the TITLE as well as ALL TIME —
      the same ambiguity that had already made the header check measure a
      different card's header.
    - **Three of these checks passed against broken code before they worked**,
      every one for a reason this file already records. (1) §11 set **every**
      total past the goal to force the thirteen-character figure, so every
      projection read `DONE` and the four-digit day figures it exists to check
      were not on the card — *a fixture that removes the case is worse than no
      fixture*; one row gets the big number now. (2) §12 filtered day strings
      with `/^\d+d$/`, which a separated `1,663d` fails, so restoring the
      separator **emptied the set the next check inspects**. (3) The header
      check's regex was unanchored and matched a different canvas header
      earlier in `index.html`, reporting `alpha 0.45, 12px/15px` for a block
      that reads 0.68/13/15 — it is anchored on `ctx.fillText('CHANGE', gainX,
      y)` now. Mutation-tested four ways: years back (1), separator back (3,
      including the 9px gutter), faint headers back (2), portrait credit column
      pushed into the numbers (2).
  - **THE FACE WAS THE WIDTH BUDGET ALL ALONG, AND I HAD BEEN REPORTING IT AS
    PHYSICS.** Three rounds of this card were spent moving twenty pixels
    between five columns, and the last one ended with a measurement dressed up
    as a ceiling: *"DM Mono's advance is exactly 0.6em, so at 14px the thirteen
    characters of `2,318,046,991` need 109px of the 130px ALL TIME had — that
    column's ceiling was 15.1px."* Every number in that sentence is correct and
    the conclusion does not follow: it is a fact about **DM Mono**, and DM Mono
    was a choice nobody had revisited. Owner, 2026-12-17: *"if the limit is the
    font, you can change it"*. **A constraint that comes from a decision is not
    a constraint, and measuring it precisely is what made it look like one.**
    - **MEASURED ACROSS THIRTEEN CANDIDATES, and the hard filter is DIGIT
      SPREAD, not width.** The metric is the width of `2,318,046,991` per em;
      the filter is the difference between the widest and narrowest digit,
      which must be **zero**. A column of right-aligned figures whose `1` is
      narrower than its `8` stops lining up digit-for-digit between rows, which
      is the whole reason a table of numbers uses tabular figures. That filter
      is what disqualified every obvious candidate: **Oswald (0.152), Barlow
      Condensed (0.181) and Anton itself (0.164) are all narrower than Bebas
      and all proportional.** Picking on width alone would have shipped a
      ragged table that looks fine in one screenshot.

      | face | 13 chars/em | spread | digit height |
      |---|---|---|---|
      | DM Mono (was) | 7.80 | 0 | 0.74 |
      | Roboto Condensed | 5.67 | 0 | 0.74 |
      | Archivo Narrow | 5.24 | 0 | 0.72 |
      | **Bebas Neue** | **4.56** | **0** | 0.72 |

    - **Bebas Neue is 1.71x narrower at the same cap height, and it was already
      this site's `--display` face** — 220 elements use it, and it already
      draws the big figures on another share card in this same file. So the
      choice is the existing design language, not an import, and it costs no
      new font request. Glyph coverage was **probed, not assumed**, for every
      character this card draws: the digits, the comma, `+`, U+2212 MINUS,
      U+00B1 and the em dash.
    - **The figures went 18 → 28px landscape and 17 → 25px portrait, and the
      ten-digit total now occupies 127.8px where it took 140.4px at 18px** —
      bigger type in less room. They had been **smaller than the song title
      beside them** (24/26px) on a card whose subject is the figures.
    - **THE COLUMNS ARE MEASURED IN THE FONT THAT WILL ACTUALLY DRAW THEM**,
      not derived from a per-em constant times a character count. That
      arithmetic had to be re-reasoned on every change, it silently
      over-reserved for commas, and it goes stale the moment the face moves.
      Measuring also makes the layout **self-correcting when the webfont never
      arrives**: verified by blocking the font hosts, the columns measure the
      wider fallback and the same shrink spends the room on fewer points of
      type (28 → 18 landscape) instead of clipping.
    - **Portrait's 25 is a RESULT, not a tuned constant.** It asks for
      `rowSize + 4` and comes down until the block clears the credit column.
      It is credit-bound, not figure-bound — and the shrink loop is
      load-bearing: removing it puts `BLACKPINK` through the day figure.
    - **The old worst case did not reserve the PER DAY column at all.** It
      placed four right edges and let the day figure extend left unbounded; the
      gutter this file recorded as "25px, measured" was a property of the
      render, not of the layout. A seven-digit daily — which a release day
      reaches — would have collided. All five columns are reserved now, which
      costs ~3px of type in portrait and is the reason to do it.
  - **§11's "same face" RULE WAS RIGHT FOR EXACTLY AS LONG AS THE FIGURES AND
    THE CREDIT SHARED A FACE, AND MOVING THE FIGURES SILENTLY EXEMPTED THE ONE
    PAIR IT EXISTS FOR.** The entry above records the first version holding only
    *figures* to the gutter and missing `BLACKPINK 397,544` at 15px because the
    credit is set in the figures' own face; the fix was "same face only". Then
    the figures became Bebas and the credit stayed DM Mono — different faces,
    skipped, no failure. **A test whose scope is defined by a property of
    today's design stops covering the thing it was written for the moment that
    property moves, and says nothing when it does.** It is now **one 20px floor
    for every pair on a baseline, with no exemption to be wrong about**;
    `nameW` reserves 20 rather than 18 so the title/credit pair needs no
    special case.
    - **Proved rather than asserted, and it took two tries.** The obvious
      mutations (relaxing the shrink loop) could not fail, because the real
      geometry has 49–74px of slack — the binding pair on this card is the
      *header* row at 22px. The fault that lands in the 0–20px band is a
      **measure/draw drift**: measure the credit at 12px, draw it at 17. That
      fails 2 checks naming `"BLACKPINK"(DM Mono)|"1,234,567"(Bebas Neue) 16px`
      — and **passes** with the same-face exemption put back.
    - **That mutation only bites because the fixture gained a seven-digit
      day.** §11 rendered six-digit dailies while the layout reserves nine
      characters, so it was measuring strings ~40px narrower than the widest
      the column can hold and reporting the gutter as clear. Same lesson as the
      `DONE` fixture one entry up: *a fixture that removes the case is worse
      than no fixture*, and here the case was the worst case.
  - **THE SIZE CHECK IS READ OFF THE RENDER NOW, because it stopped being a
    constant.** A source anchor on `const numSize = landscape ? N : M` would
    have reported "0 matches" — which reads as a broken test rather than as the
    answer having moved. It asserts the face is Bebas and the size clears a
    floor well under what ships, i.e. the *promise* (the figures are no smaller
    than the song title) rather than the arithmetic. It is taken on the
    fonts-loaded path only: a floor asserted against the blocked-font path
    would fail for the one reason it must not.
  - **The Bebas preload is a GUARANTEE, not today's fix, and that is said out
    loud in the test.** Removing it breaks nothing right now because the page's
    own CSS loads Bebas — unlike Anton, which appears in no CSS rule and was
    the whole of the previous round. So the behavioural checks all pass with it
    deleted, and a **source assertion sits next to them**: the card must not
    depend on some unrelated element still using `--display`. Mutation-tested
    by removing the preload *and* the CSS use together (5 failures).
  - Mutation-tested six ways in all: face reverted to DM Mono (4), preload and
    `--display` both removed (5), shrink-to-fit removed (2), header width
    ignored (4), a proportional-figure face (4), credit measure/draw drift (2).
  - **ENLARGING THE FIGURES BROKE THE HEADER ROW TWO WAYS AT ONCE, AND NEITHER
    WAS VISIBLE TO ANY CHECK IN THE FILE.** Reported immediately: *"the column
    names are now less visible and their sitting right on top of the first
    line (especially in the landscape)"*. Both halves were right.
    - **A BASELINE DISTANCE IS NOT A GAP.** The header-to-first-row distance
      was a hardcoded 24px landscape, set when a row held an 18px figure. At
      28px the row's ascenders grew straight up into it and the header ended
      **2.0px** clear of the glyph tops below (measured). The fix derives it
      from the type: the header's descender depth, plus the tallest ascender in
      the row beneath, plus 14px of air. Landscape 2.0 → 13.0px, and portrait
      lands on the same 13 instead of its own separate constant.
      - **This is the THIRD constant on this card that was right once** — after
        the per-em column arithmetic and the row size itself. The pattern is
        always the same: a number measured correctly against one set of sizes,
        written down, and then outliving them.
      - **`avail` uses the gap's UPPER BOUND, which breaks a real circle**: the
        gap depends on the row size, the row size on the step, the step on
        `avail`. The bound is the gap at the largest sizes the orientation can
        produce, so the real gap is never bigger than the room reserved and the
        rows cannot overflow the legend.
      - **The `max(titleAscent, figureAscent)` is DEFENSIVE, not load-bearing,
        and a mutation says so**: dropping the figure's ascent fails nothing,
        because the 24px Anton title and the 28px Bebas figure land within
        ~0.2px and the title is the taller. It would matter the moment
        `numSize` gained on `rowSize`. Recorded as defensive rather than
        written up as proven.
    - **"LESS VISIBLE" WAS TRUE WITH NOTHING ABOUT THEM CHANGED.** The headers
      were 0.68 alpha at 13px before and after. What moved was everything
      around them. **Legibility on this card is relative, not absolute**, so a
      value pinned once — and passed by a check written at the time — stops
      being the right value when its neighbours change weight. 0.68 → 0.82,
      13/15 → 15/16; the test's floor went 0.55 → 0.75 for the same reason.
      The alpha does most of it again because it costs no width, and width here
      comes out of the figures: two of the five columns are header-sized, so
      portrait paid one point (25 → 24px).
    - **§11 COULD NOT SEE ANY OF IT: it compares only strings sharing a
      baseline.** It skips every pair more than 4px apart in y — which is
      exactly the pairs that stack — so a header printing into the row below
      was outside its reach by construction, with all four of its assertions
      green. It now also measures the vertical extent of every string and
      requires 8px between rows stacked above each other.
      - **SCOPED TO THE TABLE, FROM THE HEADER ROW DOWN, and the first version
        was not**: it flagged the kicker 7px above the headline, which is a
        kicker-and-headline relationship on purpose. That is a different kind
        of adjacency — a label bound to the thing it introduces, versus two
        rows that must read as two rows. **Loosening the threshold to 7 to make
        it pass would have fitted the rule to the counter-example** and left
        the real 2.0px fault only 5px from passing.
      - Mutation-tested: the hardcoded gap restored reproduces the report
        exactly (2 failures, naming `"ALL TIME"/"738,214,377" 4.0px` and the
        day column at 2.0px); the 14px of air removed (4); headers back to 0.68
        (1); headers back to 13/15 (1).
    - **`hdrFont` was a SECOND COPY of the header font string** — one for
      measuring the columns, one for drawing them. That is precisely the fault
      §11 is mutation-tested against (measure the credit at 12px, draw it at
      17), sitting in the file as two literals that have to be edited together.
      Both now read `headRowFont`.
- **DDU-DU DDU-DU IS ON THE 1 BILLION PROJECT CARD AND STILL A SECONDARY
  TARGET ON THE PAGE — `cardScopes`, 2026-12-19.** Asked for in those terms:
  *"in the sharing card can we also add d4? But on the website keep it in the
  secondary target."* So a card scope and a tier are no longer the same set,
  and that is the whole of this change.
  - **IT IS THE CARD-ONLY EXCEPTION THE SHUT DOWN COMMENT REFUSED**, three
    days after that comment was written, and the argument it made is still
    correct: **the 1 Billion Project tab shows six songs while its own share
    button draws seven.** That inconsistency is real and was chosen, not
    missed. Shut Down was re-tiered to avoid exactly it; DDU-DU DDU-DU was
    not, because the page is where it belongs and the card is where it is
    wanted. Both notes are kept in the source rather than one overwriting the
    other.
  - **The heading is what makes it honest rather than a fudge.** The card
    reads **1 BILLION PROJECT** and this song's goal IS 1B — at ~930M it is
    the closest of all eight to getting there. A card with that title and
    without that song was the odd arrangement.
  - **`tier` still decides everything the page renders** — tab, number, chip,
    pane — so /streams is byte-identical. `cardScopes: ['primary']` is read in
    exactly one place, the `targetsCardRows` filter.
  - **It appears on TWO cards (primary and secondary) and on `all` exactly
    once.** `all` takes no passes, which is what keeps one card trustworthy as
    the whole picture however many passes get handed out. Sharing both narrow
    cards posts the song twice; nothing is double **counted**, because no card
    has carried a combined total since 2026-12-16.
  - **IT SITS THIRD, WITH THE OTHER BLACKPINK SONGS** (JUMP · SHUT DOWN ·
    DDU-DU DDU-DU · FLOWER · SOLO · TOXIC TILL THE END · ROCKSTAR) — asked for
    the same day, *"put ddududu third, next to the other blackpink songs"*,
    and done by moving its entry up the array rather than by inventing a
    per-card order. **There is still exactly one ordering and no second list
    to keep in step**, which is the property worth protecting here.
  - **SO `SPOTIFY_TRACKS` IS NOW A DISPLAY ORDER, NOT A TIER GROUPING, and the
    `── PRIMARY ──` / `── SECONDARY ──` banners had to go with it.** A heading
    that no longer describes what is under it is worse than none; `tier` is on
    every entry and is the answer. **The page is unaffected** — the tabs filter
    by `tier`, so a song moving past one of another tier changes nothing, and
    the secondary tab still reads DDU-DU DDU-DU then GO.
  - **I PREDICTED ONE TEST WOULD BREAK AND THREE DID.** This note named
    `dom.paneFor` and said "three checks assume array order == tier grouping"
    without listing them. The other two were the **sleeve** check and the
    **Stream on Spotify link** check — both walking the cards in DOM order and
    indexing `cfg.targets[i]`, which silently means "the i-th entry of the
    array". With the array reordered they compared card 3's sleeve against
    FLOWER's id and failed on correct code.
    - **The shape is the one this file keeps recording**: a check whose
      expectation is a *property of today's arrangement* rather than of the
      behaviour. The DOM renders tier by tier — that is correct and was never
      in question — so all three now index one shared `domTargets`, built
      tier-grouped in the same place as the order check that always did it
      right. **Naming the broken check without enumerating the others is how a
      "doable, not free" estimate understates by 3×.**
  - **TWO TEST INVARIANTS HAD TO BE REWRITTEN, AND NEITHER COULD BE DELETED.**
    Both read `all === primary + secondary` — once on row count and total,
    once on the day figure — and both **fail on correct code** the moment a
    card and a tier differ, because the two narrow cards now overlap by one
    song. The property they were really guarding is about **tiers**, not
    cards, so each is asked of the tiers on the `all` card instead:
    - every target sits in exactly one tier (the original "counted twice or
      dropped" guard, now stated where it is still true);
    - the combined card lists every target exactly once;
    - **each narrow card is its tier PLUS exactly the declared passes** — new,
      and the one that makes a stray pass or a filter that stopped honouring
      `tier` visible, which the `all` check cannot see because `all` would
      still be right;
    - **no pass names a scope that does not exist.** A typo in `cardScopes`
      matches nothing, the song keeps its tier, and the card looks exactly as
      it did before anyone edited anything — a free-text key failing
      invisibly, which this file records more than once.
  - Rendered in both orientations and both scopes before shipping, per this
    file's own rule: seven rows clear every gutter at 1200×675 and 1080×1080,
    and `TOXIC TILL THE END` still fits.
- **The tiers are a DISPLAY decision and the server does not know about them.**
  `api/streams.js` fetches, caches and canary-gates every track identically, so
  moving a song between tiers changes nothing but the page.
- **Three files carry the per-target id** and a target missing from one fails
  silently in its own way: `index.html` `SPOTIFY_TRACKS` (the cards, generated
  from it — not hand-written markup any more), `api/streams.js` `TRACKS` (no
  entry → the card reads "Loading…" for ever), `api/artwork.js` `TRACKS` (no
  entry → the share card draws a blank sleeve). `test_targets.mjs` compares all
  three and checks the ids MATCH, not merely that each id is present — a typo
  gives a card a real, live, wrong number.
- **The cost doubled with the list.** Each fan-out and each cron/force sweep is
  one RapidAPI request per track, so 8 rather than 4 against 30 keys that
  already exhaust on busy afternoons. The canary gate is what keeps the
  *waiting* phase at one request however long this list gets.
- **`test_wrapped_art.mjs` compares artwork against the UNION** of the badge
  TRACKS list and SPOTIFY_TRACKS. It used to compare against the badge list
  alone and would now demand that artwork.js drop the four target-only
  entries — whose absence is a blank sleeve.

---

## Girl group catalogues — upcoming re-seeds

The group catalogues in `data/group_catalogs/` are **pinned**. `fetch_group_streams.py`
sums exactly the ids in those files and nothing adds to them on its own — that is
what keeps all seven groups on kworb's scope so their totals stay comparable, and
it is also why a new release is worth **zero** to a group's total until the
catalogue is re-seeded. There is no auto-discovery for groups (unlike
`fetch_artist_streams.py`, which does discover for BLACKPINK and the members).

**When kworb lists the album, re-seed that group** — do not hand-edit the JSON:

```
Seed group catalogs from kworb  (seed-group-catalogs.yml)
  only:  TWICE        ← or ILLIT
  write: 1
```

It re-reads kworb's id list, re-fetches every track itself, and checks the two
sums agree, so the catalogue stays *defined by* kworb rather than drifting into a
hand-maintained list. Re-seeding **before** kworb lists the album just reproduces
the current list; re-seeding while kworb is mid-update can pin a partial one.

**The streams are recorded in the meantime.** `data/group_watchlist.json` lists
ids to **record but not count**: `fetch_group_streams.py` fetches them each day
and writes their per-track rows to `group_track_daily_stats` with
`counted = false`, so the ramp from release day survives even though kworb has
not listed the album. They are kept out of the group total, out of
`history.json` / `history.csv`, out of the unchanged-ratio that decides whether
Spotify is mid-publish, and out of `last_tracks.json` — a watch track cannot
move a group's number, delay a publish decision or alter a delta. Their baseline
is its own file, `data/group_streams/last_watch.json`.

`counted` is **derived every run**, not declared: a watch id that is also in the
catalogue is ignored by the watchlist and written `counted = true` through the
normal path. So a re-seed flips the flag by itself and the watchlist entries
become harmless no-ops — removing them afterwards is tidying, not maintenance.
Both albums' tracks are already on it.

Unlike the counted path, a watch track whose fetch fails is **not** carried
forward: last-known values exist to stop a TOTAL from shortening, and a watch
track is in no total, so a skipped day leaves an honest gap rather than a day we
did not observe. Its baseline survives the gap, so the next real reading's delta
spans it correctly.

Verified 2026-10-04 via `probe-album.yml` — **0/26 and 0/4 counted today**:

### TWICE — `<THIS IS FOR> WORLD TOUR FINALE in SEOUL - LIVE` · 2026-10-16
Album `3HSgUtzlySkMA6JP288qO2` · 26 tracks, **all "- Live"**. A concert album, not
26 new songs: these are live re-recordings of tracks already in the catalogue, so
expect a far smaller bump than the track count suggests. Not double counting —
separate recordings with their own ids and their own streams, and kworb lists
them under TWICE — but it does mean part of TWICE's growth will be the same songs
performed live.

| # | Track ID | # | Track ID |
|---|---|---|---|
| 1 THIS IS FOR | `2ceQRBraJi6gZmjZpmyhKN` | 14 RIGHT HAND GIRL | `0sZuNgSByTNKzrNL1FuNbj` |
| 2 Strategy | `4jpntrHXRdZIXtqohpndgh` | 15 TT | `6Aax6FMEpCPiJCwuNAtYMt` |
| 3 MAKE ME GO | `4HSr3bZy3Q4mZpEI7JGJdT` | 16 Heart Shaker | `44pR0DMTyZHcSJ9jbT8yLY` |
| 4 SET ME FREE | `3a9s37U2Zs3ItuBLo06Z0I` | 17 Like OOH-AHH | `6DpLRqbD1aWdNIsMe9ai86` |
| 5 I CAN'T STOP ME | `1I5R1HS197HHVoEqovHgwy` | 18 YES or YES | `7JEsqWx0N9qSm3fd2lcDFD` |
| 6 OPTIONS | `2lN2w6dfjbf9rFNcFe9zEN` | 19 Dance The Night Away | `3Ld57MSsltgFgRmYGBsGpo` |
| 7 MOONLIGHT SUNRISE | `7LhevkEVe3dirzHctzR1vL` | 20 What is Love? | `4DwM3fExM73lpmjfyz2IyV` |
| 8 MARS | `4At34q0W9owV0ayMmMajaW` | 21 CHEER UP | `4VDT4dDuYFbFbn7bWonwJj` |
| 9 I GOT YOU | `2OQ3MA8CungsPYzc3q6XZ7` | 22 Feel Special | `0j9XnlwDGRHE1p50ZPHjJG` |
| 10 Talk that Talk | `4Jf9zO2El061h6hF1QghaF` | 23 ONE SPARK | `4OtuQ99K6pP6lWP6gbXHSO` |
| 11 Gone | `733diFQudsyhS1s1cQbI8W` | 24 DAT AHH DAT OOH | `7DB1FoScLHd08C8GqTAN6a` |
| 12 FIREWORK | `6BQWMrVdSJXyTg4xxdscOe` | 25 BATTITUDE | `3NyO0F4voTPzp1bp4nq45I` |
| 13 HELL IN HEAVEN | `7fuAygVwUwrrG4nmlDpglg` | 26 THIS IS FOR ONCE… | `2m8JfLyuj3DsKs9roXJp8J` |

### ILLIT — `BREAK EVEN` · 2026-10-26
Album `4xYpXVSKqRTsL3ucRd8EMM` · 4 tracks. A genuine new EP, and proportionally the
bigger of the two: ILLIT's catalogue is only 64 tracks, and ILLIT is the group the
Road to 1B board leads with (Magnetic).

| Track | Spotify ID |
|-------|-----------|
| Super in Love | `6CpYN9MxjHzzvcn71aQdMD` |
| More | `6oTEeofndrgN1q7et4xypc` |
| You're Under Arrest | `0pMoUGdpD8nupNP1mSdZUn` |
| Pop | `1mre3HoVD50XwY02NvxKZZ` |

**Reading the numbers before a re-seed.** `probe-track-playcount.yml` takes these
ids and prints each track's play_count, its credited artists, whether a pinned
catalogue counts it, and — with `kworb_artist` set — whether kworb lists it. That
last field is the re-seed trigger. `probe-album.yml` does the same per album.

**A separate case, same mechanism — now resolved.** TWICE's *Bye Bye Inhibitions*
(`0uI8zAUhinOJDIfWYam8lX`, Alok × NAYEON × TWICE) was TWICE-credited but not on
kworb as of 2026-10-04, so it was correctly uncounted and sat on the watchlist.
**kworb began listing it on 2026-10-05** and TWICE was re-seeded: 329 tracks → 330.

It carries kworb's leading `*`, which marks a track the artist only *features*
on — and **a `*` track is still inside kworb's total.** That is not an assumption:
the seeder sums every row it parses and compares against kworb's own summary
figure, and on this re-seed the two matched to the digit (13,051,924,359, 5 of
the 330 rows asterisked). Four `*` tracks were already counted for TWICE before
this one, and every other group has some. So the asterisk is a credit marker,
never a scope filter — do not add a filter for it.

**A re-seed is a level shift and it hides inside a normal delta.** The track
joined with ~780k already on it, and all of that lands in one day's `daily_delta`
as if played that day. `scope_growth()` in `fetch_group_streams.py` now detects a
catalogue that grew since the previous complete day and writes the amount into
the row's `note` ("catalog grew by N track(s); X of the delta is their back
catalogue"). **A span rate across that day must subtract it or start after it** —
same rule as a `merged_with` row. The falling direction was already refused
loudly (the BABYMONSTER re-scope); this is the rising one.

---

## The /girl share cards — THE CARD IS THE BOARD THE READER SELECTED

Reported 2026-12-20 as *"Share board should share the selected board"*, from the
Road to 1B board in **Total days** order. Fixed in `girlgroups.html`
(`_b1BFigures` + `share1BCard`).

- **IT HONOURED THE GROUP FILTER AND THE SORT *ORDER* ALL ALONG, which is what
  made it survive every check.** `share1BCard` filtered by `_bGroup` and sorted
  by `SORTS[_bSort]`, so the right tracks came out in the right sequence — under
  a headline number **hardcoded to days-left**. A board put in "Total days" order
  posted as a days-left ranking that was not in days-left order; "Per day" posted
  the same thing again. The rows were not wrong and the order was not wrong, so
  nothing looked broken.
  - **The page already had the rule and the card did not follow it.** `_bStats`'s
    own comment: *"Each tab is a different question, so each tab leads with its
    own answer. Sorting by one figure and then printing a different one first
    makes the reader hunt for the number the order is based on."* The card is now
    value = the sorted figure, note = the board's second figure.
  - **"Per day" leads with the AVERAGE, not the page's last-observed day, and
    that is deliberate.** `SORTS.daily` ranks on `t.rate` (the span average);
    the page leads with the previous day's delta as an editorial choice. Heading
    a ranking with a figure it was not ranked on is the same fault from the
    other side, so the card takes the average and the caption carries the rest.
- **THE BOARD'S STREAMING DAY IS NOT THE RACE'S, AND THE CARD WAS STAMPED WITH
  THE WRONG ONE.** `_race.asOf` is **kworb's** day (`api/girlgroups.js` line
  ~497, the last day in the group history); `_b.asOf` (~379) is computed from the
  per-track series and *"the per-track board does not come from kworb at all"* —
  this file's own words, in the stale-banner note. The two differ routinely, and
  with the race fetch failed the board card carried no date at all. Now `_b.asOf`.
- **Eight rows headed ROAD TO 1B read as the whole board.** It says `top 8 of 14`
  when there is more behind it; silent when there is not, because a caveat that
  is always there says nothing.
- **A CANVAS CANNOT BE READ AS TEXT, so the test intercepts `fillText`** and
  keeps the strings by ROLE — the value column is the right-aligned 38px run, the
  note the 21px one, the subtitle the centred 24px lines. Indexing into the draw
  order would break on any change to the frame and say nothing about what moved.
  - **A caption-only check would have passed against the broken card.** The
    picture and the caption are built from the same figures by **different code**
    (`figs[0].s` vs `figs.map(f => f.l)`), so each needs its own assertion, and
    the caption's expected text is spelled out in the test rather than derived
    from the card's.
  - **The fixture leads with a DIFFERENT track under each sort.** With one leader
    for all three, a card that ignores the sort entirely still draws the expected
    name and passes.
  - **The font filter had to match on SIZE ALONE.** The canvas re-serialises
    `font`, so the `400`/`700` written into it read back as `normal` (dropped)
    and `bold`; a filter spelled the way the source spells it matched nothing,
    and an empty selection failed every check under it for the wrong reason —
    5 red checks that said nothing about the code.
  - Mutation-tested six ways, every anchor asserted applied exactly once: value
    hardcoded (3 failures), note hardcoded (3), race day restored (3), truncation
    notice dropped (3), caption reverted (3), the sort ignored inside the helper
    (4). `test_girlgroup_cards.mjs` is wired into `page-checks.yml`.

---

## The YouTube milestone crossing card — THE PICTURE AND THE FIGURE WERE COMPETING FOR ONE LINE

Relayed by the owner from a colleague in the team DM, 2026-12-29: *"can u make
the photo bigger? and the '100 million views' at the bottom? like below the mv
info and photo"*. Both done in `drawYtCrossingCard` (`index.html`) — the
single-video card, **not** `drawYtMilestoneCard`, which is the board.

- **THE TWO ASKS LOOKED LIKE A TRADE-OFF AND WERE NOT, AND THAT IS THE WHOLE
  FINDING.** The picture sat BESIDE the headline in landscape, so the
  headline's measure was `RW - thW - 48`: every pixel the picture gained came
  straight out of the figure. Reading the request as "a bigger photo, so a
  smaller headline" was the obvious move and it was wrong. **Stacking them
  removes the competition**, and the landscape headline came out *bigger*:

  | | picture | headline |
  |---|---|---|
  | landscape before | 427×240 | shrunk to **101px** to fit a 593px column |
  | landscape after | 534×300 (**+56% area**) | the full **150px** |
  | square before | 691×389 | 170px |
  | square after | **924×478** (**+60% area**) | 170px |

  The 101 was **measured, not estimated** — `150px` sets "200 MILLION VIEWS"
  and "900 MILLION VIEWS" at 873px against a 593px column, so the shrink-to-fit
  was firing on every card, and nobody had noticed because a 101px headline is
  still enormous.
- **IN SQUARE THE PICTURE NOW SPANS THE FULL CONTENT COLUMN, which is most of
  what "bigger" meant.** It used to stop ~230px short of the title above it and
  the figure below it, so it read as small *relative to the card* however many
  pixels it had. Its height is the leftover, and `drawYtThumb` cover-crops to
  whatever box it is given — so a shallower box is a crop of the middle of the
  frame, never a squashed frame. Below ~62% of a true 16:9 depth it keeps the
  aspect and hands the width back instead, centred.
- **LANDSCAPE CANNOT STACK ALL THREE and does not pretend to.** A full-width
  16:9 picture there is 600px tall in a 487px band. So the name sits BESIDE the
  picture and only the figure goes underneath. `test_yt_cards.mjs` holds each
  shape to its own arrangement; asserting the square's stack of both is a check
  that **fails on correct code**, which it did on the first run.
- **MEASURED TOP-DOWN, AND THE PICTURE TAKES WHAT IS LEFT.** Nothing in the
  layout is a fraction of the card any more: the headline's height follows the
  words it is given, the name block's follows the title, and the picture
  absorbs the remainder. The old `H * 0.36` and `RW * 0.40` are exactly the
  shape of constant this file records the targets card getting wrong three
  times — a number measured correctly once, written down, and then outliving
  the type sizes it was taken from.
- **THE TEST IS GEOMETRIC BECAUSE THERE IS NO MARKUP.** It is all one canvas,
  so "the figure is below the picture" and "the picture spans the column" are
  facts about the numbers handed to `fillText` and `drawYtThumb`. It intercepts
  both, measures each string's box **in the font and alignment active at the
  time**, and checks the order, the picture's share of the column, that nothing
  prints through the picture or through another string, and that the figure
  clears the foot.
  - **The fixture uses "900 MILLION VIEWS" on purpose** — the widest string
    this card can set. On "2 BILLION VIEWS" (733px at 150) the old column was
    only just too narrow, so the width check would have passed without ever
    testing the thing it exists for.
  - **THE NO-PICTURE CARD IS THE ONE THAT BREAKS SILENTLY.** Not every video
    has a maxres and a reader can be offline; the layout is conditioned on
    `hasPic` at six separate points, and a card that reserved the picture's
    band anyway would simply look top-heavy with nothing in any log. Asserted
    separately in both shapes.
- Mutation-tested six ways, each anchor asserted applied exactly once and
  `index.html` md5-verified back afterwards: the figure put back above the
  picture (**3** failures), the square picture back to a fraction of the column
  (1), the landscape picture back to `RW * 0.40` (1), the headline boxed into
  the column beside the picture again (1), the picture's band reserved with no
  picture (1), and the headline's baseline made a constant again (**6**, which
  reproduces the "HAS PASSED printed through 2 BILLION VIEWS" fault this card
  already had once).
- **`test_youtube_views_page.mjs` is RED and it is not this** — a filter-chip
  check that counts `↑ Share board` as an artist chip. Confirmed pre-existing
  by stashing `index.html` and re-running. Not fixed.

- **AND IT STILL READ AS UNCHANGED, BECAUSE AT 1200×675 THE ASK IS
  ARITHMETICALLY IMPOSSIBLE.** Reported the same day over a screenshot of the
  landscape card: *"I still see like this"*. It WAS the new card — measured off
  their own screenshot, the picture was ~525×300 against the old 427×240, sat
  at the top of the band rather than floating centred, and the headline ran at
  its full 150px. The change was simply too small to see, and the reason is a
  budget, not a taste call: the band between the eyebrow and the foot is
  **487px**, the name costs 94 and the figure 140, so a picture stacked between
  them gets **177px** — and 177px across a 1068-wide column is a **6:1
  letterbox**. The beside layout gives 300. **Stacking inside 16:9 is strictly
  worse, which is why the first fix left landscape beside the name.**
  - **THE FULL-BLEED VERSION WAS BUILT AND REJECTED BY ITS OWN RENDER.**
    Letting the picture ignore the content box and run edge to edge off the top
    buys the height back (1200×287, **+115%** area) and was the obvious escape.
    Rendered against a stand-in with four heads where a group shot puts them,
    it **cut all four faces in half** and the eyebrow's scrim dimmed what was
    left. A 42%-of-frame crop is not a tuning problem. **The arithmetic
    predicted a letterbox; only the render showed what the letterbox contained.**
  - **SO THE CARD GOT DEEPER: `CARD_LANDSCAPE_H = { ytcross: 900 }`.** At
    1200×900 the leftover is **402px**, the picture spans the whole column at
    **1068×402 — 168% more picture than before** — the trim is a mild 2.66:1 off
    the top and bottom of frame with the members intact, and the figure keeps
    its full 150px underneath. That is the colleague's ask, exactly.
    **The cost is the shape: this card is 4:3, not 16:9 like every other
    landscape card here.** That is a posting decision, not a drawing one, so it
    lives in a one-line map.
  - **THE ARRANGEMENT NOW KEYS ON THE ROOM, NOT ON `landscape`.** Stack only
    when the leftover clears **62% of a true 16:9 depth**, i.e. when the picture
    can actually span the column. Put the map back to 675 and the drawer
    returns to the beside layout by itself. **The margin matters and a looser
    rule was tried first**: *"stack whenever stacking yields a wider picture"*
    passes at 1200×800 by 3px, and the render is a 537px picture floating in
    the middle — no bigger than beside and visibly worse.
  - **TWO MUTATIONS PASSED AGAINST BROKEN CODE, AND THEY ARE THE HALF-WIRED
    ONES.** The geometry section builds its own canvas and asks the drawer
    directly, so leaving **either** sizing site (`setCardFormat`, the ▭/□
    toggle that re-enters on every tap; or `ytOpenOverlay`) hardcoded at 675
    failed **nothing**. It proves the drawer adapts to the canvas it is given
    and says nothing about the canvas the product gives it. Both routes are
    driven directly now, and the **board** card is asserted to keep its own
    depth — a depth meant for one card type and applied to all of them is the
    other way to get this wrong, and from the crossing card's side it looks
    identical.
  - **`shallow` (1200×675) is a permanent test case**, not a leftover: the rule
    is *"stack only when the picture can span the column"*, and a suite that
    only ever renders deep cards cannot tell that apart from *"always stack"*.
  - Mutation-tested six ways, `index.html` md5-verified back after each: depth
    reverted (4 failures), toggle hardcoded (2), opener hardcoded (2),
    arrangement keyed on orientation again (3), width floor removed (2),
    stacked picture no longer spanning the column (3).

---

## How far back the per-fan history goes (for a Wrapped, or anything dated)

Measured 2026-12-05 with `probe-wrapped-coverage.yml` (read-only; aggregates
only — it reads a table of individuals' listening, so it prints counts and
dates and never a username or one fan's figures, and pins
`default_transaction_read_only=on` so a stray write is refused by Postgres
rather than by good intentions).

**WE HOLD MORE HISTORY THAN THE FIRST TWO READINGS OF THIS SECTION SAID.**
Asked *"we do have a history no?"* on 2026-12-05, and the answer needed the
whole table list rather than the three tables that had been opened. Both
earlier claims here were wrong:

- **"The project started 2026-06-30"** was the earliest *linked account*.
  `profiles` begins **2026-06-01** and `global_stream_snapshots` **2026-05-31**.
- **"Nothing covers the six weeks between"** is false. **`user_stamps` is
  per-fan, per-day, keyed by TRACK ID, and begins 2026-06-03** — 4,265 rows,
  still written today. It records a *stamp* and its `mult`, not a play count,
  so it answers *which fan touched which song on which day* (days active,
  streaks, which songs) for the **whole project**, including the gap.
  Per-song **play counts** are what starts 2026-08-13.

Every history table we own, as measured:

| table | date column | rows | from → to |
|---|---|---|---|
| `global_stream_snapshots` | date | 38 | 2026-05-31 → 07-08 |
| `profiles` | created_at | 553 | 2026-06-01 → 12-04 |
| **`user_stamps`** | **day_key** | **4,265** | **2026-06-03 → 12-05** |
| `linked_accounts` | created_at | 434 | 2026-06-30 → 12-04 |
| `artist_daily_stats` | date | 703 | 2026-07-14 → 12-03 |
| `track_daily_stats` | date | 30,777 | 2026-07-16 → 12-03 |
| `chart_positions` | created_at | 12,731 | 2026-07-23 → 12-05 |
| `extension_scrobbles` | created_at | 246,359 | 2026-08-09 → 12-05 |
| `user_daily_counts` | day_key | 15,495 | 2026-08-13 → 12-05 |
| `group_track_daily_stats` | date | 79,452 | 2026-09-04 → 12-03 |
| `youtube_video_daily_stats` | date | 9,176 | 2026-10-04 → 12-04 |

**The lesson, which is the third time in this file:** a gap reported from the
tables one happens to have open is a statement about one's own reading, not
about the data. Enumerate before concluding absence.

**PER-SONG PLAY COUNTS PER FAN START 2026-08-13**, and that is the only claim
the earlier readings got right.

| | |
|---|---|
| first `linked_accounts.created_at` | **2026-06-30** |
| `user_daily_counts` earliest → latest | **2026-08-13** → 2026-12-05 |
| `extension_scrobbles` earliest | **2026-08-09** (4,649 rows before 08-13) |
| daily leaderboard archive earliest | **2026-11-18** (17 days) |
| linked accounts | 434, of which **286 joined before 08-13** |
| fans with daily rows | 180 (board holds 213) |

- **An all-time figure has NO DATES INSIDE IT, and that is Last.fm's API, not
  our import.** `track.getInfo` and `artist.getInfo` each return
  `userplaycount` as a single integer. `bu_lfm_cache_v1` stores exactly that:
  `t` (per-song all-time), `ap` (artist plays), `pc` (whole library), plus the
  current day/week buckets and two timestamps that are about *reads*, not
  plays (`ts`, `tFull`). There was never a "when" to import. The only dated
  method is `user.getRecentTracks`, which we read for the current day and week
  and never archived — and which is Pro-gated as of 2026-12-01 anyway, so the
  archaeology is impossible as well as enormous (200 scrobbles a page; a 50k-play
  fan is 250 requests, against a key budget of ~4.8 calls per fan per run).
- **"WHY IS IT IMPOSSIBLE TO RECOVER?" — IT IS NOT, AND SAYING SO WAS WRONG.**
  Challenged 2026-12-05, measured by `probe-backfill-june.yml`, run
  `47481673158`. The dates are not in anything **we** stored; the plays are
  still at the sources, and every source takes a **time-bounded** query.
  - **Stats.fm returns INDIVIDUAL PLAYS WITH TIMESTAMPS for the gap window,
    today, with no Last.fm key.** `GET /users/{id}/streams?after=&before=` over
    30 Jun → 12 Aug answered **HTTP 200** with 50 items carrying `endTime`,
    `trackId`, `trackName`, `playedMs` — and dates inside the window. The
    windowed `top/tracks` works for a five-month-old span too (8,177 streams).
    So for the ~44 Stats.fm rows the six weeks are **recoverable in full,
    day by day**, not merely as a total.
  - **Last.fm is blocked today, not permanently, and the job is far smaller
    than I claimed.** `user.getRecentTracks` takes `from`/`to` UNIX bounds, so
    a backfill asks for the six weeks and nothing else — a fan with ~1,500
    plays in that span is ~8 pages, not the 250 quoted above for pulling a
    whole history. The only blocker is the Pro gate (error 33), an external
    condition that can lift.
  - **ListenBrainz keeps full listen history with timestamps, free and
    ungated** — 4 of 213 rows, but not blocked either.
  - **Genuinely unrecoverable:** only a fan with no source that retains
    history, and even they have a `user_stamps` trail from 2026-06-03. The
    extension cannot help — `extension_scrobbles` begins 08-09 because the
    extension did not exist before it.
  - **STILL UNPROVEN, so do not quote it as done:** the sample came back
    newest-first and its 50 items all landed on 2026-08-11, the late end of
    the window. That the pagination reaches all the way back to 30 June is
    *expected* and *not yet measured*. Walk it before promising a fan the
    whole six weeks.
- **So "since our project started" is true of the TOTALS and, until a backfill
  runs, false of anything day-by-day.** Totals reach back past the project to each fan's whole
  listening history; a best day, a streak or a month-by-month shape starts
  mid-August and silently omits the launch weeks. Label the two differently or
  the page overstates its window exactly as calling it "2026" would have.
- **A per-track column only exists from the release it was added for**, so
  per-song depth varies: `jump`/`shutdown`/`ddududu`/`go`/`ltal` from 08-13,
  `fallenangel`/`heaven` 08-28, `click`/`sawadika` 09-04, `newtrick` 09-17,
  `addicted` 11-04, `sth` 11-06, `lwm` 11-18, `powertrip` 11-19, `sunshowers`
  11-20, `ccety` 12-04. **A flat "your top song" ranking hands the crown to
  JUMP for everyone forever** — 115 days of accumulation against Sun Showers'
  15. Rank by a per-day-available rate, or say "most played since release".
- **Coverage is NOT thinning under the Pro gate**, which the probe itself
  predicted it would: November and December both carry 172 fans, because the
  other scrobblers still work and the client posts its own scores on a visit.
  The wrong prediction was removed from the file rather than left to have the
  next reader blame the outage for a quiet month.
- **`day_key` is the UTC day.** Its schema comment said "2am-Rome aligned"
  until 2026-12-05 — true before the DST fix, wrong after it, and exactly the
  stale local-hour annotation this file warns is how the day-boundary bug
  returns. Anything bucketing these rows by day inherits the boundary from
  that comment, so it was corrected at the column.

---

## SPOTIFY MERGED THE LIVE AND JAPANESE VERSIONS ON 2026-08-17 — and /streams has not been checked

Found while building the Wrapped's album chart and **still unexamined
everywhere else**, which is why it is filed here rather than with that
feature. Anything that sums per-track catalogue figures across 17 August is
suspect until looked at; `/streams` is the obvious candidate and nobody has
looked.

What happened, from `track_daily_stats`:

```
DDU-DU DDU-DU - Japanese Version    81,173,637 ─┐
DDU-DU DDU-DU                      885,183,825 ─┴→ both now 966,568,879
```

Spotify **summed** them. `Kill This Love - Live` sat at 13,510,581 gaining
~2,900 a day and became **1,072,665,392 overnight** — a one-day delta of 1.06
billion.

- **THE SIGNATURE IS EXACT**, and it is the one this file already defines for
  `group_track_daily_stats.merged_with`: every id in a merged group returns
  the **identical** count. `Lovesick Girls - Live` and `- JP Ver.` both read
  760,323,599; `BOOMBAYAH` and `- Japanese Version` both 822,017,955.
  Independent recordings do not collide on nine digits.
- **A MERGE SUMS, IT DOES NOT DESTROY, so dropping both sides is wrong** —
  that was tried and it removed THE ALBUM from the chart entirely, taking How
  You Like That, Lovesick Girls and Pretty Savage with it. The plays are real
  and belong to the studio song.
- **The arithmetic that is right:** a group gained *(what it reports now) −
  (what its members held between them before)*, credited to the member that
  already had the most streams — the canonical recording, whose album is
  where the song lives. That nets the absorbed back catalogue out and counts
  the group once. A naive span over the merge day hands the studio song the
  live cut's entire history as if it were a month of listening.
- **A SPAN ACROSS A MERGE DAY IS WRONG BY THE SIZE OF THE ABSORBED TRACK**,
  which for DDU-DU DDU-DU is 81 million. Any rate, projection or
  "gained this period" figure computed over 17 August inherits that.

## THE WRAPPED REPORTS SCROBBLES, NOT SPOTIFY — decided 2026-12-05

> *"everything should be based on scrobbles, not on spotify data. that's the
> whole point of it being a blinks united wrapped, not a spotify wrapped: is
> what we did."*

The artist and album sections that read `artist_daily_stats` and
`track_daily_stats` were **removed**, along with `artistSpans()`,
`albumSpans()` and their story slides. Two reasons, and the second is the
stronger one:

- **They caused nearly every misreading this page produced.** A 191,450,381
  sitting beside a 1,279,235 community total drew "so these are the most
  streamed?", then "so basically now it's % of my scrobbles?". Each was
  answered with a bigger label — a caveat, then a heading tag, then a named
  denominator — and the labels kept losing. A number three orders of
  magnitude out of scale with the page around it cannot be captioned into
  place.
- **Scoped to six months, a catalogue total reads as WRONG, not partial.**
  BORN PINK gained 102M in the window against a lifetime 3.58B, and 102M is
  the figure the page showed. There is no wording that makes that look like
  anything but an error.

`wrRankRows` and `wrAlbumCards` are kept, uncalled, for the scrobble-based
sections that are waiting on Last.fm. **Do not point either back at
catalogue data**; `test_wrapped_artists.mjs` §2 fails if `api/wrapped.js`
reads a catalogue table again, and the renderers carry the warning inline.

## THE WRAPPED'S ARTIST AND ALBUM CHARTS — BUILT 2026-12-29

Owed the page since 2026-12-05 and waiting on a source. `index.html` had the
renderers, the ALL SONGS / CAMPAIGN toggle, the dedup note and an honest
"coming soon" card the whole time; `api/wrapped.js` carried the exact payload
shape **as a comment** and computed none of it. Pro went live and the route
turned out far cheaper than the one everybody assumed.

- **`user.getWeeklyArtistChart` / `getWeeklyAlbumChart` / `getWeeklyTrackChart`
  TAKE AN ARBITRARY `from`/`to` AND HONOUR IT.** This is the finding the whole
  build rests on. Measured three ways rather than trusted, because a range that
  is *ignored* and one that is *snapped to Last.fm's own chart week* both look
  like a correct answer in a single figure:

  | span asked for | albums | plays |
  |---|---|---|
  | one day | 0 | 0 |
  | one month | 103 | 13,000 |
  | six months | 503 | **78,630** |

  Three increasing totals. An ignored range returns the same figure three times.
  - **So each fan's own window costs THREE CALLS.** `probe-lastfm-history.yml`
    sized the alternative: one account reports **388,619 plays all time** and
    **28,251 in June alone**, so paging `getRecentTracks` is ~900 requests for
    that fan and tens of thousands across the board, against a key the live site
    shares. Verified live: one account, 3 calls, 1,554 chart rows.
  - **`getTopArtists`/`getTopAlbums` are cheaper still and were REFUSED**, for a
    reason worth keeping: their `period` takes only preset spans relative to
    TODAY, and the per-fan window starts the day that fan LINKED. A preset would
    hand a November joiner five months of pre-link listening.
  - **A preset period is also not reproducible after the fact**, since it keeps
    moving — its own argument for storing whatever a capture returns.

- **ALBUM COVERAGE IS 100%, measured, and the caveat is load-bearing.** 400
  sampled plays, every one carrying `album.#text`, 271 also carrying an album
  mbid. **Coverage is a property of the CLIENTS a fan scrobbles with**, so it
  varies per fan and this figure does not transfer — re-run across a few handles
  before quoting a board number. The likely failure was present-but-blank, which
  is why the probe reports a percentage and never a yes/no.

- **CAPTURED ONCE INTO `wrapped_scrobble_charts`, BECAUSE IT IS NOT RE-DERIVABLE.**
  The direct Last.fm read ends 1 January. `.github/scripts/capture_wrapped_charts.mjs`
  / `capture-wrapped-charts.yml`, dry by default, re-runnable, and **a later run
  is strictly better**: the upsert OVERWRITES and every row carries its own
  window, so re-running with a later `window_to` replaces each figure with one
  covering more of the month.
  - **The overwrite is the opposite of every other write in this repo and is
    deliberate.** A `max()` across two runs with different windows yields a
    figure belonging to the wider one under bounds describing the narrower — a
    number whose own stated span is wrong, which is worse than one that is
    merely smaller.
  - **THE WINDOW TRAVELS WITH EVERY ROW**, because each fan's differs. A count
    with no span attached is this file's single most-repeated failure, and here
    the span is not even the same between two rows of one table.
  - **The credit string is stored exactly as Last.fm sent it and NOTHING is
    attributed at ingest.** Resolving at ingest is why 10,962 extension plays
    needed a one-off `UPDATE`.

- **ATTRIBUTION IS A RULE OVER STRINGS, AND EVERY WAY OF GETTING IT WRONG
  PRODUCES A PLAUSIBLE CHART.** Last.fm credits by STRING; the strings really in
  use, read off a live response: `BLACKPINK`, `JISOO`, `Jennie`, `Lisa`, `Rosé`,
  `Lady Gaga, BLACKPINK`, `Dua Lipa, BLACKPINK`, `BLACKPINK, Selena Gomez`,
  `BLACKPINK, Cardi B`, `LISA, Anitta, Rema, FIFA Sound`,
  `JENNIE, Grand Theft Auto VI`, `Rosé, Bruno Mars`, `JISOO, ZAYN`,
  `ROSÉ, F1 The Album`, `Anyma, LISA` — and `Tame Impala` on its own, which
  counts for **nobody**, exactly as the credited-at-all rule requires.
  - **FOLD CASE AND `LiSA` MERGES INTO LISA.** The Japanese singer's songs sit
    in plenty of BLINK libraries, and this repo has already shipped and reverted
    that exact merge on the Stats.fm side. **DON'T fold case and the rule misses
    members**, because Last.fm writes `JISOO` but `Jennie` and `Lisa`. So:
    segments matched **whole**, case-folded, accent-folded, with `LiSA` named in
    `WR_NOT_OURS` and checked **case-sensitively before anything else**.
  - **Accent-folding is safe where case-folding is not**: `Rosé`/`Rose` is one
    person under two spellings; case can separate two people.
  - **Substring matching catches `Rosewood`, `Rosetta Stone`, `Blackpinkish`,
    `Jennifer`, `Lisandro`** — all asserted as counting for nobody.
  - **THE RESIDUAL IS STATED, NOT HIDDEN:** another artist whose name case-folds
    onto one of ours and is not on that list would be counted. The list is the
    whole of the defence, so a name added to it needs a reason.
  - **An unparsable credit is COUNTED with the plays it cost** (`unparsedCredits`,
    `unparsedPlays`), so a separator nobody anticipated is visible rather than
    silently costing plays.
  - **Two artists are literally named `Jump` and `Go`.** They match nothing and
    count for nobody, which is right — but it is why the campaign matcher checks
    artist AND title.

- **THE CAMPAIGN SIDE OF THE TOGGLE USES `lfmTrackIdFor`, THE CRON'S OWN
  MATCHER**, so the two pages cannot disagree about what a campaign play is.
  That is the whole reason per-track rows are captured: the alternative was a
  map from track id to member, which `test_wrapped_artists.mjs` exists to
  refuse. Here the artist is Last.fm's own credit, i.e. **data**.
  - **STILL NO PER-MEMBER RANKING ON THE CAMPAIGN SIDE.** Those songs are spread
    LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1.
  - **THE MATCHER IS IMPORTED LAZILY AND THE LAZINESS IS NOT A STYLE CHOICE.**
    `api/cron-scrobbles.js` opens with an **unguarded** `const redis =
    Redis.fromEnv()`, which throws on a missing env var, while `api/wrapped.js`
    guards its own in a try/catch *precisely so the page degrades rather than
    500s*. A static import would have turned every section of the Wrapped into
    an error over an env problem unrelated to these two charts. When it cannot
    load, the campaign totals come back **null, not 0** — 0 says nobody played a
    campaign track — and `coverage.campaignMatcherLoaded` says which it is.

- **`complete` DEDUPES; `group + solo` MAY EXCEED IT.** A play credited to the
  group *and* a member counts once in `complete` and in both of the other two.
  The page carries `WR_ART_DEDUP_NOTE` on screen for this.

- **AN ABSENT CAPTURE IS `undefined`, NEVER AN EMPTY ARRAY.** An empty array
  renders a built layout reading "no albums", which is a claim the data never
  made; `undefined` keeps the honest waiting card. A failed read reports its
  reason, so *not captured* can be told from *played nothing*.

- **`CACHE_SHAPE` v12 → v13, and the bump is not optional.** The cache guard
  compares that string, so adding a field without bumping serves every reader a
  payload that merely lacks the new keys — and the page's guards read a missing
  key as "no figures yet". The data would be live, correct and **invisible**,
  which is the cache fault this project has already spent two investigations on.

- **IT SHIPPED COMPUTING THE WHOLE PAGE FROM 0.7% OF ITS DATA, AND EVERY FIGURE
  LOOKED FINE.** `scrobbleCharts` asked for `.limit(200000)`; **PostgREST caps a
  select at 1000 rows and ignores `.limit()` above it**, so the community panel
  was built from exactly 1000 of 146,611 captured rows, with no error anywhere:

  | figure | served | actual |
  |---|---|---|
  | `artists.totals.all.complete` | **23,660** | 2,780,637 |
  | `artists.totals.campaign.complete` | **18** | 2,144,717 |
  | top album | **rosie, 12 plays** | DEADLINE, 561,013 |

  - **THIS CAP HAS DONE IT BEFORE IN THIS REPO** — it made `?overlap=1` report
    *"largely disjoint"* off 1000 extension plays, and this file already says in
    as many words that **the round number was the clue**. It was the clue again,
    and I only caught it because 23,660 was implausible against a capture I had
    just watched write 146,611 rows. **That is luck, not method.**
  - **Fixed two ways.** The community panel reads a **pooled VIEW**
    (`wrapped_scrobble_charts_pooled`), so the grouping happens in Postgres
    instead of pulling 146,611 rows through a 1000-row window; and both reads are
    **paged with `.range()`** and **REFUSE** rather than return short — a
    truncated chart renders as a complete one and gets read as fact.
    `coverage.rows` and `coverage.pagedComplete` are in the payload so nobody has
    to notice that a row count is round.
  - **The view grants `select` to `service_role` ONLY.** A view runs with its
    OWNER's rights and is **not** covered by the underlying table's RLS policy,
    so granting it to `authenticated` would expose every fan's listening to any
    signed-in reader. That is the trap, and it is why that line is narrow.
  - **The SQL filter is a loose superset and the strict rule stays in JS.**
    `ilike` on each member's own name, which **cannot drop a row the rule would
    count** — every string `wrCreditedTo` can match contains one of those names
    by construction. Asserted over the rule's own key set, and mutation-tested by
    removing one and watching `rose` come back uncovered.

- **THE UNPARSED COUNTER CRIED WOLF AT 362, THEN EARNED ITS KEEP.** It used
  `.includes()`, so every over-match the loose SQL filter lets through
  (`Rosewood`, `Rosalía`, `Lisandro`) was reported as a credit the rule had
  **missed** — a number that would have sent the next reader after a separator
  bug that did not exist. Whole-word now.
  - **Then it named what it was missing, and three of the four causes were not
    the one I had guessed.** `chartCoverage.unparsedTop` on live data:
    `BLACKPINK • Recommended for you` **284** · `LISA • Recommended for you`
    **200** · `JISOO X ZAYN` **160** · `지수(JISOO)` **152**. Only the last was
    the parenthetical I had hypothesised; the bullet is a **Spotify UI artefact
    scrobbled as the artist** (already on this file's record as
    `'ROSÉ • Recommended for you'` in a `newtrick` `also:` entry), and ` X ` is a
    separator nobody had considered. Adding `•`, `·`, ` x `, `( )`, `[ ]`, `/`
    and `|` took it to **158 credits / 602 plays (0.02%)**.
  - **A COUNT CANNOT SAY WHAT IT MISSED.** Acting on 294 meant guessing a
    separator; naming the heaviest ten turned it into four facts in one probe.
  - **What is left is a FLOOR, not a to-do.** The heaviest residual is
    `Rose Villain` — an Italian rapper whose name genuinely contains "Rose" as a
    whole word and who genuinely should not count. A name-based counter cannot
    tell her from a missed separator, so **expect a nonzero reading forever** and
    judge it by whether `unparsedTop` names anything of ours.

- `test_wrapped_charts.mjs`, 77 checks, wired into `page-checks.yml`,
  mutation-tested **fifteen** ways: the `LiSA` guard removed; the guard
  case-folded; the guard "tidied" so both sides normalise and `Lisa` is excluded
  too; substring matching; `complete` summed from group+solo; the campaign
  filter dropped; an unparsable credit vanishing; an absent capture returning
  empty arrays; the matcher made a static import again; the truncation refusal
  removed; one unpaged select restored (the shipped bug); the community panel
  pointed back at the table; a member name dropped from the SQL superset; the
  unparsed counter back to substring matching; and the separator set narrowed.
  - **One fixture went stale by the code getting better**: §9's unparsable
    credit was `Somebody//JENNIE` until the counter named `/` as a real
    separator. It is a tilde now, with the reason beside it — a deliberately
    unhandled case is the point there, not a realistic one.

## THE WRAPPED'S PICTURES — THE RENDERERS WERE READY AND NOTHING EVER FED THEM

Asked for as *"Can we put pics?"*, 2026-12-29, over a screenshot of the member
ranking and twelve album cards, all of them text on a dark rectangle.
`.wr-album img` was styled, `wrAlbumCards` already rendered `a.art`, and the
server never set it. **A card with no `<img>` is exactly what a card for an
album with no cover looks like**, which is why it had sat like that since the
charts shipped and nothing anywhere said so.

- **THE COVERS WERE ALREADY IN OUR OWN DATABASE, which is what made this
  cheap.** `fetch_artist_streams.py` has written the largest Spotify album
  image into `artist_tracks.album_art_url` every day since that column was
  added, and nothing had ever read it back. Measured BEFORE writing any of it
  (`supabase/2026_12_probe_album_art.sql`, read-only): **69 of 69 catalogue
  albums carry a cover, 0 track rows without**, and **27 of the chart's top 30
  resolve** from them — no key, no token, no rate limit, no external call.
  - **The join is between two naming worlds.** The chart's album names come
    from **Last.fm** (what a fan's scrobbler reported); the covers from
    **Spotify**. That is the axis this repo has its worst record on (Power
    Trip 46% short, the `LiSA` casing, DDU‐DU's look-alike hyphen), so it was
    measured rather than assumed.
  - **A RATE IS NOT THE ANSWER ON ITS OWN, and that is why the probe weights
    by plays and names the misses.** A chart is read from the top: one miss at
    rank 1 matters and twenty at the tail do not.
- **THE MISSES ARE A SHAPE, NOT A TAIL — AND THE BIGGEST WAS AT RANK 2.**
  `artist_tracks` is unique on `(artist, name)` and auto-discovery folds a song
  re-released under a new id into the row it already has, so **JUMP's row
  carries `album = DEADLINE` and there is no "JUMP" album row at all**, while
  fans scrobbled the JUMP single — 293,695 plays, second on the whole chart.
  `APT.` is the same shape. So "the long tail goes blank" was never the trade
  on offer, and a fallback was worth building.
  - **Both candidate fallbacks were tested from a runner before one was
    picked** (iTunes is refused by the session proxy; `probe-page.yml`'s `url:`
    input is how to reach it). iTunes `entity=album` returns `JUMP - Single`
    and `APT. - Single`; Last.fm `album.getInfo` also answers with a real image.
    **iTunes wins on two grounds**: 600×600 against 300×300, and it is not
    Pro-gated, so it outlives the key this project stops using on 1 January.
  - **MATCHED ON BOTH NAMES, NEVER ON `results[0]`.** The live answer to
    "Rose APT." is `APT. (Minecraft Note Blocks) - Single` **first** and a
    knockoff `ROSE APT - Single` third. Equality after dropping a
    `- Single`/`- EP` suffix refuses both; failing to match costs a blank card,
    which is the recoverable direction. A confidently wrong sleeve is worse
    than none because nobody reports it.
- **A LOOSE KEY THAT SEVERAL RELEASES SHARE IS DROPPED, NOT PICKED FROM.**
  `KILL THIS LOVE` and `KILL THIS LOVE (JP Ver.)` collapse onto one loose key
  carrying two different sleeves; choosing either is a coin toss served as an
  answer. The exact map still answers both by name, so the guard costs nothing
  for the albums really on the chart. **The probe had no such guard**, so its
  "71 albums matched loosely" is an upper bound on what tier 2 delivers.
  - The shipped loose rule is the **same regex the probe measured with**, or
    that 71 would be a figure about a rule nobody shipped.
- **THE FIVE FACES COME FROM SPOTIFY oEMBED**, pointed at an artist instead of
  a track — the same no-token trick `api/artwork.js` already uses — returning a
  320px `thumbnail_url`. Verified against the live endpoint rather than assumed
  from the track form. The ids come from `tracked_artists` so there is no second
  hand-written list of the five to forget; `tracked_artists.avatar_url` is NULL
  for all five and nothing populates it, which is why oEmbed and not that column.
  - **THE LOOK-ALIKE GUARD WAS MISSING THERE AND THE TEST CAUGHT IT, NOT
    REVIEW.** `wrNorm` folds case, so a row named `LiSA` resolves to LISA and
    would have put the Japanese singer's photograph on LISA's row — the merge
    this file records shipping and reverting on the Stats.fm side. The check is
    case-**sensitive**, because case is the only thing separating two people.
  - **A REMEMBERED MISS IS `''` AND "NEVER ASKED" IS ABSENT**, and collapsing
    them with a truthiness test makes the negative TTL do nothing: every
    not-found cover would be re-asked on every uncached render. The faces
    cache needed a separate `known` flag for exactly this; the album cache
    tests `typeof c === 'string'` first and only then `|| null`.
- **`CACHE_SHAPE` v13 → v14, AND THIS IS THE EASIEST BUMP IN THE FILE TO
  SKIP.** The new keys are **optional** and the renderers draw the card without
  them, so a stale v13 payload renders a perfectly correct, picture-free page
  for six hours and looks exactly like the change never deployed.
- **`coverage.albumArt` reports the SPLIT, not a total** — `resolved`, `of`,
  `fromCatalogue`, `fromItunes` — because a cover that silently fails looks
  like an album nobody asked about (`api/artwork.js`'s own lesson).
  **`fromItunes` climbing is the signal** that the catalogue has stopped
  carrying a release it used to.
- **LIVE, 2026-12-29: `{"resolved":12,"of":12,"fromCatalogue":11,"fromItunes":1}`,
  `memberFaces: 5`, `shape: "v14"`.** Every card on the community chart has a
  cover, eleven of them free from our own table and **exactly one** from
  iTunes — which is JUMP, the release the measurement predicted would be the
  only miss. The split is the confirmation: a 12/12 with `fromItunes: 12`
  would be the catalogue join having silently stopped working.
  - Both image hosts (`i.scdn.co`, `is1-ssl.mzstatic.com`) were already in
    use by the page and there is no CSP on it, so nothing had to be allowed.
- **Two test files, neither a superset.** `test_wrapped_charts.mjs` §15–§19
  checks the **resolving** (and needed a per-table Supabase mock, since
  answering `artist_tracks` with the chart's rows makes the lookup silently
  find nothing while every assertion still passes); `test_wrapped_page.mjs`
  checks the **drawing**, in a browser, on a deliberately MIXED fixture — one
  album and one member with a picture, the rest without. That mix is the only
  thing that can catch an `<img src="">` drawn for a row that has none, and
  the empty-box check is what keeps `wrRankRows` safe for its other caller,
  the Spotify list, whose rows carry no `art` at all.
  - **The memos had to become resettable from the test**, and the reset is
    written in the harness's appended export rather than in `api/wrapped.js`:
    appended code shares the module scope and can assign to its `let`s, so
    production gains no test-only hook.
  - **A fixture answering every URL the same way cost two red checks on
    correct code.** §19 drives the cover lookup and the face lookup at once,
    and a stub returning `{results:[]}` to both reported "no face" for a
    reason that was the fixture's, not the code's.
  - **The Redis stub had to become a REAL in-memory cache.** One that always
    misses cannot tell a remembered miss from a forgotten one, so the
    property with an actual cost — re-asking iTunes for every blank card on
    every render — would have been untestable.
  - Mutation-tested six ways, every anchor asserted applied exactly once:
    loose tier removed (3 failures), ambiguity guard removed (2), iTunes
    taking `results[0]` (2), the look-alike guard removed from the faces (2),
    the negative cache collapsed to a truthiness test (1), and the face box
    emitted unconditionally in the browser (1, reading `empty=4`).
    - **THE AMBIGUITY MUTATION FAILED NOTHING ON THE FIRST RUN, AND THE
      FIXTURE WAS WHY.** It said `KILL THIS LOVE!`, whose loose key is
      `kill this love!` — it matched nothing by either key and fell through
      to the fallback whether the guard was there or not, so both checks
      passed for the wrong reason. A **bracketed** edition is what actually
      lands on the shared loose key with no exact match of its own. This
      file's own rule — *a fixture that removes the case is worse than no
      fixture* — broken again, and only the mutation found it.

- **ON THE PERSONAL PANEL THE ALBUMS COME BEFORE THE MEMBER; ON THE COMMUNITY
  PANEL THEY DO NOT.** Asked for 2026-12-29 (*"in the user section, the member
  should go after the albums"*) and done as a **markup** reorder in
  `index.html` — the renderer targets both boxes by id, so nothing in
  `wrRenderYou` moved. **The asymmetry is deliberate**: on the community panel
  the member ranking is the fandom's headline, while on a fan's own page the
  albums follow from the song list they have just read. Do not "tidy" the two
  into agreement.
  - **THE FAILURE WORTH CATCHING IS NOT THE ORDER, IT IS A BOX UNDER THE OTHER
    ONE'S HEADING.** Each `<h3>` is a plain sibling of its box, so swapping the
    two headings alone leaves both charts rendering real figures with the album
    chart labelled *"your member of the year"* — a label asserting something
    nobody checked, which is this file's most-repeated fault, and an order
    check passes straight through it. `test_wrapped_page.mjs` §14 asserts
    **both**: albums first (`compareDocumentPosition`) and each box's own
    `previousElementSibling` heading. Mutation-tested two ways, and the second
    is the isolating one — members-first restored fails the order check only
    (1); the headings swapped with the boxes left put fails the heading check
    only (1), reporting `albums="Your member of the year"`.
  - **AND THE HEADING SAID "MEMBER" OVER A RANKING HEADED BY BLACKPINK, WHICH
    IS NOT A MEMBER.** Reported as *"'your most tracked artist' or streamed
    artist sounds better"*, and the better word turned out to be an accuracy
    fix rather than a rewording: `artists.members` lists **BLACKPINK plus the
    four**, so the label was wrong about the answer it sat above.
    `Your member of the year` → **`Your most streamed artist`**, and the
    community panel's `Most played member` → `Most streamed artist` with it,
    so one chart has one name.
    - **The rest of the page was already right and the headings were the odd
      ones out**: the block's own sub-heading reads `By artist`, its empty
      state reads *"No per-artist figures yet"*, and `WR_TEASER_LINES`
      promises **`YOUR TOP ARTIST`** / `THE ARTIST WE PLAYED MOST`. So the
      teaser was promising an artist and the section was delivering a
      "member".
    - **"STREAMED", NOT "TRACKED", AND THE REASON IS LOCAL TO THIS REPO.** A
      *tracked* song here is one the SITE tracks — `TRACKS`, and the waiting
      copy a few lines below the heading says *"one tracked song"* — so "your
      most tracked artist" reads as a fact about us rather than about the fan.
      `streamed` is the page's own word for a scrobble-derived figure
      (`Who streamed the most`, `YOU STREAMED`).
    - **Residual, named rather than smoothed over:** the album heading beside
      it says *scrobbled* while this one says *streamed*, for figures that are
      both scrobbles. The page already uses both words; `scrobbled` is the
      parallel alternative if that ever grates.
    - The test's heading check moved from `/member/i` to `/artist/i` **plus a
      negative on `member`**, so the old label cannot come back quietly. It
      matches the one distinguishing word rather than the whole sentence, so
      the copy can still be reworded without a red run.
- **BOTH CHARTS ARE STORY SLIDES TOO — `wrChartSlides()`, 2026-12-29.** Asked
  for as *"show them in the story mode too"*, and it closes a promise the page
  had been making for weeks: `WR_TEASER_LINES` lists `YOUR TOP ARTIST` /
  `YOUR TOP ALBUMS` (and `THE ARTIST WE PLAYED MOST` / `THE ALBUMS WE PLAYED
  MOST`) with its own comment calling them *"the only lines here that are not
  backed by a built section"* and saying to delete them rather than ship the
  promise. The data exists now, so the slides are the other way out.
  - **ONE BUILDER FOR BOTH STORIES**, pushed after the song collage and before
    the badges — still "what we listened to", which is the ordering reason the
    board-wins slide was moved for.
  - **THE SCOPE CAVEAT IS THE LOAD-BEARING PART.** Every other figure in the
    story is campaign songs only and says so; these two count **every**
    BLACKPINK song scrobbled. Unlabelled they read as campaign figures and look
    absurd beside them — the fault this file already records three times on
    this page. So the caption says *"not only the campaign tracks"* and the
    test fails if it stops.
  - **No per-member campaign ranking and no dedup note.** The first is the
    empty cell `test_wrapped_artists` protects. The second is on the PANEL
    because the panel shows three totals a reader can try to reconcile; a slide
    shows a ranking and no total, so the one caption line buys more as scope.
  - **`key` IS A LABEL FOR FINDING A SLIDE, NEVER FOR DRAWING ONE**, and it had
    to exist before anything else could be tested. §13c found the top-streamers
    slide as *"the first slide with `names`"*, which was unique until the member
    ranking became a names slide too — then three checks silently started
    measuring the artist chart and failed against correct code. Finding it by
    its KICKER would be worse: this file records a kicker rewording pinning
    three checks to the old spelling.
  - **THE TWO REAL BUGS WERE BOTH INVISIBLE IN THE MARKUP AND BOTH CAUGHT BY
    LOOKING AT THE RENDER.** `.wr-s-name span { flex: 1 }` also matched the
    member face, and `flex-basis: 0` beats any width, so **every circle drew as
    a 112×33 ellipse**. Rewriting that as `span:not(.wr-s-face)` fixed it and
    broke the next thing in the same render: the no-face **spacer** is not
    `.wr-s-face`, so it matched, grew, and shoved that row's name right. **An
    exclusion list is a rule somebody must edit every time something new joins
    the row, and it fails silently when nobody does** — the text span carries
    its own class now.
    - **A ROW WITH NO FACE GETS A TRANSPARENT SPACER, which goes further than
      the panel.** `wrRankRows` omits the slot, so that name jumps 44px left
      and the column breaks — visible only in the degraded case, which is one
      oEmbed lookup failing. A spacer shows nothing; an empty circle would show
      a hole; those are different things. It needs the `:has()` rule too, or
      the horizontal fix opens a vertical one.
    - **MUTATION-TESTED, AND THE ELLIPSE NEEDS BOTH HALVES REVERTED.** Putting
      the generic selector back alone fails **nothing** (the face's own
      `flex: 0 0 34px` wins on specificity), and removing that flex alone fails
      nothing (the class no longer collides). Only both together reproduce
      `[[112,33]]` — same shape as the `bu_lfm_dead_v3` finding: **no single
      line reverts this bug.**
    - The checks are **geometric** — the face box is square, and every name
      starts at the same x in a MIXED list. Nothing structural could see
      either; both render from perfectly correct HTML.
  - Mutation-tested ten ways in all, every anchor asserted applied exactly
    once: slides absent from the personal story (2 failures, the half-wired
    case), scope caption dropped (2), empty circle on every row (1), a cover
    `<img>` with no src (2), the catalogue guard dropped (1), the streamers
    slide's `key` removed (9), both gates relaxed to one row (3), the ellipse
    (2), the grown spacer (1), the spacer dropped (1).
  - **A STALE TRIPWIRE WAS RED ON `main` AND WAS BEING CARRIED.**
    `test_wrapped_artists` §4 demanded `wrArtistSection(y.artists,` — the exact
    spelling of the bug fixed hours earlier, where the personal panel read the
    charts off `d.you` and every fan saw a waiting card. It asserts both call
    sites read `d.artists` now, and that they still pass different `whose`
    labels. **A known-red check is how a suite becomes background noise**,
    which this file records costing ten days on `refresh-scrobbles.yml`.

## THE PERSONAL CHARTS READ `d.you` AND THE FIGURES ARE NOT IN IT — fixed 2026-12-29

Reported the day the charts shipped: *"It's not for single users but it's on
for community"*, with a screenshot of two permanent "coming soon" cards above
a full community panel. Exactly right, and it was one binding.

`wrRenderYou()` opens `const y = d.you` and then read the member and album
figures off **`y.artists` / `y.albums`**. The personal payload puts `artists`,
`albums` and `topSongs` at its **TOP LEVEL**, beside `you` rather than inside
it — `api/wrapped.js` even says *"same keys as the community panel"*, which is
true of the position as well as the names. So both were `undefined` for
**every fan**, whatever they had captured, while the identical community cards
read `d.albums` and were right all along.

- **IT WAS NEVER A DATA GAP, AND I EXPLAINED IT AS ONE FIRST.** Asked why, I
  measured the board, found 36 active fans with no Last.fm linked at all, and
  told the owner they were probably one of them. They replied *"On my profile
  i have all scrobbles and yet it still doesn't show"* — and the measurement
  settled it against me: their row holds **1,768 captured rows** across 8
  linked accounts. **A board-wide split is not a measurement of the account in
  front of you**, and the sixth entry in this file about a label asserting a
  cause nobody checked was written by me, about my own answer.
- **The capture and the join were sound and checking them proved nothing about
  the symptom.** 122 captured ids all match a Last.fm-linked fan, 0 orphans,
  250 handles match exactly, 0 case mismatches, service role bypasses RLS and
  the grant is present. Every one of those was worth knowing and none of them
  was the bug, which lived one layer above in the browser.
- **NOTHING IN THE SUITE COULD HAVE CAUGHT IT, and that is the lesson.** Both
  halves were individually correct, the guards fell back honestly, and *"this
  fan has no captured rows"* is a real state that renders identically — so the
  bug was indistinguishable from the feature working. Every existing check
  drove the **community** path and reported on "the Wrapped's charts" as a
  class. **A test that covers one of two paths and names the class is worse
  than no test**, which this file already records costing a month on the four
  title matchers.
- **`test_wrapped_page.mjs` §14 drives the PERSONAL renderer** against a
  payload that HAS the figures and requires them on the page, plus the other
  half — a fan with nothing captured must still get the honest waiting card,
  since a fix that rendered an empty chart would pass every positive check and
  be worse than the bug ("you played no albums" is a claim the data never
  made). M1, the shipped bug restored, fails **4** and reproduces the
  screenshot's text verbatim.
  - **MY FIRST CONTENT CHECK PASSED AGAINST THE BUG.** It looked for
    `BLACKPINK` and `ROS` in the rendered text — and **the waiting card's own
    prose explains the member ranking and names both**, so the check was
    satisfied by the very card it exists to rule out. Only the class check
    failed. It asserts a rendered FIGURE now (`1,768`, `561`), which cannot
    appear in placeholder copy. *Assert the value, not the key*, again.
  - **The fixture's first album objects used `name` and the card rendered
    "undefined 561"** — the key is `album`. A chart drawn from the right
    object with the wrong field names looks populated and says nothing.
  - **EVERY READ IN §14 RETRIES.** The service worker reloads the document on
    `controllerchange` one to two seconds after load, so `page.evaluate`
    throws *"Execution context was destroyed"*, the harness dies with a Node
    stack and **zero `FAIL` lines**, and anything counting failures scores it
    a pass. It is a race: one run was clean and the next crashed with the code
    unchanged. Same trap CLAUDE.md already records for
    `test_chartsfy_library_flag`.
- **STILL TRUE AND SEPARATE: the capture only reads Last.fm.** Of 173
  recently-active fans, 118 have captured rows and 55 do not — **36 of those
  have no Last.fm linked at all** (Stats.fm, Chartsfy or the extension only)
  and 19 have a handle that does not answer. Those 36 need a second source
  (Stats.fm's `top/artists|albums|tracks`, Chartsfy's `library/*`), not a
  render fix, and that work is **not done**.
- **The two waiting cards still say Last.fm's API is "currently paused".**
  That stopped being true when Pro was bought. Not fixed.

---

## The Wrapped's artist rankings — decided 2026-12-05, blocked on Last.fm (SUPERSEDED by the section above)

Agreed with the owner and **not yet built**: it needs per-member play counts
that only a scrobbler has, and Last.fm (182 of 213 fans) is Pro-gated. The
sections exist on the page as honest placeholders. Written down here because
the reasoning is easy to lose and two of these cells are traps.

| | all songs | campaign tracks only |
|---|---|---|
| Complete (BLACKPINK + solos) | yes | yes |
| BLACKPINK only | yes | yes |
| Solos only | yes | yes |
| **Each member** | yes | **NO — deliberately empty** |

- **THE EMPTY CELL IS THE WHOLE POINT. Do not fill it in.** The 21 campaign
  tracks are spread **LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1**, so
  a per-member ranking over them puts ROSÉ last for having one tracked song
  rather than for anything anyone played. Across *groups* of members the
  counts even out enough to survive; member by member they do not. This
  shipped once, as "Your artist of the year" on the personal panel, and was
  removed on 2026-12-05 — `test_wrapped_artists.mjs` is the tripwire against
  it returning, because re-adding it is four obvious-looking lines that
  produce a completely reasonable-looking chart.
- **CREDITED AT ALL = COUNTS.** The owner's rule, 2026-12-05, with the cases
  decided by name so nobody re-litigates them from the artist string:

  | Last.fm credit | counts for |
  |---|---|
  | `JENNIE, Grand Theft Auto VI` (Power Trip) | JENNIE |
  | `Tame Impala, JENNIE` (Dracula **with JENNIE**) | JENNIE |
  | `Tame Impala` (Dracula, the version **without** her) | **nobody** |
  | `ROSÉ, Bruno Mars` | ROSÉ |
  | `LISA, Anitta, Rema, FIFA Sound` | LISA |
  | `Lady Gaga, BLACKPINK` | BLACKPINK |

  Last.fm credits by artist STRING, so each of these is its own artist to the
  API and has to be matched deliberately. `probe-scrobbled-albums.yml` lists
  the live credit strings and their volumes; read it before assuming the set
  is small.
- **THE RULE IS PER RELEASE, NOT PER TITLE, AND THE TWO CASES CUT OPPOSITE
  WAYS.** Clarified by the owner 2026-12-05 after the table above, because
  "credited at all" alone decides neither:
  - **Power Trip ships as TWO releases** — one credited `JENNIE`, one
    credited `JENNIE, Grand Theft Auto VI`. **Both count for JENNIE.** This
    is the same split that made her all-time figure 46% short on the Last.fm
    side (see the `also:` note above): 114,938 plays counted of 210,675, with
    95,737 sitting under the suffixed credit. One title, two credits, both
    hers.
  - **Dracula also exists twice**, and here only ONE counts: the version
    credited with her. Tame Impala's own Dracula is not her record and
    contributes nothing.
  So a release is matched on its CREDIT, never on its title. Matching
  "anything called Dracula" hands her someone else's song; matching only the
  bare `JENNIE` credit loses half of Power Trip. Both failures are silent and
  only one of them looks wrong.
- **At an aggregate level a play counts ONCE.** A track credited to two
  members belongs in both their individual figures and must still contribute
  one play to "solos only" and to the complete ranking. Summing the
  per-member columns to make the aggregate is the error this prevents — the
  same double count as summing merged Spotify ids.
- **"Complete" is BLACKPINK plus solos, deduped**, not the sum of the two
  rows beneath it, for the same reason.

- **THE ARTIST RANKING IS ON ALL SONGS, NEVER ON CAMPAIGN TRACKS.** Confirmed
  by the owner 2026-12-05 in those words — *"that would be too unfair to
  ROSÉ"*. This is the same decision as the empty cell above, stated from the
  other direction, and it is the reason the member sections sit empty rather
  than being filled from data we already hold.

**A PERCENTAGE MUST NAME WHAT IT IS A PERCENTAGE OF.** Two rewrites of one
subtitle, two misreadings, same root cause:

- *"% of the leader"* made the top row read **"100% of the leader"** —
  circular, and a statement about two rows rather than the one it sits under.
- *"% of all plays here"* was then read as **"% of my scrobbles"**, on a list
  of Spotify's WORLDWIDE streams that are neither the reader's plays nor this
  fandom's.

`wrRankRows` now **requires** an `ofWhat` and throws without one, so a new
caller cannot ship a bare number. The Spotify list says *"of the five on
Spotify"* and deliberately avoids the word "plays", which on this page reads
as the fan's own. On a page carrying both our figures and Spotify's, "here"
is not a denominator.

**AND A TOTAL NEEDS IT JUST AS BADLY — two more instances, both in the
story, both reported by the owner from the live page.**

- **A dangling "which".** *"YOU TOPPED THE BOARD / 172 TIMES"* followed by
  *"WHICH IS / 8.81%"*, which reads as 8.81% of first places. It is the fan's
  share of the fandom's plays; the slide was written to follow *"You streamed
  N times"* and the badge, OG, votes and board-wins slides inserted later had
  pushed it eleven slides away from its own referent. A caption that points
  at "the thing before" is a bug waiting on the next insertion — the fix was
  to name the denominator in the slide's own kicker, not just to move it back.
- **An unscoped total.** *"YOU STREAMED / 118,315"* and *"Everything you
  played"* over sixteen covers. Both count **only the campaign songs the site
  tracks**, and both read as a claim about everything the fan listened to all
  year — which makes the figure look absurd to anyone who listens to anything
  else, and is untrue regardless. Every headline figure in the story now says
  "campaign songs", and `test_wrapped_page.mjs` §7h fails if one stops.
  - **The test for it needs a negative lookbehind.** The clarifying copy is
    *"not everything you listened to"*, so a bare search for the offending
    phrase flags the very wording that fixes it.

**The window starts per fan, at the day they linked, not at 2026-06-30.** A
fan who joined in November contributes November onward, because their earlier
plays are not ours to count. The field already exists: `api/leaderboard.js`
stamps a `since` on every linked account (~line 1051), stored once and never
re-set, falling back to `linked_accounts.created_at`, which had been
recording the real link moment all along. Added for the source-overlap work,
reused here.

- **Summing per-fan figures with different start dates is CORRECT for a
  community total** — it is everything we logged — and for each fan's own
  page. It is wrong only for **comparing fans to each other**: a November
  joiner trails a June one on time rather than listening, which is the
  per-day-versus-total trap again. If any of these becomes a fan leaderboard
  rather than an artist ranking, it needs a rate.

**When Last.fm clears, this is a backfill and two numbers, not a new system.**
`user.getRecentTracks` takes `from`/`to`, so it returns DATED plays and
nothing needs a stored baseline: fetch 30 June → 31 December once and count
it however the grid above asks. Roughly 3,600 requests over 182 fans, ~15
minutes at the key's rate — a one-time job, not an ongoing load.

- **Run the backfill BEFORE the ship date, not on it.** The figures need
  checking against something, and the day of is when there is no time to.
- **It also fixes a start-date mismatch that would otherwise ship.** The
  campaign figures currently come from `user_daily_counts`, which begins
  **2026-08-13**; an all-songs figure would begin at each fan's link date.
  Two metrics side by side on different windows is a new instance of the
  label-means-something-else fault this page keeps hitting. A backfill puts
  both on the same footing.
- **Present the campaign number as a SUBSET, not a sibling**: "all BLACKPINK
  songs — N; of which campaign tracks — M (x%)". The percentage is the
  interesting figure, and the phrasing makes the relationship impossible to
  misread.

## The Wrapped's album chart — AN ALBUM IS WHAT THE SPOTIFY CATALOGUE SAYS IT IS

Asked 2026-12-17: *"since we know what album a song belongs to, can't we just
put the pieces of the puzzle together?"* Yes, and the pieces were further along
than the answer first given. Then, having been shown a hand-made rule misfire:
*"i think we should define albums like we have defined them in the spotify
catalogue"* — which is the decision, and it is better than the rule it replaced.

- **THE MAPPING IS ALREADY THERE AND ALREADY RIGHT.**
  `fetch_artist_streams.py` has been writing `artist_tracks.album` and
  `album_release_date` from Spotify's own metadata every day. Measured
  (`2026_12_probe_album_coverage.sql`): **231 tracks, 100% carry an album AND a
  release date, zero nulls**, across 69 releases. So this is a join, not a
  thing to build.
- **AND IT IS UNAMBIGUOUS, FOR A REASON WORTH KNOWING.** Not one normalised
  title maps to two releases — `worst = 1`, 0%. That is not luck: `artist_tracks`
  is `unique (artist_id, name)` with a `source_track_ids[]` array, so discovery
  already folds the single, the album cut and the reissue into ONE canonical
  row. **The "one song, several albums" problem was resolved upstream** — by a
  rule chosen for counting streams, which is a different question, so it was
  worth checking rather than assuming it transferred. It did.
- **A MARKER LIST WAS WRITTEN AND WITHDRAWN WITHIN THE HOUR. It deleted
  JENNIE's album of the year.** The first decision was "studio only, singles
  kept", implemented as a regex over release names (`live|tour|jp ver|complete
  collection|…`). It excluded **`Ruby (The Complete Collection)` — 21 tracks,
  the biggest release in the catalogue — and there is no plain `Ruby` row to
  absorb those plays.** Checked every JENNIE release: One of the Girls, like
  JENNIE, Fallen Angel, Dracula, the singles. No standard Ruby. So the rule did
  not demote her record, it erased it.
  - **It was printed for review rather than applied, which is the only reason
    this was caught.** 69 rows labelled with their reason, read in one screen.
    A silent regex would have shipped a Wrapped with JENNIE's album missing and
    nothing anywhere reporting it.
  - **One trap WAS avoided, and only because the sibling rule was refused.**
    `isDifferentRecording` treats `instrumental` as disqualifying — right for a
    track title, wrong for a release: `Dracula (with JENNIE) + Instrumental` is
    the studio single bundled with its instrumental, and reusing that list
    would have dropped Dracula from JENNIE's chart, a song the Wrapped rules
    say counts for her. *A bug's shape is not evidence about its neighbour*,
    applied successfully for once.
  - `2026_12_probe_album_scope.sql` is **SUPERSEDED** and kept only as the
    record. Do not run it as a rule.
- **"FIVE LIVE ALBUMS HOLD MORE TRACKS THAN BORN PINK, SO THEY WILL OUTRANK IT"
  WAS READ OFF THE WRONG QUANTITY, AND IS WITHDRAWN.** The track-count table
  does show the live records on top (OSAKA 15, THE SHOW 15, SEOUL 14, TOKYO
  DOME 12, IN YOUR AREA JP 9, against THE ALBUM 8 and BORN PINK 8) — but
  **plays drive the chart, not how many tracks a release holds.** A 15-track
  live album nobody listens to scores zero. Same family as the other misreads
  this file records: a measurement that did not answer the question asked.
- **THE ONE REAL MECHANISM WAS MEASURED BEFORE THE LIST WAS DROPPED**
  (`2026_12_probe_album_collision.sql`). A live cut titled *identically* to its
  studio cut would collapse into one row carrying one album, and every studio
  play of that song would resolve to whichever release survived — the only way
  a live record could absorb plays nobody gave it. Measured:
  - **0 collisions.** No normalised title on more than one release.
  - **Every live/JP cut carries its own suffix** — `DDU-DU DDU-DU - Live`,
    `DDU-DU DDU-DU - JP Ver./TOKYO DOME`, `BOOMBAYAH - Live`,
    `WHISTLE - Acoustic Ver. Japanese Version`. They cannot collide.
  - **Every famous song sits on exactly one release, and it is the right one**:
    DDU-DU DDU-DU → SQUARE UP · How You Like That / Lovesick Girls / Pretty
    Savage → THE ALBUM · BOOMBAYAH → SQUARE ONE · Kill This Love → KILL THIS
    LOVE · Shut Down → BORN PINK · JUMP → DEADLINE.
  So a live album can only chart if fans actually scrobbled titles ending
  `- Live`, which is both rare and honest. **Spotify's own labelling is
  sufficient; no exclusion list is needed.**
- **STILL OPEN, AND IT IS THE ACTUAL CEILING: the resolution rate.** Everything
  above measures the CATALOGUE. What fraction of a fan's *played* titles match
  a row in it is untested — Chartsfy hands us **Last.fm's** spelling,
  `artist_tracks.name` is **Spotify's**, and that join is the axis this repo
  has the worst record on (Power Trip 46% short; `LiSA` casing zeroing eight
  tracks; the `also:` lists; DDU‐DU's look-alike hyphen). Those were hand-tuned
  for 20 campaign tracks; an album chart joins ~231 titles with no `also:` list
  behind any of them. **Measure resolution on the test account before drawing a
  single chart** — 95% resolving means sound, 70% means not.
  - **MEASURED 2026-12-28: 100% ON 20 CANONICAL TITLES FROM ONE TEST ACCOUNT
    OVER 24 HOURS.** That whole sentence is the figure. **A bare "100%" is the
    most quotable wrong number this question can produce**, so the population is
    written into the number rather than beside it — the rule this file already
    carries for `SAMPLED 1-in-N` and for the hour-concentration figure that
    *"became a quoted fact the moment it was summarised"*.
    223 of 223 plays and 20 of 20 distinct pairs resolved, every one to a
    sensible release (`JUMP → DEADLINE`, `Shut Down → BORN PINK`,
    `DDU-DU DDU-DU → SQUARE UP`, `toxic till the end → rosie`,
    `Rockstar → Alter Ego`). Catalogue side re-confirmed in the same run: 231
    tracks, **0** without an album, 69 releases, 5 artists.
    - **THE MECHANISM WORKS; THE RATE IS UNPROVEN, and the difference is the
      whole entry.** This is the **test account streaming a campaign
      playlist**, so every title it played is Spotify's own canonical spelling.
      **Not one hard case appeared** — no suffixed credit
      (`Power Trip (from GTAVI: The Album)`), no `LiSA` casing, no look-alike
      hyphen, no remix, no live cut, no Japanese version. Those are precisely
      what the 46%-short bug was made of. **A clean rate that never met the
      failure mode is not evidence about the failure mode**, and this is the
      same account whose idle hours and import depth both produced wrong
      write-ups in this file.
    - **What it DOES establish**, kept because it is the part that transfers:
      the payload carries `artist`, `track`, `playedAt` on every sampled play;
      the 20 pairs are the **complete** distinct set for the window (the
      30-pair cap was not reached, so nothing was hidden inside it);
      **`trackKey` handles the release-suffix case** —
      `Sour Candy (with BLACKPINK)` and `Kiss and Make Up` both resolve, which
      is the Power Trip mechanism working rather than luck; and
      **non-campaign songs resolve** (Typa Girl, Pretty Savage, Fxxxboy,
      Me and my, Champion, BOOMBAYAH), which is exactly what an artist/album
      chart needs and what the 24 campaign columns throw away.
    - **IT CANNOT BE IMPROVED ON TODAY.** What would settle it is a fan with
      years of oddly-spelled Last.fm history — and Chartsfy's import measured
      about **five days** deep, so no linked account holds one. Re-run as fans
      link and accumulate; until then this is the best reading obtainable, not
      a weak version of a better one.
    - **THE WINDOW IS NARROW AND ITS FAILURE READS AS AN ANSWER.** `hours=336`
      returned **`plays: null`** — the 12-page fetch cap, which is
      indistinguishable from "this fan played nothing" unless you know the
      field means *unread*; `hours=8` returned 0; `hours=24` returned 223. Ask
      for a day, not a fortnight.
    - Method: `/api/chartsfy-auth?overlap=1&shape=1&titles=1&account=…` for the
      played side, `supabase/2026_12_probe_catalog_titles.sql` (read-only, no
      fan data — Spotify metadata about songs) for the catalogue side, joined
      with the repo's own `trackKey()` lifted out of `cron-scrobbles.js` rather
      than a rule invented for the occasion.
  - **THE "ZERO COLLISIONS" CLAIM ABOVE IS NORMALISATION-DEPENDENT, and under
    `trackKey` there are 12.** Found by checking the join's own output rather
    than reporting it clean: **231 catalogue rows collapse to 217 distinct
    keys**, and 8 of the 12 colliding keys span *different albums*. Every one
    is a live cut split between the two live records — `SOLO - Live`,
    `BOOMBAYAH - Live` vs `- Live (2)`, `WHISTLE - Live (SEOUL)`,
    `PLAYING WITH FIRE - Live (2)` — plus one remix
    (`Kiss and Make Up (Remix) [Mixed]` → *Club Future Nostalgia*).
    - **Studio songs are untouched**, which is why this qualifies the claim
      rather than overturning it: `trackKey` keeps the dash suffix's letters
      (`ddududdudulive` ≠ `ddududdudu`), so a scrobble of `DDU-DU DDU-DU`
      resolves to SQUARE UP alone. What collides is `- Live` against
      `- Live (2)`, because the brackets are stripped.
    - **The whole collision set sits inside the EXCLUDED set** — live cuts and
      remixes do not count, by the 2026-11-29 rule — so it costs nothing today
      and would matter only to a chart that counted them.
  - **NONE OF THIS IS RETAINED, which is the part with a date on it.** Verified
    in the code, not inferred: `countCfyByTrack` increments one counter per
    `TRACKS` id and **discards the play**; `extension_scrobbles` is the only
    raw-play table and only `ingest-scrobble.js` writes it. So a Chartsfy fan's
    Pink Venom play, member credit or album cut is read, unmatched and thrown
    away, while an extension fan's survives (`classifyArtist()` files it under
    `solo_<member>` and the row keeps its timestamp). **An artist or album
    chart for a Chartsfy fan therefore has no source**, and a backfill cannot
    repair it — Chartsfy holds ~5 days. Persisting the raw plays
    (`artist`, `track`, `playedAt`) is what makes the 2027 recap possible for
    those fans, and it has to be in place *before* the year it describes.
    - **BUILT 2026-12-28 — `chartsfy_scrobbles`, written by
      `storeChartsfyRawPlays()`.** Scoped in
      `supabase/SCOPE_chartsfy_raw_plays.md` (seven decisions, the reasoning).
      Three properties are the whole design and each fails invisibly:
      - **Written BEFORE the dedup.** `dropExtensionTwins` is right for counting
        and wrong for a permanent record — 15s knowingly misses ~9% of twins, so
        storing deduped rows makes today's tolerance unfixable. **Moving the
        write after it changes NO published figure**, which is why
        `test_chartsfy_raw_store.mjs` §6 drives a play the dedup drops and
        requires it in the store anyway.
      - **`occurrence` is in the unique key.** Two plays of one song on one
        second are real (Last.fm stamps are second-granular) and the counting
        path keeps both, so a key without it would collapse the pair and make
        this table **disagree with the campaign counters about the same fan's
        same day** — the bug `test_chartsfy_cron.mjs` §7 already caught once on
        the counting side. Assigned by grouping on the columns the constraint
        names, so the 3h `CFY_OVERLAP_MS` re-read recomputes identical
        occurrences and conflicts instead of doubling, **whatever order Chartsfy
        returns**. `seen` could not serve this: keyed on the resolved track id
        (`if (!id) continue`, so untracked plays get no key) and pruned at 50h.
      - **Raw strings, nullable `track_id`.** `ingest-scrobble.js` resolving at
        ingest is what cost 10,962 bucketed extension plays; here `track_id` is a
        recomputable cache and NULL means *not a campaign track*, which is the
        population the table exists for.
      - **Verified: grant `t`, key order matches `onConflict`, `track_id` the
        only nullable column** (`supabase/2026_12_probe_chartsfy_store.sql`,
        read-only). **FIRST LIVE INSERT CONFIRMED 2026-12-28: 18 rows, 1
        account, 1 fan, `same_second_duplicates: 0`, 05:11 → 05:58 UTC** — and
        **2 of the 18 are untracked plays**, which is the whole point of the
        table: songs outside the 24 campaign columns, the population the old
        pipeline read and binned. The run that wrote them reported `read 18` for
        `yana` with no `RAW STORE FAILED`.
        - **The earlier run proved nothing and said so**: every account read 0
          plays, and a `read 0` run never calls the insert, so it reports no
          failure. `RAW STORE FAILED` is printed with its reason, because a
          write nothing reads yet is a write nobody notices failing.
      - Kill switch `CFY_STORE` (allowlist, unset = storing). Mutation-tested
        seven ways.
      - **`CHARTSFY_ENABLED` NO LONGER GOVERNS THE READ — IT SHIPPED GOVERNING
        BOTH, AND THE IRREVERSIBLE HALF WAS RIDING ON THE REVERSIBLE ONE'S
        SWITCH.** The store sat inside the read and the read sat inside the
        counting gate, so flipping counting off — which the owner has done once
        already, on 2026-12-26 — would also have stopped retention, silently.
        **Counting is reversible**: switch it back on and the next run recomputes
        every figure from source. **Retention is not**: Chartsfy holds ~5 days,
        so a week with the gate shut was a week of plays gone for good, with no
        backfill that reaches them and no published number moving to show it.
        Decoupled 2026-12-28 — read and store always, count only when open.
        - **Everything else the gate used to suppress stays suppressed**, which
          is what keeps the change small enough to trust: no counts, no
          `todayBySource` row, no `lastScrobbleAt`, and **no day-repair
          baseline** — that one is gated deliberately, because the repair
          *writes* `user_daily_counts.chartsfy_counts` and letting it run would
          put Chartsfy's figures into the published day by the back door, which
          is the one thing the gate exists to prevent.
        - **An unread account blocks a baseline only while counting.** With the
          gate shut it contributes nothing either way, so a failed read is not a
          missing contribution; marking the run incomplete there would freeze
          every both-linked fan's source baseline for as long as the gate stayed
          shut — the trap the original gate was *written* to avoid, re-entered
          from the other side.
        - **The window log is pushed whether or not we are counting**, or a
          store that starts failing while gated fails where nobody is looking.
          It carries `counting`, and the refresh prints **`NOT COUNTED (gate
          closed — read and stored only), matched N`** — because `counted` means
          *matched a tracked song*, and a healthy-looking `counted: 40` under a
          shut gate reads as a published figure.
        - **The watermark advancing while gated is bounded and fine**: `fromMs`
          is clamped to `now − CFY_MAX_LOOKBACK_H` (50h), so a gate shut for
          more than ~2 days already loses the counting whichever way this is
          wired. Nothing changed there.
        - **TWO TESTS, NEITHER A SUPERSET.** `test_chartsfy_raw_store.mjs` §10
          anchors WHERE the statements sit (read before the gate, counts and the
          day repair inside it, log outside) — and **passes against an early
          return that skips the branch**, measured: `if (!chartsfyCounting ||
          !appUserId)` restores the old behaviour and fails nothing there.
          `test_chartsfy_cron.mjs` §5 is the half that catches it, by driving
          `refreshUser` with the gate shut and requiring the reader to be
          called. **That section was INVERTED rather than deleted** — it used to
          assert `cfyCalls.length === 0`, which was right for the code it was
          written against — and it says so next to the assertion, so nobody
          "fixes" it back. Mutation-tested seven ways (ternary read: 1; log
          inside the gate: 1; ungated `sourcesComplete`: 2; `counting` dropped:
          1; day repair escaping: 1; workflow line reverted: 1; the early
          return: 1, in the cron test alone).
- **Two display residuals, cosmetic not definitional:** `Ruby (The Complete
  Collection)` and `Dua Lipa (Complete Edition)` are awkward names on a Wrapped
  card, and `EYES CLOSED (with ZAYN) [BARE/UNVEILED]` / `[2X]` may be
  alternate-cut bundles. Under this decision all three simply appear as Spotify
  names them.
- **SINGLES ARE OFF THE CHART SINCE 2026-12-29, AND COUNTING A RELEASE'S TRACKS
  — THE OBVIOUS RULE — IS WRONG IN BOTH DIRECTIONS.** Reported as *"Jump, new
  trick and click aren't albums"*. Last.fm reports whichever RELEASE a scrobble
  carried and a single IS a release on Spotify, so `JUMP` arrived looking
  exactly like `DEADLINE`. The owner's rule: *"they are already being counted
  as tracks, so no need to include them among albums, especially since they are
  just songs."*
  - **`album_type` IS STORED NOWHERE** — not on `artist_tracks`, not read by
    `fetch_artist_streams.py` — so Spotify's own single/album flag cannot be
    consulted. It is also **not the fix it looks like**: Spotify files most EPs
    as `single`, so a rule keyed on it would drop Fallen Angel and PRESS PLAY.
  - **MEASURING IS WHAT STOPPED THE OBVIOUS RULE SHIPPING, and the owner caught
    both defects before any code was written.** "A release the catalogue holds
    several tracks for is an album" fails twice:
    - **IT HOLLOWS OUT THE EPs.** `artist_tracks` is unique on
      `(artist_id, name)` and discovery folds a re-release into the row it
      already has, so a **LEAD SINGLE keeps its own name and never joins its
      EP** — and the lead single is the track most likely to chart. Measured:
      `Fallen Angel` holds **2 of 3** (`Fallen Angel`, `Heaven`; **Less than a
      Lover** missing, charting separately at 87,719) and `PRESS PLAY` **5 of
      6** (`Cobra`, `Cut U Off`, `Sweat`, `Tarantino`, `V12`; **SaWaDiKa**
      missing at 96,195). CLAUDE.md already named *Less than a Lover* as this
      exact case, one section up, and nobody had connected it.
    - **IT PROMOTES VERSION PACKS.** `Rockstar` holds four rows and all four
      are `Rockstar - Extended / Instrumental / Slowed Down / Sped Up`;
      `like JENNIE` holds two Peggy Gou remixes. Neither is an album.
  - **SO THE TEST IS WHETHER THE ROW'S NAME IS A SONG, AND THE ORDER IS THE
    WHOLE RULE** (`wrAlbumsOnly`): ask the catalogue for a **release** (≥2
    distinct track names) first, and only then for a **song**. `Fallen Angel`
    and `CLICK` are both a song and a release name, and only the order tells
    the EP from the single. `JUMP` is the mirror case — not a release in the
    catalogue at all, only a song — so only the song check reaches it.
  - **WHAT THE CATALOGUE DOES NOT RECOGNISE IS KEPT, and that is load-bearing.**
    `Ruby` matches neither (the catalogue carries only `Ruby (The Complete
    Collection)`), so a rule that dropped the unknown would **delete JENNIE's
    album of the year** — the failure this file records a marker list causing
    here once already. A single that slips through is a wrong label; a dropped
    album is a missing record.
  - **EDITIONS FOLD IN BEHIND AN ALLOWLIST** (`WR_EDITION_MARKER`), on the
    owner's *"Ruby's streams are merged into ruby the complete edition"*. It
    **cannot be a blanket loose-key merge**: `KILL THIS LOVE` and
    `KILL THIS LOVE (JP Ver.)` share a loose key and are different recordings —
    the pair this file already flags as the ambiguity the cover code refuses.
    An allowlist fails harmlessly: an unlisted bracket merges nothing.
  - **One function (`scrobbleCharts`) serves both panels**, so the fan's own
    chart, the community chart, the panel and the story slides all follow one
    rule. `CACHE_SHAPE` **v14 → v15**, because a stale payload holds the **OLD
    CHART**, not a missing key, and would look exactly like a failed deploy.
  - **LIVE 2026-12-29:** `albumShape {ran:true, droppedSingles:73, keptKnown:60,
    keptUnknown:136, merged:12}`, `shape:"v15"`, chart reading AMORTAGE · Alter
    Ego · BORN PINK · DEADLINE · Fallen Angel · ME · PRESS PLAY · Ruby · SQUARE
    UP · THE ALBUM · rosie. **`ran` is reported first and separately**: a chart
    with no singles and a chart whose filter never ran are identical from
    outside, and the second is what a failed catalogue read produces.
  - **KNOWN LIMIT, asserted positively rather than waved at:** a version pack
    is still charted as an album, and `test_wrapped_charts.mjs` §20 **requires**
    `Rockstar` to be kept. When a later rule can read real album membership
    that check SHOULD go red, and the right response is to change the
    expectation. The other residual: a two-track EP hollowed to one, **whose
    name is also one of its songs**, would drop.
  - **THE REAL FIX, NOT BUILT:** the catalogue's album membership is
    systematically incomplete because it is derived from track rows rather than
    from each album's tracklist. Fetching the ~69 albums' tracklists in
    `fetch_artist_streams.py` would make all of this exact instead of inferred.
  - Mutation-tested five ways (order flipped: 3 failures; unknown dropped:
    crash; ≥2 threshold removed: 3; edition merge ungated: 2; no catalogue →
    chart nothing: 1). **The unknown-dropped mutation first scored `fails=0`**
    — it empties an earlier section's chart and throws there, printing a Node
    stack and no `FAIL` line, so a runner counting failures read a crash as a
    pass. `test_wrapped_charts.mjs` now reports a crash as a failure. Same rule
    as the harness-load guard: **count what a run asserted, not what it
    failed.**

## THE RECAP STORY'S WALL — WHAT FILLS A SLIDE IS SLEEVES, NOT A CHART

"Still feels empty" was said about these slides **three times**, and the first
two answers were mine and were wrong. The record of all of it, because the
failure pattern is the useful part and it cost two days.

- **WHAT WAS ACTUALLY WRONG, measured rather than guessed, by rendering all 22
  slides at 430×932 and looking at them.** A slide carrying a marks grid (`It
  took 216 blinks` — 216 lightsticks filling the frame) or a ranked list was
  already full. A slide carrying a kicker, a figure and a caption was **three
  lines in the middle of a 932px screen with 60–70% of it black**. Four of
  eleven community slides, and they are the headline ones.
- **EVERY EARLIER FIX WAS AIMED AT THE TYPE AND THE GROUND, WHICH IS THE WRONG
  HALF.** The two-bloom backgrounds, the drifting shapes, the rings, the grain,
  the kicker promoted from a mono label to Bebas at display size — each is in
  this file as a fix for "empty". **No amount of better-set type fills a slide
  that has nothing on it**, which is why the complaint survived all of them.
- **THE YEAR STRIP WAS THE THIRD WRONG ANSWER AND IS GONE (2026-12-30).** It
  put the real daily series at the foot of every slide as a through-line the
  slides pointed into — the loudest day flaring one column, the goal days
  flaring fourteen — and when that read as too quiet it was grown to 36vh so a
  bare slide became a full-height chart. The owner's verdict: ***"The bar isn't
  the solution. It doesn't matter if you make it higher. Actually the bar
  doesn't even make sense. It's grey 90% of the time and doesn't really bring
  anything to the page."*** All of that is correct, and the general lesson is
  the one worth keeping: **an ABSTRACT picture does not fill a slide for a
  reader who came for BLACKPINK**, and a device only four slides have anything
  to say about is furniture on the other nineteen. Removed entirely — CSS,
  markup, both functions, the per-slide `yearDays`, the test and its
  `page-checks.yml` step.
  - **Do not rebuild it.** A quieter, smarter or better-explained version of it
    is the same object. If a daily chart is ever wanted again it already exists
    on the scrolling panel, where a reader has chosen to look at it.
- **WHAT SHIPPED INSTEAD: THE WALL (`.wr-s-wall`, `wrBuildWall`).** The fan's
  own album covers and the members' faces, tiled, drifting, behind the words.
  Asked what should fill the slides, the owner answered ***"A little bit of
  everything actually"*** over four options — imagery, countable objects,
  poster typography, song previews — so this is the imagery half, the poster
  figure below is the typography half, the existing marks slides are the
  objects, and previews are not built.
  - **THE HOLE IN THE MIDDLE IS THE WHOLE DESIGN.** A radial mask clears the
    centre, so the imagery frames the type instead of competing with it. That
    is also what keeps it texture rather than a claim: this file already
    records a neat row of six covers under a total being read as *"these were
    the only songs you played"*, and the fix for that is not fewer covers, it
    is covers that plainly are not a list. The ellipse is sized to the WORDS
    (90% × 54% at 50%/46%), read off a render — at 46% tall the caption landed
    back on the tiles.
  - **FAINT, NOT OFF, ON A SLIDE WITH ITS OWN ARTWORK.** Switched off outright,
    the albums and collage slides became the plain ones and the story read as
    two designs cut together. `.on` is 0.36 and `.dim` is 0.13; with the mask
    already clearing the middle, what is left on those slides is the top and
    foot, which is exactly their dead space.
  - **BUILT ONCE PER STORY, NEVER PER SLIDE.** The tiles never change between
    slides — only whether they are shown — so rebuilding would restart every
    column's drift and make the thing twitch on every tap.
  - **THE CAMPAIGN SLEEVES ARE THE FALLBACK AND THEY ARE LOAD-BEARING.** A fan
    who has never been read by the capture job has no albums and no faces, and
    is **exactly the fan with least else on their slides**. `/api/artwork`
    serves the campaign sleeves for every scope, so they fill the wall instead.
  - **FOUR DISTINCT IMAGES IS THE FLOOR, AND IT IS NOT ONE.** A single sleeve
    repeated forty times is a tiled background: it reads as a mistake, not as a
    year. Below four, no wall at all.
  - **EACH COLUMN LISTS ITS TILES TWICE.** The animation travels exactly half
    the column's height, so the loop restarts on an identical frame. Listed
    once, it snaps on every cycle.
  - **BUILT THROUGH THE DOM, NEVER `innerHTML`.** These URLs come from iTunes
    and Spotify by way of our own API, and a quote in one would break out of
    the style attribute it is pasted into.
  - **NOT AWAITED BY THE OPENER.** It has a fetch in it, and a story that waits
    on artwork before its first slide is worse than one whose background
    arrives a beat late.
- **THE POSTER FIGURE (`.wr-s-big.poster`) IS ONLY EVER ADDED, AND THE GUARD IS
  LOAD-BEARING.** `12,884,760` already reaches both edges at the base clamp;
  `14 DAYS` is less than half the width and was set at the same size, so two
  facts of the same kind read as different-sized ones. Poster size is given to
  a figure of **≤8 characters on a slide with nothing else on it**, measured
  from the string that will be DRAWN (separators and suffix included, because
  both are width). **Mutation `W7` removes the guard and the long figure is
  pushed off the screen** — so this is not a taste setting.
- **`wrSlideHasArt(s)` IS ONE PREDICATE FOR BOTH**, so the wall and the figure
  size cannot disagree about whether a slide is bare. Every condition MIRRORS
  THE RENDER rather than testing the field: a marks grid over `WR_MARKS_MAX`
  draws nothing, so a slide asking for 900 lightsticks is bare however much it
  meant not to be.
- **`test_wrapped_wall.mjs`, wired into `page-checks.yml`, mutation-tested eight
  ways** — always on (2 failures), never on (3), the `.on` CSS rule gone (2),
  the floor removed (2), tiles not doubled (1), the campaign fallback removed
  (2), poster size unconditional (3), the mask removed (1).
  - **It reads the rendered OPACITY, not only the class.** `W3` sets the class
    correctly and deletes the rule — the decision is right and never reaches
    the screen — and it fails only on the opacity.
  - **It compares the two HALVES of each column, not their count.** A column
    with an even number of *different* tiles passes a count check and still
    snaps on every loop.
  - **Two of its own checks failed first for the fixture's reasons, not the
    code's.** `/api/artwork` handed every song the same PNG, and `wrWallArt`
    dedups, so the fallback was below its own floor by construction. And §5
    read `undefined` for a figure that was rendering perfectly: the Recap opens
    its own story a beat after the data lands and that re-entry restarts at
    slide 0 — the trap already recorded for `test_chartsfy_library_flag`, hit
    again in a new file. `openStory` now waits it out and `gotoKicker` clears
    the auto-advance.

**AND 30 SECONDS OF THE REAL SONG, on the top-song slide
(`/api/artwork?preview=`, `wrPlayPreview`).** The fourth of the owner's "a
little bit of everything", and the only thing on this site that makes a sound.

- **BEHIND A TAP, ALWAYS.** Browsers refuse audio nobody asked for, so an
  autoplay attempt is a silent failure on most devices — and a story that
  starts playing music at someone on a bus is a worse surprise than a quiet
  one. The button says *"Play 30 seconds"* in words rather than carrying a ▶:
  on a screen whose entire surface already advances on tap, a bare glyph is
  not distinguishable from a "next" control.
- **ITS OWN LOOKUP, not a field plucked off a response we already had.**
  iTunes returns `previewUrl` in the same song search `api/artwork.js` uses as
  its third artwork tier — but artwork almost never reaches tier 3, because
  Spotify oEmbed answers first. One request per song, edge-cached a week.
- **STRICTER THAN THE COVER MATCHER BESIDE IT, deliberately.** The artwork
  resolver is allowed its `|| results[0]` fallback: a wrong sleeve is a wrong
  picture and a missing one is a blank box. **A wrong preview plays a
  stranger's song at a fan, out loud** — the one failure here that cannot be
  mistaken for a loading state. So this requires BOTH the artist and the title
  and has no fallback: no match means no preview, which costs a play button.
  - **AND IT REFUSES A DIFFERENT RECORDING, which is stricter than anywhere
    else in this repo.** `trackKey` strips brackets, so `JUMP (Live)`
    normalises onto `JUMP` and the day/week counters deliberately include it —
    recorded above, and right for a play count. Out loud it is not: a slide
    reading *"your song of the year"* that plays a live cut is wrong in a way
    a fan can hear. Checked on BOTH sides of the strip, because
    `Power Trip (from GTAVI: The Album)` is the same recording under a longer
    release name and must keep matching.
  - **The real responses were read from a GitHub runner before any of this was
    trusted**: BLACKPINK/JUMP, JENNIE/Power Trip and BLACKPINK/DDU-DU DDU-DU
    all resolve, including the suffixed credit and the hyphens. The session
    cannot reach iTunes, so `fetch-asset.yml` is how.
- **STOPPED ON EVERY SLIDE CHANGE AND ON CLOSE, and that is the half with
  teeth.** The story advances itself every 5.2s and the song is thirty, so
  audio that outlives its slide plays under the next four and then under the
  Recap behind them — with nothing on screen to stop it, which a reader can
  only fix by leaving the page. Closing needs its own call: the `<Audio>` is
  not in the DOM, so hiding the story does nothing to it. Tapping play also
  **holds the slide** (`clearTimeout(_wrTimer)`), or the one thing a reader
  deliberately asked for is the thing that gets interrupted.
- **DRAWN ONLY ONCE THERE IS SOMETHING TO PLAY.** A button that answers a tap
  with silence is worse than no button: the reader cannot tell a song with no
  preview from a broken one, and will keep tapping.
- **`test_preview_match.mjs` (the rule) and `test_wrapped_wall.mjs` §6 (the
  button), mutation-tested eight ways** — no stop on slide change (1), no stop
  on close (1), button drawn unconditionally (1), the `results[0]` fallback
  (10), no title check (1), no artist check (2), different recordings allowed
  (6), brackets not stripped (1).
  - **TWO OF MY OWN CHECKS PASSED AGAINST BROKEN CODE FIRST, both for reasons
    this file already records.** The no-preview case said *"no such slide"* and
    read as green, because both stories topped out on the same song and the
    case did not exist in the fixture — *a fixture that removes the case is
    worse than no fixture*. And removing the stop-on-close failed **nothing**,
    because the check went back to the song slide with `wrStoryShow` first,
    which stops the audio by itself: the precondition is asserted now.
  - **A missing button must FAIL, not throw.** `page.click` on a locator that
    never appears kills the harness with no `FAILURES:` line, and a crash reads
    as a pass to anything counting them.
  - The wall fixture's `/api/artwork` branch matched on the path alone and
    answered `?preview=` with an art payload — which is exactly what *"no
    preview exists"* looks like from the page. The preview branch goes first.

## BACK CLOSES THE RECAP STORY AND STAYS ON THE RECAP

Asked for 2026-12-30: *"if you're watching the story mode and you go back (not
clicking the x) please remain on the recap static page, do not go back in
pages"*. **On a phone, back IS the close gesture**, so this is the commonest
way out of the story rather than an edge case.

- **THE STORY IS A LAYER OVER /recap, NOT A PAGE.** The router's `popstate`
  handler knew nothing about it, so back walked off the article **while the
  overlay stayed up over whatever loaded next** — and the page stayed
  scroll-locked, because only `wrCloseStory` clears `body.overflow`. The
  reader's way out was to leave the site.
- **ONE ENTRY PUSHED ON OPEN, ONE CONSUMED ON CLOSE**, so the two always
  balance. Without the unwind, closing with the X leaves an entry behind and
  the reader's next back press is spent rendering nothing — **a page that
  silently stops going back is worse than one that goes back too far**,
  because nothing on screen changes and they just press harder.
- **THE URL PUSHED IS THE CURRENT ONE.** The story is not addressable: a
  `/recap#story` would be a link that opens an empty overlay on someone
  else's machine, since the slides are built from a payload that has to load
  first.
- **ONLY IF THERE IS NOT ONE ALREADY** (`!_wrPushedHistory`). The Recap opens
  the story by itself a beat after the data lands, and a reader's own tap
  landing after that must not cost a second back press. That re-entry is not
  hypothetical — it is the same one that already cost two checks in the wall
  suite.
- **`_wrPoppingSelf` SUPPRESSES THE ROUTE ON OUR OWN `history.back()`.**
  `showPage()` re-runs its whole body even when the page is unchanged: it
  re-renders, **scrolls to the top**, and on /recap can auto-open the story
  again — a close that undoes itself a second later, which from the sofa looks
  like the X doing nothing. Cleared on a 400ms timer as well, because a
  `back()` that never lands would leave the flag set and swallow the reader's
  next real back press.
- **AN OPTIONS OBJECT, NOT A POSITIONAL BOOLEAN** (`wrCloseStory({fromPop:
  true})`). Every call site passes nothing today, but
  `addEventListener('click', wrCloseStory)` hands the function an Event —
  truthy, and under a boolean parameter that silently means *"this close came
  from a pop"*, leaving the pushed entry behind for ever. An Event has no
  `.fromPop`.
- **THE THREE NAMES ARE IN THEIR TEMPORAL DEAD ZONE** when the popstate
  listener is registered (line ~12199 against declarations at ~29354). Safe
  and deliberate: a popstate needs either a user gesture or a `history.back()`
  of ours, and neither can happen before the script declaring them has run.
- **THE SCROLL POSITION IS NOT A WITNESS FOR THIS, AND THE FIRST VERSION OF
  THE TEST CAUGHT NOTHING BECAUSE OF IT.** Both history entries carry the same
  URL, so when the pop lands **the browser restores the scroll it had at that
  entry** — 206 either way, after `showPage` had already set it to 0. The
  mutation that removes the guard failed **zero** checks. *A side effect that
  something else quietly undoes is not evidence.* The witness is `showPage`
  itself, wrapped in the test: top-level declarations in a classic script are
  properties of `window`, so the router's bare `showPage(...)` resolves
  through the wrapper. The wrapper is proved live first — if the assignment
  did not take, the counter stays empty for ever and every check passes
  against anything.
- `test_wrapped_back.mjs`, mutation-tested six ways: hook removed (4), nothing
  pushed (6), no unwind (1), **the unwind routes (1, and 0 before the witness
  changed)**, a pop-close unwinding again (3), every open pushing (1). The
  harness **arrives from /streams first** — a test whose first entry is /recap
  can only go back to about:blank, so every check about leaving would pass for
  a reason that is the harness's.

---

## BACK: THE ENTRY THE STORY PUSHES IS ONE CHROME'S GESTURE SKIPS

Reported 2026-12-30, the day after the back hook shipped: *"It didn't work. I
started the story mode, swiped back and it landed on the page I visited
previously (my badges)"*. The hook was right and the entry it depends on was
not there.

- **CHROME MARKS A `pushState` ENTRY MADE WITH NO USER ACTIVATION "skip on
  back-forward UI"**, to defeat history flooding — and **the back GESTURE
  honours that flag while a programmatic `history.back()` steps onto it
  happily.** The Recap opens the story **by itself** a beat after the data
  lands, so on a cold load of `/recap` the push happens before anybody has
  touched the document. The swipe jumps straight past it to the page before.
  - **THAT IS WHY THE HARNESS PASSED AND THE PHONE DID NOT, and no amount of
    re-running it would have said otherwise.** `page.goBack()` drives
    `Page.navigateToHistoryEntry`, which goes to a named entry and does not
    skip. A repro built the same way reproduced nothing — *a second reading
    through the same instrument is not a second measurement*, which this file
    already records costing two false hypotheses on the `ttte` board.
- **THE PUSH NOW WAITS FOR A TOUCH** (`wrStoryPushEntry`, and
  `wrStoryTouched` on the story's own `pointerdown`). The reader has to tap to
  advance, so it lands long before they reach for back.
  - **PUSHING ANYWAY IS WORSE THAN PUSHING NOTHING.** `_wrPushedHistory` would
    claim an entry the gesture ignores, so the X would spend a
    `history.back()` on it — taking the reader off the page — and the first
    touch would never push the entry that does work.
  - **TRANSIENT ACTIVATION, NOT STICKY, and `hasBeenActive` is the trap.**
    That one is **already true on a cold load** because the navigation itself
    counts, so it cannot tell *the reader tapped* from *the reader arrived* —
    which is the whole distinction. `isActive` is the ~5s window after a real
    interaction. Gating on it is the conservative read of Chromium's rule: if
    the engine is in fact laxer, all it costs is pushing one tap later.
    Mutation `B11` swaps the two and fails 2.
  - **A `pointerdown` IS A USER GESTURE BY DEFINITION**, so that path forces
    rather than re-asking the engine. It is a **named function**, not a
    parameter on the listener: `addEventListener` hands its listener an Event,
    which is truthy, and a positional boolean would read every tap as forced —
    the fault `wrCloseStory` already paid for one file down.
- **AND THE HANDLER NO LONGER DEPENDS ON THE PUSH SURVIVING.** With the story
  open and no entry of ours, the pop eats the **page's** entry; the handler
  closes the story and puts the URL back to `_wrStoryHome`. Reachable whenever
  the reader reached `/recap` in-page (so the previous entry is same-document)
  and swiped before touching anything — without it they get the Recap's
  content under the badges URL.
  - **It cannot help a CROSS-document back**, and that is stated rather than
    implied: if `/recap` was its own document load, the back tears the
    document down and nothing of ours runs. The deferred push is what covers
    that case, by giving the gesture a same-document entry to land on.
- **THE HARNESS CANNOT PRODUCE AN UNACTIVATED DOCUMENT**, measured rather than
  assumed: both `page.goto()` and an in-page nav arrive with `isActive` **and**
  `hasBeenActive` true. So §5 and §6 **stub `navigator.userActivation` and say
  so** — they drive our branch, not the engine's. The engine half is
  documented behaviour, not something a test here can show.
- Six mutations, all biting: push regardless of activation, i.e. the shipped
  bug (2) · the listener never added (2) · the touch path re-checking
  activation (2) · the URL restore removed (1) · `hasBeenActive` for
  `isActive` (1... 2) · `_wrStoryHome` never recorded (1).

---

## AN ALBUM CHART WAS DROPPING EVERY RECORD'S BIGGEST NUMBER

Reported 2026-12-30 against the live chart: *"something doesn't really match in
the albums. Only 21k scrobbles of deadline since June? Only 3k press play
scrobbles? Even if my sawadika scrobbles are 10k? I wonder if you included the
title tracks inside the albums."* They were not, and the owner's own guess was
the mechanism.

- **LAST.FM FILES A SCROBBLE UNDER WHATEVER RELEASE THE FAN PLAYED.** Streaming
  the JUMP single scrobbles the **album** `JUMP` — a name the catalogue knows
  as a **song**, which `wrAlbumsOnly` then dropped along with its plays. **A
  title track is the most played song on its record**, so every album was short
  by its biggest number while the chart still looked perfectly plausible.
- **THE 2026-12-29 SINGLES RULE IS UNCHANGED AND WAS NOT THE ERROR.** The
  owner's *"they are already being counted as tracks, so no need to include
  them among albums"* is about what gets **charted**, not about where the plays
  go. Dropping the row was right; dropping the plays with it was not.
- **IT IS A REASSIGNMENT, NOT A NEW SOURCE OF TRUTH.** `artist_tracks.album`
  already says JUMP is on DEADLINE, and **a scrobble carries exactly one album
  string**, so nothing can be counted twice.
- **A RECORD IS CREATED IF IT IS NOT ON THE CHART, which is the common case
  rather than an edge.** A fan who only ever played the single has no PRESS
  PLAY row for the plays to land on.
- **AMBIGUOUS MEANS DROP, NEVER PICK.** A live cut and its studio cut can
  normalise onto one key across two records (CLAUDE.md records 12 such
  collisions, 8 spanning different albums). **A record that gained plays nobody
  gave it is a figure nobody can report as wrong**, unlike one that is merely
  short.
- **THE ROWS ARE CLONED.** The fold *adds* to a figure, so a caller reading its
  own array again would get DEADLINE plus JUMP plus JUMP — climbing every time
  and plausible every time. Pinned by running the filter twice and requiring
  the same answer; the mutation that drops the clone reads `1,148,403`.
- **`folded` AND `droppedSingles` ARE NEVER ONE NUMBER.** A play re-homed and a
  play with nowhere to go are different facts with different fixes, and only
  the second is a thing to fix. **`droppedSingles` climbing is the signal** that
  the catalogue has stopped placing a release.
- **THE RESIDUAL IS REAL AND IS THE CATALOGUE'S, NOT THIS RULE'S.**
  `artist_tracks` is unique on `(artist, name)` and a **lead single keeps its
  own name and never joins its EP** — this file already records PRESS PLAY
  holding 5 of 6, with **SaWaDiKa** the missing one. So a song whose only row
  names a one-track release still has nowhere to fold.
  `supabase/2026_12_probe_album_membership.sql` (read-only, Spotify metadata
  only) measures exactly that. **The real fix is the one already named a
  section above**: fetch each release's tracklist in `fetch_artist_streams.py`
  so membership is read rather than inferred.
- **`CACHE_SHAPE` v15 → v16.** A stale payload holds the **old chart**, not a
  missing key, so without the bump the fix looks like a failed deploy for six
  hours.
- Six mutations in `test_wrapped_charts.mjs` §20: no fold (4) · ambiguity
  resolved by picking the first (2) · fold only into an existing row (2) · rows
  not cloned (3) · folded and dropped collapsed into one number (1). The sixth,
  removing the self-fold guard, is a **no-op** and the source says so: a chart
  row whose name is also a release hits the release check first and never
  reaches the fold.

---

## THE CATALOGUE CANNOT SAY WHICH RECORD A LEAD SINGLE IS ON — iTUNES CAN

Reported 2026-12-30, the same day the fold above shipped: *"Only 3k press play
scrobbles? Even if my sawadika scrobbles are 10k?"* Correct, and the fold could
not reach it. `artist_tracks` is unique on `(artist_id, name)` and
auto-discovery folds a re-release into the row it already has, so **a lead
single keeps the single's name and never joins its EP**: SaWaDiKa's row names
the album `SaWaDiKa`, PRESS PLAY holds 5 of its 6 tracks, and the missing one is
the biggest. 25 chart rows were in that state. Fixed with a second tier
(`itunesSongHome` / `resolveUnplacedSingles` in `api/wrapped.js`).

- **MEASURED BEFORE IT WAS BUILT, because the obvious objection is fatal:
  iTunes lists the single release too, so its own first result is the very
  thing being resolved away.** `probe-itunes-tracklist.yml` (read-only) asks
  `search?entity=song` and prints every distinct `collectionName` per song with
  its own `artistName` and `trackName`. It lists **both**:

  | asked | iTunes returned |
  |---|---|
  | LISA · SaWaDiKa | `SaWaDiKa - Single` **and `PRESS PLAY - EP`** (1/6) |
  | ROSÉ · APT. | `APT. - Single` **and `rosie`** (6/12) |
  | BLACKPINK · JUMP | `JUMP - Single` **and `DEADLINE - EP`** (1/5) |
  | LISA · Rockstar | **`Alter Ego`** (2/15) |
  | JISOO · CLICK / ADDICTED / Sun Showers, ROSÉ · new trick | **only their own single** |

  So the four that matter resolve, and the four that do not are genuinely
  standalone singles and correctly **stay unplaced** rather than being forced
  onto something.
- **THE CATALOGUE ADJUDICATES; iTUNES ONLY NOMINATES.** A `collectionName` is
  used only if the catalogue already knows it as a release, so iTunes can never
  introduce an album to the chart however confidently it answers. That is not
  theoretical: the same probe returned **`MONA LISA` by *M Lisa & Motive*** and
  **`Lisa Ellis` by *Lisa Ellis*** among LISA's Rockstar results.
- **THE ARTIST IS MATCHED THROUGH `wrCreditedTo`, NOT BY SUBSTRING — and the
  probe itself got that wrong.** It used `norm(artist) in norm(artistName)`,
  and "lisa" is inside both of those impostors, so both passed. Comparing the
  member **sets** of the two credit strings reuses the rule the rest of the file
  attributes with (one rule, not two), matches a segment whole, and keeps the
  Japanese `LiSA` out via `WR_NOT_OURS`. It also accepts iTunes **widening** a
  credit: our `ROSÉ` against their `ROSÉ & Bruno Mars` intersects, and refusing
  that would lose APT., the second-biggest row on the real chart.
  - **Two guards, deliberately, where one would do today.** Both impostors are
    refused by the catalogue check as well, since neither is a release we know.
    The test isolates the artist rule by handing it an impostor claiming a
    release the catalogue **does** know — only the artist rule can refuse that
    one.
- **AMBIGUOUS MEANS DROP, NOT PICK**, the same rule as the catalogue tier: two
  of our own releases both claiming one song is a question iTunes cannot settle,
  and a record that gained plays nobody gave it is a figure nobody can report as
  wrong.
- **ASKED BEFORE THE RULE RUNS, not inside it.** `wrAlbumsOnly` stays
  synchronous and `extraHomes` is an optional third argument, so every existing
  caller and test behaves exactly as before — and the part worth pinning is the
  rule, not the lookup.
- **RE-VALIDATED AT THE POINT OF USE.** The answers are cached for a week keyed
  on (artist, song) alone, so an entry naming a release the catalogue has since
  stopped knowing is ignored rather than acted on; acting on it creates a chart
  row with no album name behind it.
- **One lookup per unplaced single, biggest first, capped at 30 and paced in
  batches of 6.** The cap costs the tail rather than the leaders, because a
  chart is read from the top. iTunes throttles by IP and a Vercel IP is shared,
  so thirty at once is the request most likely to come back 403 for everyone on
  it.
- **`itunesAsked` AND `itunesPlaced` ARE SEPARATE NUMBERS.** "asked 25, placed
  0" is iTunes refusing a shared IP; "asked 3, placed 3" is the catalogue having
  got better. One figure cannot tell those apart and they have opposite fixes.
  `foldedByItunes` is likewise counted apart from the catalogue's own folds.
- **THE RESIDUAL, named rather than smoothed over:** a release the catalogue
  knows **only** under a bracketed edition name is unreachable, because the
  match is exact after the `- Single` / `- EP` strip and nothing loosens it.
  `Ruby` is that shape. A loose fallback was deliberately **not** built: no
  known chart row needs it, and `KILL THIS LOVE` / `KILL THIS LOVE (JP Ver.)`
  share a loose key while being different recordings, so the fallback would need
  its own ambiguity rule to test against no real instance.
- **`CACHE_SHAPE` v16 → v17.** A stale payload holds the **old chart**, not a
  missing key, so without the bump the fix looks like a failed deploy for six
  hours.
- **§21 NEEDED ITS OWN FIXTURE, because §20's catalogue has SaWaDiKa on PRESS
  PLAY** — it exercises tier 1 and can say nothing at all about tier 2. The new
  one is the live residual: PRESS PLAY one track short, SaWaDiKa its own
  release. *A fixture that removes the case is worse than no fixture*, again.
- Mutation-tested ten ways, every anchor asserted applied exactly once and
  `api/wrapped.js` md5-verified back: tier never consulted (2 failures), artist
  matched by substring i.e. the probe's own bug (2), ambiguity resolved by
  picking the first (1), the `- Single`/`- EP` suffix not stripped (3),
  catalogue adjudication removed (1), no re-validation at the point of use (1),
  negative cache collapsed to a truthiness test (1), tier 1 not checked first
  (2), `foldedByItunes` folded into `folded` (1).
  - **One is a genuine NO-OP and the source says so rather than reading as
    load-bearing:** accepting the single's own release as a home fails nothing,
    because a song only reaches that line when the catalogue does *not* know its
    name as a release — that is the branch `wrAlbumsOnly` took to get there — so
    `ck === wantSong` implies the catalogue check refuses it anyway. It stays
    because the function is exported and takes `releases` as an argument. Same
    shape, and the same reasoning, as the `sk === ak` guard in `catalogShape`.

---

## NO OTHER ALBUM LOSES ITS TITLE TRACK — AND FALLEN ANGEL WAS NEVER THE ONLY ONE

Asked 2026-12-31, straight after the title-track fix: *"check the other albums
for the same title track issue"*. Measured rather than reasoned from the fix's
shape — `supabase/2026_12_probe_title_tracks.sql` and
`2026_12_probe_uncatalogued_credited.sql`, both read-only, board-wide
aggregates and Spotify catalogue metadata only.

- **THE DEFECT HAD A BOUND NOBODY HAD DRAWN, and it is five records, not
  one.** The catalogue holds **69 albums; 31 are releases** (≥2 distinct track
  names) and **only 5 of those 31 have a song sharing their own name**: KILL
  THIS LOVE, KILL THIS LOVE (JP Ver.), EYES CLOSED (with ZAYN) [2X], Fallen
  Angel and LALISA. All five were being dropped and all five are placed now —
  **145,376 plays, 4.3% of every credited track-row play**, not the one album
  that happened to get reported.
- **THE OTHER 26 RELEASES COULD NEVER HAVE HAD IT.** DEADLINE's title track is
  JUMP; BORN PINK has no song called Born Pink. A release whose name is not
  also a song name has nothing for the fallback to be missing.
- **WHERE THE FIX STOPS IS THE PART WORTH KNOWING: it reaches a record only if
  the catalogue holds a SECOND track for it.** `catalogShape` counts an album
  as a release at ≥2 distinct track names, so the **38 albums the catalogue
  holds ONE track for** fall through to iTunes instead — which is capped at 30
  asks a request and can refuse. **Only two of those 38 genuinely belong to an
  EP**: `SaWaDiKa` → PRESS PLAY (140,148 board-wide) and `Less Than a Lover` →
  Fallen Angel (126,747). Both are placed live — neither appears in
  `droppedTop` on either scope, and the owner's panel reads Fallen Angel
  **16,730** and PRESS PLAY **15,533**.
- **The rest of that class are standalone singles and are dropped ON PURPOSE**
  by the 2026-12-29 rule. Live `droppedTop`, community scope: CLICK 156,573 ·
  ADDICTED 99,004 · new trick 89,508 · Sun Showers 31,041 · Leave With Me
  23,879 · Goals 22,724 · Power Trip 17,569. Every one is a single, counted as
  a track and not as a record.

  | where a credited play lands | songs | plays | share |
  |---|---|---|---|
  | placed by `songAlbum` | 151 | 2,295,219 | 67.7% |
  | **placed by the TITLE-TRACK fallback** | **5** | **145,376** | **4.3%** |
  | own single only — needs iTunes | 37 | 920,548 | 27.2% |
  | not in the catalogue — dropped | 208 | 28,435 | 0.8% |

- **THE FIRST VERSION OF THAT TABLE READ 9% UNCATALOGUED AND THE DENOMINATOR
  WAS WRONG.** It counted **every** track row in `wrapped_scrobble_charts`,
  and the capture stores a fan's **whole** chart — so 20,675 of those "songs"
  are other artists the album chart never looks at, because `scrobbleCharts`
  filters on `wrCreditedTo` first. With the credited filter it is **0.8% over
  208 songs**, and what is left is YouTube video titles (`'GO' M/V`,
  `Only on YouTube Shorts`) and odd spellings. **A percentage over the wrong
  population is this file's most-repeated failure**, and it was committed again
  in the probe written to answer a question about correctness.
- **`itunesAsked: 30, itunesPlaced: 5` on the community chart**, i.e. the cap
  is being hit. That is comfortable while the at-risk class is 38 albums of
  which 2 matter; it stops being comfortable the moment the catalogue grows
  more one-track albums that are really EP tracks. **The real fix is the one
  already named two sections up** — fetch each release's tracklist in
  `fetch_artist_streams.py`, so membership is read rather than inferred, which
  retires the iTunes tier and this whole class with it.

## THE WRAPPED CAPTURE READ LAST.FM ONLY, AND THAT LEFT 58 ACTIVE FANS WITH NOTHING

Asked for 2026-12-30: *"On pulling from all scrobblers: agreed, and it's not
done. Then try to do it so we can detect issues. Also remember to pull the
extension numbers!"*

Measured first (`supabase/2026_12_probe_other_scrobbler_sources.sql`,
read-only): **122 fans have captured charts, 176 were active this month, so 58
have no personal Wrapped at all** — **32** of them are on Stats.fm with no
Last.fm handle, and the extension's **411,229 plays across 12 fans** had never
been read. `capture_wrapped_charts.mjs` now reads four sources.

| source | accounts | read OK | 404 | artist rows | album rows | track rows | artist-level plays |
|---|---|---|---|---|---|---|---|
| lastfm | 184 handles | (already captured) | — | — | — | — | — |
| **statsfm** | 70 | **47** | 20 | 1,506 | **1,262** | 3,075 | 173,434 |
| **extension** | 12 fans | 12 | 0 | 179 | 0 | 669 | 411,290 |
| **chartsfy** | 6 | 6 | 0 | 87 | 0 | 226 | 3,237 |

- **STATS.FM HAS A `top/albums` ENDPOINT. That was a guess and it is now
  measured** — 1,262 album rows, so a Stats.fm fan gets a real album chart and
  not only an artist one. Nothing in this repo had ever called it.
  - **A 200 CARRYING A SHAPE THE EXTRACTOR CANNOT READ YIELDS NO ROWS
    SILENTLY**, and that is indistinguishable from a source which has no albums
    by design — as the extension genuinely does. So each reader **declares what
    it CAN return** (`kinds`) and the run prints what it DID, per kind, with a
    `!!` line when a source returns zero of a kind it claims. The first dry run
    had only a row total and could not have told those apart.
- **TWO SHAPES, NOT FOUR CODE PATHS.** Last.fm and Stats.fm are API reads per
  account; the extension and Chartsfy are one RPC per fan over a raw-play table.
  `READERS` holds the four, every one returning the same row shape, so `main()`
  never branches on which source it is holding.
- **A STORED STATS.FM HANDLE IS A VANITY NAME, NOT THE ID THE `top/` ENDPOINTS
  TAKE.** `api/statsfm.js` has resolved it through `/users/{handle}` → `customId`
  all along. Skipping that hop returns 404 for a perfectly good account, which
  reads as *"this fan deleted their Stats.fm"* — a cause nobody checked.
- **GROUPED IN POSTGRES, because PostgREST can neither `GROUP BY` nor `SELECT
  DISTINCT`** and `extension_scrobbles` holds 411,229 rows: counting them in
  JavaScript would be 411 requests of a thousand rows each.
  `wrapped_raw_fans()` / `wrapped_raw_counts()` take the window as a parameter —
  a hardcoded date inside a view is exactly the kind of fact that outlives what
  it describes. **Called per fan**, so the 1000-row cap cannot bite; the caller
  checks the returned count against `p_track_limit` rather than assuming.
- **`source` GOES IN THE PRIMARY KEY, NOT BESIDE IT.** `handle` means a
  different thing per source — a Last.fm handle, a Stats.fm user id, a Spotify
  account name — and nothing stops two being the same string. A fan whose
  Last.fm and Stats.fm are both `blackpinkshazam` is ordinary, and without
  `source` one would silently overwrite the other, last writer wins. That is the
  failure `handle` itself was added to the key to prevent, arriving one axis
  over. Default `'lastfm'`, because every existing row is one.
- **THE EXTENSION POOLS A FAN'S SPOTIFY ACCOUNTS UNDER `'(all accounts)'` while
  Chartsfy keeps its real username, and the asymmetry is the point.** `handle`
  exists so two sources cannot overwrite each other, and for Last.fm it also
  preserves a distinction that is unrecoverable after 1 January. The extension's
  raw rows are **ours** and keep `spotify_account` on every row, so pooling
  loses nothing — while one fan's **57** Spotify accounts would otherwise
  multiply this table by 57 for a chart that sums them anyway.
- **NO ALBUM ROWS FROM THE RAW-PLAY TABLES, and this is a real gap, not an
  oversight.** Neither stores an album string. Resolving a title to an album at
  capture would put attribution at ingest, which this table's own header warns
  against and which cost 10,962 extension plays a one-off `UPDATE`. The track
  rows carry everything an album chart needs, so `api/wrapped.js` can derive it
  later against whatever the catalogue says then. **Said plainly: an
  extension-only fan has no album chart until that is built, and there is
  exactly one such fan today.**
- **20 OF 70 STATS.FM HANDLES ANSWER 404** — counted, never itemised, for the
  same reason the Last.fm side counts them: identical lines are how a real
  finding goes unread.
- **A SOURCE NOBODY HAS LINKED IS NOT AN ERROR; A RUN THAT REACHED NOBODY AT
  ALL IS.** The per-source report replaced a single whole-run tally, so a
  Pro-gated Last.fm no longer hides a healthy Stats.fm — but it still fails the
  run, because an incomplete capture of data that stops existing must not go
  green.

### TWO ROWS SHARED ONE CHART KEY AND POSTGRES THREW THE WHOLE FAN AWAY

The first `write=1` run, 2026-12-30: **17 of 47 Stats.fm accounts stored
NOTHING**, every one with `ON CONFLICT DO UPDATE command cannot affect row a
second time`. One `INSERT` carrying two rows with the same conflict key, which
Postgres rejects outright rather than resolving.

- **STATS.FM KEEPS SEVERAL ARTIST RECORDS WITH THE SAME NAME**, which this file
  already records two sections up — id `164843` and id `29679207` are **both
  called `LISA`** — so two rows arrive reading `(artist, 'LISA', '', '')`.
  Last.fm happened to return none, which is why only one source failed.
- **THE LOUD HALF IS THE LUCKY HALF.** A duplicate inside one 500-row chunk is a
  single statement and fails visibly. One that **straddles** the chunk boundary
  is two statements, and the second simply **overwrites** the first — the fan's
  plays gone with nothing anywhere to say so. So the collapse had to happen
  before the chunking rather than be caught by the error path.
- **SUMMING IS RIGHT FOR ONE CASE AND WRONG FOR THE OTHER, so `collapseRows()`
  counts them apart.** *Two records, one name* is two real sets of plays under a
  string our chart treats as one artist — and that is not a judgement call,
  because `scrobbleCharts` keys its maps on **names** and sums them anyway, so
  collapsing here only makes the stored rows agree with what the page does with
  them. *The same record twice* is a response artefact, and summing that
  **invents plays nobody made** — the exact failure this file records for
  `streams/recent`, where a pager re-counted one page ~10× and turned a real 19
  into 110. Dropped, not added. Stats.fm rows carry its **own record id** so the
  two can be told apart at all; ids are scoped per kind, since artist `164843`
  and album `164843` are unrelated.
- **RUN FOR EVERY SOURCE, not only the one that failed.** The raw-play sources
  are grouped in Postgres so they cannot duplicate a key today and Last.fm
  returned none — but *"no duplicates in the one run somebody looked at"* is not
  a property of a source, and the chunk-straddling case is silent.
- **CASE IS NOT FOLDED HERE.** Folding it would merge `LiSA` into `LISA`, which
  this repo shipped and reverted once on the Stats.fm side. Attribution is
  `api/wrapped.js`'s job (`wrCreditedTo` + `WR_NOT_OURS`); the capture stores the
  credit string exactly as the source sent it.
- **"ROWS WRITTEN: 5843" WAS A FIGURE NOBODY HAD CHECKED.** The failing run
  printed it for a source where 17 accounts wrote nothing, because the counter
  was incremented from the payload rather than from the upsert's result. Rows
  **read** and rows **stored** are two numbers now, and **a write failure exits
  4** — a partial capture of data that stops existing on 1 January must not go
  green, and this one did.
- **AFTER: 47 of 47 accounts stored, `0 repeated record(s) DROPPED · 32 row(s)
  merged onto a shared name`, artist-level plays unchanged at 173,452.** The
  total holding while the row count falls by exactly 32 is the check that it
  merged rather than lost or invented anything. Confirmed in the table:
  `colliding_keys = 0`.
- **`test_wrapped_capture.mjs` is the FIRST test of this script**, mutation-tested
  ten ways. The behavioural half drives `collapseRows` directly, so **a module
  that never calls it passes every one of those checks** — that is the state the
  fix replaced, and it needs its own source assertion (*"captureSource CALLS
  collapseRows"*) beside the position checks, or the only thing that notices is
  a precondition failing with an index of `-1`, which reads as a broken harness.

**REACH, measured after** (`supabase/2026_12_probe_wrapped_coverage_after.sql`,
read-only, fans not rows): **122 → 143 fans with a chart**, 20 of them from
several sources. Per source: lastfm 122 fans / 250 handles, **statsfm 29 / 47**,
extension 12 / 1 (it pools a fan's Spotify accounts), chartsfy 4 / 6. Stats.fm
delivered **album rows for all 29** — `top/albums` was a guess when it was
written, and it is the only endpoint that gives a non-Last.fm fan a real album
chart.

- **THE "58 ACTIVE FANS WITH NOTHING" FIGURE IS NOT COMPARABLE WITH THE 75 THIS
  PROBE REPORTS.** The earlier one counted a 30-day window and this one
  `day_key >= '2026-12-01'`, so the denominators differ (176 against 213).
  **Only the captured count is comparable: 122 → 143.** Quoting 58 → 75 would
  read as the capture having made things worse.
- **WHY ONLY +21 AND NOT +58:** the 32 Stats.fm-only fans were counted from
  `linked_accounts`, i.e. fans who have a handle — and **20 of 70 Stats.fm
  handles answer 404**, with 3 more returning nothing. A linked handle is not a
  readable account, which is the same gap as the 90 dead Last.fm handles and the
  ~30 mistyped ones this file records elsewhere. **No backend change reaches
  those**; the handle has to be corrected.

### THE SOURCES ARE SUMMED, IT CAN DOUBLE COUNT, AND THAT IS THE OWNER'S CALL

A fan whose Spotify feeds both Last.fm and the extension is counted twice and
nothing dedups them. Measured per fan per artist, 2026-12-30: of **400,164**
extension plays on the **10** fans carrying both, taking the per-artist **MAX**
instead of the sum would remove **231,794 — 58%**.

| fan | ext plays | last.fm plays | agreement | its ceiling | Spotify accounts |
|---|---|---|---|---|---|
| 1 | 164,514 | 67,018 | 40.7% | **40.7%** | 10 |
| 2 | 160,647 | 91,478 | 56.3% | 56.9% | **57** |
| 3 | 39,633 | 97,452 | 40.1% | 40.7% | 20 |
| 4 | 27,370 | 138,790 | 19.7% | **19.7%** | 6 |
| 6 | 2,436 | 167,771 | 1.5% | **1.5%** | 4 |

**The sum is kept, and not by default:**

- **EVERY ROW SITS AT ITS OWN AGREEMENT CEILING** (`thinner/thicker`), so the
  agreement figure is **saturated and carries almost no information**. Over five
  artists it could hardly do otherwise — two unrelated Spotify accounts both
  streaming BLACKPINK agree perfectly on the artist axis. CLAUDE.md records this
  exact misreading costing a wrong conclusion on the Stats.fm↔Last.fm pair.
- **THE HEAVIEST FAN REPORTS FAR MORE ON THE EXTENSION THAN ON LAST.FM** —
  164,514 against 67,018, across 10 Spotify accounts. If these were one
  account's listening Last.fm would be the **superset** and therefore larger. It
  is far smaller, which is Last.fm's **daily scrobble cap (error 5)** refusing
  them — and that refusal is the whole reason the extension exists.
- **NOTHING IN ANY TABLE BINDS A SPOTIFY ACCOUNT TO A LAST.FM HANDLE**, so
  neither choice is provable. Summing over-counts and is **reversible**, because
  every row now carries its source; cutting 58% off a one-shot capture is not.

So the decision is made on the **read**, not at capture, and
`wrapped_scrobble_charts_sources` + `coverage.sources` (with
`multiSourceFans`) is what makes it a number instead of a guess. **That is what
"so we can detect issues" asked for**: a silent sum is exactly what cannot be
detected.

- `artist_plays` is reported **artist-kind only**: `sum(plays)` over every kind
  counts one play up to three times (as an artist, as an album, as a track) and
  would be a headline figure that means nothing.
- On the personal panel `multiSourceFans` is **null, not 0** — that read is one
  fan and cannot know how many fans carry several sources, and a 0 would assert
  that none do.

---

## ONE RECORD WAS TWO ROWS, AND A LONG RELEASE NAME HID A SINGLE

Reported 2026-12-30 against the owner's own chart: *"Deadline and deadline ep
are the same album"* and *"Leave with me, goals are singles"*. Both true, both
in `wrAlbumsOnly`, and they are **two different faults** that happen to produce
the same symptom — a card that should not be there.

- **THE STORE SUFFIX IS A SHOP'S SHELF LABEL, NOT PART OF THE NAME.** A fan
  whose scrobbler reads Apple Music files the plays under `DEADLINE - EP`; a
  Spotify-fed one files them under `DEADLINE`. The exact-name lookup saw an
  album it did not know, kept it as an unknown, and the record's figure was
  split across two cards — **562,761 and 7,592, the second one on two sources**.
  Measured: **361 distinct album strings** on the board carry a
  ` - EP` / ` - Single` suffix and 3,490 carry a bracket, so neither shape is a
  one-off.
  - **Stripping it is safe where the loose key below is not**, and that is the
    whole reason they are separate rules: `- EP` says nothing about WHICH
    recording this is, so there is no pair it can conflate.
- **THE CATALOGUE KNOWS THE SONG BY ITS SHORT NAME AND THE RELEASE BY ITS LONG
  ONE.** `artist_tracks` holds `Leave With Me` on the album `Leave With Me
  (Featured in Always Lalisa)` and `Goals` on `Goals (FIFA World Cup 2026™)` —
  one-track releases — so the CHART row carries the long name, which matched
  neither the release set nor the song set and fell through as an album. Same
  shape: `Sun Showers (From "The Angry Birds Movie 3")`, `Power Trip (from
  GTAVI: The Album)`, `EYES CLOSED (with ZAYN)`, `Dracula (with JENNIE)`.
- **THE MARKER GUARD IS WHAT MAKES THE SECOND RULE SAFE, and without it the
  rule undoes a decision already taken.** `KILL THIS LOVE (JP Ver.)` cuts back
  to `kill this love`, which IS a song, so it would be folded into the Korean
  EP — two different recordings merged, which this file already flags as the
  ambiguity the cover code refuses to resolve. **What separates them is what
  the bracket SAYS**, so the different-recording marker list decides: a
  version, remix or live cut is left alone to chart on its own.
  - **ONE TEXT IN TWO FILES.** `WR_OTHER_EDITION` in `api/wrapped.js` is
    textually identical to `DIFFERENT_RECORDING` in `api/cron-scrobbles.js` and
    `test_wrapped_charts.mjs` §23b reads both files and compares the literals.
    It is a copy rather than an import because `wrAlbumsOnly` is synchronous
    while that module can only be loaded lazily (unguarded `Redis.fromEnv()`),
    and a guard that goes missing when an env var does would silently merge two
    different records.
- **ROWS THAT RESOLVE TO ONE RECORD NOW MERGE.** `scrobbleCharts` keys
  `byAlbum` on the RAW `artist + album` string, so case and spacing variants
  arrive separately too; this is where they come back together. The merged row
  takes the CATALOGUE's spelling, and **only where the row's own name had to be
  normalised to get there** — an exact match still charts under the name the
  scrobblers reported, so the change is invisible to every row that was right.
- **`deduped` AND `longNames` ARE THEIR OWN COUNTERS**, never folded into
  `merged` or `droppedSingles`: two rows of one record under two names, a
  single recognised only by its long name, and an edition folding into its base
  are three different facts with three different fixes.
- **LIVE 2026-12-30: `deduped: 67, dedupedPlays: 24,216, longNames: 7`**,
  `shape: v18`, and a probe with `forbid` on all three reported names passes.
  The chart reads SQUARE UP · Ruby · PRESS PLAY · ME · Fallen Angel · DEADLINE ·
  BORN PINK · Alter Ego · AMORTAGE.
- **KNOWN RESIDUAL, named rather than smoothed over:** `EYES CLOSED (with ZAYN)
  [BARE/UNVEILED]` still charts, because its loose key is not a catalogue song
  name — an unrecognised name is KEPT, which is the direction that cannot
  delete JENNIE's album of the year.
- **`CACHE_SHAPE` v17 → v18.** A stale payload holds the **old chart**, not a
  missing key, so without the bump the fix looks like a failed deploy for six
  hours.
- Mutation-tested six ways, every anchor asserted applied exactly once and
  `api/wrapped.js` md5-verified back: suffix never stripped, i.e. the shipped
  bug (4 failures), loose rule removed, the other shipped bug (4), marker guard
  dropped (5), rows pushed instead of merged (4), merged row keeping the
  suffixed name (3), the marker list drifting (3).

---

## "YOU'RE UNDER COUNTING STREAMS" — PART OF IT WAS THE WINDOW AND PART OF IT WAS REAL

Reported 2026-12-30 against a Recap slide reading **158,068** next to a badges
page whose per-song all-time figures sum to **~390,412**:
*"you're definitely under counting streams. I told you You need to sum scrobbles
from lastfm+musicat+listenbrainz+chartsfy+extension!!!!!!!!"*

**THE TWO FIGURES ARE NOT THE SAME MEASUREMENT, AND SAYING SO IS NOT AN ANSWER.**
The badges page is all-time, as the scrobblers report it — one integer per song
with no dates inside it, covering a fan's whole listening life, which for a
Last.fm account reaches back years. The Recap covers **2026-06-30 onward**. So
part of the gap is correct by construction. The rest had to be measured, and it
was: `2026_12_probe_wrapped_undercount.sql`.

- **NINE TRACKED SONGS CARRIED ALMOST NO HISTORY, every one of them `first_day`
  2026-12-30** — the day the writer that had never written them was fixed.
  Board-wide window plays before the repair: `tarantino 270 · flower 119 ·
  rockstar 108 · ttte 108 · solo 66 · cutuoff 16 · cobra 8 · sweat 3 · v12 2`.
- **AND THE LOSS WAS CONCENTRATED WHERE IT HURT MOST.** The campaign became
  eight tracks on 2026-12-15, and the four added that day — FLOWER, SOLO, toxic
  till the end, Rockstar — are exactly four of the nine. **A fan streaming the
  current campaign had a fortnight of it recorded as nothing.**
- **SIZED OVER THE SAME WINDOW, not against the all-time figure**, using the
  captured charts (`2026_12_probe_wrapped_undercount2.sql`). For the reporting
  fan: `lastfm 11,051 · extension 12,097 · statsfm 2,861 · chartsfy 105` of
  those nine songs — **~12,800 taking the largest source per song, ~26,100
  summing them**, against ~108 recorded. The all-time figure for the same nine
  is 55,279, so **quoting that as the hole would have overstated it 2–4×**.

**THE REPAIR: `2026_12_backfill_daily_from_raw.sql`, APPLIED 2026-12-30,
+78,047 PLAYS ACROSS 222 FANS.** `extension_scrobbles` and `chartsfy_scrobbles`
are OUR tables, hold one row per play with a timestamp and already carry the
resolved `track_id`, so a day-by-day backfill from them is exact arithmetic over
data we already have — no API budget, no third party.

| | before | after |
|---|---|---|
| flower | 119 | **10,745** |
| ttte | 108 | **9,682** |
| tarantino | 270 | **7,093** |
| rockstar | 108 | **5,889** |
| solo | 66 | **5,018** |
| v12 / cobra / cutuoff / sweat | 2 / 8 / 16 / 3 | ~**1,000** each |
| board-wide window total | 1,471,807 | **1,549,854** |
| the reporting fan's own total | 158,176 | **190,611** (+20.5%, +10 days) |

- **THE 16 SONGS ALREADY BEING WRITTEN GAINED TOO** — jump +10,661, shutdown
  +4,754, click +3,691, go +3,686 — because the extension had seen days the
  daily store had not, **including 2026-08-09 to 08-12, four days older than
  the store's own first row.**
- **IT CANNOT INFLATE A DAY, which is the only reason it was safe to apply.**
  Every write is `greatest(recorded, observed)`, so a column only ever rises, and
  only to a count of real rows that fan's own extension really sent on that UTC
  day. This file is explicit that a daily figure is a high-water mark and an
  inflated one can never be lowered — which is exactly why the merge is
  `greatest()` and **not a sum**, and why extension and Chartsfy are maxed
  against each other rather than added (the live pipeline dedups one against the
  other for a fan who routes one Spotify account through both).
- **DRY BY DEFAULT, AND THE DRY RUN IS THE APPLY.** The last line of the file is
  `rollback`; flipping that one word to `commit` applies it. So the report is
  produced by the same statements that will run, rather than by a second query
  that could disagree with them. Re-running is a no-op.
- **THE COLUMN LIST IS READ FROM THE TABLE**, driven off `information_schema`, 
  because a hand-kept list of 25 ids is the precise fault being repaired.

**WHAT IS STILL MISSING, STATED RATHER THAN IMPLIED AWAY.** This is a FLOOR, not
the whole repair. Last.fm, Stats.fm and ListenBrainz hold the rest of those nine
songs' window history and each needs a paged per-fan read; `user.getRecentTracks`
is the only Last.fm method with dates in it and a day-level backfill across 356
handles is tens of thousands of calls. **Not done.** The practical consequence:
a fan whose plays went only to Last.fm still has those nine songs short for the
window, and the daily figures are high-water marks so nothing repairs it later.

**AND THE CAPTURE WAS READING FOUR SOURCES OUT OF SIX.** The owner's list names
six; `READERS` held `lastfm, statsfm, extension, chartsfy`. Measured:
`lastfm 184 fans · statsfm 48 · musicat 12 · listenbrainz 9 · chartsfy 6 ·
librefm 4`.
- **ListenBrainz is now read** (2026-12-30), and it is the only one of the two
  missing sources that can give a real **album** chart — full listen history
  with timestamps, free and ungated, every listen carrying `artist_name`,
  `track_name` AND `release_name`, where `extension_scrobbles` and
  `chartsfy_scrobbles` store no album string at all. Live: **490 rows stored
  across 5 fans, 91 artist · 150 album · 249 track**; the other 5 handles are
  genuine 404s, the same dead-handle population as the Last.fm side.
  - **IT REFUSES RATHER THAN RETURNING SHORT.** The upsert OVERWRITES, so a
    truncated page walk would replace a good capture with a smaller one,
    silently and for good — the same shape as the 1000-row PostgREST cap that
    *"looks like an answer"*. Running out of pages throws and the account is
    reported as failed.
  - **An album row is written only where the listen carried a `release_name`.**
    A missing one is a property of the CLIENT the fan scrobbles with, so writing
    a blank would put every such play on one nameless record that looks real.
  - The page cap is read **at call time, not module scope**, so the refusal can
    be driven without walking 300,000 fixture listens — the suite went from a
    minute a run to one second, and a check that slow is a check that gets
    removed.
- **MUSICAT IS STILL NOT READ, DELIBERATELY.** Its API takes an arbitrary
  `range: {start, end}`, so a windowed read is possible — but only for the five
  artists we hold UUIDs for and for **10 of the 25 campaign songs**
  (`MC_TRACKS` in `api/proxy-image.js`), with **no albums at all**. A reader
  that quietly stops at ten songs is its own kind of wrong number, and the id
  tables would have to be shared with the capture first. 12 fans. **Decide it
  rather than inherit this paragraph.**

**THE WRITE RUN FAILED EVERY ACCOUNT ON A CHECK CONSTRAINT, AND THAT IS THIS
FILE'S OWN RECORDED FAULT ARRIVING A SECOND TIME.** `wrapped_scrobble_charts`
carries `wrapped_charts_source_chk`, an allowlist, and `listenbrainz` was not in
it: `read OK: 0 · failed: 10 · rows STORED: 0`. The note above about
`linked_accounts.source` says the same thing in the same words — *"the
constraint had already been widened once, in a separate file, in SQL, that
nothing in the JS half references"*.
- **A DRY RUN CANNOT CATCH IT**, which is what makes a test the only guard: with
  `WRITE=0` nothing is written, the constraint is never consulted, and the run
  reports every row read and looks perfectly healthy. The dry run immediately
  before it did exactly that.
- `test_wrapped_capture.mjs` §7 now reads the allowlist out of the migration and
  compares it against the keys of `READERS`. **The other direction is
  deliberately not checked**: a name allowed with no reader behind it is a
  widening applied ahead of the code, which is the safe order, and failing on it
  would make that order impossible.

---

## THE PRO GATE TOOK 113 FANS OUT OF THE DAILY STORE FOR 27 DAYS, AND THE LEADERBOARD LOOKED FINE THE WHOLE TIME

Reported 2026-12-30 as *"yesterday streams. Blinksunited misses entirely from
29/12, blackpinkshazam has VERY LOW streams, and i think my account is under
counted as well... I'm sure our works on scrobblers and dedupes and duplicates
messed everything up."* The symptom was real. The cause was not the dedup work,
and chasing that first would have been a day spent in the wrong file.

**MEASURED** (`supabase/2026_12_probe_daily_row_shape.sql`, read-only). Rows in
`user_daily_counts`, per day:

| | |
|---|---|
| 2026-11-27 … 12-01 | **171 171 171 171 171** |
| 2026-12-02 … 12-28 | **58 59 59 59 59 58 … 60 60** |
| 2026-12-29 | **172** |
| 2026-12-30 | 213 |

A cliff of 171 → 58 overnight on 2 December, holding flat for 27 days, and
recovering the day Pro came back. **2026-12-01 is the day Last.fm's API went
Pro-only (error 33)**, and this file already records those runs: 55 refreshed,
119 failed. So **~113 fans have NO DAILY ROW AT ALL for 2–28 December.**

- **THE ASYMMETRY IS WHY NOBODY SAW IT, AND IT IS ALREADY WRITTEN DOWN ONE
  SECTION UP.** *"A failed user keeps their row"* — `refreshUser` throws, the
  caller catches, and an established fan keeps their last successful **board**
  values. So the leaderboard stayed fully populated with stale numbers and the
  endpoint answered `200 {ok:true}`, while the **durable per-day store** — which
  the badges grid, `/api/user-week`, the voting gate and the whole Recap read —
  simply had nothing. One outage, two stores, and only the quiet one broke.
- **THE DEDUP WAS RULED OUT BY READING THE LOG, NOT BY ARGUING.** Refresh run
  `52745628251`: `lastfm dedup: extension ON · statsfm off`, and exactly **one
  fan's dedup fired** — `gotouchgrass102 — dropped 100 (widest 1s of the 15s
  tolerance)`. One fan, one hundred plays. That cannot move a board, so
  *"dedupes and duplicates messed everything up"* is not what the evidence
  shows. **The owner's instinct about the symptom was right and their guess at
  the mechanism was wrong, and both halves had to be said.**
- **29 DECEMBER IS NOT LOW BOARD-WIDE** — 13,852 against 14,231 and 13,217 on
  the two days before it. What is low is particular fans, which is what the
  window of the repair has to cover.
- **A BOARD ROW KEY IS NOT A PROFILE USERNAME, which cost two empty probes.**
  `blinksunited` and `blackpinkshazam` have **no `profiles.username` row at
  all**; they exist only as `linked_accounts.source_username`
  (`lastfm/Blinksunited`, `lastfm/blackpinkshazam`,
  `listenbrainz/blackpinkshazam`). A probe keyed on the name the owner reads off
  the board returns nothing and looks exactly like a fan with no data.

**THE REPAIR: `backfill_lastfm_daily.mjs` / `backfill-lastfm-daily.yml`.**
`user.getRecentTracks` is the only Last.fm method with dates inside it, so it is
the only way those 27 days can be recovered at all — and **the key stops being
used on 1 January**, so this window is the whole opportunity.

- **ONE MATCHER, IMPORTED, NEVER COPIED.** `lfmTrackIdFor` comes from
  `api/cron-scrobbles.js`, so the backfill and the hourly board cannot disagree
  about what a campaign play is. That module opens with an **unguarded
  `Redis.fromEnv()`**, which is why the workflow sets dummy Upstash variables:
  the client is constructed and never used. It also means `npm install` has to
  put `node_modules` at the **repo root** — Node resolves a bare import from the
  importing module's own directory upward, and the matcher lives in `api/`.
- **GREATEST, NEVER A SUM, and this is the one direction that cannot be
  undone.** A daily figure is a high-water mark (`Math.max` at
  `api/cron-scrobbles.js:3035`), so a day inflated by double counting keeps its
  floor for ever while a day left short can be raised by any later run. For the
  ~113 fans with no other scrobbler the two are identical anyway — their Last.fm
  figure IS their figure. **A fan's OWN handles are summed with each other**,
  because a fan runs several precisely to get past Last.fm's daily scrobble cap.
- **Dry by default; re-running is a genuine no-op** (a row whose every column is
  already ≥ ours is not written at all, rather than written identically). A
  column the table lacks is **skipped AND NAMED** — PostgREST rejects a whole
  request over one unknown column, which is how the Chartsfy day-end repair did
  nothing for its entire life.
- **Validated against the real API before writing anything**: 6 handles, 90
  calls, deepest handle **57 pages** against a 400 cap, 17,085 scrobbles of which
  12,590 tracked, 23 rows created + 25 raised, +2,177 plays. One handle answered
  `error 6: User not found` — a genuinely dead handle, counted and named.
- **Mutation-tested eight ways**: merge sums instead of taking the greater (5
  failures), unknown column written (2), no-op row written (2), now-playing
  stamped with now (2), window bound unenforced (2), `totalPages` ignored (4),
  page cap returning a partial window (1), error 33 not flagged per run (1).
  - **THE NOW-PLAYING MUTATION PASSED AT FIRST — fails=0 — AND THE FIXTURE WAS
    WHY.** With a window ending before today, a play fabricated at "now" falls
    **outside** it and the window filter drops it, so the bug was invisible. The
    harness's window end is in the future on purpose now, and the check is stated
    as an **absence**: no day outside the fixture's own two. *A fixture that
    removes the case is worse than no fixture*, again.

**THE FIRST WRITE RUN COMPUTED 185,417 PLAYS AND STORED NONE OF THEM, AND THE
CAUSE IS POSTGREST RATHER THAN THE SCHEMA.** `null value in column "jump" of
relation "user_daily_counts" violates not-null constraint`, at batch 0 — on a
column that plainly carries `default 0`.

- **A BATCH UPSERT USES THE UNION OF THE PAYLOAD'S KEYS, AND FILLS A KEY A ROW
  LACKS WITH `NULL`, NOT WITH THE COLUMN'S DEFAULT** — then writes that `NULL`
  back through `DO UPDATE SET col = excluded.col`. So a row carrying only the
  songs its fan played failed two ways at once: rejected outright on a not-null
  column, **and**, on any row that did insert, it would have **zeroed every song
  that fan did not play that day.** The second is the dangerous one — it reads
  as a successful write and silently empties a day.
- **A DRY RUN CANNOT SEE EITHER.** Nothing is sent, so no constraint is
  consulted and no column is overwritten; the 6-handle dry run immediately
  before reported 23 rows and looked perfect. **Same shape as the ListenBrainz
  CHECK constraint one day earlier**, and the lesson is the same: a constraint
  and an overwrite are both properties of the WRITE, so only a write tests them.
- **The fix is a complete key set on every row**: an unplayed song takes the
  **stored** figure, never 0; a brand-new row gets 0, which is the truth. A
  figure can still only rise.
- **A whole-row write is only safe where nothing else writes that row, so a
  window reaching today is now REFUSED.** Nothing writes a past day (the
  Chartsfy day-end repair touches yesterday and only rows that already exist);
  today's row belongs to the hourly cron, which recomputes it from every source,
  so the gap between this script's read and its write could hand back a figure
  the cron had just raised. **The guard is inside `main()`, not beside the
  constants** — a module-scope `process.exit` makes the module unimportable, and
  the test harness died on the import instead of running a single check.
- **EVERY OTHER BATCH UPSERT IN THIS REPO IS SAFE, CHECKED RATHER THAN ASSUMED.**
  The all-tracks write in `api/cron-scrobbles.js` loops `writable` for **every**
  id, so its rows are uniform by construction; `api/leaderboard.js`'s `core` and
  the per-release blocks are single objects of fixed shape. The property that
  saves them is **uniform keys**, which looks incidental and is load-bearing —
  do not "optimise" one of those loops into skipping a zero.
- Mutation-tested three more ways on top of the eight above: only played columns
  written, i.e. the shipped bug (3 failures, naming the missing columns), an
  unplayed column zeroed rather than kept (6), the today guard removed (1).
  - **The key-set check first printed its detail through a 90-character slice**,
    so two complete key sets truncated and read exactly like a short row — a
    label that manufactures the failure it is looking for. It reports a count and
    the missing names now.

**DECEMBER APPLIED 2026-12-30, run `52758320626`:**

| | |
|---|---|
| handles read | **262 of 355** (93 failed, 83 `error 6: User not found`) |
| Last.fm calls | 2,055 · deepest handle **102 pages** of a 400 cap |
| scrobbles in window | 348,513, of which **250,778 tracked** |
| rows created / raised | **875 / 245** |
| **plays recovered** | **171,178** |
| rows stored | **1,120** |

**VERIFIED AGAINST THE TABLE, NOT AGAINST THE LOG**
(`2026_12_probe_daily_row_shape.sql` re-run): rows per day for 2–28 December
went **58–60 → 86–96**.

- **IT DOES NOT RETURN TO 171, AND THAT IS CORRECT RATHER THAN A SHORTFALL.**
  Before December the cron wrote a row for **every fan it refreshed**, including
  rows of all zeros; the backfill writes a row only where a fan actually
  scrobbled a tracked song that day. For plays, best day and streaks a zero row
  and no row are the same thing. **Do not read 90 against 171 as the repair
  having half worked.**
- **29 DECEMBER GAINED ONLY +992, which is the check that it fixed the right
  thing.** That day already carried 172 rows because Pro was back that morning,
  so the cron had covered it; every other day in the window gained 3,000–11,000.
  The repair is concentrated exactly where the measurement said the hole was.

**THE THREE ACCOUNTS THE OWNER NAMED, measured**
(`2026_12_probe_named_accounts_dec29.sql`). **The write timestamp is what tells
the repairs apart**: `11:50:53.117498` is the raw-play SQL backfill (one
transaction, microsecond precision, every row identical), while
millisecond-precision stamps are the cron or the Last.fm backfill.

| | 26/12 | 27/12 | 28/12 | 29/12 | 30/12 |
|---|---|---|---|---|---|
| `blinksunited` | 0 | 3,142 | 2,732 | **2,238** | 0 |
| `blackpinkshazam` | 1,136 | 4,008 | 3,232 | **240** | 581 |
| `alice9629` / `demibandwout` | 1,582 | 4,747 | 3,891 | **1,850** | 526 |

- **THREE OF THE FOUR HANDLES ARE ONE FAN ROW.** `alice9629` (lastfm +
  chartsfy) and `demibandwout` (statsfm) are the same `app_user_id`, so they
  cannot be read as independent evidence about each other — which is what
  *"I streamed with all 3"* invites.
- **`blinksunited`'s 29/12 was recovered by the EXTENSION backfill, not by
  Last.fm** (stamped 11:50). **`blackpinkshazam`'s 27th and 28th were raised by
  the Last.fm pass** (13:34), i.e. they were inside the outage window.
- **`blackpinkshazam`'s 240 on the 29th IS the Last.fm figure.** The backfill
  wrote it, so Last.fm's number was higher than what was stored and 240 is the
  result. Their other source is **ListenBrainz, which has no day-by-day
  backfill** — nor does Stats.fm. That is the gap behind a figure that still
  reads low, not a fault in this repair.
- **THE 29TH BEING DOWN ~50% ACROSS ALL THREE IS NOT DIAGNOSED, AND MUST NOT BE
  WRITTEN UP AS IF IT WERE.** Board-wide the 29th read 13,852 against 14,231 and
  13,217 on the two days before it, so it was **not a low day**; the 27th–28th
  were a weekend and the 29th a Tuesday. A quieter weekday and a real gap are
  both consistent with this, and nothing measured separates them.

**THE WHOLE WINDOW, 30 JUNE → 29 DECEMBER, APPLIED 2026-12-30 in seven
sequential runs (13:56 → 15:44 UTC).** One at a time deliberately: two in
parallel would put ~8 calls/sec against a ~5/sec key the live site shares and
draw error 29.

| window | rows stored | created | raised | plays gained |
|---|---|---|---|---|
| 30 June | 51 | 51 | **0** | 10,262 |
| July | 1,876 | 1,876 | **0** | **457,995** |
| August | 1,961 | 953 | 1,008 | 248,561 |
| September | 1,699 | 576 | 1,123 | 147,753 |
| October | 1,419 | 556 | 863 | 160,409 |
| November | 1,491 | 444 | 1,047 | 167,349 |
| December | 1,120 | 875 | 245 | 171,178 |
| **total** | **9,617** | | | **1,363,507** |

**THE THREE CAUSES ARE VISIBLE IN THE created/raised SPLIT, and that is the
useful part of this table.** December is mostly **created** — the Pro gate took
rows away. September–November are mostly **raised** — the rows were there and
the nine late-column songs had no Last.fm history inside them. **July and 30
June are `raised: 0`, every row new**, because `user_daily_counts` itself began
**2026-08-13**: the Recap's window opens 30 June, so its first six weeks had no
per-day data at all. This file's own coverage note said so — *"a best day, a
streak or a month-by-month shape starts mid-August and silently omits the launch
weeks"* — and that gap is now closed. **July is the largest month of the
backfill at 457,995 plays, none of which previously existed in a form the Recap
could read.**

**MEASURED AFTER, board-wide** (`2026_12_probe_wrapped_undercount.sql`): June
10,262 · **July 457,995** · **August 558,897** · September 439,862 · October
342,709 · November 365,291 · December 428,050. And `jump`, `shutdown`, `go`,
`ddududu`, `ttte`, `flower` and `rockstar` now all report **`first_day
2026-06-30`**, with `jump` carrying plays on **181 of the window's ~183 days**.

- **DO NOT QUOTE A SINGLE COMBINED BEFORE/AFTER FIGURE from these two probes.**
  The backfill's own arithmetic excludes `by_source`, `chartsfy_counts` and `id`
  while this probe excludes only `id`, so their totals are not the same measure
  and differencing them invents a number. The per-run `plays gained` column
  above is internally consistent and is the figure to use.

**WHAT THIS DOES NOT REPAIR, stated rather than implied away.** The other
scrobblers' share of those days is unaffected and was never missing — only
Last.fm's was, and **ListenBrainz and Stats.fm still have no day-level backfill
of their own** (9 and 48 fans; neither is Pro-gated, so neither is deadlined by
1 January). And a fan whose Last.fm handle is one of the ~90 dead ones is
unreachable by this or anything else: the handle has to be corrected. The run
measured that population exactly — **93 of 355 handles failed, 83 of them
`error 6: User not found`** (`remspot32`, `Humah kim`, a pasted profile URL, two
first names typed into the field), which matches the dead-handle count this file
records from a completely different probe.

---

## THE PAGE AND THE TABLE ARE TWO DIFFERENT STORES, AND NOTHING BRIDGES THEM

Reported 2026-12-30: *"Blinksunited misses entirely from 29/12, blackpinkshazam
has VERY LOW streams, and i think my account is under counted as well."* Every
probe run that day read `user_daily_counts`, found the 29th populated, and
reported it repaired. **The leaderboard's past-day view does not read that
table.** Five wrong attributions in a row came out of that one gap, and the
thing that finally found it was the owner repeating the one number no probe
could reproduce.

- **A PAST DAY IS SERVED FROM `leaderboard_archive`, A `users` JSON BLOB FROZEN
  ONCE AT ~23:53 ON THE DAY ITSELF** by `archivePeriod()` in
  `api/cron-scrobbles.js`, and read back verbatim by `api/leaderboard-archive.js`.
  **Nothing ever recomputes it from `user_daily_counts`.** So 2026-12-29 froze
  while fans the refresh rotation had not yet reached still read 0 — the night
  Pro came back, when every Last.fm account became expensive again — and the
  raw-play restore (11:50) and the Last.fm backfill (13:34) landed twelve hours
  later in a store the page never opens.
- **`api/wrapped.js` READS IT TOO**, for the board-wins slide: it pages the
  archive and ranks each day's blob. So a stale snapshot is not only a
  leaderboard problem — it decides *"YOU TOPPED THE BOARD N TIMES"*.
- **The proof was the 28th and the 30th matching to the digit while only the
  29th diverged.** One day out of three disagreeing is a fact; all three
  disagreeing would have been a probe bug.

    | day | account | archive | table |
    |---|---|---|---|
    | 28 Dec | blinksunited | 1030 | 1030 |
    | **29 Dec** | **blinksunited** | **0** | **843** |
    | **29 Dec** | **blackpinkshazam** | **43** | **103** |
    | 30 Dec | blinksunited | 835 | 835 |

- **THE EXISTING REPAIR WAS UNSAFE TO RUN, AND THE DRY RUN IS THE ONLY REASON
  THAT WAS CAUGHT.** `?action=repair-daily-archive` summed each day's total from
  `jump/shutdown/ddududu/ltal/go` while the board's own `daily_all` is
  `sumTracks(todayCounts)` over **all 25** `TRACKS`. Measured on 2026-12-29
  before the fix: **3 entries raised and 28 LOWERED** — `gotouchgrass102`
  4207 → 1208, `Almaxbnk` 2014 → 408, `yana` 82 → 0 — while correctly fixing
  `blinksunited` 0 → 1848. **Fifth instance in this file of a hand-written track
  list silently narrowing a published figure.** It is driven off `rankTids()`
  now; that file held **four** hand-written copies of the same 25-id list.
- **THE COLUMNS COME FROM THE ROWS, NOT FROM A LIST.** PostgREST rejects a whole
  request over one unknown column, so naming a song whose migration had not
  landed would make the repair fail outright rather than skip it — the fault the
  Chartsfy day-end repair shipped with. A song with no column **keeps its
  archived figure** rather than contributing 0, or a missing migration lowers the
  total by that song's plays, which is the very failure being fixed arriving one
  level down.
- **A SAME-DAY ENTRY THAT WOULD GO DOWN IS A REFUSAL (409), NOT A WARNING.** The
  per-track rule is a max, so a same-day entry can only drop if the sum is taken
  over fewer songs than the board used — i.e. this defect returning by another
  route. This writes **finalized history for the whole board** and a re-run does
  not undo it. `flipped` entries are excluded, because replacing another day's
  counts outright is meant to be able to lower. `loweredCount`, `skippedTracks`
  and `trackColumns` are reported apart from `changed`: **a `?` for
  `trackColumns` means the deploy predates this fix**, never that there was
  nothing to report.
- **SWEPT THE WHOLE WINDOW, 30 June → 29 December, on the owner's decision**
  (`from`/`to` range mode, which STOPS on any lowered entry, any
  `trackColumns != 25`, any non-empty `skippedTracks` or any HTTP but 200/404 —
  a sweep that carries on after one bad day writes 180 more before anyone reads
  the log). **183 days: 139 changed, 6,526 entries raised, 0 stops**, the apply
  identical to the dry run, and a re-dry of the biggest day (28 Aug, 92 changes)
  reads `changed=0`.
  - **Nothing before 11 August changes, and that is coherent rather than
    suspicious**: `user_daily_counts` began 13 August, so the June–July rows the
    Last.fm backfill *created* are new to the table while those days' snapshots
    already held the real figures from the live board at the time.
  - **It can change WHO topped a day**, since the ranking falls out of the
    totals. That is someone's history moving retroactively and it was put to the
    owner as a decision, not done quietly.
- **THE METHOD FAILURE IS THE PART WORTH KEEPING.** Five attributions, each from
  a measurement that did not answer the question asked: Last.fm *(from a write
  timestamp, which only shows the backfill touched the row — Last.fm held 641
  plays for 27–28 Dec against 7,240 stored)*; then ListenBrainz *(by elimination,
  and `by_source` reads zeros for it)*; then "nothing is being lost" *(off
  `extension_scrobbles` bucketed by `created_at`, the arrival time, when the
  restore buckets by `listened_at`, the play's own start)*; then "fewer accounts,
  less streaming" *(the raw rows are flat — 58/98/67/62/60 jump across 24–30 Dec,
  the 29th entirely normal)*; then "the 29th is repaired" *(the wrong store)*.
  **When a figure the owner is reading cannot be reproduced, find out which store
  they are reading before explaining the number.**
- **`by_source` LABELS FIGURES THE EXTENSION CANNOT HAVE PRODUCED.** It credits
  "BU Extension" with 1,789 jump on 27 Dec where the raw table holds 98 rows, and
  `extension_counts()` is a plain `count(*)` over a table with one row per play
  and a second-granular unique key, called identically by the server and the
  client. **Not explained, and not to be written up either way** — the likeliest
  candidate is the fan's own browser posting client-computed scores, which is the
  only place Libre.fm can be read at all (Cloudflare refuses our datacenter IPs),
  and that row carries `librefm/souralis`. Ninth instance of a label asserting a
  cause nobody checked, this time in the data rather than in a message.

## A PAGINATED READ ON A NON-UNIQUE SORT KEY RETURNS A DIFFERENT NUMBER EVERY TIME

Found 2026-12-31 from the owner asking *"How did i go from over 10% to just
6%?"* about the Recap's *"of every campaign stream we logged, N% was you"*
slide. The fall itself was real and correct (below). Chasing it turned up a
second thing: **the denominator was a different number every time anyone
asked.** One quantity, four readings:

| asked | community totalPlays |
|---|---|
| SQL over the same rows, twice | **2,614,742 · 2,614,742** |
| the cached API payload | 2,628,403 |
| `/api/wrapped?fresh=1` | 2,618,230 |
| `/api/wrapped?fresh=1` again | **2,636,548** |

A spread of **21,806 plays**, always above the truth.

- **THE CAUSE IS ONE MISSING COLUMN IN AN `ORDER BY`.** `allRows()` paged
  `user_daily_counts` with `.order('day_key')` and nothing else — and every fan
  on the board has a row for the same day, so one `day_key` is 200+ **tied**
  rows that Postgres may return in any order. `OFFSET n LIMIT 1000` re-sorts on
  every page request, so a row sitting at index 999 on one pass sits at 1000 on
  the next: it comes back in **both** pages and is counted twice, while whatever
  displaced it is never read. Postgres gives no stability guarantee for tied
  rows across separate queries, and the tie order moves with the plan.
- **IT SURVIVED BECAUSE EVERY READING IS PLAUSIBLE ON ITS OWN AND NOTHING EVER
  COMPARED TWO.** There is no error, no short page, no log line — just a
  headline number that is quietly wrong by up to 1%. The only reason it
  surfaced is that the owner remembered a different percentage.
- **THE PERSONAL PANEL WAS NEVER AFFECTED, which is why no fan could report
  it.** `allRows(sb, { appUserId })` is ~185 rows, so the first page is short
  and the loop never paginates. Exactly the three figures nobody can check by
  eye went wrong: the community total, the community song ranking and the
  community day chart.
- **Fixed by ordering on the whole primary key** (`day_key, app_user_id`),
  **plus a dedupe that REPORTS what it caught** (`pageDupes` in the payload).
  The two halves are independent and the mutations say so: dropping the
  tiebreaker loses rows (2,715 of 2,717 in the harness) while the dedupe keeps
  the *total* plausible, so a test asserting only the total passes against half
  the fix. **`pageDupes === 0` is the check that bites.**
  - The dedupe is not redundant: **OFFSET pagination against a LIVE table
    re-reads a row whenever an insert lands before the current offset**, and the
    hourly cron writes while the page is being read. A unique order does not
    help there; the dedupe does.
- **THE SAME SORT KEY WAS IN SIX OTHER PAGINATED READS**, all now carrying a
  tiebreaker. The one that mattered most is `extensionTimesByTrack` in
  `api/cron-scrobbles.js`, ordered by `listened_at` — second-granular, so ties
  are the norm. A phantom duplicate there becomes an extra **dedup candidate**,
  which can cancel a real Last.fm play; that is the irreversible direction this
  file keeps warning about. `api/ingest-scrobble.js` was already ordering by
  `id` and was the only one that was safe.
- **`CACHE_SHAPE` v18 → v19, and this is NOT a shape change.** The cached
  payload holds the inflated figure, so without the bump it is served for the
  rest of its TTL and the fix reads exactly like a deploy that never happened.
  **A cached wrong number is worse than a cold cache.**
- **VERIFIED LIVE:** `shape: v19`, `pageDupes: 0`, and two independent
  `?fresh=1` reads returning **2,614,847** and **2,614,847** — identical, and
  105 above the SQL truth measured an hour earlier, which is an hour of real
  streaming.
- **`test_wrapped_pagination.mjs` has two halves and the second is the one with
  a future.** It drives a fake that reproduces Postgres's freedom to reorder
  tied rows; and it walks **every** paginated read in the API, requiring the
  ordered-plus-`.eq()`-pinned columns to contain a known unique key of that
  table, so the next read written is covered with no edit there. An
  unrecognised table **fails** rather than passing — a read nobody could
  classify is the next instance of this bug.
  - **MY FIRST FIXTURE REMOVED THE CASE IT EXISTS TO TEST.** 10 days × **250**
    fans puts the tie-group boundaries exactly on 1000 and 2000, i.e. exactly
    on the page boundaries, so rotating a group could never push a row across
    one — and the central mutation passed §1 and §2 clean, caught only by the
    structural check. **247 fans** is the fixture; the row count per day must
    not divide the page size.
  - **THE SCANNER'S FIRST TWO WINDOWS WERE EACH WRONG IN THEIR OWN DIRECTION.**
    Stopping at the chain's `;` makes a query built across two statements
    (`let sel = sb.from(…); … await sel.order(…).range(…)`) **invisible**, and
    its mutation was caught by nothing; taking everything up to the next
    `sb.from(` swallowed an unrelated later `.range()` and flagged a six-row
    select of an aggregate view. It is the chain's own statement plus any later
    statement mentioning the variable it was assigned to.
  - Mutation-tested seven ways, 1–4 real failures each.
- **THE SHARE ITSELF WAS NOT A BUG, and the fall is the honest direction.**
  The owner's signed-in profile holds 159,906 plays and barely moved; the
  community went from ~1,549,854 before the 2026-12-30 Last.fm backfill to
  2.61M after it — so 10.32% → 6.12%. **672,553 plays, 25.7% of the whole
  window, are dated before 2026-08-13**, which is when `user_daily_counts`
  began: those rows did not exist at all until that backfill. The 10% was
  inflated by the community being under-counted, not by anyone being bigger.
- **AND "YOU STREAMED 159,906" IS ONE PROFILE, NOT ONE PERSON.** The Recap is
  computed for the `app_user_id` the reader is signed in as, and the owner has
  **three**: 159,906 (Alice9629/Alice2996/Lovesickblink16/demibandwout),
  107,937 (Blinksunited) and 81,627 (blackpinkshazam/prettysavageice) —
  **349,470 combined, 13.37%**. Nothing merges profiles and nothing tells a
  reader the other two exist. Not a bug; a product gap worth knowing before
  anyone quotes their own number.

## A BACKFILL OVERWROTE 259,622 PLAYS WITH WHAT IT COULD NOT SEE, AND THE CAP WAS THE ONE FIXED THAT MORNING

Reported 2026-12-31 as *"How the fuck did I go from 159k to 80k?!?!"* over two
screenshots of the same Recap slide four hours apart. Real, and mine.

`readExisting` in `lib/daily_merge.mjs` batched 50 fans across the 184-day
window — up to ~9,200 rows — with **no `.range()`**. **PostgREST caps a select
at 1000 rows and says nothing about it.** So every row past the cap came back
INVISIBLE, `mergeRows` saw `prev = null`, `Math.max(0, n)` returned the
backfilling source's own count, and the upsert replaced a combined all-sources
figure with a single-source one.

| | |
|---|---|
| rows lowered | **513** (of 1,630 the run touched) |
| fans | **44** |
| plays | **259,622** |
| the reporting fan | 159,906 → **80,814** |
| their 2026-11-22 | `jump` 17, where the archive held **91** |

- **IT IS THE SAME 1000-ROW CAP `api/wrapped.js` WAS FIXED FOR THAT MORNING**,
  with a section in this file headed *"a paginated read on a non-unique sort key
  returns a different number every time"*. I wrote that section and then reused
  the broken pattern four hours later, in a script that **writes** instead of
  reads. **Reading about a trap is not the same as recognising its shape**, and
  the shape here was "a read whose size nobody bounded", not "a read that
  paginates".
- **THE SILENT HALF IS THE DANGEROUS HALF.** An unpaged read that is *too small*
  looks exactly like a correct one — no error, no short page, no round number in
  the output, because the figure it produces is the merge's output and not the
  read's. The dry run reported `rows CREATED: 1370`, which reads as "this fan
  had no row yet" and was really "I could not see the row that is there".
- **A FAKE THAT RETURNS EVERYTHING CANNOT SEE THIS, which is why 33 green checks
  did not.** `test_source_backfill.mjs` §9 now drives `readExisting` against a
  stand-in that **caps exactly as PostgREST does**; reverting the fix fails it
  with `1000 of 3000`. Same lesson as the ListenBrainz fake two hours earlier in
  the same session: *a stand-in more forgiving than the service it stands in for
  cannot see the one failure the code exists to survive.*

**RESTORED IN FULL FROM `leaderboard_archive`** (`2026_12_restore_from_archive.sql`).

- **It is a real backup and nobody knew.** `archivePeriod()` freezes a `users`
  jsonb blob once a day, and each entry carries **`appUserId`** plus a `scores`
  object holding **every `daily_<track>`** — the exact columns that were
  overwritten — for **183 days covering 2026-06-30 → 12-30**. Nothing in any
  backfill touches it.
- **`greatest(stored, archived)`, so it can only RAISE.** A row the backfill did
  not damage cannot move, a row whose live figure has since grown keeps the
  larger one, and a re-run is a no-op. `still_below` went to **0**.
- **The archive is a FLOOR, not a ceiling**: it freezes at ~23:53, so a day the
  cron raised after the snapshot is restored to the snapshot rather than to its
  final value. A bounded shortfall on the last minutes of a day, against losing
  the whole combined figure.
- **The columns are read from `information_schema`, never hand-listed** — a
  hand-kept list of 25 track ids is what made the Chartsfy day-end repair a
  no-op for its whole life.
- **MY FIRST JOIN FOUND NOTHING AND I NEARLY READ THAT AS "the archive cannot
  help"**: the blob keys it **`appUserId`**, camelCase, and I joined on
  `app_user_id`. `matched_in_archive: 0` is what a wrong join and an empty
  backup look like alike. One probe printing the field names settled it.
- **It repaired MORE than that night's run** — 44 fans, where the Stats.fm run
  touched ~30 — because the Last.fm backfills the night before used the same
  unpaged read at 50 fans × ~30 days, which is also over 1000.

**WHAT TO DO BEFORE ANY FUTURE BACKFILL:** read `leaderboard_archive` first and
keep it. It is the only independent copy of these figures, and it is the reason
this was recoverable at all rather than a reconstruction from sources that would
have had to re-create a SUM out of four `greatest()` passes.

## "YOU HAVE PLAYS ON 19 OF THEM" — I READ 19 ROWS OF A 25-ROW TABLE AND CALLED THE TAIL ZERO

Reported 2026-12-31: *"check again cause I streamed these songs too. Not many
times, but I did."* They had. **Nothing was wrong with the data, the pipeline or
the columns** — the six songs I had named as zero were rows 20–25 of a
descending sort, and I had read the first nineteen.

| | be1c2f49 | 82d5bc02 | 65200784 |
|---|---|---|---|
| heaven | 943 | 919 | 374 |
| sth | 933 | 710 | 473 |
| cobra | 324 | **366** | 55 |
| v12 | 313 | **333** | 60 |
| sweat | 295 | **339** | 57 |
| cutuoff | 285 | **329** | 59 |

- **THE SIX WERE THE SIX SMALLEST, WHICH IS WHY THE TRUNCATION WAS INVISIBLE.**
  The query ordered by plays descending and printed `(25 rows)`; the last line I
  read was `solo | 1374` and every one of the six sits below it. A cut at an
  arbitrary row looks like a cut; a cut at the end of a sorted list looks like
  the list.
- **IT WAS MY OWN `head -N` ON THE ACTIONS LOG, NOT A CAP ANYWHERE.** The run's
  log holds all 25 rows and still does. So there was no round number to notice,
  no short page, no `(1000 rows)` — **the instrument that truncated the read was
  the command I typed to look at it**, which is the one layer no probe can
  report on.
- **SECOND TIME A TRUNCATED ACTIONS LOG HAS PRODUCED A FALSE FINDING HERE**, and
  the first is recorded a few sections up: the `ttte` board read off capped
  `::notice` output, where *"five fans have one"* and *"five notices survived
  the cap"* were indistinguishable and cost two false hypotheses. **The lesson
  did not transfer because that one is filed as a fact about `probe-page.yml`
  and this one is about `head`.** Read the row count psql prints and compare it
  against the rows you actually have, whatever truncated them.
- **"ZERO" IS THE CLAIM TO DISTRUST, AND IT WAS PRESENTED AS A FINDING.** The
  reply said *"the six at zero are…"* — asserting a measured absence for songs
  the measurement never showed. Tenth instance in this file of a label asserting
  something nobody checked, and the cheapest one yet to have avoided: the figure
  was on screen.
- **WHAT THE RE-CHECK DID ESTABLISH, so it was not wasted.**
  `supabase/2026_12_probe_six_zero_songs.sql` (read-only) asks every source in
  turn, and two results are worth keeping. **The 2026-12-29 column migration is
  confirmed repaired**: `v12`, `cobra`, `cutuoff` and `sweat` all carry a first
  play on **2026-10-22**, two months before their columns existed, so the
  raw-play backfill really did write history into them. And **`82d5bc02` is the
  heavier profile on four of the six**, which is the three-profile split again
  rather than anything about these songs.
- **`chartsfy_scrobbles` holds NONE of the six, and that is expected, not a
  gap**: Chartsfy retains about five days and the last play of any of them was
  mid-December.

## THE WRAPPED WAS APOLOGISING FOR DATA IT NOW HAS

Two stale claims, both corrected 2026-12-30, both user-visible with the Recap
days from going live.

- **`NO_DAILY_HISTORY` still held the five PRESS PLAY EP tracks.** Their
  migration landed 2026-12-29, they are written by the generic column-driven
  write, and the raw-play backfill filled their history — so the page was
  telling fans their day-by-day was missing for songs it had. **`test_wrapped.mjs`
  §8 pins each entry against `user_daily_counts.sql` AND the migrations and had
  gone red the moment those columns appeared**, which is exactly what that check
  is for: a stale entry is a line nobody deleted.
  - **The section is INVERTED rather than deleted**, because the hazard is
    permanent — the next release shipped ahead of its migration belongs on the
    list and then has to come off it again.
  - **AND THE DETECTOR IS NOW SELF-TESTED, because with the list empty the
    "nothing stale" verdict is vacuously true.** It would pass against a detector
    that answers `false` to everything, which is how a tripwire quietly stops
    being one. It is asked for a column that exists (`v12`) and one that cannot.
  - **The list stays DECLARED rather than derived.** `api/wrapped.js` learns
    which songs exist from the table's own columns (`trackIdsOf`), so by
    construction it cannot notice a song that has no column; there is nothing to
    derive it from.
- **Both Wrapped waiting cards said Last.fm's API was *"paused for us right
  now"*.** Pro was bought on the 29th and the charts ship, so those cards now
  render **only for a fan whose scrobbler we could not READ** — most often a
  handle that answers 404 — and against that fan the sentence blamed an outage
  that had ended, **sending the one person who could fix it off to wait
  instead.** They name the real blocker now and point at the linked-accounts
  handle. `test_wrapped_artists.mjs` matches on the **claim** (`paused`) rather
  than on the wording, so the copy can still be reworded without a red run.

---

## THE ALBUM CHART WAS BLIND TO EVERY SOURCE THAT REPORTS NO ALBUM

Reported 2026-12-31: *"you say among my most scrobbled albums there are press
play with like 5.9k streams and fallen angel with like 5k. But … i streamed
sawadika over 10k, Tarantino oke 4k times … So i guess you undercounted all
albums."* Measured and exactly right, to the digit.

- **THE CHART WAS BUILT ONLY FROM `kind='album'` ROWS, AND TWO SOURCES NEVER
  PRODUCE ANY.** `extension_scrobbles` and `chartsfy_scrobbles` store no album
  string at all — CLAUDE.md already recorded that as *"an extension-only fan has
  no album chart"*, which badly understated it: the failure is not a fan with no
  chart, it is **every fan who uses the extension ALONGSIDE another source**,
  whose chart looks populated and is about half of what it should be. Measured
  on the reporting fan:

  | source | artist plays | album rows | track rows |
  |---|---|---|---|
  | **extension** | 205,262 | **none** | 205,262 |
  | lastfm | 214,811 | 214,711 | 214,811 |
  | **statsfm** | 34,485 | **10,222** | 31,972 |
  | listenbrainz | 2,043 | 1,695 | 2,043 |
  | **chartsfy** | 493 | **none** | 493 |

  PRESS PLAY read Last.fm's 3,571 plus a folded SaWaDiKa 2,402 = **5,973** —
  the "5.9k" reported — against **11,201** in-window across every source.
  Fallen Angel: 3,426 + 1,670 = **5,096** against **12,895**.
- **IT WAS INVISIBLE BECAUSE EVERY FIGURE ON IT WAS PLAUSIBLE.** No error, no
  empty chart, no short read, no round number: the right albums in the right
  order, each roughly half of what it should be. Nothing in the payload could
  have contradicted it, and nothing did for as long as the chart existed.
  **Stats.fm is the same fault at a third of the size and would have outlived
  the fix**: `top/albums` returns only the fan's top 50, so it reported 10,222
  of its own 31,972 plays — a source that DOES report albums and still
  under-reports them.
- **THE FIX: PER SOURCE, THE LARGER OF TWO VIEWS** (`capturedBySource` /
  `derivedBySource` in `scrobbleCharts`). A source's captured album rows and its
  track rows restated as song-named candidates describe **THE SAME PLAYS**, so
  they are alternatives and **never addends** — adding them doubles a fan's own
  figure, which is the one direction that cannot be argued away.
  - **PER SOURCE, BECAUSE NEITHER SIDE WINS EVERYWHERE.** Last.fm reports an
    album for songs our catalogue does not know, so its captured rows beat its
    derived ones (2,776,206 against 1,902,387 board-wide; 90.3% of its titles
    place); the extension reports none at all. Which wins is a property of that
    source's data, not something to decide in advance, so it is measured per
    source, per request, and **reported** in `coverage.albumShape.bySource`.
    Live, 2026-12-31: `lastfm albums · listenbrainz albums · extension tracks ·
    statsfm tracks · chartsfy tracks` — three of five changed behaviour.
  - **MEASURED BY PLACEABLE PLAYS, NOT RAW ONES.** A derived row the fold cannot
    home contributes nothing, so counting it picks the losing side and costs the
    fan plays. Board-wide placement is **91.1% by plays** (extension 99.6,
    chartsfy 97.2, listenbrainz 92.2, lastfm 90.3, statsfm 85.4) — measured by
    `2026_12_probe_track_to_album_rate.sql` **before** any of this was built,
    because a derive that dropped a third of the plays would have been an
    undercount of a different shape.
  - **A DERIVED ROW IS A SONG, NEVER A RELEASE, so the release branch is skipped
    for it.** `CLICK` is both a song and a release in the catalogue; for a track
    row that name means the song, and taking the release branch charts the song
    as its own album — a figure that looks entirely reasonable. **Unplaceable
    means DROPPED, not charted**: an album row we cannot recognise is kept
    because it may be a real record nobody told us about, where a song we cannot
    place is still a song.
  - **`derivedPlaced` / `derivedDropped` / `derivedDroppedPlays` ARE THEIR OWN
    COUNTERS.** `derivedDropped` climbing means the **CATALOGUE** has a hole,
    which is a different fact from `droppedSingles` (a scrobbler naming a record
    after its single) and has a different fix. Live: 168 placed, 101 dropped
    carrying 164,496 plays — the ~9% hole, visible rather than silent.
  - **The pool is merged by raw name before the fold**, which changes no figure
    and preserves a diagnostic: `deduped` keeps meaning *"two SPELLINGS of one
    record met"* instead of counting every ordinary cross-source match, which
    would put a counter whose job is to flag a new spelling into the hundreds.
    Captured and derived are kept **apart in that key**, since they take
    different paths through the fold.
- **`CACHE_SHAPE` v19 → v20.** The cached payload holds the **OLD CHART**, not a
  missing key, so without the bump the fix reads exactly like a deploy that
  never happened, for six hours.
- **The pooled view now carries `source`** (`2026_12_pooled_view_source.sql`,
  appended **last** so `create or replace view` accepts it). The personal read
  already selected it; the community chart could not apply the rule without it.
- **MEASURED AFTER, on the reporting fan: PRESS PLAY 5,973 → 15,533 (2.6×) and
  Fallen Angel 5,096 → 8,898.** Community chart: DEADLINE 1,017,769 · BORN PINK
  313,981 · Fallen Angel 284,004 · PRESS PLAY 237,362 · SQUARE UP 146,511.
- **PER ALBUM, NOT PER SOURCE — the owner's correction, same day.** *"so you
  only used the data of ONE source?! I've been telling you to add up all the
  scrobblers!!!"* Every source **was** already added and my write-up said
  otherwise by being badly worded. But the correction lands anyway: the first
  version chose one view per source for **all** of its records, so Last.fm's
  album strings — which beat its track titles overall (91,716 against 65,385) —
  won on **every** record, including Fallen Angel, where its own track titles
  had seen more. One source's weaker view applied to a record where its
  stronger view had the answer.
  - **The fold now runs once per source per side**, because a maximum can only
    be taken **after** a song has been placed on its record: before the fold,
    `SaWaDiKa` and `PRESS PLAY` are different keys and there is nothing to
    compare.
  - **IT CANNOT INFLATE, which is what makes a maximum safe.** Each view is a
    **subset** of that source's real plays — the captured one misses records the
    scrobbler named no album for, the derived one misses titles the catalogue
    cannot place — so per record each is at most the truth, and so is the larger
    of them. Summing over records stays at or under the source's real total.
  - Live: `lastfm 3 of 36 records from tracks · statsfm 14 of 19 · extension 20
    of 20 · chartsfy 8 of 8 · listenbrainz 7 of 7`.
- **`droppedTop` NAMES THE RECORDS THAT LOST PLAYS.** `itunesPlaced: 6 of 30
  asked` and `droppedSingles: 18` cannot say **which** record is short, and
  guessing is how this project keeps writing labels nobody checked — the
  unparsed-credit counter cried wolf for exactly this reason until it named its
  heaviest entries. Live on the owner: `new trick 4,012 · CLICK 3,849 ·
  ADDICTED 2,000 · Power Trip (from GTAVI) 1,439 · Goals (FIFA) 1,146 ·
  Christmas Came Early 988` — **every one a standalone single, dropped on
  purpose** by the 2026-12-29 rule, so 18 drops is mostly intended behaviour
  rather than a hole.
- **AND THE GAP WAS A REAL BUG: EVERY RECORD'S TITLE TRACK WAS BEING DROPPED.**
  Fallen Angel read 8,898 where the measured per-source figures imply 16,729,
  and reasoning could not close it — so the real production rows went into the
  suite (`test_wrapped_charts.mjs` §24c) and the rule produced **8,897**. The
  breakdown named it at once: every source's derived side was short by exactly
  the song called *Fallen Angel* — lastfm 2,798 = Heaven + Less Than a Lover,
  extension 2,895 and statsfm 906 the same two songs. **The title track is the
  most played song on its own record**, and it reached nothing.
  - **THE CAUSE WAS A GUARD WHOSE OWN COMMENT SAID IT COULD NOT BE REACHED.**
    `catalogShape` skips a song whose key equals its album's (`sk === ak`, *"the
    release is named after it"*) so `songAlbum` never maps a song to itself, and
    the comment read: *"DEFENSIVE AND UNREACHABLE TODAY … removing it fails no
    check, because a chart row whose name is also a release hits the
    `releases.has(k)` branch first and never reaches the fold."* **True of an
    ALBUM row, and false from the moment derived track rows arrived** — those
    deliberately skip that branch, because a track name must be read as a song
    or `CLICK` the song charts as `CLICK` the record. So a derived title track
    met an empty `songAlbum`, fell through to iTunes, and was dropped.
    **A guard described as unreachable is a guard nobody re-reads when the thing
    that reaches it is added**; the comment now records what changed rather than
    being deleted, and the guard stays, because a song mapped to itself is a
    trap for the next caller.
  - **The fallback is asked AFTER `songAlbum` and never before it.** `CLICK` is
    a song on ME and also a release of its own, so tier 1 must keep answering ME
    or this reinstates the very trap the `fromTrack` branch exists for. A
    standalone single is still dropped, since `releases` needs two distinct
    tracks. The loose key is covered for `Power Trip (from GTAVI: The Album)`
    and friends.
  - **PRESS PLAY reconciled all along (15,533) BECAUSE IT HAS NO TITLE TRACK**,
    which is why the rule itself was never in doubt and why one album had to be
    reproduced end to end instead of argued about. **Live after the fix: Fallen
    Angel 16,730.**
  - **Two of the three mutations were NO-OPS first**, both for the same reason:
    §24b asked only whether a derived row was **placed**, which passes when it is
    placed on the **wrong record** (so checking `releases` before `songAlbum`
    failed nothing), and no fixture carried a title track under a longer release
    name. Both do now. `catalogShape`'s guard remains a genuine no-op for
    behaviour and the source says so rather than letting it read as
    load-bearing.
- **THE REAL FIX FOR THE WHOLE CLASS, still not built and already named one
  section up:** `artist_tracks` is unique on `(artist_id, name)` and album
  membership is **derived from track rows**, so a lead single keeps the single's
  name and never joins its EP — the Fallen Angel EP holds 2 of its 3 tracks and
  PRESS PLAY 5 of 6. Fetching each release's tracklist in
  `fetch_artist_streams.py` would make this exact instead of inferred, and would
  retire the iTunes tier's 30-ask cap along with it.
- **`test_wrapped_charts.mjs` §24/§24b, mutation-tested eight ways**, every
  anchor asserted applied exactly once and `api/wrapped.js` md5-verified back:
  the shipped bug (6 failures, reading PRESS PLAY 3000) · always derive (crash)
  · both sides summed (3, reading 14100) · derived rows taking the album path
  (4) · an unplaceable derived row charted (1) · chosen by raw plays (4) ·
  `bySource` not reported (2) · the pool not pre-merged (1).
  - **TWO OF THOSE WERE NO-OPS AGAINST THE FIRST FIXTURE and reported as
    caught.** Raw and placeable picked the same side for every source in it, and
    no second source named the same record, so *"chosen by raw plays"* and
    *"the pool not pre-merged"* both passed against broken code. The fixture now
    carries a heavy **unplaceable** Last.fm title (raw 5,900 > captured 3,000
    while placeable 900 < 3,000) and a **second** source naming PRESS PLAY.
    *A fixture that removes the case is worse than no fixture*, for the fourth
    time in this file.
- **TWO PROBES FAILED FOR REASONS THAT WERE MINE, not the data's.** A `uuid =
  text` join (`user_daily_counts.app_user_id` is **TEXT** where every other
  table holds it as UUID), and `CREATE FUNCTION` inside `pg_temp` — **a temp
  object is still a write** under `default_transaction_read_only`, the same trap
  the temp-view probe hit. The key is inlined in the SQL instead.

---

## THE RECAP'S TWO ORDERING GAMES — GUESS BEFORE THE ANSWER

Asked for 2026-12-30, off the back of the wall: *"In the most streamed artist
can we have the 5 artist images ... and people have to put them in order from
(what they think) it's their most streamed to the least one? While for albums
the same, but let's ask them which ones they think they made it in their top 6
instead without them having to rank it."* Both built, in both stories, each
asked on the slide BEFORE its own answer. The song quiz's shape, extended from
one tap to several — which is where every new failure comes from.

- **TAP TO RANK, NOT DRAG, and that is about the surface rather than taste.**
  The story stage is a tap surface: two full-height zones drive it
  (`.wr-story-prev` / `.wr-story-next`) and a swipe steps it, so a drag would
  be competing with both for one gesture — and **a drag misread as a swipe
  throws the reader out of the question they were answering**, onto the slide
  holding its answer, with no way back to the question. Tapping 1..5 needs no
  affordance to teach, works from a keyboard, and the number landing on the
  face IS the feedback.
- **INDICES IN THE HANDLERS, NEVER NAMES.** `wrRankTap(2)`, not
  `wrRankTap('rosie')`. `escapeHtml` writes an apostrophe as `&#39;`, the HTML
  parser turns that back into `'` **before** the JS in the attribute is
  parsed, and the button cuts its own handler in half. Albums are called
  `Ruby (The Complete Collection)` today and nothing stops the next one
  carrying an apostrophe. The test's fixture puts `Girls' Night` in the
  **answer set**, so the case is exercised rather than reasoned about.
- **BUILD EMITS AN EMPTY BOARD; `wrPaintRank`/`wrPaintPick` WRITE EVERY PIECE
  OF STATE.** One painter, called from the tap handler AND from `wrStoryShow`.
  `wrStoryShow` rebuilds the slide from scratch every time it is shown, so
  without the second call stepping back to check something and forward again
  comes back to a **blank board with the reader's work gone**. Two drawers
  would disagree the first time either changed.
- **AN INCOMPLETE ANSWER IS A SKIP.** Someone who placed two faces and tapped
  past did not answer; "you placed 1 of 5 right" marks them on three they
  never gave. The verdict is gated on `_wrRank.length === s.names.length` and
  `_wrPicks.length === WR_PICK_N`.
- **`rankVerdict`/`pickVerdict` ARE FLAGS SET BY THE BUILDER THAT EMITTED THE
  QUESTION, never "this slide has names".** The **top-streamers slide is a
  names slide too** and nobody was ever asked about it. With exactly five
  streamers its row count matches the ranking's, and a verdict derived from
  the shape announces a score on it for a question that was never put. The
  default fixture has no streamers at all, which is why the flag could be
  removed without failing anything until §10 was written.
- **FLOORS: three members, nine albums.** Two members is a coin flip; with
  fewer than three albums to leave out of six there is nothing to get wrong.
  Twelve albums is the ceiling — four columns of three rows is what the slide
  holds above its own button, measured at 430x932. The live community chart
  holds **eleven**, so the gate had to clear a realistic number rather than a
  convenient one. Under either floor: no game, and the reveal carries no
  verdict flag.
- **A SCORE IS NOT A FAILURE.** `.wr-s-verdict.wrong` paints in `--muted`,
  which is right for the song quiz ("You said JUMP" only records an answer)
  and wrong for a result: it made *4 of 6* read as an error message, in dead
  grey, under a brighter caption, on the slide it is the payoff of. Its own
  `.score` class now. Asserted on the computed colour, because nothing about
  the rendered text changes if the class comes back.
- **`wrIsQuestion(s)` IS ONE PREDICATE FOR THREE SITES** — the progress bar
  must hold, the hint must say what to do, and the auto-advance must not
  answer on the reader's behalf. The song quiz spelled `s.quiz` out at all
  three; a second kind of question is exactly when that costs something, and
  missing one site times the slide out mid-answer.
- **BOTH GIVEAWAY GUARDS ARE UNREACHABLE DEAD CODE TODAY, MEASURED, AND
  KEPT.** A seeded shuffle that returns the order it went in hands the ranking
  over left to right, and the seed is fixed, so it would happen for every
  reader on every open for as long as that payload stood. Removing either
  guard failed **nothing** on the first mutation run — and the cause was not a
  weak fixture:

  | | |
  |---|---|
  | permutations of 5 the LCG can reach | **50 of 120** |
  | identity among them | **no** (2M uniform seeds) |
  | top six left in the first six cells | **0 of 2,000,000** (fair ≈ 4,300) |

  `wrShuffleSeeded`'s LCG (`h*1103515245 + 12345`, `h % (i+1)`) has strongly
  correlated low bits — the low bit strictly alternates — so most permutations
  are simply not in its image. **That is an accident of a poor PRNG nobody
  chose for the property.** 50 of 120 is a fair reason to replace the shuffle,
  and the commit that improves it makes the identity reachable again. So the
  guards stay, `test_wrapped_guess.mjs` §9 **re-measures** the reachability
  rather than quoting it, and the only thing that can catch their removal
  today is a **source assertion** next to the behavioural one — a mirrored
  check cannot detect the loss of the branch it mirrors.
- **MY OWN MUTATION RUNNER COUNTED LINES STARTING `FAIL`, WHICH MATCHES
  `FAILURES: 0`.** So the three no-op mutations above reported `fails=1` and
  read as caught. This file's own rule — *count what a run asserted, not what
  it failed* — broken inside the runner written to enforce it, for the second
  time this week. Match `FAIL ` with the space.
- Ten mutations, all biting: identity guard gone (1, on the source
  assertion), pick guard gone (1, likewise), no repaint on show (5), auto-
  advance on questions (2), a partial answer scored (2), verdict from the
  shape (1), no six-cap (5), no take-back (3), lock always open (3), score
  painted as a failure (2). The six-cap mutation **crashed** the harness first
  — the lock is disabled at seven picks and `page.click` timed out, printing a
  Node stack and no `FAILURES:` line — so that click is guarded now.

---

## TOP ALBUMS AND TOP ARTISTS JOINED THE SHARE CARDS — AND A RETIRED CARD LEFT TWO LIVE BUTTONS BEHIND

Asked for 2026-12-31 alongside the title-track fix: *"for the sharing cards
also add the ones that we added with albums and artists"*. Both cards ship in
both scopes. The note above `WR_CARDS` had predicted the work exactly — *"an
artist card is wrCardCollage and wrCardRankList with a different array, not a
new card from scratch"* — and that held.

- **THE COVERS AND FACES GO THROUGH `/api/proxy-image?url=`, AND THAT IS THE
  ONE THING THAT FAILS SILENTLY.** `/api/wrapped` hands back upstream URLs
  (`i.scdn.co`, `is1-ssl.mzstatic.com`), and **drawing a cross-origin image
  TAINTS the canvas** — after which `toBlob()` throws and Share, Copy and
  Download all fail together, on a card that looked perfect on screen. The
  sleeves have gone through the proxy for this reason since the cards were
  built; these are the first card art that arrives as a **URL** rather than as
  a track id, so they needed their own cache (`_wrUrlArt`) rather than reusing
  `_wrCardArt`.
- **A REMEMBERED MISS IS `null`, AND `in` IS WHAT MAKES IT ONE.** `if
  (_wrUrlArt[u])` would re-fetch every blank cover on every flip, which is the
  same negative-cache collapse `memberFaces` and the album cover cache each
  already carry a comment about.
- **BOTH CARDS CARRY THE SCOPE CAVEAT, AND IT IS NOT DECORATION.** Every other
  figure in the picker is the campaign tracks the site follows; these two count
  **every BLACKPINK song scrobbled**. Unlabelled they read as campaign figures
  and look absurd beside them — the story slides carry the same sentence under
  the same two charts for the same reason.
- **TOTALS WHATEVER THE PER-DAY TOGGLE SAYS.** The album and artist rows carry
  one figure and no per-day one, so a fan with the toggle on would read a
  totals column under a card saying nothing about which it is, while every
  other card says "A DAY". The label states it (`SCROBBLES, ALL IN`) rather
  than leaving it to be inferred.
- **THE CATALOGUE SHAPE TAKES BOTH CARDS OFF THE PICKER**, through the same
  `wrScrobbleAlbums` guard the panel and the story use: an album row carrying a
  `tracks` key is the Spotify catalogue shape, and those figures were taken off
  this page on 2026-12-05 for reading as wrong rather than as partial. A share
  image is the last place to put them back.
- **`wrCardFace` IS ROUND ON PURPOSE.** A square photograph in a column of
  square sleeves reads as another cover, and the artist card would then look
  like a second album card with the wrong titles on it. It is a flag on
  `wrCardRankList` (`opts.round`) rather than a second list renderer, for the
  same reason `opts.art` is a flag: a list of people and a list of records
  differ in one tile and must not fork the layout they share.

**TWO THINGS ONLY THE RENDER SHOWED, both in `wrCardRankList` and both the
shape this file keeps recording on the targets card — a constant measured
correctly once and then outliving the sizes it was taken from.**

- **THE VALUE COLUMN WAS A HARDCODED 300px.** Right for the song lists, whose
  rows are 128–132px and whose figures are six digits; the artist list runs at
  **186px**, where the same figure is drawn half as big again. It is measured
  in the font it will be drawn in now, with a `Math.max(300, …)` floor so
  **every existing card is byte-identical** — this only ever widens.
- **A PORTRAIT WITH NO PICTURE DREW THE RANK, which is already printed beside
  it at twice the size.** Two "5"s a few pixels apart read as a rendering
  fault rather than as a placeholder. A face falls back to the name's initial;
  a sleeve still shows the rank, which is what every other card does and what
  those cards have been reviewed looking like.

Neither was visible in the code and neither would have failed a string check.
**Render both cards and look at them** — that rule is in this file for the
targets card and it earned its keep again here.

**AND THE TEST FOUND A LIVE BUG ON LAUNCH DAY THAT HAD NOTHING TO DO WITH THE
CARDS.** `test_wrapped_page.mjs` §13b1bc went red by itself: **both teaser
cards retire at `WR_RECAP_LAUNCH` and the two buttons that open them did
not.** So from 00:00 UTC on 31 December, `/soon` carried *"⬡ Share yours"* and
*"⬡ Share the fandom's"* over a card the picker no longer offered —
`wrCardCur()` fell back to `WR_CARDS[0]`, which reads `d.window.from`, and the
teaser payload carries no window: a `TypeError` and a dead modal, on the page a
first-time visitor lands on.

- **Fixed at both ends.** `wrTeaserShareHtml` gates on the same constant the
  cards do, so the buttons cannot outlive them again; and `openWrappedCard`
  **opens nothing when no gate offered a card**, instead of falling back to
  card one. That fallback is reachable from the gallery and the story too, not
  only from here.
- **FOUR CHECKS IN THAT FILE HAD THE PRE-LAUNCH ANSWER HARDCODED** and expired
  together — the teaser's blind-render check, the takeover's offers list, its
  button count and the share-row layout. They read `PRE_LAUNCH` now, one
  definition, in the shape the card-count check already had. **A dated check
  that only states one side of its date is a check that will go red on the day
  it matters most**, and here that was the day the thing it guards went live.
- **The card count stays 7/5, NOT 9/7**, and that is a property rather than a
  gap: this file's fixture carries the catalogue shape on purpose, so both new
  cards are correctly refused there. §15 is the positive case.

**THE LANDING TAKEOVER NOW HAS TWO PHASES, AND ITS CALENDAR IS NO LONGER
`WR_RECAP_LAUNCH`.** Reported the same day as *"Blinksunited.com/soon no
longer appears when you go on blinksunited.com"* — which was the takeover
retiring itself exactly as written, at 00:00 UTC on the launch date, and was
**not** caused by the card work (the gate in `routeInitial` was untouched;
checked before answering). Measured rather than read: a bare `/` rendered
`page-home` with the takeover not shown and the home label reading
*"Blinks United 2026 Recap →"* pointing at `/recap`, which is
`renderHomeRecap`'s own documented behaviour on the day.

The owner's decision: *"Leave it until reset time between 31st dec/1st jan.
At reset, substitute it with blinksunited.com/recap."*

| until | a bare `/` lands on |
|---|---|
| `WR_TAKEOVER_END` — 00:00 UTC 1 Jan | the teaser, in its **"Out now"** form |
| `WR_LANDING_END` — 00:00 UTC 7 Jan | **the Recap itself** |
| after | the home page, as normal |

- **THE TWO CONSTANTS ARE DELIBERATELY NOT THE LAUNCH DATE.**
  `WR_RECAP_LAUNCH` is what the COPY and the cards read — "coming" against
  "out now", the teaser cards retiring — and it is a fact about the product.
  **How long the domain keeps pushing the Recap is a campaign decision that
  moves on its own**, and tying the two together is precisely what left the
  teaser's share buttons alive after the cards they opened had retired.
- **`WR_LANDING_END` WAS NOT SPECIFIED AND IS A DATE TO CONFIRM.** 7 January
  is an assumption, stated in the source next to the constant: a bare domain
  that is permanently somebody's year in review is a different decision from a
  launch-week push, so it ends rather than not.
- **THE SECOND PHASE HAS NO "CONTINUE TO THE SITE" AND NEEDS NONE.** The
  teaser is a full-screen wall and had to offer a way past; `/recap` is an
  ordinary page carrying the whole site's navigation. So the skip flag can
  still only be SET by the teaser, and it is honoured in both phases.
- **A DEEP LINK IS LEFT ALONE IN BOTH PHASES**, which is the one rule that
  keeps every shared link on the site working, and the Recap landing is a
  bigger claim on the domain than the teaser was — so the test asks it again
  rather than assuming it carried over.
- **Both handovers are driven at the INSTANT**, one millisecond either side.
  A check taken a day either side of a boundary passes on any date arithmetic
  at all, which is how the four expired checks above got written.

**AND THEN /soon HAD NO SHARE CARDS AT ALL, BECAUSE THE FIX ABOVE WAS THE
SECOND HALF OF THE SAME MISTAKE.** Reported hours later, on launch day:
*"https://www.blinksunited.com/soon where are the sharing cards gone?"* They
were gone because I had taken them, and the entry above records the reasoning
without noticing it had stopped being true.

- **THE TWO HALVES WERE GATED ON ONE DATE, FIRST ONE WAY AND THEN THE OTHER.**
  The buttons on `/soon` were drawn unconditionally while both teaser entries
  in `WR_CARDS` gated on `Date.now() < WR_RECAP_LAUNCH` — two buttons opening
  a card the picker no longer offered, which fell back to `WR_CARDS[0]`, read
  `d.window.from` on a payload with no window, and left a dead modal. Gating
  the **buttons** on the same constant fixed the crash and **removed the
  feature**. Both edits are defensible, and together they are a page with no
  share cards on the day its subject went live.
- **THE REAL CONDITION IS THE PAGE, NOT THE DATE** — `ok: d => !!d.teaserOnly`.
  `wrBuildCardData` sets `teaserOnly` when there is no Recap payload, which
  happens on exactly one page: `/soon`. So the cards cannot retire while the
  page they belong to exists, they stay out of the Recap's own gallery (nine
  cards of the reader's own year, where a poster advertising the Recap is
  noise), and `wrTeaserShareHtml` needs no gate of its own — one condition,
  not two that have already disagreed twice.
  - A date **correlated** with the page right up to the launch, which is why
    it read as the condition. Pre-launch the date gate also put both teasers
    in the gallery; nobody could reach it then, and they should not be there
    now.
- **THE DATE LINE ON THE CARD FLIPS WITH THE PAGE'S OWN KICKER**, off
  `WR_RECAP_LAUNCH` — `COMING 31 DECEMBER 2026` before, **`OUT NOW`** after.
  That sentence is the only thing on either card that can be flatly wrong once
  they stop retiring, and the footer already reads `BLINKSUNITED.COM/RECAP`,
  so `OUT NOW` is actionable from a screenshot in a way a past date is not.
- **`PRE_LAUNCH` IS GONE FROM THE TEST, AND ITS ABSENCE IS THE POINT.** Eight
  checks branched on it; three had been written with the pre-launch answer
  hardcoded and went red by themselves on 31 December (which is how the dead
  buttons were found), and then the fix for *that* was itself written as a
  branch. Every check now makes **one claim in both phases**, and the two that
  genuinely differ — the card's date line — **drive the instant** instead of
  reading the clock.
  - The card count went `PRE_LAUNCH ? 7 : 5` → **5, as a claim rather than a
    count**: the teasers are gated on `teaserOnly`, which the gallery fixture's
    real payload is not.
  - **The blind-render check would have silently stopped asserting anything.**
    It finds the teaser through `wrCards()`, which on the gallery payload no
    longer offers it, so it would have skipped — green, about nothing. It now
    flags a payload that is otherwise **full of real figures**, which is also a
    stronger fixture than the real `/soon` payload: poisoning that one would be
    poisoning nulls.
  - **The clean-canvas check asserts its own precondition.** It was skipped
    after the launch on the grounds that `openTeaserCard` would return without
    drawing, leaving `toBlob` measuring whatever was last on the shared canvas.
    It requires the modal now and then reads the canvas.
- Rendered and looked at, per this file's own rule: `/soon` carries both
  buttons under the call to action, and both cards draw at 1080×1920 reading
  **OUT NOW**.

**AND THE SECOND LANDING PHASE LEFT A DIFFERENT SUITE RED, FOR THE SAME
REASON.** `test_yt_milestone_pop.mjs` asked *"is the takeover live?"* with
`Date.now() < WR_RECAP_LAUNCH` — the one-constant calendar — so on 31 December
it answered **no while the takeover was still up**, took its else branch and
asserted a bare `/` delivers the milestone popup. A bare `/` was the teaser,
so the check failed **against correct code** and had been failing since the
second phase shipped the day before.

- **It asks `recapLanding()` now**, which is the one answer `routeInitial`
  itself reads, and it has **three** branches rather than two. The middle one
  is not a rename of the old else: during the Recap phase a bare `/` returns
  before the popup hook **and there is no "continue to the site" link to
  press**, so the crossing waits until the reader navigates — asserted as
  both halves (nothing opens over the Recap, home still delivers it).
- **Both branches were driven before this was called done**, the Recap one by
  moving `WR_TAKEOVER_END` into the past for a single run and md5-verifying
  `index.html` back. A branch that cannot be reached today is a branch nobody
  has run.
- **The lesson is the one this file keeps paying for from a new direction:** a
  check that reads a campaign constant is coupled to that campaign's calendar,
  and splitting the calendar silently re-points it. Grep for the constant when
  a calendar grows a phase — `WR_RECAP_LAUNCH` had three other readers
  (`test_scrobbler_help_autoopen.mjs`, `probe_live_popup.mjs`, this one) and
  only this one was answering a question the constant had stopped answering.

---

## THE 2026 RECAP HAD NO END DATE, AND ASKING FOR A COUNTDOWN IS WHAT FOUND IT

Asked for 2026-12-31, the morning the Recap opened: *"Can you make a countdown
for it? So when I share the cards it shows the countdown too"*, then scoped by
the owner to **the two sharing cards generated on /soon**, not all eleven.

- **THERE WAS NOTHING LEFT TO COUNT DOWN TO, which is why this was worth asking
  about rather than guessing at.** `WR_RECAP_LAUNCH` had passed that morning and
  the cards already read `OUT NOW`. The only live deadline was the one nobody
  had written down: **today is the last day the Recap is about.**
- **AND THE SERVER DID NOT ENFORCE IT.** `windowTo` was `wrappedDayKey(0)` —
  today's UTC date, **rolling** — and `allRows` filtered `day_key >=
  WINDOW_FROM` with **no upper bound at all**. So from 00:00 UTC on 1 January,
  January's plays would have flowed into the "2026 Recap" and the window line
  would have read `2027-01-01`, against the owner's own rule recorded in this
  file: *"for the wrapped only from june … till December 31st"*.
  - **FOUR READS WERE UNBOUNDED, NOT ONE.** `allRows`, `votesFor` (two queries),
    `badgesFor` and `topVoters` all took only a `from`. **A partly capped year
    is worse than an uncapped one**, because the page then contradicts itself
    and only one half of it is wrong — a window line saying 31 December with a
    vote count under it still climbing.
  - **`winnersIndex` IS THE FIFTH AND IT WAS THE WORST SHAPE: `windowTo` was a
    LABEL.** It was returned as `to:` and mixed into the cache key while the
    rows were read from `from` to whenever, so the field asserted a window
    nothing applied. Eleventh instance in this file of a label asserting
    something nobody checked, and the only one found by reading rather than by
    a fan reporting it.
  - **IT COULD NOT HAVE BEEN SEEN TODAY.** On 2026-12-31 `wrappedDayKey(0)`
    already returns `2026-12-31`, so the cap changes **no figure at all** until
    the instant it is the only thing doing anything. That is what makes it a
    test rather than a look — `test_wrapped.mjs` §5 asserts both bounds are
    sent, §9 pins `WINDOW_TO` and the card's constant against it.
  - **`windowTo` IS CLAMPED, NOT REPLACED** (`today > WINDOW_TO ? WINDOW_TO :
    today`). It feeds the cache key, `rankSongs`' per-day-available rates and
    the archive walk; before the cutoff it is today exactly as it was.
  - **No `CACHE_SHAPE` bump, deliberately.** The payload is byte-identical today
    (no row exists past today), so there is nothing stale to serve — and after
    the cutoff the clamp is what keeps a 31 December payload *valid* instead of
    being invalidated daily and recomputed with January in it.

- **THE CARD IS A FROZEN SNAPSHOT, SO THE COUNTDOWN ALONE WOULD HAVE BEEN A
  FIGURE NOBODY COULD DATE.** A fan shares a PNG at noon reading `12H 7M LEFT`;
  at eleven at night it still reads `12H 7M LEFT` and nothing in it says how old
  it is. So `wrCountdownText()` returns **two** strings and every caller draws
  both: the countdown, which is the ask and goes stale, and
  `COUNTING STOPS 00:00 UTC 1 JAN`, which cannot. Same rule as `SAMPLED 1-in-N`
  on the visitor panel — **if a figure cannot survive being quoted without its
  caveat, the caveat belongs in the figure.**
  - **The deadline is SPELLED FROM THE CONSTANT** (`wrCountdownStamp()`), never
    typed beside it. A hand-written "1 JAN" is a second copy of the one fact the
    function exists to tell the truth about, and it would go on reading 1 JAN
    after the constant moved.
    - **AND THE CHECK FOR THAT PASSED AGAINST A HARDCODED STAMP, which is the
      finding worth keeping.** The first test recomputed the expected string
      from `WR_WINDOW_END` as the page reports it — a **mirror**, so replacing
      the whole function body with the literal `'00:00 UTC 1 JAN'` failed
      **nothing**: the literal and the derivation agree for exactly as long as
      nobody moves the constant, which is the condition under which the check
      is worthless. Caught only by running that mutation.
    - **The fix is a parameter, not a source regex.** `wrCountdownStamp(end)`
      and `wrCountdownText(now, end)` take the instant, so the test drives them
      at an unrelated one (`13:45 UTC 5 MAR`) and a literal cannot survive it.
      Not scaffolding: `wrCountdownText` already took `now` for the same
      reason, and a formatter that can only ever spell one moment is the shape
      the literal was hiding in. Both mutations — the literal, and ignoring the
      argument — fail it now.
  - **NEVER `0H 0M`, NEVER NEGATIVE.** Past the cutoff it reads `2026 IS FINAL`
    / `COUNTING CLOSED …`, because a card that outlives its own deadline is the
    one sentence on it that can be flatly wrong — the same objection that put
    `OUT NOW` where `COMING 31 DECEMBER` used to be.
  - **IT PAIRS WITH `OUT NOW` AND NEVER WITH `COMING`**, so the pre-launch card
    is byte-identical to what it always was. A clock counting the year down
    above a Recap nobody can open yet is a deadline to do something the card
    does not let you do.
  - Hours and minutes, never seconds: a per-second timer on a page whose card
    can never have seconds is two formats for one clock. The **days** branch is
    dead code today (the window closes less than a day after the Recap opened)
    and alive the moment `WR_WINDOW_END` moves.

- **`WR_WINDOW_END` IS A THIRD CONSTANT ON PURPOSE**, even though it lands on
  the same instant as `WR_TAKEOVER_END` today. One is when the year closes, the
  other is how long the domain keeps pushing the Recap. **This file has already
  paid once for coupling two campaign dates into one** — the teaser's share
  buttons outlived the cards they opened because the cards' gate and the copy's
  gate were the same constant. Collapsing these two would mean a decision to
  shorten the takeover silently shortened the year.
  - **The duplication against the server's `WINDOW_TO` is FORCED, not lazy.**
    These two cards are drawn for a signed-out visitor with **no payload**, so
    `window.to` — the one field that would have shared the date — is exactly
    what they cannot read. So the two copies are compared instead, the way
    `test_linked_account_sources.mjs` compares the CHECK constraint against the
    sources the server writes. The page test also asserts the bound is a **query
    filter** and not another label.

- **ONLY THE RENDER SHOWED THE SPACING, AND EVERY LINE WAS CORRECT BEFORE IT.**
  First draft put the two lines at even gaps — 48px from the figure to the
  deadline, 46px from the deadline to the category heading — so the deadline had
  no more to do with the figure it qualifies than with the heading it has nothing
  to do with, and four lines read as one crowded block. Now ~19px above and
  ~38px below. The test pins the **claim** (the deadline is closer to its own
  figure than to the heading) rather than the pixels, so retuning cannot quietly
  undo it.
  - **And it shipped at 0.42 alpha, the dimmest text on the card** — below
    `OUT NOW` (0.78) and the group heading (0.45) — which is the wrong way round
    for the only line still true a week after the screenshot. 0.58 now. Third
    time this file has had to rescue load-bearing copy from a treatment chosen
    for decoration, after the scrobbler sheet's 0.56rem/20%.

- **THE PAGE CARRIES THE SAME CLOCK, TICKING.** Not asked for and done anyway,
  because the first thing a reader does with a shared card is follow the link on
  it, and a card saying `11H 20M LEFT` whose own landing page mentions no
  deadline reads as a figure invented for an image. One `wrCountdownText`, so
  the two cannot disagree. One timer, **cleared before it is set** —
  `renderRecapSoon` runs on every `showPage('recapsoon')` and the service worker
  reloads the document a second or two after a fresh build, so without the clear
  a reader navigating back and forth accumulates timers all writing to one
  element. `wrClockTick` is called **after** `innerHTML`, or it clears itself on
  the first tick and the clock sits on the minute the page loaded at, for ever —
  which looks exactly like a working countdown until somebody watches it.

- **Mutation-tested fifteen ways**, every anchor asserted applied exactly once
  and both files md5-verified back: the countdown gone from the card (4
  failures), the deadline line dropped (2), `WR_WINDOW_END` moved with the
  stamp left to follow (1 — the server cross-check), the stamp hardcoded (0,
  then 1 after the parameter), the argument ignored, the closed state removed
  so it counts negative (1), the clock drawn pre-launch (1), the four lines
  evenly spaced again (2 — it put the deadline *below* the heading), the
  deadline back to 0.42 (1), `UNDER A MINUTE` removed (1), the server bound
  removed (1), the page's clock removed (2), the ticker's clear removed (1),
  the day form removed (1).

- **`/recap` ITSELF HAS NO CLOCK.** Scope was the cards; the page they come from
  followed for the reason above, and the Recap did not. Not a decision anyone
  took on the merits — ask before adding it.

- **AND "OUT NOW" CAME OFF BOTH SURFACES THE SAME DAY, BECAUSE THE CLOCK AND IT
  CONTRADICTED EACH OTHER.** Reported within hours of the countdown shipping:
  *"Why does it say out now and there's a countdown? Like the countdown leads up
  to turn blinksunited.com/soon to blinksunited.com/recap"*. Two faults, and the
  second is the one that cannot be written around.
  - **A BARE COUNTDOWN ON A TEASER CARD DEFAULTS TO "LEFT UNTIL IT IS OUT."**
    The big line said `9H 39M LEFT` — "LEFT" with **no object** — in 54px pink
    directly under `OUT NOW`. The only thing naming what was ending was
    `COUNTING STOPS 00:00 UTC 1 JAN` at 21px and 0.58 alpha, i.e. the line
    nobody reads first. This file's own rule about a figure having to carry its
    caveat *in* the figure, applied to a caveat and missed on the figure.
  - **AND THE MISREADING THEY OFFERED IS ACCIDENTALLY ACCURATE, which is what
    makes wording alone insufficient.** `WR_WINDOW_END` and `WR_TAKEOVER_END`
    are **the same instant** — 00:00 UTC 1 Jan — so that clock genuinely *does*
    also count down to `/soon` becoming `/recap`. One clock, two events. No
    sub-line can separate them, because the meaning is taken from the 54px line.
    The three-constants note above predicted the coupling and not this.
  - **THE OWNER CHOSE "REMOVE OUT NOW" OVER "GIVE THE BIG LINE AN OBJECT."** The
    alternative offered was keeping `OUT NOW` and making the countdown read
    `9H 39M TO ADD STREAMS`. **What is lost is recorded at the code rather than
    argued away:** nothing on the card now says the Recap is already open — only
    the footer URL and the pills. **If it ever reads as "coming soon, bookmark
    it", the fix is the object on the big line, NOT putting `OUT NOW` back above
    the clock.**
  - **THE PAGE WAS CUT WITH THE CARD, NOT LEFT BEHIND IT.** The card's date line
    and `renderRecapSoon`'s `.rs-kicker` are one decision off one constant, and
    the source says so; splitting them is the coupling failure this file already
    paid for in the other direction (the teaser's share buttons outlived the
    cards they opened). The page loses least by it — `Open my Recap →` sits a few
    lines below and says the same thing as a **control** rather than as a claim.
  - **THE BAND MOVED UP 16px, A THIRD OF THE SLOT, AND ALL THREE OPTIONS HAD TO
    BE RENDERED.** Left where it was (136px under the title, 64px over the
    heading) the clock grouped with the pills list it has nothing to do with.
    Pulled up the full 40px to sit centred in the freed space it read as
    `RECAP`'s second line — **and that is worse than the fault being fixed,
    because "RECAP / 9H 33M LEFT" says the Recap itself expires tonight**, which
    is untrue and alarming. At 16px it lands 120/120. **Distance from the title
    is protective here, not slack.** Invisible in the source; only the render
    tells the three apart.
  - **MY FIRST GEOMETRY CHECK PASSED AGAINST THE LAYOUT IT WAS WRITTEN TO
    REJECT.** It allowed anything past 0.6 of the lower gap, and the pulled-up
    version clears that. The claim pinned is now `big.y - title.y >= head.y -
    big.y` — exactly *"not a second line of RECAP"* — which leaves the safe
    direction free and catches the unsafe one.
  - **NOTHING ASSERTED THE PAGE KICKER AT ALL**, so the page half could have
    been reverted with the card left alone and no run would have gone red. Now
    checked at both instants in one place, because deleting the pre-launch
    `Coming 31 December 2026` is the other way to make the post-launch check
    pass.
  - **The date-line check was INVERTED, not deleted**, because the hazard is
    permanent: it now fails if a post-launch card carries `OUT NOW` *or* a date.
  - Mutation-tested five ways: `OUT NOW` back on the card, `Out now` back on the
    page, the clock pulled up the full 40px, and each surface's **pre-launch**
    line deleted.
  - **The render script's fixed `waitForTimeout(1600)` read an empty page on one
    run and a full one on the next with `index.html` unchanged** — the page's
    third-party scripts must each time out through the session proxy first. It
    waits on `typeof openTeaserCard === 'function'`, then on the share row, and
    **every read retries**, because the service worker reloads the document a
    second or two after load and `page.evaluate` throws mid-read. `.rs-title` is
    in the **static** markup and is a false signal for "the page rendered".

## THE DAILY FIVE SAW CAMPAIGN SONGS ONLY FOR TWO SOURCES, AND THE DATA WAS IN OUR HANDS THE WHOLE TIME

Asked 2027-01-01, against my own write-up of the limit: *"'Stats.fm,
ListenBrainz or Musicat, we can see their campaign songs and nothing else' why
can't we see the songs that's are outside the campaign?"* The sentence was
accurate and it flattened three different situations into one. **For two of the
three we could — the cron read them and threw them away.**

- **THERE ARE EXACTLY TWO RAW-PLAY TABLES**, `extension_scrobbles` (written by
  `api/ingest-scrobble.js`) and `chartsfy_scrobbles` (by `api/cron-scrobbles.js`).
  Nothing writes one for Stats.fm, ListenBrainz or Musicat, so there was nothing
  on disk to ask *"did this fan play Pink Venom today?"*
- **BUT THE UPSTREAM LAYER DIFFERS PER SOURCE, and only the third is a real
  limit.** `fetchLbRecentListens` returns **every listen for the week** with
  `artist_name` and `track_name`; `top/tracks?after=&before=&limit=100` returns
  the fan's **whole top-100 ranking** for the window. Both were filtered to
  `TRACKS` and the rest fell out of scope on return. **Musicat is different in
  kind**: `api/proxy-image.js` sends one POST per KNOWN track UUID
  (`publicTrackId: TRACK_IDS[id]`), so a song we did not name is unknowable by
  construction — and `MC_TRACKS` holds UUIDs for **10 of the 25** campaign
  tracks, so it cannot see three fifths of the campaign either.
- **FIXED 2027-01-01 for the two that were ours to fix**: the cron buckets the
  unclaimed plays with `wrCreditedTo` where they already sit in memory and
  writes five counts per fan per day to **`user_artist_days`**. `api/daily-todo.js`
  reads it beside `todo_raw_artist_days`. **Zero extra requests to either
  service.**
  - **A COUNT STORE, NOT A THIRD RAW-PLAY TABLE, and the size is the reason.**
    `extension_scrobbles` is ~246k rows and the raw Last.fm store is rolled back
    with the database at 336–338 MB against its limit. This is ~42k small rows a
    YEAR. **A store sized to the question rather than to the data stream.**
    Cost, stated rather than hidden: no timestamps, so these rows can never feed
    a cross-source dedup, and no titles, so never an album or song chart.
  - **DISJOINT BY CONSTRUCTION, PER PLAY.** A listen is counted here only where
    `trackMatches()` claims no track and a Stats.fm item only where
    `sfmTrackIdOf()` returns null — each the same matcher that fills the campaign
    half, which the list **adds** this to. Anything in both halves is counted
    twice on the card, and **a double count looks exactly like an enthusiastic
    fan**.
  - **`wrCreditedTo`, NOT `countTracks`'s case-insensitive compare sixty lines
    up in the same file.** That one folds `LiSA` onto `LISA` and is right THERE
    because a title prefix has already matched. Here the artist name is the
    **only** condition, so folding case walks the Japanese singer's catalogue
    into LISA's row — the merge this repo shipped and reverted once on that
    file's own `MEMBER_MAP`. **Symmetry between the two levels would look like
    quality and cost accuracy**, which is already written at `MEMBER_MAP` and
    had to be applied again one function over.
  - **AN UNREAD WINDOW IS `null`, NEVER ZEROS.** `artistsToday` carries its own
    `todayRead` flag off the HTTP response, because `todayItems` is `[]` both
    when the call was throttled and when the fan played nothing — and the store
    merges upward, so a confident zero is the one value it cannot take back.
    **`sfmcache` went v4 → v5** for the same reason: a payload cached without
    the field reads as *"played nothing by anyone"*.
  - **THE 100-SONG CAP IS REPORTED, not inferred.** `top/tracks` holds 100
    distinct songs a window, so a broad listener's tail is missing; `truncated`
    is **sticky** per day and the card says the figures are a floor, rather than
    letting an unticked box assert the fan did not play ROSÉ.
  - **Live 2027-01-01**: `/api/statsfm?user=…&debug=3` → `artistsToday
    {BLACKPINK: 21}` over 24 songs; the refresh reported the identical figure;
    the table holds 16 rows across 16 fans, **15 of them measured zeros** — a
    source that answered and found nothing, which is what makes `coverage` able
    to say *we looked* instead of *we cannot see you*.
  - The merge was proved against the real Postgres rather than read out of the
    catalogue (`2027_01_probe_user_artist_days.sql`, writes then **rolls back**):
    a LOWER re-read holds every figure, a mixed one raises per column,
    `truncated` goes sticky, and two sources are two rows.

- **AND IT EXPOSED A BREAKAGE ALREADY ON MAIN, FROM MY OWN EARLIER COMMIT.**
  Making `TRACKS` an `export const` for the Daily Five meant the **14 harnesses
  that stage `api/cron-scrobbles.js` into /tmp** were re-exporting a name the
  module now exports itself: **duplicate export, SyntaxError, no `FAIL` line** —
  they had been asserting nothing since that commit, and only five suites were
  re-run at the time. **Re-run the harnesses that STAGE a module whenever that
  module gains an export or a sibling import**, not only the ones whose subject
  you changed.
  - **My first fix was worse than the bug**: stripping every `export ` keyword
    from the staged copy broke the harnesses that import the module's own
    exports. The right fix is removing the duplicated names from each harness's
    appended block.
  - **And my second mangled one of them silently**: a regex that collapsed a
    multi-line `export { … }` containing `//` comments onto one line commented
    out its tail. `node --check` would not have caught it; running the harness
    did.
  - The sibling `artist_credit.js` import is **repointed at the real file** in
    every harness rather than stubbed — it is the rule under test, and a stub
    makes the harness assert against a copy.
  - **"EVERY HARNESS" MISSED ONE, AND A LAZY IMPORT IS WHY NOTHING SAID SO.**
    `test_wrapped_charts.mjs` stages `cron-scrobbles.js` too, and its copy kept
    the `./artist_credit.js` import — resolving to `/tmp/artist_credit.js`.
    That module is loaded **lazily**, inside `campaignMatcher()`, whose
    `.catch(() => null)` swallows the failure **by design**, so the campaign
    side of §6 came back `null` — a real state the page renders as a dash with
    its reason. Three checks read `(null)` rather than a load error, which is
    the same *a run that asserts nothing looks like a run that passed* trap
    one level down: the module DID load, and the thing it needed did not.
    Fixed 2027-01-01 with the same guarded repoint the other harnesses carry.
    **Where a harness stages a module that imports a sibling lazily, grep for
    the sibling — the `catch` that protects production hides the staging bug.**

## THE CARD GALLERY DREW EVERY CARD TWICE, AND THE CARDS BECAME A VIDEO

Three things, 2027-01-01, all from the owner going through the Recap gallery
on a phone.

- **ONE OF THE FIRST AND THEN PAIRS OF EVERYTHING ELSE IS THE WHOLE
  DIAGNOSIS.** Reported as *"The user side has double cards"*, with
  screenshots: THE NUMBERS, TOP FIVE, TOP FIVE, SONG, SONG, ALBUMS, ALBUMS,
  ARTISTS, ARTISTS, DAY BY DAY, DAY BY DAY, ME IN THE FANDOM, ME IN THE
  FANDOM. **Thirteen thumbnails for seven cards.**
  - `wrRenderCardStrip` clears the strip and appends **one thumbnail per
    animation frame**, and its `_wrStripDone` guard was only set at the far
    side of TWO awaits (`document.fonts.ready`, then `getBuLogo()`, a network
    image on a cold load). A second caller inside that window passed the
    guard too; its clear wiped the single thumbnail the first had appended by
    then, it appended its own, and from there **both loops appended into the
    same row, alternating**. A scatter, or a clean doubling from the first
    card, would each mean something else — only two interleaved loops give
    one of the first and pairs of the rest.
  - **Why the YOU panel and not the fandom's:** `wrApplyScope('you')` reveals
    the panel (the observer fires) AND calls `loadWrappedYou()`, whose render
    re-observes when the fetch lands. The fandom panel is the default tab and
    is built once.
  - **Claimed synchronously now** (`_wrStripBusy`), before the first await,
    and cleared in `finally` — an early return that left it set would make
    the strip unbuildable for the rest of the session, which is worse than
    the bug.
  - **REPRODUCED AGAINST THE REAL PAGE BEFORE AND AFTER**, not reasoned: with
    the guard removed, two concurrent renders give **9 thumbnails for 5
    cards** in exactly the reported shape; with it, 5. `index.html` md5-
    verified back afterwards.
  - **`wrStripInvalidate()` also rebuilds rather than only clearing**, a
    second defect found in the same function. `observe()` on an
    already-observed element is a documented no-op, so it raises no new
    intersection event — flipping the sort emptied the strip and **nothing
    put it back** until the fan scrolled it out of view and in again. The
    comment above `wrStripObserve()` relies on that no-op for safety; it is
    the same property that strands the strip here.
  - **My own test was wrong twice before the code was right once.**
    `wrCards()` filters on `_wrCardData`, which is MODULE state owned by the
    modal — outside a render it is usually null, so a bare `wrCards().length`
    answered **0** for a payload full of figures and the precondition reported
    an empty gallery. And a fresh `/recap` lands with `_wrScope` on `'you'`,
    so `#wr-community` is `display:none`, the strip has no `offsetParent` and
    the renderer correctly declines — a first draft assumed the fandom tab was
    the default and spent a run reporting that as a failure of the fix.

- **THE RECAP REEL — the cards as one ~17s video.** Asked for as *"i was
  wondering if we could download the recaps as video as well"*, then *"yes
  build the card reel, fix the android file type first"*.
  - **THE CARDS AND NOT THE STORY.** The story is the better watch and it is
    a PAGE — DOM nodes, CSS animations, the drifting wall — and
    `canvas.captureStream()` cannot see a DOM. Recording it means rasterising
    every slide per frame or rebuilding all twenty-two as canvas drawings.
    The share cards are already canvas, drawn by functions this file has, at
    exactly the size a story post wants.
  - **THE ANDROID FILE TYPE IS WHY IT IS NOT JUST MediaRecorder.** Its
    default on Chrome is `video/webm`, and **Instagram and TikTok reject that
    container outright** — a fan gets a file that saves, plays in their
    gallery and cannot be posted, with nothing saying why.
  - **Encoded with WebCodecs into a real MP4 by `mp4-muxer` with `fastStart:
    'in-memory'`** — the moov atom at the FRONT, which is Meta's published
    requirement. Chrome's own MediaRecorder can emit MP4 now but emits a
    **FRAGMENTED** one (moof/mdat, no index up front).
  - **WHETHER THE INSTAGRAM APP IS AS STRICT AS META'S SERVER-SIDE FETCHER IS
    NOT SETTLED, and could not be settled from here.** The documented
    requirement is about the Graph API's fetcher; our path is the share
    sheet, reading a local file. **The one test that settles it is a fan
    posting one.** Writing a correct MP4 costs 74 KB of CDN and removes the
    question rather than betting on the answer.
  - **Four layers, each degrading rather than breaking:** WebCodecs+muxer
    (also the fastest — it encodes as quickly as the hardware allows), then
    MediaRecorder asking for `video/mp4;codecs=avc1` **before any webm**, then
    webm (the button says *"Save .webm (won't post)"* rather than passing it
    off as working), then the still card, which is what older iOS already
    gets. `wrLoadMuxer()` resolves **null** and never rejects, so a blocked
    CDN or an ad blocker falls through instead of taking the button down.
  - **TWO BUFFERS, NOT ONE PER CARD.** Seven 1080×1920 canvases is ~58 MB of
    pixels held at once, a real risk on the cheap Android phones much of this
    fandom streams on. Only the outgoing and incoming cards are needed at the
    same time, so the pair is swapped and each card is drawn exactly once.
  - **The MediaRecorder path runs in REAL TIME** — `captureStream` samples the
    wall clock, so a seventeen-second reel takes seventeen seconds to make.
    Driving it faster records a reel that plays back in two.
  - **`_cardShareBlob` is re-armed inside the tap.** `wrCardRedraw()`
    overwrites it with a still of whichever card the fan flipped to, so a reel
    built and then flipped past would silently share a JPEG under a button
    that says video. Re-asserting in the click handler is synchronous and
    inside the gesture, which is what iOS requires of `navigator.share`
    anyway.
  - **The CDN file was READ before it was written into the page**, through a
    GitHub runner (the session proxy refuses jsdelivr): 73,921 bytes opening
    `"use strict"; var Mp4Muxer = (() => {`, so the global is `Mp4Muxer` and
    the version is pinned at `5.2.2`.
  - **WHAT NO TEST HERE CAN CHECK, said plainly.** Playwright's Chromium ships
    **without H.264**, so neither encoder can produce an MP4 in CI —
    `VideoEncoder.isConfigSupported` refuses every avc1 config and
    `MediaRecorder.isTypeSupported('video/mp4')` is false. A test that waited
    for a file would pass by measuring the **webm fallback** and say nothing
    about the thing that was asked for. What is pinned is the DECISION: the
    ordering, that the chooser honours it, that it still falls back, that
    every card really appears in the reel, and in source that `fastStart` and
    an exact muxer version are asked for.
  - **THE COMMENT-STRIPPER ATE `https://`, and the check failed against
    correct code.** `//` inside a URL is what a line-comment regex matches, so
    stripping comments deletes the rest of every URL in the file and the
    version-pin check read `absent` for a constant plainly there. It reads the
    RAW source now, anchored on the declaration so a URL in a comment cannot
    satisfy it.

- **AND THE STRIP WAS PUTTING `null` BACK OVER THE OPEN MODAL'S PAYLOAD.**
  Found only because adding three cards made the window wide enough to hit
  every run: the suite's overlap guard started reporting **11 ink bands where
  it expects 9**, and four hypotheses in a row were wrong because the failure
  message printed the band list and **not which card it had measured**.
  - `wrRenderCardStrip` borrowed `_wrCardData`/`_wrCardIdx` — set them,
    render, put them back in a `finally` — so that a fan opening the modal
    mid-render would not find the picker pointing at whichever card the strip
    had reached. **The restore was the worse half.** The strip appends one
    thumbnail per animation frame, so its `finally` lands a second or more
    later; `openWrappedCard()` runs inside that window, sets its own payload,
    and the strip then writes the OLD value back over it — **`null`, on the
    first build**, which every `ok` gate reads as *no cards at all*.
  - **At five cards the window was narrow; at eight it is routine.** This is
    the shape of bug that arrives as a side effect of an unrelated change and
    looks like the unrelated change's fault.
  - **The fix removes the borrow rather than guarding it.** `wrCardsFor(d)`
    takes the payload and `drawWrappedCard(canvas, d, logo, card)` takes the
    card, so the strip — and the reel, which borrowed the same way and builds
    for *seconds* — touch no module state. `wrCards()` is now
    `wrCardsFor(_wrCardData)`, one definition.
  - **Isolated, the card rendered 9 bands with the fix in place**, which is
    what sent me looking at the suite's history rather than at the card: the
    difference was the page, not the drawing. **Run the check on its own
    before theorising about what it drew.**
  - **A GUARD THAT CANNOT NAME ITS SUBJECT COSTS MORE THAN IT SAVES.** The
    band check now prints the card id, `d.stats` and the song count in its
    failure detail — ruling out "it measured something else" is the first
    move, and it was not possible from the old message.
  - **Mutation-tested, and the first attempt at the central one FAILED TO
    FAIL.** Restoring the borrow with a microtask restore (`Promise.resolve()
    .then(...)`) lands before `openWrappedCard` and failed **nothing** — the
    bug is in the restore being SECONDS late, so the mutation has to put it
    back in the `finally` after the animation-frame loop. Faithfully, it fails
    1 check reading `10 ink bands on "streamers"` — the picker left on the
    strip's last index, which is the hazard the borrow existed to prevent,
    arriving from the restore. **A mutation that approximates the timing of a
    timing bug reproduces nothing.**

- **BADGES, VOTES AND EVERYTHING — three cards that were missing from BOTH
  tabs.** The owner's answer to what was absent: *a BADGES card + a VOTES
  card* and *one card with everything on it*.
  - **Nothing had to be added to the payload.** `badges` and `votes` were
    reachable only through `fandom`, a YOU-only object that squeezes each into
    one tile; the fandom's own figures have been in its STORY since the story
    existed and on no card at all.
  - **A STAMP IS NOT A PRE-SAVE BADGE** and the BADGES card is stamps only —
    the story already says why: a daily stamp is collected again every day a
    song is played, so it HAS a count; an Early Supporter badge is one per fan
    per release, and counting those is counting releases. One "badges" figure
    covering both is a number meaning two things. The test fails if a pre-save
    string ever appears on it.
  - **The gate wants the LIST, not only the headline.** `stamps` comes back
    null with a `reason` for a fan whose scrobbler could not be read, and a
    card whose only figure is a dash is not a card. With rows to show, the
    dash is honest and the rows carry it.
  - **EVERYTHING reuses `d.stats` rather than re-deriving it** — those three
    tiles are already resolved per scope for THE NUMBERS, and a second copy of
    that arithmetic is the lockstep-editing trap this file has paid for
    repeatedly. Its other three are chosen NOT to repeat them, and "BOARD
    WINS" is replaced by the OG count on the fandom side, where a fandom
    cannot win against itself.
  - **ONLY THE RENDER SHOWED THE LAYOUT FAULTS, again.** TOP FIVE and TOP
    STREAMERS pin their label at a fixed y and CENTRE the rows below, which is
    right when the band is full and **strands the label two hundred pixels
    above the first row when it is not** — rendered with three awards it read
    as a heading for nothing. The label travels with the block now. And the
    first EVERYTHING card carried `CAMPAIGN SONGS · EVERY BLACKPINK SONG WE
    SCROBBLED`: **two contradictory scopes on one line, saying neither.** The
    caveat now qualifies the two lines it is about and nothing else.
  - **The shared fixture had to grow a third `byTrack` row.** With two, the
    BADGES gate correctly refused and §18 measured nothing — caught by its own
    precondition, which is what that precondition is for.

## THE DAILY FIVE'S PER-ARTIST STREAKS — AND A FLOOR THE SHIPPED STREAK WAS ALREADY REPORTING AS A COUNT

Asked for 2027-01-01, with the owner's own reading of the headline figure
attached: *"the streak is because for 38 days we streamed all 5 artists …
there can be individual streaks as well: by tapping on each row you can see
them. Can we do it? … Meaning that 39 days ago i didn't stream AT least one of
the 5 artists, right?"*

- **THE READING IS RIGHT, AND THE DATE IS 24 NOVEMBER 2026.** `todoStreak`
  counts back from today (or yesterday, if today is not finished yet), so a
  38-day run ending 2027-01-01 covers **2026-11-25 → 2027-01-01** and the day
  that broke it is **2026-11-24** — the 39th day counting back inclusive, which
  is what the question meant. Computed against the real function rather than in
  prose, because "39 days ago" and "38 days before today" are the same day only
  under one of two countings.
  - **The run is derived, not lived.** The Daily Five shipped on 1 January; the
    38 is the same rule applied backwards over `user_daily_counts`, which the
    2026-12-30 Last.fm backfill had just filled to 2026-06-30. So it is a
    measurement of the fan's listening, not of their use of the feature.

- **IT NEEDED NO QUERY AND NO STORE: the five counts for every day were already
  in `history`.** The figures are computed server-side all the same, through
  the SAME `todoStreak`, because two implementations of a streak agree until
  the day one of them is edited — this file records four title matchers that
  drifted exactly that way. Same rung as the list (`TODO_TIERS[0]`), so a row's
  tick and its own streak cannot disagree about what counts as a day.

- **THE FINDING IS THE FLOOR, AND IT WAS A LATENT BUG IN THE FIGURE ALREADY ON
  SCREEN.** The walk-back stops when the evidence stops — the request asks for
  a bounded window (90 days by default) and a fan's data starts when it starts.
  Printing that as a plain number **asserts that the day before was a miss,
  which nobody checked.** `todoStreak` now returns `atEdge` / `bestAtEdge` and
  the card renders `90+`.
  - **It is the usual case per artist, not an edge one.** A fan plays BLACKPINK
    most days, so that row reaches the window edge where the five-of-five run
    rarely does — which is why the feature made a pre-existing fault worth
    fixing rather than merely worth noting.
  - **The two flags are separate** because the card shows the two figures
    apart: a `90+` beside an exact `best 47` is a different sentence from both
    being floors.
  - **A zero is never a floor.** A `+` on nothing reads as a run we could not
    measure rather than none.
  - **The window stays 90 days.** Widening it to 365 (the clamp the
    `user_artist_days` bound already documents) is one number, and it would
    change the all-five figure too — not asked for, so not taken.

- **A TICK AND A STREAK CANNOT DISAGREE, AND THE RENDER IS WHAT CAUGHT IT.**
  The first fixture used one shared streak table across every state, which drew
  a row reading **`45 ✓` over "no LISA run yet"** — a card the endpoint cannot
  produce, since both come off one `perDay`. **A fixture that states something
  impossible teaches the wrong thing to whoever looks at the picture, and lets
  a test assert a sentence the product never shows.** Each state carries its own
  consistent set now, and the invariant is pinned on both sides: in the server
  suite over all five members, and in the browser over every open row on the
  page at once.

- **ONE CONDITION DRIVES THE HINT, THE ROLE AND THE CURSOR (`tappable`).** A
  deploy that predates `streaks` must not offer a tap whose answer is "we have
  nothing" — and gating only the hint leaves the rows tappable, so the answer a
  fan gets is *"no run yet"*, a claim about **them** for a fact about **us**.
  The twelfth instance in this file of a label asserting something nobody
  checked, found by a mutation rather than by review.
  - **THE MUTATION THAT FOUND IT FAILED NOTHING.** Rewriting the absent-streaks
    branch to say "no run yet" scored **0 failures**, because with the hint
    hidden no check ever opened a row on that card — the branch was reachable
    by a fan and unreachable by the suite. The guard itself stays, documented as
    belt-and-braces: it is reachable from any caller, and what it prevents is a
    false statement about a fan rather than a cosmetic slip.

- **Open rows live in `_todoOpen`, outside the markup**, because
  `renderDailyTodo` rebuilds its whole `innerHTML` and runs again on every page
  show and every 60s refresh — state kept inside would close every row the fan
  had opened at a moment nothing on screen explains. The Recap's ranking board
  learned this the same way.

- **The handler takes the INDEX, never the name.** `escapeHtml` writes an
  apostrophe as `&#39;`, the HTML parser turns it back into `'` before the
  attribute's JS is parsed, and the call is cut in half. No member is spelled
  with one today; the Recap's ordering games carry the same rule.

- **`render_daily_todo.mjs` lifts the three new helpers out of `index.html`
  rather than stubbing them**, and a renamed one is **fatal** — an undefined
  function throws inside the renderer, every state comes out empty, and only the
  harness's own precondition would have noticed.

- Mutation-tested eleven ways across `test_daily_todo.mjs` §12–§13 and
  `test_daily_todo_ui.mjs` §8, `index.html` and `api/daily-todo.js`
  md5-verified back after each: per-member runs copying the list's answer (2
  failures), `atEdge` never firing (1), one flag for both figures (1), a
  different rung per artist (4), open state cleared on every render (7), the
  hint shown unconditionally (2), the handler ignoring which row was tapped
  (3), the line given the 0.56rem/20% treatment (3), the `+` dropped (1), only
  the hint gated (3), only the cursor gated (1).

- **THE WINDOW IS A YEAR, NOT 90 DAYS — AND WIDENING IT WAS A PAGING CHANGE,
  NOT A CONSTANT.** Owner, 2027-01-02: *"if its 365 days, show it. Don't stop at
  90, just show the actual number as far as we can reach"*. `atEdge` stays and
  is what makes the wider window mean something: the walk now stops at the
  oldest day we HOLD (the backfilled 2026-06-30) rather than at an arbitrary
  cutoff, so the figure is everything we can see and the `+` says only that
  there may be more behind it.
  - **THE CLAMP WAS THE CHEAP HALF. THE READ UNDERNEATH IT WAS NOT.** PostgREST
    caps a result at 1000 rows and **IGNORES `.limit()` above it — for an RPC
    exactly as for a select**. `todo_raw_artist_days`'s extension half groups by
    the five artist buckets, so a heavy fan is ~450 rows over 90 days and
    **~1,825 over a year**; the function's own header said *"one fan's 90 days
    come back as a few hundred rows at most"*, which is a sentence with an
    expiry date on it. `user_artist_days` was bounded at 800 on the arithmetic
    "365 × 2 sources = 730" — true of two sources, and **Musicat would make it
    1,095** (task #30). Both are paged to exhaustion now.
  - **THE TRUNCATION WOULD HAVE UNDER-REPORTED, WHICH IS THE DIRECTION THAT
    LOOKS LIKE A FACT.** A day the read never reached is a day with no play in
    it, which **BREAKS a streak that is really intact** — and the fan sees a
    smaller number, not an error. Fourth instance of this cap in the project
    (the Chartsfy probe's "largely disjoint" off 1000 rows; the Wrapped panel's
    totals off 1000 of 146,611; a backfill that overwrote 259,622 plays).
    `coverage.readTruncated` reports our own paging giving up, kept apart from
    `coverage.truncated`, which is a SOURCE's window being short: two different
    facts with two different fixes.
  - **THE FAKE NOW CAPS AT 1000 LIKE POSTGREST DOES.** Without that a stand-in
    more forgiving than the service returns everything whatever the code asks
    for, and "paged" and "not paged" give the same answer — the rule this file
    already records for the ListenBrainz fake and the `fakeSb` column check.
  - **`PG_CAP` HAD TO BE DECLARED AT THE TOP OF THE TEST FILE.** The test bodies
    run as they are defined, which is **before** a `const` further down has left
    its temporal dead zone — and the ReferenceError lands inside the handler's
    own try/catch, so all seventeen figures came back blank with nothing naming
    why. Same shape as the three names in their TDZ in `index.html`.
  - **"12 PAGINATED READS, ALL CLASSIFIED" DID NOT INCLUDE EITHER OF MINE, AND I
    READ IT AS COVERAGE.** `test_wrapped_pagination.mjs` §5 is headed *"EVERY
    paginated read in the API"* and was reporting on **the files in its own
    `FILES` list**, which has never held `api/daily-todo.js`. It also matched
    only `sb.from(`, so a paged **RPC** was invisible to it — and supabase-js
    returns a builder from `.rpc()` that pages exactly the same way. The count
    went 12 → 14 on the file list alone. **A section that names a class reports
    on what it was given; a read it never sees is not "unclassified", it is
    absent, which reads as a pass.** Fixed three ways: the file added, the
    matcher widened to `(?:from|rpc)`, and a check that it *really reached*
    `todo_raw_artist_days` and `user_artist_days` by name — because `sites >= 8`
    is satisfied while a whole endpoint is missing.
    - An RPC has no primary key, so its unique key is **its own GROUP BY**, and
      its filter is an **argument** (`p_uid`) rather than an `.eq()`, so nothing
      is pinned and the ordering has to carry the whole key by itself.
  - **THE FLOOR MARK WAS ON THE ROWS AND NOT ON THE CARD'S OWN HEADLINE, for a
    day.** Caught by rendering a three-digit fixture: one run printed `186+` on
    the row and a bare **`186`** in the biggest figure on the card. The same
    fact, marked in one place and asserted as exact in the other — and a bare
    figure there claims the day before the run was a MISS, which nobody checked.
    The "Your best run" line had it too. **A fix applied to the detail and not
    to the headline is the half-wired case**, and no check could see it because
    every assertion about the mark was written against the rows.
    - **The plural follows the MARK, not the digit**: `1+ day` claims the
      exactness the `+` exists to deny.
  - **THREE MUTATIONS PASSED AGAINST BROKEN CODE FIRST, ALL FIXTURE GAPS.** The
    best-run line is drawn only when `best > current`, so on a fixture where
    they are equal its mark can be deleted and nothing fails (`d-partial` now
    carries an exact `0` under a floored best of `8+`, which also drives the two
    flags apart). And `current === 1 && atEdge` — **the first-day fan**, the only
    shape the plural rule bites on — existed in no fixture (`c-all-five` is that
    fan now). *A fixture that removes the case is worse than no fixture*, for
    the fifth time in this file.
  - **AND MY OWN MUTATION RUNNER SCORED A RED RUN AS GREEN**: it grepped
    `^FAIL `, while `test_wrapped_pagination.mjs` prints `  FAIL …` indented
    under a section heading. It reads the suite's own `FAILURES:` line now.
    Third time this file records the runner breaking the rule it enforces.
  - Twelve mutations, all biting: window back to 90 (1), RPC unpaged (2 — and it
    re-reads page 1 eight times, so the figure comes back **too high**),
    `user_artist_days` bounded again (1), `readTruncated` always false (1),
    scanner's file list reverted (2), scanner blind to an RPC (1), RPC key
    registered as a non-total order (1), headline mark removed (1), best-run
    mark removed (1), plural off the digit (1), headline reading the wrong flag
    (1), `todoStreakFig` neutered (4).

---

## A dd/mm LABEL CARRIES NO YEAR, AND BOTH HALVES OF THE SITE ASSUMED THE CURRENT ONE

Reported 2027-01-02 as *"the campaign tracks haven't updated"*, then *"for the
campaign tracks the missing update is 31/12"*. Both right about the symptom,
and the cause was not reachable by guessing: the cards were showing 31
December's real play counts **under a 30/12 label**, because the 31 December
history row had been **REFUSED, not lost**.

- **`parseDateLabel` pinned every label to `new Date().getUTCFullYear()`.** So
  on 2 January 2027 `"31/12"` resolved to 31 December **2027**, and the
  comparison at the history push read:

  ```
  daysBetween("02/01", "31/12")  ->  +362      (the answer is -2)
  notFinalizedYet = (+362 >= 0)  ->  true      ->  the day is refused
  ```

  A day that had ended two days earlier was read as a day still to come.
- **NOTHING REPORTED IT, which is why it needed the database to find.** The
  bump branch ran normally: the live total advanced to the true 31/12 figure
  and `prev` advanced with it. So `/api/streams` agreed with Spotify to the
  digit, a forced sweep returned `errors: (none)`, and an independent
  spotifyscraper probe from a GitHub runner returned the identical number. The
  only evidence anywhere was a missing bar.
- **IT DOES NOT CLEAR BY ITSELF — it would have frozen the charts for a year.**
  `yLabel` is the day after the last recorded one, so with 31/12 refused it
  stays `"31/12"` until the real 31 December 2027, and every day in between is
  refused by the same comparison, each one looking exactly like the last.
- **I DIAGNOSED IT WRONG FIRST AND TOLD THE OWNER SO.** The first reading was
  *"the day was deferred while it was still today, and once `prev.total ===
  total` the branch can never run again to come back for it"* — which fits every
  observed figure and is false. `prev.date` read **`02/01`**, and on the fetch
  path that field is only written **inside** the bump branch, so the branch had
  run **that morning** and been refused at the guard. **The field that did not
  fit the story is what found the real cause**; the story that fitted the
  numbers was built from reading code rather than from asking which write had
  stamped that date.
- **THE BROWSER HAD THE SAME FAULT THREE TIMES OVER, and that is the half a fan
  actually sees.** Fixing the server alone would have written the row and still
  drawn it in the wrong place:
  1. month buckets keyed on a **bare `MM`** and sorted numerically, so
     `01` sorts before `11` — January ahead of November;
  2. `currentMM = sortedMMs[sortedMMs.length - 1]`, so **"the current month"
     would have stayed DECEMBER for the rest of 2027**;
  3. the heading's year was a literal **`+ ' 2026'`**, in two places.
  The series sort in the card loader had it too (`am !== bm ? am - bm : ad -
  bd`), and `lastConfirmed = merged[merged.length - 1]` reads that order — so a
  mis-sort shows a month-old day as the newest one.
- **NEAREST OCCURRENCE is the fix, on both sides**: resolve a label to the year
  that puts it closest to a reference instant. History is capped at 60 entries,
  so a span can never approach the six months that would make "nearest"
  ambiguous. Month buckets are keyed `YYYY-MM`, which both sorts correctly as a
  string and carries the year the heading needs.
- **Both labels resolve against ONE reference.** `daysBetween` passes its `ref`
  down to both; letting each take its own `new Date()` would let a call
  straddling midnight put the two in different years and hand back a figure
  ~365 days out. Pinned by a source check, because at a fixed reference the
  behavioural checks pass either way.
- **`addDaysToLabel` was already right and was left alone** — it builds a real
  `Date` and re-formats, so `Date.UTC(y, 11, 31 + 1)` rolls to `"01/01"` by
  day-overflow. Checked rather than assumed, because it is the other half of
  the same line.
- **THE REPAIR AND THE FIX ARE SEPARATE, and the order matters.** The stored
  31/12 row is written from `track_daily_stats` through the existing
  `?action=backfill-history` (which fills only missing dates and never replaces
  what the live path measured) — **after** the deploy, so that endpoint's own
  `sort(parseDateLabel)` is the fixed one.
- **`test_year_rollover.mjs` PINS AN INSTANT IN EVERY CHECK.** These functions
  read the clock, so a suite that simply called them would have passed for 363
  days a year and gone red only on the two days the bug is live — i.e. it would
  have been green every day up to the morning it was reported. It also asserts
  the server and the browser resolve the **same** label to the **same** day at
  three different instants: two copies of one rule in two languages, and if they
  drift the stored row and the drawn bar disagree about which day it is.
- **SECTIONS 4 AND 5 MIRROR THE CALL SITES RATHER THAN DRIVING THEM**, so
  reverting the real sort or the real bucket key fails nothing on their
  evidence. That is what §6's source assertions are for — *a mirrored check
  cannot detect the removal of the branch it mirrors.*
- Mutation-tested seven ways, each anchor asserted applied exactly once and both
  files md5-verified back: the shipped bug restored (**10** failures),
  `daysBetween` on its own clock (1), the previous year dropped from the
  candidates (7), `histLabelTime` reverted (10), bare-`MM` buckets (1), the
  hardcoded year (2), month-then-day sorting (2).
- **REPAIRED 2027-01-02: all eight 31/12 rows written, verified live.** Values
  taken from `track_daily_stats` (`supabase/2027_01_probe_campaign_dec31.sql`,
  read-only) and matching the owner's own catalogue screenshots to the digit,
  which is two independent readings of the same day: `jump` +597,994 ·
  `shutdown` +241,709 · `ttte` +293,526 · `rockstar` +312,209 · `ddududu`
  +215,658 · `solo` +180,826 · `go` +131,156 · `flower` +120,737. `prev.date`
  was put back to `31/12` with them, so the gate returns to the waiting state
  and all eight fan out when 1 January lands instead of sitting on cache until
  the 21:00 cron.
- **IT HAD TO BE DONE BEFORE THE NEXT PUBLISH, which is why it was not left for
  the morning.** With 30/12 still the last entry, the next rise would have been
  labelled `yLabel = 31/12` while carrying **1 January's** streams — and from
  then on every day would have been filed one day early, permanently, with one
  day's streams dropped from the record. The missing row was the cheap half;
  the shift it was about to cause was not.
- **`?action=backfill-history` CANNOT REACH THREE OF THE EIGHT, measured:** it
  matches on `artist_tracks.source_track_ids`, and that column carries a
  *different* Spotify id for the three BLACKPINK group songs — JUMP
  `5jQ3mnhNhs9VuEvmVKllWM`, Shut Down `0ARKW62l9uWIDYMZTUmJHF`, DDU-DU DDU-DU
  `4lQsB3ERTWSNaAN1IkuNRl`, against the campaign ids in `TRACKS`. It answers
  `No artist_tracks row carries <id>` and is right to: matching on the name
  instead is the drift its own comment refuses. The other five resolve. The
  repair went through `?action=set-entry` for all eight rather than two
  mechanisms for one day.
- **`set-entry` now takes the secret in `x-admin-secret` as well as `?key=`.**
  The only way to call it from a session is a GitHub Actions run, whose log is
  public, and `?key=` puts the secret in the URL — the objection
  `backfill-history` already carries in its own comment. `delete-history-entry`
  and `resolve-anomaly` are still `?key=`-only, because nothing needed them
  today, not because they are better that way.
- **AND THE FIX ITSELF WAS WRONG BY SIX MONTHS: "NEAREST OCCURRENCE" SENT THE
  SEEDED JULY PLACEHOLDER FORWARD A YEAR AND HEADED THE CARD "Jul 2027".**
  Reported within the hour, against the repaired page: *"Now it shows. July 3rd
  wtf"*. The bar was there and the chart around it was a year out.
  - **`STREAM_HISTORY` IN `index.html` SEEDS MAY AND JULY 2026 AND IS MERGED
    INTO THE LIVE HISTORY ON EVERY LOAD** (54 distinct labels, 55 in May and 59
    in July across the tracks). It is the placeholder rendered before
    `/api/streams` answers — the one whose own comment records the 2026-10-24
    outage, when *"the cards showed a July chart with no indication anything was
    wrong"*. Reproduced with the real functions at a 2 Jan 2027 reference:
    `03/07` resolved **forward** to 2027-07-03 (181.6 days away) instead of back
    to 2026-07-03 (183.4), sorted after `2026-12`, won `currentMM`, and headed
    the chart **`Jul 2027`** over the placeholder bars.
  - **IT SPLIT ONE MONTH ACROSS TWO YEARS ON THE WAY.** `31/07` sat 183 days
    back and went to 2026 while `03/07` sat 182 days forward and went to 2027 —
    one month, two buckets, neither right. That asymmetry is the fingerprint of
    a nearest-occurrence rule meeting data near the six-month line.
  - **THE CLAIM THAT ALLOWED IT WAS MINE, AND IT WAS WRONG TWICE OVER.** The
    comment read *"History is capped at 60 entries, so a span can never approach
    the six months that would make 'nearest' ambiguous."* (1) The cap bounds how
    many days are **KEPT, not the span they cover** — the live history is sparse
    and already reaches August to December, ~150 days. (2) It describes the
    **SERVER's** history, and the page merges a seeded block that predates the
    whole of that window. **A bound on a count is not a bound on a span**, and
    writing it down as though it were is what made the second bug reviewable and
    still shipped.
  - **A HISTORY LABEL IS ALWAYS A DAY THAT HAS FINISHED**, so the rule is the
    most recent occurrence **at or before** now (`parsePastDateLabel` on the
    server, `histLabelTime` on the page) — unambiguous for a full twelve months,
    where nearest gives up at six. Two days of slack keep a label written for
    today, or a `set-entry` a day ahead, in this year rather than dropping back
    twelve months.
  - **`parseDateLabel` KEEPS NEAREST-OCCURRENCE, and collapsing the two is the
    regression.** `daysBetween(todayLabel, yLabel)` asks *"has this day
    finished"*, where a label a day ahead must stay ahead. **That is a property
    to keep, not a failure visible today**: swapping it for the past-only rule
    changes no answer by itself, because the slack covers its whole real domain
    (today against today+1 at the furthest) — measured, with only the source
    assertions catching it. It takes **both** that swap and the removal of the
    slack to record a day before it ended, so no single edit brings it back. The
    first version of this note asserted the one-line version was enough; the
    mutation disproved it.
  - **BOTH SERVER HISTORY SORTS MOVED TOO** (`backfill-history`'s merge and
    `set-entry`'s insert). They had the same exposure the chart did — the live
    history already spans five months, and `backfill-history` can insert older
    dates still — so leaving them on the nearest rule would have stored rows in
    an order the page then disagreed with.
  - **`test_year_rollover.mjs` §7 NOW COMPARES THE RIGHT PAIR, and the old one
    would have gone green for ever.** It cross-checked `parseDateLabel` against
    `histLabelTime` — two functions that are no longer meant to agree — using
    only labels near their reference, so it reported parity between rules that
    deliberately differ. It compares `parsePastDateLabel` against `histLabelTime`
    now, **and on 5-7 month labels**, which is the band where the two rules part
    company: a parity check that only ever asks about yesterday cannot see a
    drift at all.
  - **§8 TAKES ITS LABELS OUT OF `index.html` ITSELF**, not from a fixture: the
    question is about the real seeded block, so a re-seed to different months
    must re-ask it rather than keep passing against a copy of the old one.
  - **`sorts.length === 2` CAUGHT A CHECK OF MINE THAT WAS PASSING ON NOTHING.**
    §9 scanned `dbSrc` for the two sorts — and `dbSrc` is only the `daysBetween`
    function, so it found none and `.every` on an empty array reported both as
    correct. The length guard is the only reason that was visible.
  - **The day-boundary census failed on the new function until it was exempted
    with a reason**, which is that guard working: every server function deriving
    a day from the current time is pinned or exempt, and it fails closed.
  - Mutation-tested seven ways, each anchor asserted applied exactly once and
    both files md5-verified back: `histLabelTime` back to nearest, i.e. the
    shipped bug (**10** failures) · `parsePastDateLabel` back to nearest (7) ·
    both history sorts reverted (1) · `daysBetween` clamped to past (2, source
    only) · the forward slack removed (1) · the walk keeping the EARLIEST
    occurrence (15) · the clamp and the slack removed together (5, and this is
    the one that reaches the behavioural checks).
- **FIXED 2027-01-02 — `?action=backfill-history` NOW WRITES `DD/MM/YYYY`, and
  the readers learned both spellings FIRST.** It parsed the year out of each
  Supabase row and threw it away on the very next line (`const [y,m,d] = …;
  const label = \`${d}/${m}\`;`), so two rows a year apart collided in its dedup
  map and the tie-break kept whichever **delta** was larger rather than whichever
  **year** was asked for. `track_daily_stats` starts 2026-07-16, so the first
  collision was due **2027-07-16**.
  - **THIS PATH IS THE ONLY ONE THAT CAN BUILD A HISTORY LONGER THAN TWELVE
    MONTHS, which is what made the year the right answer rather than a tidier
    inference.** The 60-entry cap is in the **live fetch path**; the backfill
    ends at `redis.set(histKey, merged)` with no cap at all. Past a year there
    is nothing left for `parsePastDateLabel` to infer from, so no rule fixes it.
    The cards are safe without the year precisely because they ARE capped.
  - **"FOR THE REPAIR TOOL" COULD NOT BE CONFINED TO THE REPAIR TOOL.** It writes
    into `bp_hist_*`, the same store the cards read, so the moment it emits a
    year-bearing label every reader sees one. Shipping the writer first would
    have added **a second bar for every day every card already held**, in one
    run, because `have` was built from the raw strings and would have matched
    nothing. Order: readers accept both, then the writer emits the new form.
  - **`histDayKey()` IS THE KEY TWO SPELLINGS SHARE**, and every history-entry
    comparison goes through it — the live path's "do I already have this day",
    `set-entry`'s upsert, `delete-history-entry`. **`prev.date` is deliberately
    NOT in that set**: it is a daily-update marker compared only against
    `todayLabel`, both bare, both from `getDateLabel` — which **stays bare on
    purpose**, since a stored `bp_live_*` marker that suddenly stopped matching
    would make `needsDailyUpdate` true for every track on the first request
    after the deploy.
  - **THE BARE LABELS ARE NEVER MIGRATED.** Writing a year onto the hundreds
    already in Redis, and onto `index.html`'s seeded block, means **inferring**
    it with the exact rule the format exists to remove. So both spellings are
    read for good, and a stated year always beats an inferred one.
  - **`addDaysToLabel` PRESERVES THE SPELLING IT WAS GIVEN**, so the live path
    inherits the year from the last entry and one backfill run migrates a card
    by itself. It also stopped borrowing the **current** year to do its
    arithmetic — harmless only because the year was discarded again on output,
    but in a leap year it answers `29/02` for the day after `28/02`, right for
    the year it runs in and wrong for the label's.
  - **STORAGE AND DISPLAY ARE SEPARATE QUESTIONS, and only the render showed
    it.** The per-day chart label sits at `font-size:0.5rem` in an
    `overflow:hidden` cell about 1/31st of a card wide, so `31/12/2026` is not
    extra information there — it is a **clipped** label with nothing to say it
    was cut, and the month heading above the bars already carries the year.
    `histDayText()` strips it at all six render sites.
  - **`labelParts` REQUIRES 1970–9999, and the test is what showed why.**
    `Date.UTC` maps years 0–99 into the **1900s**, so `31/12/0` resolves to
    1900-12-31 — a date that sorts before everything and never looks like bad
    data. A malformed third part falls back to inference instead.
  - **THE CATALOGUE HISTORY (`CAT_HIST_KEY`) IS EXCLUDED, NOT OVERLOOKED, AND
    HAS A WORSE FAULT OF ITS OWN.** `updateCatalogHistory` sorts `am - bm` then
    `ad - bd` — month number before day, **no year at all** — so January sorts
    to the **FRONT** of the array, and `if (hist.length > 90) hist.shift()` then
    drops from the front. Past 90 entries that deletes the newest January rows.
    A separate store, a separate feature, no year-bearing label can reach it;
    `test_year_rollover.mjs` §12 asserts it is still string-compared so the
    exclusion reads as deliberate. **Not measured, not fixed.**
  - `test_year_rollover.mjs` §10–§12, mutation-tested **thirteen** ways, each
    anchor asserted applied exactly once and both files md5-verified back: the
    shipped bug restored (1), dedup back on the label (1), `have` on raw strings
    (1), each parser ignoring a stated year (1 and 5), the year dropped on
    output (3), the current year borrowed again (2), the 1970 guard removed (2),
    each of the three comparisons reverted (2 each), the browser ignoring a
    stated year (2), the year rendered on the chart cell (1), `getDateLabel`
    made year-bearing (6).
    - **One of those CRASHED rather than failing, and a crash is not a pass.**
      Removing the numeric guard makes `31/12/abc` an Invalid Date and
      `.toISOString()` throw, which prints no `FAIL` line and kills every check
      below it — this file's own trap. That check is wrapped now, and it is the
      wrap that surfaced the 1900 case above.

---

## Auto-discovery of new releases

`fetch_artist_streams.py` (the daily `fetch-catalog.yml` job) **auto-detects brand-new releases** so a fresh single/EP is counted from day one — no manual `FIXED_TRACKS` edit needed. This is what fixes the old failure mode where a drop (e.g. Jennie's *Fallen Angel* EP) went uncounted until someone noticed.

- **How:** `discover_new_tracks()` walks the newest ~12 discography entries per artist and keeps tracks from releases dated within the last **75 days** (`within_days`) that the member is credited on. The recency gate is deliberate — the established back-catalog stays pinned to `FIXED_TRACKS` (kworb scope); discovery only ever **adds** recent drops, never re-walks/re-scopes the catalog.
- **Dedup:** skips a track whose ID is already tracked **or** whose normalized title already matches a tracked track — so a song re-released under a new track ID (a single later folded into an EP, e.g. the EP reissue of "Less than a Lover") is **not** double-counted.
- **Sticky:** a discovered track is persisted to `artist_tracks` and keeps being counted after it ages out of the 75-day window (`process_artist` unions `FIXED_TRACKS` + persisted `artist_tracks` + this-run discoveries, deduped by id and name).
- **Fail-safe:** the whole discovery/persist step is wrapped so any error falls back to the pinned `FIXED_TRACKS` list — the daily total can never be broken by it.
- **Kill switch:** set env `AUTO_DISCOVER=0` to run the pinned list only.
- **Preview (read-only):** the **`Preview new-release discovery`** workflow (`discover-tracks.yml` → `discover_tracks.py`) prints, per member, what discovery would add — writes nothing. Run it the morning after a drop to confirm it was caught, or any time to confirm nothing spurious is about to be added. Optional `within_days` input overrides the window.
