// STATS.FM STAMPS THE END OF A PLAY; playTimes MUST CARRY THE START.
//
// Run: node .github/scripts/test_statsfm_play_start.mjs
//
// WHAT WENT WRONG. Read off the code of each path, not assumed: the extension
// sets `startedAt = floor(now/1000) - leadIn`, Last.fm and Libre.fm give
// `date.uts`, and Chartsfy relays Last.fm's `date.uts` -- three play STARTS.
// Stats.fm's per-play item carries `endTime`, the instant the play FINISHED,
// and api/statsfm.js put that straight into `playTimes`.
//
// So the Stats.fm<->Last.fm dedup was comparing an end against a start:
// separated by however much of the song was played, minutes rather than
// seconds, through a 15s tolerance. It would have matched essentially nothing
// while reporting `ran: true`, which reads exactly like "this fan has no
// overlap". Nothing was miscounted only because that gate has never opened.
//
// THE FIX IS A CONVERSION, NOT A WIDER TOLERANCE. A ~4-minute window makes
// almost any two plays of one song pair up, which DELETES real plays, and a
// deleted play cannot afterwards be told from a play never made. Widening is
// the one direction that cannot be undone.
//
// WHY THE SOURCE IS PARSED RATHER THAN THE MODULE IMPORTED. The conversion
// lives inside api/statsfm.js's request handler, next to countTracks, which
// this repo already records as unimportable. Driving it end to end would mean
// standing up the whole handler against a fake Stats.fm; what is checked here
// is the arithmetic and the refusals, lifted out of the real source text so a
// change to either is visible.

import { readFileSync } from 'node:fs';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const src = readFileSync('api/statsfm.js', 'utf8');
// Comments quote the very expressions these checks look for -- api/statsfm.js
// explains the old `Date.parse(p?.endTime)` in prose right above the new code.
// Matching that would be the "anchor matched a comment" trap this repo keeps
// paying for, so every source check below runs on the stripped text.
const noComments = src.replace(/^\s*\/\/.*$/gm, '');

// ── §1 the arithmetic, lifted from the source and driven ───────────────────
// `startOfPlay` is a self-contained arrow function, so it can be evaluated
// exactly as written instead of being re-implemented here. A re-implementation
// would agree with the original right up until somebody edited one of them.
console.log('\n§1 the conversion, as the file really writes it');
const fnText = (noComments.match(/const startOfPlay = \(p\) => \{[\s\S]*?\n    \};/) || [''])[0];
check(!!fnText, 'startOfPlay() was found in the source', `${fnText.length} chars`);
const PLAY_MS_MAX_text = (noComments.match(/const PLAY_MS_MAX = ([^;]+);/) || [])[1];
check(!!PLAY_MS_MAX_text, 'PLAY_MS_MAX is declared', PLAY_MS_MAX_text);
// eslint-disable-next-line no-new-func
const startOfPlay = new Function(`const PLAY_MS_MAX = ${PLAY_MS_MAX_text}; ${fnText} return startOfPlay;`)();

const END = Date.parse('2026-12-29T12:03:20.000Z');
const play = (playedMs, endTime = new Date(END).toISOString()) => ({ endTime, playedMs });

const r1 = startOfPlay(play(164_000));           // a 2:44 listen, as the screenshot showed
check(r1 && r1.start === END - 164_000, 'the start is the end minus what was played',
  r1 ? `${new Date(r1.start).toISOString()}` : 'null');
check(r1 && r1.end === END, 'and the raw end is kept alongside it');
check(startOfPlay(play(0))?.start === END, 'a zero-length play starts when it ends');

// ── §2 the refusals, each in the safe direction ────────────────────────────
// A dropped play is one fewer candidate, which finds fewer twins and
// OVER-counts -- recoverable, because the plays are still at both sources. A
// play stamped minutes late is not merely unmatched: in a playlist that repeats
// one song it can land on a DIFFERENT real play of the same song and cancel it.
console.log('\n§2 an unusable duration drops the play, never falls back to the end');
check(startOfPlay(play(undefined)) === null, 'a missing duration is refused');
check(startOfPlay(play(null)) === null, 'a null duration is refused');
check(startOfPlay(play('abc')) === null, 'a non-numeric duration is refused');
check(startOfPlay(play(-5_000)) === null, 'a negative duration is refused');
check(startOfPlay(play(9 * 3600_000)) === null, 'an implausibly long duration is refused',
  'nine hours');
check(startOfPlay({ endTime: 'not a date', playedMs: 1000 }) === null,
  'an unparseable end time is refused');
// THE REFUSAL MUST NOT BE A QUIET FALLBACK. This is the check that fails if
// somebody "fixes" a dropped play by stamping it with its end time.
for (const bad of [undefined, null, 'abc', -5_000, 9 * 3600_000]) {
  const got = startOfPlay(play(bad));
  if (got !== null) { check(false, 'a refused play never comes back as its end time', String(got?.start)); break; }
}
check(true, 'no refusal silently returns the end time');

// ── §3 the two causes are counted separately ───────────────────────────────
// "could not be identified at all" and "identified, but its duration is
// unusable" are different facts with different fixes. Folding the second into
// the first would be a label asserting a cause the code did not check.
console.log('\n§3 a bad duration is reported under its own name');
check(/playsBadDuration/.test(noComments), 'playsBadDuration exists');
check(/if \(!Number\.isFinite\(Date\.parse\(p\?\.endTime\)\)\) unresolved\+\+;/.test(noComments),
  'an unparseable end time still counts as unresolved');
check(/else badDuration\+\+;/.test(noComments), 'and everything else counts as badDuration');
check(/playsBadDuration: playItems === null \? null : playsBadDuration/.test(noComments),
  'and it reaches the payload, null when the window was never read');

// ── §4 the field says what it holds ────────────────────────────────────────
// The whole defect was a timestamp field that never declared its instant, so
// its one consumer read an end as a start. The consumer requires this value, so
// a payload that stops carrying it stands the dedup down instead of being read
// as starts again.
console.log('\n§4 playTimes declares which instant it carries');
check(/playTimesMeans: playItems === null \? null : 'play-start'/.test(noComments),
  "the payload declares 'play-start', and null when nothing was read");
const cron = readFileSync('api/cron-scrobbles.js', 'utf8').replace(/^\s*\/\/.*$/gm, '');
check(/playTimesMeans/.test(cron), 'the calibration probe reads the declaration back');

// ── §5 the raw end times are diagnostic-only ───────────────────────────────
// Nothing on the counting path may ask for them: they are what playTimes used
// to hold, and a counting site reading them would reinstate the original bug.
console.log('\n§5 the raw end times are behind their own flag');
check(/const wantPlaysEnd = searchParams\.get\('playsEnd'\) === '1';/.test(noComments),
  "exactly '1' widens the payload, not any truthy string");
check(/\.\.\.\(playTimesEnd \? \{ playTimesEnd \} : \{\}\)/.test(noComments),
  'the field is absent entirely unless it was asked for');
// THE GATE, not just the flag and the spread. Without this, computing the map
// unconditionally fails nothing: the declaration still exists and the spread
// still reads the same, so every check above passes while every payload
// carries the raw end times. A source assertion standing in for a behavioural
// one, because the conversion lives inside the request handler.
check(/const playTimesEnd = \(playItems === null \|\| !wantPlaysEnd\)/.test(noComments),
  'the end-times map is not even built unless it was asked for');
check(/const playsEndTag = searchParams\.get\('playsEnd'\) === '1' \? '1' : '0';/.test(noComments),
  'and it is part of the cache key, so a caller asking for it is never served a payload without it');
// The counting path passes six arguments to fetchStatsfmDay; the seventh is the
// diagnostic flag and only the probe sets it.
// Up to the closing `);`, not the first `)`: an argument like
// `Math.floor(fromMs / 1000)` closes a paren of its own, and a lazy
// `[^)]*` stops there -- truncating the call before the flag being
// looked for and reporting 0 of 3 against correct code.
const cronCalls = [...cron.matchAll(/fetchStatsfmDay\(([\s\S]*?)\);/g)];
const widened = cronCalls.filter(m => /true/.test(m[1]));
// WHICH FUNCTION ASKS, NOT HOW MANY. This read `widened.length === 1`, which
// quietly encoded "there is exactly one diagnostic" -- true when it was written
// and false the day ?sfmlfm=1 landed, so it failed on correct code. The
// property worth having is that the COUNTING path never widens the payload,
// however many probes do: the raw end times are a diagnostic, and a counting
// call that asked for them would pay for a bigger payload and, worse, share a
// cache key with the probes.
const fnNameBefore = (idx) => {
  const before = cron.slice(0, idx);
  const hits = [...before.matchAll(/(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/g)];
  return hits.length ? hits[hits.length - 1][1] : '(top level)';
};
const widenedIn = widened.map(m => fnNameBefore(m.index));
check(widened.length > 0, 'something still asks for the raw end times at all',
  `${widened.length} of ${cronCalls.length} call sites`);
check(widenedIn.every(n => /Calibration$|Overlap$/.test(n)),
  'and only the diagnostic probes do -- never the counting path',
  `widened in: ${widenedIn.join(', ') || 'nowhere'}`);
check(cronCalls.length > widened.length,
  'while the counting path still calls it without the flag',
  `${cronCalls.length - widened.length} unwidened call site(s)`);

// ── §6 the sort still happens, on whichever instant was picked ─────────────
console.log('\n§6 both lists come back ascending');
check(/for \(const k of Object\.keys\(out\)\) out\[k\]\.sort\(\(a, b\) => a - b\);/.test(noComments),
  'buildPlayTimes sorts before returning');

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
