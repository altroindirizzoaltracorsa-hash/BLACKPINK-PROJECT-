// The browser-side today floor (`applyTodayFloor` in index.html).
//
// WHY THIS EXISTS. On 2026-12-29 the Stats.fm cache served yesterday's whole
// day for 20 minutes after midnight UTC. A fan who opened the site in that
// window had the inflated figures written into localStorage by this floor, and
// every load afterwards re-applied them AND re-submitted them. Three
// server-side clears were undone by it, because nothing on the server can
// reach a key in someone's browser. The only remedy is to change the key.
//
// So this pins the two guards that make the floor safe, and the fact that the
// key was bumped past v1. It cannot test the browser behaviour -- that needs a
// page -- but a bump that is silently reverted is the failure that costs days.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(join(root, 'index.html'), 'utf8');

let fails = 0;
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name}${detail ? ' -- ' + detail : ''}`); fails++; }
};
// A count of one proves uniqueness, never location: assert the anchor matched
// where it was meant to, not merely that it matched somewhere.
const one = (re, label) => {
  const m = src.match(re);
  check(`anchor matched exactly once: ${label}`, m && m.length === 1,
    `matched ${m ? m.length : 0}`);
  return m;
};

console.log('\n1. the floor key is past v1');
const keyM = src.match(/const TODAY_FLOOR_KEY = '([^']+)';/g);
check('TODAY_FLOOR_KEY declared exactly once', keyM && keyM.length === 1);
const key = (src.match(/const TODAY_FLOOR_KEY = '([^']+)';/) || [])[1];
check('key is not the poisoned v1', key !== 'bu_today_floor_v1', `key=${key}`);
check('key is versioned', /_v\d+$/.test(key || ''), `key=${key}`);

console.log('\n2. the two guards that make a stored floor safe');
// Without the day guard a floor outlives its own day and pins tomorrow to
// today's number. Without the fingerprint guard, unlinking a scrobbler -- the
// one legitimate reason a count drops -- can never lower it.
one(/stored\.dayKey === dayKey/, 'day guard');
one(/stored\.fingerprint === fingerprint/, 'fingerprint guard');
check('both guards are in the SAME condition',
  /stored && stored\.dayKey === dayKey && stored\.fingerprint === fingerprint/.test(src));

console.log('\n3. the incident is recorded AT the key, not only in a doc');
// CLAUDE.md records plenty of facts nobody finds. The next person debugging a
// stuck number reads this function, so the explanation lives here.
const near = src.slice(Math.max(0, src.indexOf('TODAY_FLOOR_KEY') - 1400),
                       src.indexOf('TODAY_FLOOR_KEY'));
check('a comment by the key explains the browser-only reach',
  /localStorage|browser/i.test(near) && /clear/i.test(near));

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
