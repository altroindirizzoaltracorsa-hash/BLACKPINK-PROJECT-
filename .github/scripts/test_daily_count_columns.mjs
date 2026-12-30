// Every per-track column of user_daily_counts has somewhere to go, and every
// column that exists reaches the two surfaces that read it.
//
// Run: node .github/scripts/test_daily_count_columns.mjs
//
// WHY THIS IS A SEPARATE TEST FROM test_scrobbler_track_lists.
//
// That one covers the LIVE paths: the matchers and the *_all sums. A release
// can pass every line of it and still lose its history, because the durable
// per-user/per-day store is reached by places that each name the column by
// hand, and every one of them is deliberately FORGIVING — wrapped in
// try/catch, or tiered on "did this query error" — so that a column which has
// not been migrated yet cannot take the columns beside it down.
//
// That tolerance is correct, and it is also what makes this failure silent.
// Nothing throws, nothing logs, the run goes green, and the number is computed
// and dropped on the floor. JISOO's ADDICTED did exactly this: the code wrote
// it from release day, the column landed a week later, and for that week the
// badges "Today's Challenge" grid had no ADDICTED row at all — which reads as
// "nobody streamed it", not as a missing column.
//
// WHAT IS CHECKED, and what deliberately is not. Three things, each derived
// from the files rather than listed here:
//
//   A. every column the CRON CLAIMS (its own per-user day object is the claim)
//      must exist: a base column in supabase/user_daily_counts.sql, or a
//      column some migration adds — or be on NO_COLUMN_YET, which is a
//      documented decision rather than an oversight. This is the ADDICTED
//      direction: computed every run, nowhere to put it.
//   B. every column that EXISTS must be in the day object api/user-week.js
//      returns, or the badges grid has no row for it however much it is
//      written. This is the other direction: the column is there and a reader
//      never learned about it, which reads as a flat zero forever.
//   C. every column that EXISTS must be in BOTH halves of the voting rank
//      gate (supabase/vma_user_votes.sql). ADDICTED's own migration had to
//      re-apply that file for exactly this reason: a column missing from the
//      gate makes a fan read as having streamed less than they have, and the
//      gate is what decides eligibility.
//
//   D. every column that EXISTS must be WRITTEN by both writers. This is the
//      direction the first three missed, and it cost four songs: `flower`,
//      `solo`, `ttte` and `rockstar` passed A, B and C from 2026-12-16 --
//      computed by the cron, read by api/user-week.js, summed by the gate --
//      and NOTHING EVER WROTE THEM, because the chain of per-column upserts in
//      api/cron-scrobbles.js and api/leaderboard.js simply stopped at `ccety`.
//      Measured 2026-12-30: 0 plays on 0 rows across 1,162 rows and 15 days,
//      against `ccety` -- a NEWER column, same shape -- at 13,705 across 135.
//      An unwritten column and an unstreamed song both read as an empty row.
//
// WHY D IS NOT A PER-COLUMN CHECK, which is the lesson of the paragraph it
// replaces. That paragraph said the write SHAPE was deliberately unchecked,
// because three shapes are legitimate and pinning one would reject the next
// correct one. That reasoning was right and the conclusion was too weak: it
// left "no shape at all" indistinguishable from "some shape". Rather than
// enumerate shapes, D requires each writer to end with a GENERIC write driven
// by the table's own columns -- after which every column is written by
// construction and no per-column list can go stale again. So D is two checks
// for the whole file instead of one per column, and the next release needs no
// edit in either writer.
//
// Static analysis only. No browser, no network.

import { readFileSync, readdirSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const read = (p) => readFileSync(`${ROOT}/${p}`, 'utf8');

let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };

// THE PRESS PLAY DECISION WAS TAKEN ON 2026-12-30 AND THIS SET IS NOW EMPTY.
// It held v12, cobra, tarantino, cutuoff and sweat, excused from A because six
// migrations in a row called their absence "a bigger scope decision than one
// single ... left to be taken deliberately rather than smuggled in beside it".
// The owner took it; 2026_12_pressplay_stream_columns.sql adds all five, and
// the instruction that stood here -- "adding a migration and deleting the ids
// from here, in that order" -- is what this line is.
//   It stays as an empty set rather than being deleted, because the next song
// that ships ahead of its column needs somewhere to be excused, and an
// exemption list with a paragraph attached is how that stays a decision
// instead of a slip.
const NO_COLUMN_YET = new Set([]);

const NOT_A_TRACK = new Set(['app_user_id', 'day_key', 'updated_at', 'by_source']);

// ── what columns exist ─────────────────────────────────────────────────────
console.log('--- the columns that exist');
const base = new Set(
  [...(read('supabase/user_daily_counts.sql')
        .match(/create table if not exists public\.user_daily_counts \(([\s\S]*?)\);/) || ['', ''])[1]
      .matchAll(/^\s*([a-z0-9_]+)\s+integer\s/gm)].map((m) => m[1])
);
base.size
  ? ok(`${base.size} base column(s)`, [...base].join(' '))
  : bad('the base table declares columns', 'parser found none, so nothing below means anything');

const migrated = new Map();   // column -> migration filename
for (const f of readdirSync(`${ROOT}/supabase/migrations`).filter((n) => n.endsWith('.sql'))) {
  for (const m of read(`supabase/migrations/${f}`).matchAll(
    /alter\s+table\s+(?:public\.)?user_daily_counts\s+add\s+column\s+if\s+not\s+exists\s+([a-z0-9_]+)\s+integer/gi
  )) if (!migrated.has(m[1])) migrated.set(m[1], f);
}
migrated.size
  ? ok(`${migrated.size} migrated column(s)`, [...migrated.keys()].join(' '))
  : bad('a migration adds at least one column', 'parser found none, so nothing below means anything');

const exists = new Map([...[...base].map((c) => [c, 'base table']), ...migrated]);
const trackCols = [...exists.keys()].filter((c) => !NOT_A_TRACK.has(c));

// ── A. every column the cron claims has somewhere to go ────────────────────
// The object the cron builds per user per day IS the claim: every key in it is
// a number it expects the table to be able to hold. Parsed out of the file, so
// a release added to it is checked by having been added to it.
console.log('\n--- A. every column the cron claims has somewhere to go');
const claimBlock = (read('api/cron-scrobbles.js').match(/const dailyByUser[\s\S]*?by_source:/) || [''])[0];
const claimed = [...claimBlock.matchAll(/^\s{10,}([a-z0-9_]+)\s*:\s*s\.daily_\1\s*\|\|\s*0,/gm)].map((m) => m[1]);
claimed.length
  ? ok(`the cron's day object carries ${claimed.length} track(s)`, claimed.join(' '))
  : bad("found the cron's day object", 'the parser missed it, so this direction proves nothing');

for (const col of claimed) {
  if (exists.has(col))        { ok(`  ${col}`, exists.get(col)); continue; }
  NO_COLUMN_YET.has(col)
    ? ok(`  ${col} has no column, deliberately`)
    : bad(`  ${col} has no column`,
          'the cron computes it every run and throws it away — add a migration, or add it to NO_COLUMN_YET on purpose');
}
// A STALE EXEMPTION IS WORSE THAN NO EXEMPTION, because it reads as a decision
// somebody is still standing behind. An id excused from A whose column now
// exists is just a line nobody deleted — and the migrations that excused the
// PRESS PLAY five said in as many words that taking the decision means
// "adding a migration and deleting the ids from here, in that order". This is
// what makes the second half of that sentence enforceable rather than hoped
// for: forget it and the list grows a lie about what is still open.
for (const col of NO_COLUMN_YET) {
  exists.has(col)
    ? bad(`  ${col} is excused from A but its column exists`,
          `added by ${exists.get(col)} — delete it from NO_COLUMN_YET`)
    : ok(`  ${col} is excused and really has no column`);
}

// ── B. every column that exists reaches the badges grid ────────────────────
console.log('\n--- B. every column that exists is returned by api/user-week.js');
const uw = read('api/user-week.js');
const dayObj = (uw.match(/days\[row\.day_key\]\s*=\s*\{([\s\S]*?)\n\s*\};/) || ['', ''])[1];
const returned = new Set([...dayObj.matchAll(/^\s*([a-z0-9_]+)\s*:/gm)].map((m) => m[1]));
returned.size
  ? ok(`the day object returns ${returned.size} key(s)`, [...returned].join(' '))
  : bad("found api/user-week.js's day object", 'the parser missed it, so this direction proves nothing');
for (const col of trackCols) {
  returned.has(col)
    ? ok(`  ${col}`)
    : bad(`  ${col}`, 'the column exists and is written, but the grid never asks for it — a flat zero forever');
}

// ── C. every column that exists is inside the voting rank gate ─────────────
// Both halves: the all-time sum is the gate itself, the filtered one is the
// per-row "streams today" beside it. Pinning both is the point.
console.log('\n--- C. every column that exists is in both halves of the vote gate');
const voteSums = [...read('supabase/vma_user_votes.sql')
  .matchAll(/sum\(\(?coalesce\(jump,0\)[\s\S]*?\)\)?\s*(?:as\s+\w+|filter)/gi)].map((m) => m[0]);
voteSums.length === 2
  ? ok('the gate has its two sums')
  : bad('the gate has its two sums', `${voteSums.length} found — the lines below cannot be trusted`);
for (const col of trackCols) {
  const inAll = voteSums.length === 2 && voteSums.every((s) => s.includes(`coalesce(${col},0)`));
  inAll ? ok(`  ${col}`)
        : bad(`  ${col}`, 'missing from the gate, so a fan streaming it reads as having streamed less than they have');
}

// ── D. every column that exists is written by both writers ─────────────────
// Not per column, for the reason given at the top: what is required is a
// generic write driven by the table's own columns, after which every column
// is covered by construction. Each anchor is COUNTED, so one that silently
// stops matching reads as a failure rather than as a pass.
console.log('\n--- D. both writers write every column the table has');
{
  const cron = read('api/cron-scrobbles.js');
  const lb   = read('api/leaderboard.js');
  const cronAsks = (cron.match(/const sample = allEx && allEx\[0\] \? new Set\(Object\.keys\(allEx\[0\]\)\) : null;/g) || []).length;
  cronAsks === 1
    ? ok('the cron asks the table which per-track columns it has')
    : bad('the cron asks the table which per-track columns it has', `matched ${cronAsks}x`);
  const cronWrites = (cron.match(/for \(const t of writable\) row\[t\.id\] = Math\.max\(n\[t\.id\] \|\| 0, e\[t\.id\] \|\| 0\);/g) || []).length;
  cronWrites === 1
    ? ok('  and writes every one of them')
    : bad('  and writes every one of them', `matched ${cronWrites}x — a column with no writer reads as an empty row, not as an error`);
  const lbWrites = (lb.match(/for \(const id of rankTids\(\)\) if \(id in ae\) all\[id\] = Math\.max\(val\(id\), Number\(ae\[id\]\) \|\| 0\);/g) || []).length;
  lbWrites === 1
    ? ok('the live submit does the same')
    : bad('the live submit does the same', `matched ${lbWrites}x`);
}

console.log(fails ? `\n${fails} FAILED` : '\nAll columns accounted for.');
process.exit(fails ? 1 : 0);
