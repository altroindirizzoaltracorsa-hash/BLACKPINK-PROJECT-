// /api/youtube-history
//
//   ?history=1&ids=<id>,<id>         → read stored hourly snapshots per video
//   ?snapshot=1  (x-admin-secret / Bearer CRON_SECRET)  → capture one snapshot now
//   ?repin=1&ids=… (same auth)       → overwrite a frozen 24h pin (see RE-PIN below)
//
// Reads are not purely read-only: they freeze newly-derived view-milestone
// crossings and the 24h pin with NX writes, so a milestone the cron missed is
// recovered by the next visitor instead of being lost.
//
// Snapshots (views / likes / comments) are appended to a per-video Redis list in
// Upstash (RPUSH + LTRIM), so there's no SQL table to create. An hourly cron
// (youtube-snapshots.yml) calls snapshot mode; the read mode feeds the chart on
// /vs.html. MIN_GAP keeps it to ~one point/hour even if called more often.
//
// Env: YOUTUBE_API_KEY (snapshot), UPSTASH_REDIS_REST_URL / _TOKEN, and one of
// ADMIN_SECRET / CRON_SECRET to authorize snapshot writes.

// SECOND DATABASE (optional) — see the note in api/streams.js. Reads
// UPSTASH_REDIS_REST_URL_B/_TOKEN_B when both are set, otherwise the primary.
// This endpoint's data regenerates on its own schedule, so a fresh store costs
// it history, not correctness.
const storeUrl = () => process.env.UPSTASH_REDIS_REST_URL_B || process.env.UPSTASH_REDIS_REST_URL;
const storeToken = () => process.env.UPSTASH_REDIS_REST_TOKEN_B || process.env.UPSTASH_REDIS_REST_TOKEN;

const YT_API = 'https://www.googleapis.com/youtube/v3/videos';
// s466YCiHfKw is collected for its 7-day figure. It has no RELEASE entry: RELEASE
// drives the release+24h pin, and a 7-day mark is a different thing the pin logic
// doesn't model yet. Collecting it now is what matters — the 7-day value is
// recoverable from the stored series afterwards, a missed sample is not.
// What the snapshot job RECORDS. Both the hourly job and the 24h-mark capture
// call ?snapshot=1 with no ids, so a video missing here is never recorded by
// any automated path — only by a visitor happening to have vs.html open. That
// is how Tarantino's 24h pin was lost: it was in vs.html's list and in RELEASE
// below, so the page drew it and a mark existed for it, but nothing was
// writing points, and at 04:00 there was none within the 95-minute tolerance
// to freeze. A release has to be in ALL THREE lists; test_youtube_marks.mjs
// now fails if a marked video is missing from this one.
const DEFAULT_IDS = ['LzgE8ift2Uw', 'h-7_04c_hVc', 'FyS5dAywkEo', 'sf02ugzPFE4', 's466YCiHfKw', 'Lufa9QAFFeY',
  '-5ZXrO_lYSA', 'Pksr9T8m_aA', 'qbr271qnviI', 'M8fO5lQpfrc', 'aCRr5rASMGY', 'REUpBcmDbTE',
  // ROSÉ - two years (official lyric video), posted 2026-12-06 for the second
  // anniversary of 'rosie'. Added here as well as to vs.html's ROWS because
  // this list is what the SNAPSHOT records: a video only on the page gets
  // points when somebody happens to have /vs.html open, which is no series at
  // all. test_youtube_marks.mjs is what caught the omission.
  'yEM4UeQz154'];
// The per-request id cap. It was a bare `.slice(0, 10)` at the call site with
// DEFAULT_IDS sitting at exactly 10, so the next release added to that list
// would have been silently dropped — from the END, which is where a new
// release goes, so the one video that actually needed recording is the one
// that would have stopped being recorded. Named here, and
// test_youtube_marks.mjs compares DEFAULT_IDS against THIS number rather than
// a literal, so the two cannot drift apart again.
// Was 12 for Power Trip and Sun Showers, both landing 2026-11-20 and both
// needing their 24h and 7-day figures; 13 since ROSÉ's 'two years' lyric
// video on 2026-12-06. It must rise WITH DEFAULT_IDS and never behind it:
// the cap slices from the END, which is exactly where a new release is
// appended, so the one video that actually needs recording is the one that
// would stop being recorded — silently. The ceiling that matters is not
// YouTube's (its videos endpoint takes 50 ids a call) but Upstash commands,
// at ~5 reads per video per poll while vs.html is open.
const MAX_IDS = 13;
const MAX_POINTS = 2400;              // ~100 days at hourly — keep the full-life gain list
const MIN_GAP_MS = 55 * 60 * 1000;    // don't store more than ~once an hour
const key = id => `bu_yt_hist_${id}`;
const liveKey = id => `bu_yt_live_${id}`;
const pinKey = id => `bu_yt_24h_${id}`;
// Superseded 24h records, oldest first. A recount can land on the 24h figure the
// same way it lands on a milestone, so a re-pin must not erase what was there:
// the previous record is pushed here before the new one replaces it, and reads
// return the whole chain. Only the re-pin path writes it — the original capture
// is the current record, and it is the one thing here that never moves.
const prevPinKey = id => `bu_yt_24h_prev_${id}`;
const PREV_PIN_MAX = 20;

// 24-hour milestone: freeze each video's exact view/like count at release + 24h.
// Release times live in api/_releases.js — one copy, imported by both endpoints
// and served to vs.html on the read response, after three separate copies drifted.
// NOTE: these are duplicated in youtube-history.js and youtube-stats.js on
// purpose. They lived in a shared api/_*.mjs module, and Vercel would not load
// it — the function crashed at import with FUNCTION_INVOCATION_FAILED and both
// endpoints 500'd. Until that is solved on a preview deploy rather than against
// production, the copies stay and MUST be kept in sync: a stale RELEASE here is
// what silently stamped `since: null` on the MVs' milestones.
// Release moments for the videos tracked on /vs.html — the single source of truth.
//
// .mjs, not .js, and that matters: package.json has no "type": "module", so Node
// loads a .js sibling as CommonJS and `const` is a syntax error there.
// Vercel special-cases the route file itself, so youtube-history.js can use ESM,
// but an imported .js sibling is resolved by Node — which threw on every request
// and took the whole read endpoint to a 500. .mjs is always ESM.
//
// This lived as three separate copies: youtube-history.js, youtube-stats.js and
// vs.html. They drifted the moment the MVs were registered, twice over. vs.html
// lost its countdowns and 24h lines (fixed by serving `releases` on the read
// response), and youtube-stats.js — which stamps a milestone the instant it is
// crossed — silently wrote `since: null` for anything it hadn't heard of. Those
// records are written with HSETNX, so a null stamped by the live path could
// never be corrected by the history path afterwards.
//
// Same clock times as the /countdowns cards: LISA 02:00 Rome (00:00 UTC),
// JISOO 06:00 Rome (04:00 UTC).
const RELEASE = {
  'LzgE8ift2Uw': '2026-09-02T04:00:00Z', // JISOO teaser — 06:00 Rome Sep 2 → 24h mark Sep 3, 06:00
  'h-7_04c_hVc': '2026-09-02T00:00:00Z', // LISA teaser  — 02:00 Rome Sep 2 → 24h mark Sep 3, 02:00
  'FyS5dAywkEo': '2026-09-04T00:00:00Z', // LISA MV      — 02:00 Rome Sep 4 → 24h mark Sep 5, 02:00
  'sf02ugzPFE4': '2026-09-04T04:00:00Z', // JISOO MV     — 06:00 Rome Sep 4 → 24h mark Sep 5, 06:00
  'Lufa9QAFFeY': '2026-09-17T23:00:00Z', // ROSÉ new trick MV — 7PM EDT Sep 17 → 24h mark Sep 18, 7PM EDT
  // LISA Tarantino MV — the ONE thing about PRESS PLAY that is a single
  // worldwide instant; the EP itself dropped at midnight local. The premiere
  // poster's five clocks all land on this: 12AM New York, 5AM London, 11AM
  // Bangkok, 1PM Seoul, 3PM Sydney (it says EST/AEST where the dates make it
  // EDT/AEDT — the clock times are what agree). → 24h mark Oct 24, 04:00Z.
  '-5ZXrO_lYSA': '2026-10-23T04:00:00Z',
  // JISOO ADDICTED MV. :09 because /api/youtube-stats reports publishedAt as
  // 23:00:09Z — nine seconds after the single's own instant — and the round
  // hour would stop nine seconds short of a day.
  //
  // ADDED AFTER ITS 24H MARK WAS ALREADY LOST, and the loss is the reason this
  // entry is here. The video went onto vs.html and into the capture job's
  // MARK_UTC list and into NEITHER of this file's lists, so no mark existed to
  // freeze and no automated path was recording points for it. The nearest
  // stored readings either side of 2026-10-30T23:00:09Z are 9h32m before
  // (5,382,933) and 6h18m after (9,394,949) — a 15h50m hole with 4,012,016
  // views gained across it. Nothing inside the 95-minute tolerance, so the
  // figure is gone rather than late, and interpolating across that gap would
  // be inventing it. The 7-day mark below is still ahead, and this entry plus
  // DEFAULT_IDS is what makes it recordable.
  'Pksr9T8m_aA': '2026-10-29T23:00:09Z',
  // JENNIE "Someone to Hold" (Netflix film Steps) — ON THE NETFLIX CHANNEL,
  // not hers, which is why looking for it on @jennierubyjane found nothing.
  // The note that stood here said there was no official video; it was looking
  // in the wrong place. A soundtrack single's video belongs to the film's
  // distributor, so the member's channel is the wrong first guess.
  //
  // publishedAt is 21:00:00Z, SIXTEEN HOURS AFTER THE SONG (05:00:00Z). The
  // 24h mark is therefore 2026-11-07T21:00:00Z, not the 05:00Z one that a
  // release+24h assumption would have produced — which would have fired the
  // capture sixteen hours early, pinned a figure from the wrong instant, and
  // looked entirely plausible doing it. Taken from the video's own
  // publishedAt via /api/youtube-stats rather than inferred from the single.
  'qbr271qnviI': '2026-11-06T21:00:00Z',
  // LISA "Leave With Me (Featured in Always Lalisa)" — LISAOfficialVEVO.
  // :05 because /api/youtube-stats reports publishedAt as 2026-11-18T15:00:05Z,
  // five seconds after the single's own instant (00:00 KST). Read from the API,
  // not inferred: the two entries above are the reason that distinction is
  // written down — ADDICTED's is :09 and "Someone to Hold"'s video went up
  // SIXTEEN HOURS after its song, so "release + 24h" is not a rule, it is a
  // coincidence that holds until it does not.
  // Added the same hour the video went up, which is the whole point: ADDICTED's
  // 24h figure is permanently gone because its entry was made too late to
  // freeze anything.
  'M8fO5lQpfrc': '2026-11-18T15:00:05Z',
  // JENNIE "Power Trip" (Grand Theft Auto VI: The Album) — ATLANTIC RECORDS'
  // channel, not hers, the same way "Someone to Hold" is on Netflix's: a
  // soundtrack single's video belongs to the record's label or the film's
  // distributor, and the member's channel is the wrong first guess.
  // JISOO "Sun Showers" (THE ANGRY BIRDS MOVIE 3) — her own channel.
  //
  // BOTH ARE SCHEDULED PREMIERES AT 2026-11-20T05:00:00Z, read off each watch
  // page's scheduledStartTime. That is not a publishedAt: a premiere has none
  // to read until it starts. So these two entries are the scheduled start and
  // must be re-checked against publishedAt once the videos are live — the
  // three entries above are the reason that distinction is written down
  // (ADDICTED's is :09, Leave With Me's :05, and Someone to Hold's video went
  // up SIXTEEN HOURS after its song).
  //
  // Entered before the instant rather than after it, which is the whole
  // lesson of ADDICTED: its 24h figure is permanently gone because the entry
  // was made too late for anything to freeze.
  //
  // Note Power Trip's video premieres at ONE worldwide instant while the song
  // itself lands at each listener's local midnight. The release row here is
  // the VIDEO's clock, because that is what a view count is measured from.
  'aCRr5rASMGY': '2026-11-20T05:00:00Z',
  'REUpBcmDbTE': '2026-11-20T05:00:00Z',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const releaseMs = id => (RELEASE[id] ? Date.parse(RELEASE[id]) : null);
const markOf = id => (RELEASE[id] ? Date.parse(RELEASE[id]) + DAY_MS : null);

// Marks are moments we freeze a figure at. Release + 24h is the common one, but
// it is not the only one: JENNIE's Fallen Angel is tracked for its SEVEN-day
// number, which release+24h cannot express — it was added to the page for that
// figure alone and had no way to record it.
//
// A mark carries its own instant rather than an offset, so anything can be
// pinned: 7 days, a chart cutoff, whatever comes next. The 24h mark keeps its
// original storage key so every pin already frozen still reads.
const EXTRA_MARKS = {
  's466YCiHfKw': [{ key: '7d', label: '7 DAYS', at: '2026-09-04T04:00:00Z' }], // JENNIE — Fallen Angel (release + 7d)
  'FyS5dAywkEo': [{ key: '7d', label: '7 DAYS', at: '2026-09-11T00:00:00Z' }], // LISA MV — release + 7d
  'sf02ugzPFE4': [{ key: '7d', label: '7 DAYS', at: '2026-09-11T04:00:00Z' }], // JISOO MV — release + 7d
  'Lufa9QAFFeY': [{ key: '7d', label: '7 DAYS', at: '2026-09-24T23:00:00Z' }], // ROSÉ new trick — release + 7d
  '-5ZXrO_lYSA': [{ key: '7d', label: '7 DAYS', at: '2026-10-30T04:00:00Z' }], // LISA Tarantino — release + 7d
  'Pksr9T8m_aA': [{ key: '7d', label: '7 DAYS', at: '2026-11-05T23:00:09Z' }], // JISOO ADDICTED — release + 7d
  'M8fO5lQpfrc': [{ key: '7d', label: '7 DAYS', at: '2026-11-25T15:00:05Z' }], // LISA — Leave With Me (release + 7d)
  'qbr271qnviI': [{ key: '7d', label: '7 DAYS', at: '2026-11-13T21:00:00Z' }], // JENNIE Someone to Hold (Netflix) — release + 7d
  'aCRr5rASMGY': [{ key: '7d', label: '7 DAYS', at: '2026-11-27T05:00:00Z' }], // JENNIE Power Trip — release + 7d
  'REUpBcmDbTE': [{ key: '7d', label: '7 DAYS', at: '2026-11-27T05:00:00Z' }], // JISOO Sun Showers MV — release + 7d
};
const marksOf = id => [
  ...(RELEASE[id] ? [{ key: '24h', label: '24H', at: Date.parse(RELEASE[id]) + DAY_MS }] : []),
  ...((EXTRA_MARKS[id] || []).map(m => ({ ...m, at: Date.parse(m.at) }))),
].filter(m => Number.isFinite(m.at));
const markKeyFor = (id, key) => (key === '24h' ? pinKey(id) : `bu_yt_mark_${id}_${key}`);
const PIN_TOL_MS = 95 * 60 * 1000;    // accept a stored point within ~95 min of the exact mark
const AUDIT_WINDOW_MS = 7 * DAY_MS;   // how long after a mark we keep attributing drops to its audit

// The frozen 24h record. `s` (followers) is carried too, so the chart's gold dot
// can be drawn on every metric tab and not just views/likes/comments.
const pinFrom = (p, mark) => ({ t: p.t, v: p.v, l: p.l, c: p.c, s: p.s ?? null, mark });
// Views go DOWN as well as up: YouTube audits a release and removes views it
// decides don't count, and that correction lands *after* the 24h mark. The
// pinned figure and the number people end up quoting can therefore differ.
//
// It can't be re-read. There is no endpoint for "the count as of timestamp X,
// restated" — the total is one live number that both grows and gets corrected —
// so a historical figure has to be reconstructed from tracked deltas rather than
// fetched. Summing the drops after the mark does that, and keeps updating as
// further recounts land, without touching the frozen pin.
//
// The result is a LOWER BOUND. A removal is only visible as a negative step
// between two samples; one that lands during normal growth (+30k organic, −20k
// removed in the same window) nets out and leaves no trace. Finer sampling
// catches more of them, which is a reason the 15s live series earns its keep
// beyond the mark itself — but no cadence catches all of them.
//
// NOT every negative step is a removal. YouTube serves the count from replicas
// that are seconds out of sync, so two requests landing close together can read
// two different totals and the later one can be lower. Every drop in the stored
// series so far has been exactly that: SaWaDiKa fell 1,590 and then 11 between
// samples in the SAME SECOND, Fallen Angel 928 across 26s, and each was back to
// normal on the next sample. Counting those would put "≥1,601 views removed" on
// a card when nothing was removed — a number invented from a measurement
// artefact, which is worse than saying nothing.
//
// Two rules separate the two. A recount does not happen between reads 200ms
// apart, a replica disagreement does — so a step whose samples are closer than
// MIN_DROP_GAP_MS is jitter. And a real removal PERSISTS: the total has to climb
// back from the lower number, whereas bounce is undone by the very next sample.
// A drop must clear both to count.
const MIN_DROP_GAP_MS = 5000;         // closer than this is replica disagreement, not a recount
function auditAfter(series, mark, windowMs = AUDIT_WINDOW_MS) {
  // Window first, so "the next sample" means the next one actually considered.
  const pts = series.filter(p => p && p.t != null && p.v != null && p.t <= mark + windowMs);
  let drop = 0, steps = 0, at = null;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1], cur = pts[i];
    if (cur.t < mark) continue;                 // prev may sit before the mark: that step spans it, and counts
    if (cur.v >= prev.v) continue;
    if (cur.t - prev.t < MIN_DROP_GAP_MS) continue;              // too close together to be a recount
    const next = pts[i + 1];
    if (next && next.v >= prev.v) continue;     // undone immediately — a bounce, not a removal
    drop += prev.v - cur.v; steps++; at = cur.t;
  }
  return steps ? { drop, steps, at } : null;
}

// Stored point nearest the mark, or null if nothing lands within tolerance.
const nearestToMark = (points, mark) => {
  let best = null;
  for (const p of points) {
    if (!p || !p.t) continue;
    if (!best || Math.abs(p.t - mark) < Math.abs(best.t - mark)) best = p;
  }
  return best && Math.abs(best.t - mark) <= PIN_TOL_MS ? best : null;
};

// View thresholds and crossing storage live in api/_milestones.js — one copy,
// imported by both endpoints. On read we ALSO derive crossings straight from the
// stored series, so a crossing the live path missed (deploy gap, quiet moment)
// is recovered and frozen.
// View thresholds we timestamp, and how crossings are stored.
//
// A threshold can be crossed more than ONCE. YouTube recounts continuously and
// can take the total back below a milestone, after which it is crossed again.
// Every crossing is kept: a later one never replaces an earlier one, they sit
// side by side, so the record shows both when it was first reached and when it
// settled back above. Nothing here overwrites anything.
//
// Storage is one hash per video, bu_yt_ms_<id>:
//
// Every write is HSETNX, so a crossing is written once and re-deriving it on a
// later read can neither duplicate nor restate it. The hour bucket is what makes
// that idempotent: the interpolated crossing time can shift slightly when the
// fine live series is trimmed and a coarser pair of samples takes over, and
// bucketing absorbs that instead of inventing a second crossing from it.
// Kept in sync between youtube-history.js and youtube-stats.js — see the NOTE above.
// Generated, not typed out. Three hand-written versions of this list each shipped
// with a hole in it — 5M→10M lost SaWaDiKa's 6M through 9M, 10M→15M lost its 11M,
// and 20M→25M lost 21M, 22M and 23M — because a threshold that isn't in the list
// isn't merely unshown, it is never recorded. A range with a step can't have a
// gap, so the list is built from ranges.
// Adding a threshold backfills: the read path re-derives crossings from the whole
// stored series, so any already inside it are recovered on the next read rather
// than lost for good. That is why every one of those holes was recoverable.
// Kept in sync between youtube-history.js and youtube-stats.js — see the NOTE above.
const msRange = (from, to, step) => { const a = []; for (let v = from; v <= to; v += step) a.push(v); return a; };
const VIEW_MILESTONES = [
  ...msRange(1e6, 100e6, 1e6),      // every million to 100M — first-week territory
  ...msRange(105e6, 300e6, 5e6),    // every 5M to 300M
  ...msRange(310e6, 1e9, 10e6),     // every 10M to a billion
  ...msRange(1.05e9, 5e9, 50e6),    // every 50M past it
];

const HOUR = 3600000;
const bucketOf = t => Math.floor(t / HOUR);
const crossingField = (th, t) => `${th}@${bucketOf(t)}`;

// { field: record } → { threshold: [record, …] }, oldest crossing first.
// Two records in the same hour bucket are the same crossing, so the later write
// simply lands on the same slot rather than appearing twice.
function groupCrossings(hash) {
  const byTh = {};
  for (const [field, rec] of Object.entries(hash || {})) {
    if (!rec || rec.t == null) continue;
    const th = String(field).split('@')[0];
    (byTh[th] = byTh[th] || new Map()).set(bucketOf(rec.t), rec);
  }
  const out = {};
  for (const th of Object.keys(byTh)) out[th] = [...byTh[th].values()].sort((a, b) => a.t - b.t);
  return out;
}

// Union of what's frozen and what we just recomputed. Frozen wins its bucket —
// a stored crossing is never restated — but it no longer hides the others.
function mergeCrossings(stored, derived) {
  const out = {};
  for (const th of new Set([...Object.keys(stored || {}), ...Object.keys(derived || {})])) {
    const m = new Map();
    for (const c of (derived?.[th] || [])) m.set(bucketOf(c.t), c);
    for (const c of (stored?.[th] || [])) {
      const bk = bucketOf(c.t), d = m.get(bk);
      // A record frozen before crossings carried their bracket still borrows it
      // from the re-derived one. The stamped time is never restated — but how
      // precise that time is isn't the time, and without it a guess interpolated
      // across a 37-minute gap reads exactly like a number we watched happen.
      m.set(bk, (c.t0 == null && d && d.t0 != null) ? { ...c, t0: d.t0, t1: d.t1, v0: d.v0, v1: d.v1 } : c);
    }
    out[th] = [...m.values()].sort((a, b) => a.t - b.t);
  }
  return out;
}
// First-crossing time for each threshold, interpolated between the bracketing
// samples of a time-ascending [{t,v}] series.
// Every crossing of every threshold, oldest first — not just the first. A total
// that is recounted below a milestone and climbs back over it has crossed twice,
// and both are real events worth keeping.
// Index of the first threshold above v. The list is ascending, so a step between
// two samples only looks at the thresholds that actually fall between its ends
// instead of all of them — which matters now that there are a few hundred and
// this runs over the whole stored series on every read.
function firstThresholdAbove(v) {
  let lo = 0, hi = VIEW_MILESTONES.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (VIEW_MILESTONES[mid] > v) hi = mid; else lo = mid + 1; }
  return lo;
}
function deriveMilestones(series, relMs) {
  const out = {};
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    if (a.v == null || b.v == null || b.v <= a.v) continue;
    for (let k = firstThresholdAbove(a.v); k < VIEW_MILESTONES.length; k++) {
      const th = VIEW_MILESTONES[k];
      if (th > b.v) break;
      const frac = (th - a.v) / (b.v - a.v);
      const tCross = Math.round(a.t + frac * (b.t - a.t));
      // Carry the bracket the time was interpolated inside. A crossing is never
      // observed — it is placed on the straight line between two samples — so how
      // far apart those samples were, and how many views the counter moved between
      // them, is what says whether the time means anything. Five thresholds
      // sharing one bracket were passed in one counter update, not five minutes
      // apart.
      (out[String(th)] = out[String(th)] || []).push({
        v: th, t: tCross, since: relMs != null ? tCross - relMs : null,
        t0: a.t, t1: b.t, v0: a.v, v1: b.v,
      });
    }
  }
  return out;
}

async function fetchT(url, ms = 4000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { signal: c.signal, headers: { accept: 'application/json' } }); }
  finally { clearTimeout(t); }
}
// Live estimated subscriber count (socialcounts → mixerno); null on failure.
async function liveSubCount(channelId) {
  try {
    const r = await fetchT(`https://api.socialcounts.org/youtube-live-subscriber-count/${channelId}`);
    if (r && r.ok) { const d = await r.json(); const est = d?.est?.count ?? d?.est?.subscriberCount ?? d?.api?.count;
      if (est != null && Number.isFinite(Number(est))) return Math.round(Number(est)); }
  } catch {}
  try {
    const r = await fetchT(`https://mixerno.space/api/youtube-channel-counter/user/${channelId}`);
    if (r && r.ok) { const d = await r.json();
      const c = Array.isArray(d?.counts) ? d.counts.find(x => /subscrib/i.test(x?.value || x?.name || '')) : null;
      if (c?.count != null && Number.isFinite(Number(c.count))) return Math.round(Number(c.count)); }
  } catch {}
  return null;
}

async function upstash(cmds) {
  const r = await fetch(`${storeUrl()}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${storeToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  return await r.json(); // [{ result }, ...] in order
}

// Upstash REST returns HGETALL as a flat [field, value, field, value, …] array
// (older) or a plain object (newer). Parse either into { field: parsedJSON }.
function parseHash(result) {
  const out = {};
  if (Array.isArray(result)) {
    for (let i = 0; i < result.length; i += 2) { try { out[result[i]] = JSON.parse(result[i + 1]); } catch {} }
  } else if (result && typeof result === 'object') {
    for (const k of Object.keys(result)) { try { out[k] = JSON.parse(result[k]); } catch {} }
  }
  return out;
}

async function fetchYt(ids, apiKey) {
  const url = `${YT_API}?part=statistics,snippet&id=${encodeURIComponent(ids.join(','))}&key=${encodeURIComponent(apiKey)}`;
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || `YouTube API ${r.status}`);
  const out = {};
  for (const it of (j.items || [])) {
    const s = it.statistics || {};
    out[it.id] = {
      v: Number(s.viewCount ?? 0),
      l: s.likeCount != null ? Number(s.likeCount) : null,
      c: s.commentCount != null ? Number(s.commentCount) : null,
      s: null,
      channelId: it.snippet?.channelId || null,
    };
  }
  // Channel followers: live estimate primary, YouTube's rounded count as fallback.
  const chIds = [...new Set(Object.values(out).map(o => o.channelId).filter(Boolean))];
  if (chIds.length) {
    const subs = {};
    const live = await Promise.all(chIds.map(async id => [id, await liveSubCount(id)]));
    for (const [id, n] of live) if (n != null) subs[id] = n;
    const missing = chIds.filter(id => subs[id] == null);
    if (missing.length) {
      try {
        const cr = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(missing.join(','))}&key=${encodeURIComponent(apiKey)}`);
        const cj = await cr.json();
        for (const ch of (cj.items || [])) subs[ch.id] = ch.statistics?.hiddenSubscriberCount ? null : (ch.statistics?.subscriberCount != null ? Number(ch.statistics.subscriberCount) : null);
      } catch {}
    }
    for (const o of Object.values(out)) o.s = o.channelId ? (subs[o.channelId] ?? null) : null;
  }
  return out;
}

// Admin-only, like the rest of this working view. The page sends the key as a
// header rather than ?key= so the secret stays out of URLs, referrers and access
// logs; ?key= and Bearer CRON_SECRET still work for jobs.
const authed = req => {
  const cronSecret = process.env.CRON_SECRET, adminSecret = process.env.ADMIN_SECRET;
  const given = req.headers['x-admin-secret'] || req.query.key;
  return (cronSecret && req.headers.authorization === `Bearer ${cronSecret}`)
      || (adminSecret && given === adminSecret);
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const idsParam = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean);
  const ids = (idsParam.length ? idsParam : DEFAULT_IDS).slice(0, MAX_IDS);
  if (!ids.every(id => /^[A-Za-z0-9_-]{11}$/.test(id))) return res.status(400).json({ error: 'invalid video id' });
  if (!storeUrl()) return res.status(200).json({ error: 'no-store', videos: {} });
  // Every path, reads included. The read is not passive — it freezes newly
  // derived crossings and 24h pins — so it is not something to leave open.
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });

  // ── SNAPSHOT (write; cron/admin only) ──────────────────────────────────────
  if (req.query.snapshot) {
    const cronSecret = process.env.CRON_SECRET, adminSecret = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || req.query.key;
    const ok = (cronSecret && req.headers.authorization === `Bearer ${cronSecret}`) || (adminSecret && given === adminSecret);
    if (!ok) return res.status(401).json({ error: 'unauthorized' });
    const ytKey = process.env.YOUTUBE_API_KEY;
    if (!ytKey) return res.status(200).json({ error: 'not-configured' });
    try {
      const stats = await fetchYt(ids, ytKey);
      const now = Date.now();
      const written = [];
      for (const id of ids) {
        const s = stats[id];
        if (!s) continue;
        const last = await upstash([['LINDEX', key(id), '-1']]);
        let lastT = 0;
        try { lastT = JSON.parse(last[0]?.result)?.t || 0; } catch {}
        if (!req.query.force && now - lastT < MIN_GAP_MS) continue;   // already have this hour
        const point = JSON.stringify({ t: now, v: s.v, l: s.l, c: s.c, s: s.s });
        await upstash([['RPUSH', key(id), point], ['LTRIM', key(id), String(-MAX_POINTS), '-1']]);
        written.push(id);
      }

      // Pin the 24-hour value once the mark has passed (frozen forever). Pick the
      // stored point (hourly snapshot or fine live series) closest to the exact
      // mark; skip until one lands within tolerance so we never pin a stale value.
      const pinned = [];
      for (const id of ids) {
        const mark = markOf(id);
        if (mark == null || now < mark) continue;
        const have = await upstash([['GET', pinKey(id)]]);
        if (have[0]?.result) continue;                                  // already pinned
        const lists = await upstash([['LRANGE', key(id), '0', '-1'], ['LRANGE', liveKey(id), '-1200', '-1']]);
        const stored = [...(lists[0]?.result || []), ...(lists[1]?.result || [])]
          .map(str => { try { return JSON.parse(str); } catch { return null; } }).filter(Boolean);
        const best = nearestToMark(stored, mark);
        if (!best) continue;                                            // no point near the mark yet
        await upstash([['SET', pinKey(id), JSON.stringify(pinFrom(best, mark))]]);
        pinned.push(id);
      }
      return res.status(200).json({ ok: true, written, pinned, ts: now });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // ── RE-PIN (write; admin only) ─────────────────────────────────────────────
  // The pin is immutable by design — every other path writes it with NX — but an
  // audit can land after the mark and leave the frozen figure above the number
  // that ends up being quoted. This is the one deliberate way to overwrite it,
  // and it is admin-gated and explicit about what it changed.
  //   ?repin=1&ids=<id>                 → recompute from the stored point nearest the mark
  //   ?repin=1&ids=<id>&v=…&l=…&c=…     → set an exact figure (single id only)
  if (req.query.repin) {
    const cronSecret = process.env.CRON_SECRET, adminSecret = process.env.ADMIN_SECRET;
    const given = req.headers['x-admin-secret'] || req.query.key;
    const ok = (cronSecret && req.headers.authorization === `Bearer ${cronSecret}`) || (adminSecret && given === adminSecret);
    if (!ok) return res.status(401).json({ error: 'unauthorized' });
    const manual = req.query.v != null;
    if (manual && ids.length !== 1) return res.status(400).json({ error: 'an explicit value needs exactly one id' });
    const repinned = {};
    try {
      for (const id of ids) {
        const mark = markOf(id);
        if (mark == null) { repinned[id] = { skipped: 'no release date, so no mark' }; continue; }
        const had = await upstash([['GET', pinKey(id)]]);
        let was = null; try { was = JSON.parse(had[0]?.result); } catch {}
        let pin;
        if (manual) {
          const num = q => (q == null ? null : (Number.isFinite(Number(q)) ? Number(q) : null));
          const v = num(req.query.v);
          if (v == null) { repinned[id] = { skipped: 'v is not a number' }; continue; }
          pin = { t: num(req.query.t) ?? mark, v, l: num(req.query.l) ?? was?.l ?? null,
                  c: num(req.query.c) ?? was?.c ?? null, s: was?.s ?? null, mark, manual: true };
        } else {
          const lists = await upstash([['LRANGE', key(id), '0', '-1'], ['LRANGE', liveKey(id), '-1200', '-1']]);
          const stored = [...(lists[0]?.result || []), ...(lists[1]?.result || [])]
            .map(str => { try { return JSON.parse(str); } catch { return null; } }).filter(Boolean);
          const best = nearestToMark(stored, mark);
          if (!best) { repinned[id] = { skipped: 'no stored point within tolerance of the mark' }; continue; }
          pin = pinFrom(best, mark);
        }
        // Keep the record being replaced, so the chain shows what the 24h figure
        // has been said to be and when — not just its latest value.
        const writes = [];
        if (was) writes.push(['RPUSH', prevPinKey(id), JSON.stringify({ ...was, supersededAt: Date.now() })],
                             ['LTRIM', prevPinKey(id), String(-PREV_PIN_MAX), '-1']);
        writes.push(['SET', pinKey(id), JSON.stringify(pin)]);
        await upstash(writes);
        repinned[id] = { was, now: pin };
      }
      return res.status(200).json({ ok: true, repinned });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // ── HISTORY (read) ── ?live=1 → dense fine series (bu_yt_live_*, last ~1200
  //    points ≈ a few hours) for the live-growing chart; otherwise the hourly
  //    long-term series (bu_yt_hist_*). Both are [{t,v,l,c}] newest-last.
  try {
    const isLive = !!req.query.live;
    // On a live poll the hourly series is read ONLY to extend `merged` for
    // milestone derivation — the displayed series is the fine live list. Reading
    // all MAX_POINTS of it every 45s was the single largest consumer of Upstash
    // bandwidth on this account (it is what suspended the database on
    // 2026-10-24), and it bought almost nothing: a crossing older than this tail
    // has long since been frozen into bu_yt_ms_*, and groupCrossings(existing)
    // already wins its slot over anything re-derived. The non-live poll still
    // reads the FULL series and still does complete derivation and healing, so
    // the self-heal is intact — it runs on that path's cadence instead of this
    // one's. Sized well past the "cron dropped 4-5 runs" gap the pin logic
    // exists to cover.
    const HIST_TAIL_ON_LIVE = 300;          // ~12 days of hourly points
    const histLo = isLive ? String(-HIST_TAIL_ON_LIVE) : '0';
    // One pipeline, five id-length blocks: [24h pin][ms hash][hourly hist series]
    // [fine live series][superseded 24h pins]. Blocks 3 and 4 feed milestone
    // derivation and one of them is also the display series (block 4 when live,
    // block 3 otherwise).
    //
    // There used to be a sixth block in front of these holding the display
    // series, which re-fetched whichever of blocks 3/4 it resolved to — the
    // same LRANGE, byte for byte, twice in one pipeline on every single call.
    const n = ids.length;
    const parseList = arr => (arr || []).map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
    const cmds = ids.map(id => ['GET', pinKey(id)])
      .concat(ids.map(id => ['HGETALL', `bu_yt_ms_${id}`]))
      .concat(ids.map(id => ['LRANGE', key(id), histLo, '-1']))
      .concat(ids.map(id => ['LRANGE', liveKey(id), '-1200', '-1']))
      .concat(ids.map(id => ['LRANGE', prevPinKey(id), '0', '-1']));
    const results = await upstash(cmds);
    const videos = {}, milestones = {}, viewMilestones = {}, mergedById = {};
    const heal = []; // NX writes to freeze any newly-derived crossing / 24h pin
    ids.forEach((id, i) => {
      const m = results[i]?.result;
      if (m) { try { milestones[id] = JSON.parse(m); } catch {} }
      const existing = parseHash(results[n + i]?.result);
      const hist = parseList(results[2 * n + i]?.result);
      const live = parseList(results[3 * n + i]?.result);
      // The display series is one of the two already in hand, not a third read.
      videos[id] = isLive ? live : hist;
      // Merge hourly + fine series (time-ascending, deduped) and derive crossings.
      const merged = [...hist, ...live]
        .sort((a, b) => a.t - b.t).filter((p, k, a) => k === 0 || p.t !== a[k - 1].t);
      mergedById[id] = merged;
      const derived = deriveMilestones(merged, releaseMs(id));
      for (const th of Object.keys(derived)) {
        for (const c of derived[th]) {
          const f = crossingField(th, c.t);
          if (!(f in existing)) heal.push(['HSETNX', `bu_yt_ms_${id}`, f, JSON.stringify(c)]);
        }
        // the plain field stays the first crossing, so records written before
        // crossings were kept as a list still read correctly
        if (!(th in existing)) heal.push(['HSETNX', `bu_yt_ms_${id}`, th, JSON.stringify(derived[th][0])]);
      }
      // Frozen crossings win their slot — never restated — but they no longer
      // hide the later ones: every crossing is returned, oldest first.
      viewMilestones[id] = mergeCrossings(groupCrossings(existing), derived);

      // 24h pin, self-healing. The hourly snapshot job is the primary writer, but
      // GitHub drops scheduled runs (seen: 4-5h gaps against an hourly cron), so a
      // mark can sit uncaptured for hours while the points that would pin it are
      // already sitting in `merged`. Pin it here too — SETNX, so an existing pin
      // always wins and this can never revise a frozen number.
      const mark = markOf(id);
      if (!milestones[id] && mark != null && Date.now() >= mark) {
        const best = nearestToMark(merged, mark);
        if (best) {
          const pin = pinFrom(best, mark);
          heal.push(['SET', pinKey(id), JSON.stringify(pin), 'NX']);
          milestones[id] = pin;   // serve it on this response, not 45s from now
        }
      }
      // Pins frozen before `s` was carried have no followers value; fill it from
      // the stored point at the pinned instant (in-memory only — never rewrites).
      if (milestones[id] && milestones[id].s == null) {
        const at = merged.find(p => p.t === milestones[id].t);
        if (at && at.s != null) milestones[id] = { ...milestones[id], s: at.s };
      }
      // What YouTube has taken back off the counter since the mark. Derived on
      // every read rather than stored, so it keeps up with later audits and the
      // frozen pin is never touched.
      if (milestones[id] && mark != null) {
        const a = auditAfter(merged, mark);
        if (a) milestones[id] = { ...milestones[id], audit: a };
      }
      // Everything this 24h record has previously been, oldest first. Nothing is
      // overwritten in place — a re-pin moves the old record here.
      if (milestones[id]) {
        const prev = parseList(results[4 * n + i]?.result);
        if (prev.length) milestones[id] = { ...milestones[id], superseded: prev };
      }
    });
    // Extra marks (anything that isn't release+24h). Done as a separate pass on
    // purpose: the pipeline above is fixed-width blocks indexed by position, and
    // a per-id variable number of extra reads is exactly how that gets miscounted.
    const marks = {};
    try {
      const wanted = [];
      for (const id of ids) for (const m of marksOf(id)) {
        if (m.key === '24h') continue;                 // already handled above
        if (Date.now() < m.at) continue;               // not yet
        wanted.push({ id, m });
      }
      if (wanted.length) {
        const got = await upstash(wanted.map(w => ['GET', markKeyFor(w.id, w.m.key)]));
        wanted.forEach((w, k) => {
          let pin = null;
          try { pin = JSON.parse(got[k]?.result); } catch {}
          if (!pin) {
            // Same self-heal as the 24h pin: the value is in the stored series
            // even if whatever was supposed to capture it at the time failed.
            const best = nearestToMark(mergedById[w.id] || [], w.m.at);
            if (best) {
              pin = { ...pinFrom(best, w.m.at), key: w.m.key, label: w.m.label };
              heal.push(['SET', markKeyFor(w.id, w.m.key), JSON.stringify(pin), 'NX']);
            }
          }
          if (pin) (marks[w.id] = marks[w.id] || []).push({ ...pin, key: w.m.key, label: w.m.label, at: w.m.at });
        });
      }
    } catch {}

    if (heal.length) { try { await upstash(heal); } catch {} }
    const releases = Object.fromEntries(ids.filter(i => RELEASE[i]).map(i => [i, RELEASE[i]]));
    return res.status(200).json({ videos, milestones, viewMilestones, releases, marks });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
