/**
 * Rebuild per-fan, per-day, per-track play counts from Last.fm history.
 *
 * Usage (via the "Backfill Last.fm history" workflow):
 *   FROM=2026-06-30 TO=2026-08-12 WRITE=0 node .github/scripts/backfill_lastfm.mjs
 *
 * ── WHAT IS MISSING, AND WHY ONE PASS FIXES BOTH ───────────────────────────
 * Two holes in user_daily_counts:
 *
 *   1. THE LAUNCH WEEKS. The table starts 2026-08-13. Fans have been linked
 *      since 2026-06-30 and user_stamps goes back to 06-03, so anything dated
 *      on the Wrapped — a best day, a streak, a month-by-month shape —
 *      silently begins mid-August and omits the launch.
 *   2. THE PRO OUTAGE. Since 2026-12-01 Last.fm answers error 33 to our key.
 *      A run refreshes ~55 fans and ~119 come back gated, so those fans'
 *      December days are short or absent.
 *
 * user.getRecentTracks takes `from`/`to` and returns DATED plays, so a single
 * pass over a range reconstructs both. That is the whole trick, and it is the
 * only Last.fm method that can: every other one we use returns a single
 * integer with no dates inside it, which is why the all-time figures could
 * never be turned into history.
 *
 * ── IT CANNOT RUN UNTIL THE KEY WORKS ──────────────────────────────────────
 * Today every call answers error 33. The script says so in one line, writes
 * nothing and exits 2, rather than failing somewhere confusing twenty minutes
 * in. It is written NOW so that subscribing is the only remaining step rather
 * than the start of a day's work against a fixed ship date.
 *
 * ── THE WRITE POLICY IS max(), AND IT IS NOT A NEW DECISION ────────────────
 * user_daily_counts is fed by several sources — this server-side Last.fm
 * pull, the live submit from the page, the BU extension, Musicat/Stats.fm.
 * api/cron-scrobbles.js already merges with Math.max for exactly that reason
 * ("so the max-merge below can't LOWER a value the live submit path already
 * persisted for a source this server-side pull can't reproduce"), and
 * backfill_statsfm_days.mjs reached the same rule independently after its
 * first version got it wrong. Three things fall out of it:
 *
 *   * an empty day fills, because max(n, 0) is n;
 *   * a day another source already recorded is never destroyed;
 *   * and nothing can DOUBLE COUNT, because a max is not a sum. That matters
 *     more here than anywhere: CLAUDE.md records at length that one Spotify
 *     account on two scrobblers reports the same plays twice, and a backfill
 *     that ADDED its findings to what was already stored would manufacture
 *     exactly that, six months deep, permanently.
 *
 * A FAILED FETCH CAN THEREFORE ONLY UNDER-RECOVER, NEVER CORRUPT, which is
 * what makes this safe to re-run.
 *
 * KNOWN, DELIBERATE UNDER-RECOVERY: if a day truly held 10 Last.fm plays plus
 * 5 from the extension, and only the extension's 5 were stored because the
 * Last.fm fetch failed, this writes max(10, 5) = 10 rather than 15. Under is
 * the safe direction and a large improvement on 5. Fixing it properly needs
 * per-source day history, which only `by_source` has and only from the day
 * that column was migrated.
 *
 * DOES NOT TOUCH by_source. Writing a historical slice into that JSON means
 * merging with whatever is in it, and the totals are what the Wrapped reads.
 *
 * ── THE MATCHER IS THE REAL ONE, NOT A COPY ────────────────────────────────
 * TRACKS, countByTrack and lfmFetch come from api/cron-scrobbles.js itself,
 * built in memory with its two npm imports stubbed — the same way
 * test_scrobble_rate.mjs and backfill_statsfm_days.mjs build it. A second
 * copy of the matcher is the most expensive mistake available here: CLAUDE.md
 * documents a month in which the extension and Stats.fm paths counted remixes
 * while Last.fm did not, so "the same number" meant different things
 * depending on how a fan listened. A backfill writing its own rules into six
 * months of history would be that, permanently and unnoticed.
 *
 * Dry by default. WRITE=1 applies.
 *
 *   FROM      YYYY-MM-DD, default 2026-06-30 (the first linked account)
 *   TO        YYYY-MM-DD, default today. Inclusive of that whole UTC day.
 *   WRITE     1 to apply; anything else fetches and counts but writes nothing
 *   ONLY      a single Last.fm handle, for checking one fan by hand
 *   LIMIT     stop after N fans (a smoke test against the real API)
 *   START_AT  skip the first N fans, to resume after a crash
 *   VERBOSE   1 for a line per fan instead of a progress counter
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
const FROM_DAY     = (process.env.FROM || '2026-06-30').trim();
const TO_DAY       = (process.env.TO || new Date().toISOString().slice(0, 10)).trim();
const WRITE        = process.env.WRITE === '1';
const ONLY         = (process.env.ONLY || '').trim().toLowerCase();
const LIMIT        = Number(process.env.LIMIT || 0) || 0;
const START_AT     = Number(process.env.START_AT || 0) || 0;
const VERBOSE      = process.env.VERBOSE === '1';

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
  process.exit(1);
}
const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
const root = new URL('../..', import.meta.url).pathname;

// ── The cron's own matcher, not a copy of it ───────────────────────────────
// Deliberately the same loader as backfill_statsfm_days.mjs. The duplication
// is twenty lines of plumbing whose failure mode is a loud exit on the next
// line, not a silent disagreement about what counts — unlike the matcher it
// loads, which is why that one is never copied.
function buildCronModule() {
  const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  const IMPORTS = [
    "import { Redis } from '@upstash/redis';",
    "import { createClient } from '@supabase/supabase-js';",
    "import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';",
  ];
  for (const line of IMPORTS) {
    if (!src.includes(line)) {
      console.error(`api/cron-scrobbles.js no longer has: ${line}`);
      console.error('Fix this script rather than letting it write six months of history');
      console.error('from a module it never built.');
      process.exit(1);
    }
  }
  let built = "const Redis = { fromEnv: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }) };\n"
            + "const createClient = () => { throw new Error('not used'); };\n"
            // Sibling module, not an npm package: an unstripped import crashes the
            // staged copy. Gate stubbed open so it cannot make anything pass.
            + "const fetchChartsfyPlays = async () => null;\n"
            + "const chartsfyCountingEnabled = () => true;\n";
  let body = src;
  // The staged copy lives in /tmp, so './artist_credit.js' would resolve to
  // /tmp/artist_credit.js and crash the module on load -- printing no FAIL line
  // while it does it. Repointed at the real module rather than stubbed: it is
  // the project's one artist-credit rule.
  {
    const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
    if (!body.includes(__ac)) {
      console.error('api/cron-scrobbles.js no longer imports artist_credit.js that way; fix this staging.');
      process.exit(1);
    }
    body = body.replace(__ac, __ac.replace("'./artist_credit.js'", "\"/home/user/BLACKPINK-PROJECT-/api/artist_credit.js\""));
  }
  for (const line of IMPORTS) body = body.replace(line, '');
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
  built += body + "\nexport { countByTrack, dayKey, lfmFetch, LASTFM_PRO_REQUIRED };\n";
  const dir = mkdtempSync(join(tmpdir(), 'bu-lfm-backfill-'));
  const p = join(dir, 'cron.mjs');
  writeFileSync(p, built);
  return p;
}
const cron = await import('file://' + buildCronModule());
for (const n of ['countByTrack', 'dayKey', 'lfmFetch']) {
  if (typeof cron[n] !== 'function') {
    console.error(`api/cron-scrobbles.js no longer exposes ${n}(). Refusing to run.`);
    process.exit(1);
  }
}

async function sb(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1${path}`, { headers, ...opts });
  if (!r.ok) throw new Error(`${opts.method || 'GET'} ${path} -> HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  // Read the body, then decide: a PostgREST upsert answers 201 with an EMPTY
  // body, so branching on the status code crashes on r.json(). Emptiness is
  // the thing to test, as backfill_statsfm_days.mjs found the hard way.
  const text = await r.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// ── The window ─────────────────────────────────────────────────────────────
const dayToUnix = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);
for (const [name, v] of [['FROM', FROM_DAY], ['TO', TO_DAY]]) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(dayToUnix(v))) {
    console.error(`${name} must be YYYY-MM-DD, got "${v}".`);
    process.exit(1);
  }
}
const FROM = dayToUnix(FROM_DAY);
// 00:00 UTC on the day AFTER TO, so the whole of TO is covered and none of the
// next day is. 00:00 UTC is the boundary everywhere in this project and is
// never expressed as a local hour — CLAUDE.md records six copies of that bug,
// which filed plays under the previous date for half of every year.
const TO = dayToUnix(TO_DAY) + 86400;
if (TO <= FROM) {
  console.error(`TO (${TO_DAY}) is not after FROM (${FROM_DAY}).`);
  process.exit(1);
}

// ── Which track columns actually exist ─────────────────────────────────────
// DISCOVERED, NEVER HARDCODED. The columns were added one release at a time
// (CLAUDE.md lists ten dates) and api/cron-scrobbles.js carries a separate
// guarded upsert per column precisely because a hand-kept list goes stale.
// A list written here would be another copy to forget, and the failure is
// silent: the write succeeds for the columns that do exist and a track simply
// never gets any history.
async function trackColumns() {
  const rows = await sb('/user_daily_counts?select=*&limit=1');
  if (!rows?.length) {
    throw new Error('user_daily_counts is empty, so its columns cannot be read from a row. ' +
                    'Refusing to guess which tracks have one.');
  }
  const present = new Set(Object.keys(rows[0]));
  const ids = cron.TRACKS.map(t => t.id);
  return { have: ids.filter(id => present.has(id)), missing: ids.filter(id => !present.has(id)) };
}

// ── Fans with a Last.fm handle ─────────────────────────────────────────────
// LAST.FM ONLY, NOT librefm. Libre.fm sits behind Cloudflare and refuses every
// request from a datacenter IP — including to its own homepage — so no
// backfill can ever read it. Including those handles would spend a call each
// to earn a 403 and then report the fans as having no plays, which asserts a
// cause nobody checked.
async function lastfmFans() {
  const rows = await sb('/linked_accounts?select=app_user_id,source_username&source=eq.lastfm&limit=20000');
  const out = [], seen = new Set();
  for (const r of rows || []) {
    const u = String(r.source_username || '').trim();
    if (!u || !r.app_user_id) continue;
    const k = r.app_user_id + '\u0000' + u.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ uid: r.app_user_id, handle: u });
  }
  return out;
}

// ── One handle's scrobbles over the range ──────────────────────────────────
// Its own paging loop rather than the module's fetchRecentScrobbles, for one
// reason: that one caps at maxPages and stops SILENTLY, so the heaviest fans —
// whose history matters most — would be truncated with nothing said. This
// reports the cap instead. Only the paging is local; the matching is not.
const PAGE_CAP = 400;   // 80,000 scrobbles; a real fan's six months is ~20 pages
async function fetchRange(handle) {
  const all = [];
  let page = 1, totalPages = 1, capped = false;
  while (true) {
    const d = await cron.lfmFetch({
      method: 'user.getRecentTracks', user: handle,
      from: FROM, to: TO, limit: 200, page,
    });
    const t = d?.recenttracks?.tracks || d?.recenttracks?.track || [];
    const arr = Array.isArray(t) ? t : [t];
    // A track still playing carries no timestamp and is not a completed play.
    all.push(...arr.filter(s => s && s['@attr']?.nowplaying !== 'true'));
    totalPages = parseInt(d?.recenttracks?.['@attr']?.totalPages || '1', 10) || 1;
    if (page >= totalPages) break;
    if (page >= PAGE_CAP) { capped = true; break; }
    page++;
  }
  return { scrobbles: all, pages: page, totalPages, capped };
}

// ── Bucket by UTC day, then count with the cron's matcher ──────────────────
function countByDay(scrobbles) {
  const byDay = new Map();
  let undated = 0;
  for (const s of scrobbles) {
    const uts = parseInt(s?.date?.uts, 10);
    if (!Number.isFinite(uts)) { undated++; continue; }
    const k = cron.dayKey(uts);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(s);
  }
  const out = new Map();
  for (const [day, rows] of byDay) out.set(day, cron.countByTrack(rows));
  return { out, undated };
}

// ── Merge and write one fan ────────────────────────────────────────────────
async function writeFan(uid, perDay, cols) {
  const days = [...perDay.keys()];
  if (!days.length) return { rows: 0, plays: 0, inserted: 0, raised: 0 };

  // Existing rows for exactly these days. Chunked: a fan with 180 days would
  // otherwise build an `in` list long enough for PostgREST to refuse the URL.
  const existing = new Map();
  for (let i = 0; i < days.length; i += 80) {
    const slice = days.slice(i, i + 80);
    const q = `/user_daily_counts?select=${['day_key', ...cols].join(',')}`
            + `&app_user_id=eq.${encodeURIComponent(uid)}`
            + `&day_key=in.(${slice.join(',')})`;
    for (const r of (await sb(q)) || []) existing.set(r.day_key, r);
  }

  const rows = [];
  let plays = 0, inserted = 0, raised = 0;
  for (const [day, counts] of perDay) {
    const had = existing.has(day);
    const e = existing.get(day) || {};
    const row = { app_user_id: uid, day_key: day };
    let changed = false, anyPlays = false;
    for (const id of cols) {
      const n = counts[id] || 0;
      const was = e[id] || 0;
      row[id] = Math.max(n, was);   // the policy, argued at the top of this file
      if (n > 0) { plays += n; anyPlays = true; }
      if (row[id] !== was) changed = true;
    }
    // A day whose stored row is already correct is not worth a write, and a
    // day on which the fan played nothing we track is not worth a row at all.
    if (!changed) continue;
    if (!had && !anyPlays) continue;
    rows.push(row);
    if (had) raised++; else inserted++;
  }
  if (!rows.length || !WRITE) return { rows: rows.length, plays, inserted, raised };

  for (let i = 0; i < rows.length; i += 200) {
    await sb('/user_daily_counts', {
      method: 'POST',
      // return=minimal so PostgREST does not send the rows back; nothing here
      // reads them.
      headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows.slice(i, i + 200)),
    });
  }
  return { rows: rows.length, plays, inserted, raised };
}

// ── Run ────────────────────────────────────────────────────────────────────
const t0 = Date.now();
console.log('');
console.log(`  Last.fm backfill  ${FROM_DAY} -> ${TO_DAY}   ${WRITE ? 'WRITING' : 'DRY RUN (WRITE=1 to apply)'}`);

const { have: cols, missing } = await trackColumns();
console.log(`  columns   : ${cols.length} of ${cron.TRACKS.length} tracked songs have a per-day column`);
if (missing.length) {
  // Named, not counted. These songs get no history from this run and only a
  // migration fixes it; a silent omission is how a track ends up with a card
  // on the page and nothing behind it.
  console.log(`  NO COLUMN, so no history for: ${missing.join(', ')}`);
}

let fans = await lastfmFans();
const totalFans = fans.length;
if (ONLY)    fans = fans.filter(f => f.handle.toLowerCase() === ONLY);
if (START_AT) fans = fans.slice(START_AT);
if (LIMIT)    fans = fans.slice(0, LIMIT);
// HANDLES, NOT PEOPLE -- and the gap is worth printing rather than
// discovering in a summary later. The first live run reported 353 where the
// estimate said ~182 fans, because one account can link several Last.fm
// handles (CLAUDE.md records a single board row carrying 38 of them) and
// because linked_accounts covers everyone who ever linked, not just the 213
// who are on the board.
const byAccount = new Map();
for (const f of fans) byAccount.set(f.uid, (byAccount.get(f.uid) || 0) + 1);
const most = Math.max(0, ...byAccount.values());
console.log(`  fans      : ${fans.length}${fans.length !== totalFans ? ` of ${totalFans}` : ''} Last.fm handle(s)` +
            ` across ${byAccount.size} account(s); most on one account: ${most}`);
{
  const multi = [...byAccount.values()].filter(n => n > 1).length;
  if (multi) {
    const extra = fans.length - byAccount.size;
    console.log(`              ${multi} account(s) link more than one handle, ` +
                `which is ${extra} of the handles above`);
  }
}
console.log('');

// ONE WRITE PER ACCOUNT, NOT PER HANDLE -- and this was a real bug until the
// distribution above was measured. A fan's several Last.fm accounts are
// different listening, not duplicates of each other, and api/cron-scrobbles
// adds them into one total for exactly that reason. Writing each handle
// separately max-merges the second against what the first just wrote, so the
// smaller account's plays are DISCARDED rather than added -- silently, for
// the 33 accounts that carry 172 of the 353 handles.
//
// So handles are summed within an account first, and the max-merge against
// what is already stored happens ONCE, on the fan's combined total. The max
// is still a max, so it still cannot double count against other sources.
const accounts = new Map();
for (const f of fans) {
  if (!accounts.has(f.uid)) accounts.set(f.uid, []);
  accounts.get(f.uid).push(f.handle);
}
const accountList = [...accounts.entries()].map(([uid, handles]) => ({ uid, handles }));

let calls = 0, okFans = 0, rowsTotal = 0, playsTotal = 0, insTotal = 0, raiseTotal = 0, undatedTotal = 0;
const capped = [], failures = [], unreadable = [];
let proGated = false;
// How far the walk got. Reported on the Pro-gated path so "it stopped at the
// first fan" is visible rather than inferred -- and so that stopping is an
// observable behaviour at all: the cron's own lfmKeyRefused breaker already
// suppresses the repeat HTTP calls, so without this the loop running 182
// times and the loop stopping at 1 print exactly the same thing.
let attempted = 0;

outer:
for (let i = 0; i < accountList.length; i++) {
  const acct = accountList[i];
  attempted++;
  try {
    // Sum this account's handles into one per-day map before writing.
    const combined = new Map();
    let scrobbleCount = 0, readAny = false;
    for (const handle of acct.handles) {
      let r;
      try {
        r = await fetchRange(handle);
      } catch (e) {
        const msg = String(e?.message || e);
        if (e?.lfmError === cron.LASTFM_PRO_REQUIRED || /error 33/.test(msg)) { proGated = true; break outer; }
        const m = msg.match(/HTTP (404|403)/);
        // ONE DEAD HANDLE MUST NOT COST THE FAN THEIR OTHER ONES. This is the
        // same failure api/cron-scrobbles shipped -- a per-account loop with
        // no try/catch, where the first unreachable handle threw out of the
        // whole fan and zeroed them. A fifth of the board contributed nothing
        // for days because of it.
        if (m) { unreadable.push(`${handle} (HTTP ${m[1]})`); continue; }
        failures.push(`${handle}: ${msg.slice(0, 140)}`);
        continue;
      }
      readAny = true;
      calls += r.pages;
      scrobbleCount += r.scrobbles.length;
      if (r.capped) capped.push(`${handle} (${r.totalPages} pages, read ${r.pages})`);
      const { out, undated } = countByDay(r.scrobbles);
      undatedTotal += undated;
      for (const [day, counts] of out) {
        if (!combined.has(day)) combined.set(day, {});
        const c = combined.get(day);
        for (const [id, n] of Object.entries(counts)) c[id] = (c[id] || 0) + n;
      }
    }
    // Nothing readable on this account: no row, rather than a fresh zero.
    if (!readAny) continue;

    const w = await writeFan(acct.uid, combined, cols);
    rowsTotal += w.rows; playsTotal += w.plays;
    insTotal += w.inserted; raiseTotal += w.raised; okFans++;
    if (VERBOSE) {
      console.log(`  ${String(i + 1).padStart(4)}  ${acct.handles.join('+').slice(0, 30).padEnd(30)}` +
                  `${String(scrobbleCount).padStart(7)} scrobbles  ${String(combined.size).padStart(4)} days  ` +
                  `${String(w.inserted).padStart(4)} new  ${String(w.raised).padStart(4)} raised  ` +
                  `${String(w.plays).padStart(6)} tracked plays`);
    } else if ((i + 1) % 10 === 0) {
      process.stdout.write(`  ${i + 1}/${accountList.length} accounts, ${calls} calls\r`);
    }
  } catch (e) {
    // Reaches here only for a failure OUTSIDE the per-handle loop -- a
    // Supabase read or the write itself. The Last.fm cases are handled per
    // handle above, so that one bad handle cannot cost a fan their others.
    if (e?.lfmError === cron.LASTFM_PRO_REQUIRED || /error 33/.test(String(e?.message || ''))) {
      proGated = true;
      break;
    }
    // A HANDLE THAT 404s IS NOT A FAILED RUN. 83 of the 353 linked Last.fm
    // handles answer 404 or 403 -- measured by probe-dead-handles.yml -- and
    // they are mistyped names, deleted accounts and private profiles, not
    // something this script can or should fix. Counting them as failures
    // would exit 1 and paint a healthy run red, every time, which is how a
    // red build stops meaning anything.
    //
    // 404 and 403 are kept apart in the WORDING even though both are
    // tolerated here: 404 is a fact about the account (no such user), 403 is
    // a fact about the request (private, or an edge refusing us). Calling a
    // 403 "no such account" is a mistake this repo has shipped twice.
    const msg = String(e?.message || e);
    const m = msg.match(/HTTP (404|403)/);
    if (m) unreadable.push(`${acct.handles.join('+')} (HTTP ${m[1]})`);
    else failures.push(`${acct.handles.join('+')}: ${msg.slice(0, 140)}`);
  }
}

console.log('');
if (proGated) {
  console.log('');
  console.log('  LAST.FM IS STILL PRO-GATED (error 33). NOTHING WAS WRITTEN.');
  console.log('');
  console.log(`  reached fan ${attempted} of ${accountList.length} before the key was refused.`);
  console.log('');
  console.log('  Not a fault in this script and nothing here needs changing. The key is');
  console.log('  refused at the application layer before any user lookup, so every call');
  console.log('  fails identically — even for a username that cannot exist. It clears');
  console.log('  when the key\'s account holds Pro, or if the exemption is granted.');
  console.log('');
  process.exit(2);
}

console.log('');
console.log('  ── summary ──');
console.log(`  accounts read   : ${okFans} of ${accountList.length}`);
console.log(`  unreadable      : ${unreadable.length} handle(s) (404/403 - expected, see below)`);
console.log(`  Last.fm calls   : ${calls}`);
console.log(`  tracked plays   : ${playsTotal.toLocaleString('en-GB')}`);
console.log(`  new day rows    : ${insTotal.toLocaleString('en-GB')}`);
console.log(`  existing raised : ${raiseTotal.toLocaleString('en-GB')}`);
console.log(`  rows ${WRITE ? 'written   ' : 'to write  '}: ${rowsTotal.toLocaleString('en-GB')}`);
console.log(`  took            : ${Math.round((Date.now() - t0) / 1000)}s`);
if (undatedTotal) {
  console.log(`  undated skipped : ${undatedTotal} (no timestamp, so no day to file them under)`);
}
if (capped.length) {
  console.log('');
  console.log(`  TRUNCATED at the ${PAGE_CAP}-page cap — these fans are UNDER-COUNTED:`);
  for (const c of capped) console.log(`    ${c}`);
}
if (unreadable.length) {
  console.log('');
  // Counted, not itemised past a sample: 83 identical lines is not a report,
  // and this list barely changes between runs.
  console.log(`  ${unreadable.length} handle(s) could not be read (404 = no such account, 403 = refused).`);
  console.log(`  Expected, not a failure. Sample: ${unreadable.slice(0, 5).join(', ')}` +
              (unreadable.length > 5 ? `, ... and ${unreadable.length - 5} more` : ''));
}
if (failures.length) {
  console.log('');
  console.log(`  ${failures.length} fan(s) failed for some OTHER reason and were skipped:`);
  for (const f of failures.slice(0, 20)) console.log(`    ${f}`);
  if (failures.length > 20) console.log(`    ... and ${failures.length - 20} more`);
}
console.log('');
// A run that read nobody is not a success, whatever else it prints: an empty
// fan list and a working backfill produce the same cheerful zeroes.
if (!okFans) { console.log('  NOBODY WAS READ. Treating that as a failure.'); process.exit(1); }
process.exit(failures.length ? 1 : 0);
