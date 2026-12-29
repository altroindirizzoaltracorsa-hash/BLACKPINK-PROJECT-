// THE CLEAR MUST HOLD THE SAME LOCK THE REFRESH TAKES.
//
// Run: node .github/scripts/test_clear_today_lock.mjs
//
// WHAT WENT WRONG. A scrobble refresh reads the WHOLE board, updates a slice of
// it, and writes the whole thing back. So a clear that lands while one is in
// flight is discarded by that run's write, which is still carrying the
// pre-clear copy -- the hazard api/cron-scrobbles.js documents at its own lock:
// "the one that finishes second silently discards everything the first did".
//
// Observed on the first live run, not reasoned about afterwards: the Vercel
// cron fires at 50 * * * *, the clear applied at 01:51:45 reporting two rows
// zeroed, and six minutes later the board read back the identical 253 it had
// been asked to clear. The endpoint had reported success, because its own write
// really did happen.
//
// THE REASONING THAT PRODUCED THE BUG IS WORTH KEEPING. The read-only probes in
// cron-scrobbles.js sit OUTSIDE this lock deliberately: a diagnostic that can
// be blocked by a refresh, or that can block one, is a diagnostic nobody can
// use at the moment they need it. That is correct, and it does not carry to a
// WRITE. Applying it by analogy is what went wrong -- a bug's shape is not
// evidence about its neighbour.
//
// THE LOCK NAME IS SPELLED IN TWO FILES and this is what stops them drifting.
// A clear holding 'bu_scrobble_cron_lock_v2' while the refresh holds
// 'bu_scrobble_cron_lock' would take a lock nobody contends for: both sides
// would believe they had the board, and the failure would look exactly like no
// lock at all.

import { readFileSync } from 'node:fs';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

// Comments in both files quote the lock's name while explaining it, so every
// check below runs on the stripped text -- otherwise the anchors match prose.
const strip = (f) => readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '');
const lb   = strip('api/leaderboard.js');
const cron = strip('api/cron-scrobbles.js');

console.log('\n§1 both files name the same lock');
const nameOf = (src) => (src.match(/const CRON_LOCK_KEY\s*=\s*'([^']+)'/) || [])[1];
const lbName = nameOf(lb), cronName = nameOf(cron);
check(!!cronName, 'cron-scrobbles declares CRON_LOCK_KEY', cronName);
check(!!lbName, 'leaderboard declares CRON_LOCK_KEY', lbName);
check(lbName === cronName, 'and the two spellings are identical',
  `${lbName} vs ${cronName}`);

console.log('\n§2 the clear takes it, and only when it is going to write');
// The whole action, so an anchor cannot match some other handler's lock use.
const act = (lb.match(/if \(req\.method === 'POST' && action === 'clear-today'\)[\s\S]*?\n  \}\n/) || [''])[0];
check(!!act, 'the clear-today action was found', `${act.length} chars`);
check(/if \(apply\) \{[\s\S]{0,400}?redis\.set\(CRON_LOCK_KEY/.test(act),
  'it takes the lock inside `if (apply)`, so a dry run never blocks a refresh');
check(/\{ nx: true, ex: CLEAR_LOCK_TTL_S \}/.test(act),
  'NX with a TTL, so a crashed clear cannot wedge the refresh for ever');

console.log('\n§3 it refuses rather than writing anyway');
// The refresh carries on without its lock on purpose -- it runs hourly and
// losing one is survivable. This does not: it writes zeroes that only a later
// refresh fills back in, so a clear that proceeds unlocked is the original bug.
check(/return res\.status\(409\)/.test(act),
  'a contended lock is a 409, not a silent write');
check(/could not take the refresh lock/.test(act),
  'and a Redis failure refuses too, rather than carrying on like the refresh does');

console.log('\n§4 it always lets go');
check(/\} finally \{[\s\S]{0,400}?if \(haveLock\) \{ try \{ await redis\.del\(CRON_LOCK_KEY\)/.test(act),
  'released in a finally, so a throw cannot leave the refresh blocked');

console.log('\n§5 the caller is told whether it actually held it');
// "Cleared 2 rows" is the same sentence whether or not the write survives, so
// the lock state has to travel with the result. This is the field that would
// have made the first live run self-diagnosing.
check(/heldRefreshLock: haveLock/.test(act), 'heldRefreshLock is reported');
check(/RELOAD/.test(act),
  'and the note tells fans to reload, since an open tab resubmits what it holds');

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
