// THE STATS.FM CACHE KEY MUST CHANGE WHEN THE UTC DAY CHANGES.
//
// Run: node .github/scripts/test_statsfm_day_cache.mjs
//
// WHAT WENT WRONG. The live day's window is computed from UTC midnight, so it
// moves the instant the day rolls over. Its CACHE KEY did not: the live day's
// `dayKey` is null by contract (the payload's `day` field promises "null for
// today"), and the key was spelled `win.dayKey || 'today'` -- one literal
// string for every live day there has ever been. So for CACHE_FRESH_MS after
// 00:00 UTC, a payload computed in the last minutes of YESTERDAY was still
// "fresh" under the same key and was served as TODAY.
//
// Reported 2026-12-29 at 00:10 UTC, ten minutes into the new day: the badges
// breakdown read JUMP today = 114 from Stats.fm while the fan's own Stats.fm
// app read "Today: 1 stream". 114 was their JUMP count for the 28th.
//
// IT DOES NOT CLEAR BY ITSELF. Daily counts are high-water marks (`Math.max`
// in api/cron-scrobbles.js), so a fan opening the site inside that window
// writes yesterday's figure as today's FLOOR and the day can never come back
// down. The `stale()` fallback was the worse half: it serves a cached payload
// with NO age limit, up to the 7-day Redis TTL, under that same frozen key.
//
// WHY THIS DRIVES THE REAL FUNCTIONS. The defect lives in the RELATIONSHIP
// between the window and the key -- each was individually defensible. A test
// holding its own copy of either would agree with the original right up until
// somebody edited one of them, which is the edit it exists to catch. So
// `dayWindow` and `sfmCacheKey` are exported and called here, and the clock is
// faked underneath them.

import { readFileSync } from 'node:fs';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const { dayWindow, sfmCacheKey } = await import('../../api/statsfm.js');

// Fake the clock for both `Date.now()` and the no-argument `new Date()`, since
// siteDayStartISO() uses the latter. Every other construction is passed
// through, or dayWindow could not parse an explicit ?day= at all.
const RealDate = Date;
const at = (iso, fn) => {
  const t = RealDate.parse(iso);
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (!a.length) super(t); else super(...a); }
    static now() { return t; }
  };
  try { return fn(); } finally { globalThis.Date = RealDate; }
};

const keyAt = (iso, dayParam = null) => at(iso, () => sfmCacheKey({
  username: 'Demibandwout', win: dayWindow(dayParam),
  weekTag: '0', sinceTag: '0', playsTag: '0', playsEndTag: '0',
}));

// ── §1 the reported failure, reproduced as a pair of keys ───────────────────
// 23:58 UTC is the end-of-day sweep slot; 00:10 UTC is when the screenshots
// were taken. Under the old spelling these two produced the SAME key, which is
// the whole bug: the second request was served the first one's payload.
console.log('\n§1 a key from before midnight is not reused after it');
const before = keyAt('2026-12-28T23:58:00Z');
const after  = keyAt('2026-12-29T00:10:00Z');
// Segment 3 is the day: sfmcache / v4 / username / day / ...
const daySeg = (k) => k.split(':')[3];
check(before !== after, 'the key changes across the UTC rollover',
  `${daySeg(before)} vs ${daySeg(after)}`);
check(before.includes('2026-12-28'), 'the pre-midnight key carries the 28th');
check(after.includes('2026-12-29'), 'the post-midnight key carries the 29th');

// The literal is what the old spelling fell back to. Asserted directly so a
// future `|| 'today'` cannot creep back in under a different variable name.
console.log('\n§1b no live-day key is pinned to a literal');
check(!before.includes(':today:') && !after.includes(':today:'),
  'neither key contains the frozen "today" segment');

// ── §2 within one day the key is still stable ───────────────────────────────
// The fix must not turn the cache off. If every request got its own key the
// bug would be gone and so would the caching, and nothing above would notice.
console.log('\n§2 the cache still works inside a day');
check(keyAt('2026-12-29T00:10:00Z') === keyAt('2026-12-29T23:57:00Z'),
  'two requests in the same UTC day share a key');

// ── §3 the window and the key agree about which day it is ───────────────────
// The two were independently correct before and disagreed with each other,
// which is exactly what no single-sided check can see.
console.log('\n§3 the key names the day the window actually covers');
for (const iso of ['2026-12-29T00:00:00Z', '2026-12-29T00:10:00Z',
                   '2026-12-29T12:00:00Z', '2026-12-29T23:59:59Z']) {
  const w = at(iso, () => dayWindow(null));
  const k = keyAt(iso);
  const windowStartsOn = new RealDate(w.afterMs).toISOString().slice(0, 10);
  check(k.includes(windowStartsOn), `at ${iso.slice(11, 16)} the key names the window's own day`,
    windowStartsOn);
}

// ── §4 the payload contract is untouched ────────────────────────────────────
// `day: win.dayKey` promises null for the live day. A backfill that silently
// got today's numbers for every date would look like it worked, so cacheDay
// had to be a SECOND field rather than a change to this one.
console.log('\n§4 dayKey still means what the payload says it means');
const live = at('2026-12-29T00:10:00Z', () => dayWindow(null));
check(live.dayKey === null, 'the live day still reports dayKey null');
check(live.cacheDay === '2026-12-29', 'but carries a real cacheDay', live.cacheDay);
const past = at('2026-12-29T00:10:00Z', () => dayWindow('2026-12-20'));
check(past.dayKey === '2026-12-20' && past.cacheDay === '2026-12-20',
  'an explicit day sets both');
check(past.final === true, 'and is still marked final');

// ── §5 the source still routes through the one builder ──────────────────────
// Behavioural checks above pass against a handler that builds its own key
// inline and ignores sfmCacheKey entirely -- the exported function would be
// correct and unused. This is the half that catches that.
console.log('\n§5 the handler uses the exported builder');
const src = readFileSync('api/statsfm.js', 'utf8');
const noComments = src.replace(/^\s*\/\/.*$/gm, '');
check(/const cacheKey = sfmCacheKey\(\{/.test(noComments),
  'cacheKey comes from sfmCacheKey()');
check((noComments.match(/sfmcache:/g) || []).length === 1,
  'the key prefix is written in exactly one place',
  `${(noComments.match(/sfmcache:/g) || []).length} occurrence(s)`);
check(!/dayKey\s*\|\|\s*'today'/.test(noComments),
  "the `dayKey || 'today'` spelling is gone");

// ── §6 the version bump that goes with the timestamp change ─────────────────
// playTimes changed meaning from a play END to a play START under an unchanged
// field name, so every pre-existing cached payload had to become a miss.
console.log('\n§6 the key version moved with the meaning of playTimes');
check(before.startsWith('sfmcache:v4:'), 'the key is at v4', before.slice(0, 12));

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
