// The timestamp matcher behind ?overlap=1 — the measurement that decides
// whether CHARTSFY_ENABLED can ever be turned on.
//
// Run: node .github/scripts/test_overlap_match.mjs
//
// WHY IT NEEDS A TEST AT ALL. The probe reads one fan's listening history and
// prints a percentage; a matcher that is too eager says "these are the same
// plays" and keeps a working source switched off for ever, and one that is too
// strict says "disjoint" and licenses a double count on every fan who runs the
// extension and scrobbles to Last.fm. Neither mistake announces itself: both
// produce a plausible number.
import { readFileSync } from 'node:fs';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

const root = new URL('../../', import.meta.url).pathname;
const src = readFileSync(root + 'api/chartsfy-auth.js', 'utf8');

// Stage the module: it imports @upstash/redis and @supabase/supabase-js, which
// are not resolvable from a temp directory. A load failure is a FAILED CHECK
// rather than a stack trace, because a harness that crashes prints zero FAIL
// lines and reads exactly like a passing run — six harnesses in this repo have
// hit that, and it is why the rule is "count what a harness asserted".
let matchTimestamps = null;
try {
  const staged = src
    .replace(/^import .*@upstash\/redis.*$/m, 'const Redis = { fromEnv: () => ({}) };')
    .replace(/^import .*@supabase\/supabase-js.*$/m, 'const createClient = () => ({});');
  const dir = mkdtempSync(join(tmpdir(), 'cfy-'));
  const file = join(dir, 'm.mjs');
  writeFileSync(file, staged);
  ({ matchTimestamps } = await import('file://' + file));
} catch (e) {
  check(false, 'IMPORTS: the module loads so its matcher can be driven', String(e && e.message || e));
}
check(typeof matchTimestamps === 'function', 'matchTimestamps is exported', typeof matchTimestamps);

if (typeof matchTimestamps === 'function') {
  const T = (s) => Date.parse('2026-12-16T12:00:00Z') + s * 1000;

  // ── 1. the same plays, seen twice ────────────────────────────────────────
  // What a fan scrobbling Spotify → Last.fm → Chartsfy AND running the
  // extension looks like: every play on both sides, a few seconds apart
  // because the two report at slightly different moments.
  {
    const a = [0, 200, 400, 600, 800].map(T);
    const b = [3, 205, 396, 604, 802].map(T);
    const m = matchTimestamps(a, b, 90);
    check(m.matched === 5 && m.matchedPct === 100,
          'the same five plays a few seconds apart match completely',
          `${m.matched}/5 · ${m.matchedPct}%`);
    check(m.maxOffsetSeconds <= 5, 'and the offsets are reported in seconds', `max ${m.maxOffsetSeconds}s`);
  }

  // ── 2. genuinely different listening ─────────────────────────────────────
  {
    const a = [0, 200, 400].map(T);
    const b = [5000, 5200, 5400].map(T);
    const m = matchTimestamps(a, b, 90);
    check(m.matched === 0 && m.matchedPct === 0,
          'plays hours apart match nothing', `${m.matched} · ${m.matchedPct}%`);
    check(m.medianOffsetSeconds === null,
          'and an offset is not invented when nothing matched', String(m.medianOffsetSeconds));
  }

  // ── 3. ONE-TO-ONE, which is the check that matters most ──────────────────
  // A fan playing a song five times in a row is the normal case on this site.
  // If one extension row could absorb all five Chartsfy plays, a repeat
  // listener would read as a perfect mirror of a source they do not have, and
  // the gate would stay shut on a false reading.
  {
    const a = [0, 10, 20, 30, 40].map(T);
    const b = [5].map(T);
    const m = matchTimestamps(a, b, 90);
    check(m.matched === 1,
          'one extension play cannot absorb five Chartsfy plays', `matched ${m.matched}, expected 1`);
    check(m.matchedPct === 20, 'so the percentage reflects the real overlap', `${m.matchedPct}%`);
  }

  // ── 4. the tolerance is a real bound ─────────────────────────────────────
  {
    const a = [0].map(T), b = [100].map(T);
    check(matchTimestamps(a, b, 90).matched === 0, 'a gap wider than the tolerance does not match');
    check(matchTimestamps(a, b, 120).matched === 1, 'and a gap inside it does');
  }

  // ── 5. BOTH DIRECTIONS ARE REPORTED, and they are not the same question ──
  // 40 Chartsfy plays all landing inside 200 extension plays is "Chartsfy is a
  // subset" — still a double count. The reverse is a different situation, and
  // one percentage cannot say which happened.
  {
    const a = [0, 100, 200].map(T);
    const b = [0, 100, 200, 3000, 3100, 3200, 3300].map(T);
    const m = matchTimestamps(a, b, 30);
    check(m.matchedPct === 100 && m.matchedPctOfExtension < 50,
          'a subset reads as 100% one way and a minority the other',
          `${m.matchedPct}% of chartsfy · ${m.matchedPctOfExtension}% of extension`);
  }

  // ── 6. order is not assumed ──────────────────────────────────────────────
  // Neither API promises a sort, and the cron already filters by timestamp
  // rather than trusting the order it was handed.
  {
    const a = [400, 0, 200].map(T);
    const b = [205, 3, 396].map(T);
    check(matchTimestamps(a, b, 90).matched === 3,
          'unsorted input matches the same as sorted');
  }

  // ── 7. empty sides ───────────────────────────────────────────────────────
  // The matcher must not divide by zero, and the ENDPOINT must not read 0%
  // as evidence — which is why the verdict is refused upstream rather than
  // computed from this.
  {
    const m = matchTimestamps([], [T(0)], 90);
    check(m.matched === 0 && m.matchedPct === 0, 'an empty side is arithmetic, not a crash');
  }
}

// ── 8. the verdict refuses to speak when a side is empty ───────────────────
// Asserted in source: the endpoint is a request handler and cannot be driven
// without a Supabase and a Chartsfy, and this is the sentence that stops
// "nothing to compare" being read as "safe to enable".
check(/NO VERDICT[^']*one side is empty/.test(src),
      'the endpoint refuses a verdict when either side is empty',
      /NO VERDICT/.test(src) ? 'present' : 'MISSING');
check(/CHARTSFY UNREAD/.test(src),
      'and reports an unread Chartsfy as unread rather than as zero plays');
// A diagnostic that reads a fan's listening history must not print it.
check(!/select\('listened_at,\s*(artist|title)/.test(src),
      'and the extension read asks for timestamps only, not titles');
// THE FIRST LIVE RUN READ 1000 EXTENSION PLAYS AND CALLED IT DISJOINT.
// PostgREST caps a select at 1000 rows, so an unpaged read returns a slice and
// a zero-match reads as evidence of disjointness when it is evidence of
// nothing. Both halves are pinned: the read is ordered and paged, and hitting
// the cap refuses the verdict.
check(/\.order\('listened_at'/.test(src) && /\.range\(off/.test(src),
      'the extension side is read sorted and paged, not capped at PostgREST default',
      /\.range\(/.test(src) ? 'paged' : 'UNPAGED — a 1000-row slice');
check(/extTruncated[\s\S]{0,120}NO VERDICT/.test(src),
      'and hitting the read cap refuses the verdict rather than reporting a miss');

// ── 9. one Spotify account, or a match means nothing ───────────────────────
// THE CASE THIS EXISTS FOR IS WHAT CAMPAIGN STREAMING *IS*: the same playlist
// running on several accounts at once. Their plays land within seconds of each
// other by design, so a pooled extension read puts account A's Chartsfy plays
// next to account B's extension rows and reports a duplicate that is really
// two accounts' honest separate listening. The owner has three.
//
// Source assertions, like §8: the endpoint cannot be driven without a Supabase
// and a Chartsfy. Each anchor is counted, not merely tested — a regex that
// matches nothing passes `!` checks and reads as a green tick on an absent
// rule, which is this repo's most-repeated way of testing nothing.
const once = (re, what) => {
  const n = (src.match(re) || []).length;
  check(n === 1, what, n === 1 ? 'anchored' : `anchor matched ${n}×, not 1`);
  return n === 1;
};
// SCOPED, AND CASE-INSENSITIVELY SINCE 2026-12-26. The anchor was `.eq(...)`
// until an exact compare matched nothing for `snetilw` against a stored
// `Snetilw` — 866 plays, the newest one minute after the probe ran — and
// reported `extensionPlays: 0`, which reads exactly like "played nothing".
// So the guarantee is now two parts, and the second is the dangerous one:
once(/q = q\.ilike\('spotify_account',/,
     'the extension read is scoped to one Spotify account, case-insensitively');
// A PATTERN, NOT A LITERAL. ilike treats `%` and `_` as wildcards, so an
// unescaped profile name containing either would match MORE accounts than it
// names — silently widening the comparison and manufacturing matches, the one
// direction on this endpoint that inflates rather than under-reports.
once(/extAccount\.replace\(\/\[\\\\%_\]\/g/,
     'and the pattern escapes wildcards, so one name cannot match several accounts');
once(/const extAccount = \(url\.searchParams\.get\('ext_account'\) \|\| ''\)\.trim\(\);/,
     'and ext_account is what scopes it');
// THE REFUSAL IS ASYMMETRIC ON PURPOSE, and that is the part worth pinning.
// Pooling can only ever MANUFACTURE matches, never hide them — so a high rate
// across pooled accounts proves nothing and is refused, while a low rate is
// still safe to report. Making both directions refuse would throw away the
// one verdict a pooled read can still legitimately give.
check(/!extAccount && extAccountsInWindow > 1 && m\.matchedPct > 15/.test(src),
      'a high match across pooled accounts is refused, a low one still reported',
      /extAccountsInWindow/.test(src) ? 'asymmetric' : 'MISSING');
check(/NO VERDICT[^`]*Spotify accounts pooled/.test(src),
      'and the refusal says how many accounts were pooled, so it can be acted on');
// The breakdown is how a fan finds the string to pass. An account LABEL is not
// listening history — unlike a title, an artist or a timestamp, which §8
// forbids — so counts per account are inside the aggregates-only rule.
check(/extensionAccounts: extByAccount/.test(src),
      'the response carries the per-account counts, so the pooling is visible');


// ── THE WINDOW CAN END BEFORE THE LAG ZONE (`&ending_hours_ago=`) ─────────
//
// Chartsfy re-checks Last.fm hourly and our cron is hourly again, so the last
// ~2h of any window holds plays the extension has already sent and Chartsfy
// does not hold yet. A window ending at `now` counts those as misses and
// reports an overlap LOWER than the truth -- the direction that reads as
// "largely disjoint, safe", which is the one nobody questions.
//
// Measured 2026-12-27 on a pair deliberately wired through both routes (one
// Spotify account -> extension, and -> Web Scrobbler -> Last.fm -> Chartsfy):
// 14 of 24 and 32 over a 3h window ending at now, i.e. 58%, on listening that
// is the same plays by construction. The matched pairs' median offset was ONE
// SECOND, so the matcher was never in question -- the window was.
//
// SOURCE-SHAPE, and deliberately so: the bounds live in the request handler
// and cannot be imported, and the failure being guarded is that ONE SIDE gets
// the offset. That does not throw and does not look wrong; it quietly destroys
// or manufactures matches. A behavioural check on matchTimestamps cannot see
// it, because matchTimestamps is handed two already-windowed lists.
const winOnce = (re, what) => {
  const n = (src.match(re) || []).length;
  check(n === 1, `window: ${what}`, `matched ${n}x, expected 1`);
  return n === 1;
};

winOnce(/const endAgoH = Math\.max\(0, Math\.min\(720,/,
  'the end offset is clamped at both ends — a negative would window the FUTURE');
winOnce(/const toMs = Date\.now\(\) - endAgoH \* 3600_000;/,
  'the window END carries the offset');
winOnce(/const fromMs = toMs - hours \* 3600_000;/,
  'the window START is derived from that end, so `hours` stays the WIDTH');

// Both sides, from the same two values. If either of these stops matching, the
// two sides are being asked for different spans.
winOnce(/fromISO: new Date\(fromMs\)\.toISOString\(\), toISO: new Date\(toMs\)\.toISOString\(\),/,
  'the Chartsfy fetch is bounded by those same two values');
winOnce(/\.gte\('listened_at', new Date\(fromMs\)\.toISOString\(\)\)/,
  'the extension query starts at the same bound');
winOnce(/\.lt\('listened_at', new Date\(toMs\)\.toISOString\(\)\)/,
  'the extension query ends at the same bound');

// The verdict must refuse to call an unsettled window disjoint. Without this
// the endpoint's own words would carry the wrong conclusion, which is worse
// than a bare number: a label asserting a cause nobody checked.
check(/endAgoH < 2 && m\.matchedPct < 70/.test(src),
  'window: a low rate on a window ending at `now` is reported as UNSETTLED, not disjoint');
check(/UNSETTLED/.test(src) && /FLOOR and not a measurement/.test(src),
  'window: and the refusal says why, and what to re-run');

// The span travels with the figure, so a number cannot be quoted without it.
for (const f of ['windowFromISO', 'windowToISO', 'windowEndsHoursAgo', 'windowSettled']) {
  check(src.includes(f), `window: the response carries ${f}`);
}

console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
