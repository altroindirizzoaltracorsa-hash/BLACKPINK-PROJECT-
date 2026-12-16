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

console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
