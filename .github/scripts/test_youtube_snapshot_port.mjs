// THE VERCEL SNAPSHOT MUST BUILD THE SAME ROWS THE PYTHON ONE DOES.
//
// Run: node .github/scripts/test_youtube_snapshot_port.mjs
//
// WHY THIS EXISTS. api/youtube-snapshot.js is a port of
// .github/scripts/snapshot_youtube.py, moved so a Vercel cron can take the
// reading at 00:00 UTC instead of GitHub taking it ~9 hours late (measured:
// scheduled 04:41, ran 13:36 and 13:53 on consecutive days). Both now write
// the same table, and the Python one stays as the backstop. A port that
// disagrees about a single field would corrupt the series silently — the rows
// still arrive, they are just wrong — so the row-building is pinned here
// rather than trusted.
//
// What is checked is buildRows(), because that is where every decision lives:
// the delta, the elapsed hours, and the three NULL-IS-NOT-ZERO fields. The
// Supabase and catalog calls are plumbing and are exercised by running it.
import { readFileSync } from 'node:fs';
import { buildRows, keepVideos } from '../../api/youtube-snapshot.js';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d) => (c ? ok(m, d) : bad(m, d));

const NOW = Date.parse('2026-11-21T00:00:30Z');   // a punctual midnight reading
const DAY = '2026-11-21';

// ── 1. the delta and the elapsed hours ─────────────────────────────────────
console.log('--- the gain and the gap it was measured over');
{
  const videos = [{ id: 'aaaaaaaaaaa', views: 1_000_000, likes: 10, comments: 5 }];
  const refs   = { aaaaaaaaaaa: 1 };
  const prev   = { 1: [900_000, '2026-11-20T00:00:00Z'] };
  const { rows } = buildRows(videos, refs, prev, NOW, DAY);
  check(rows.length === 1, 'one row per video');
  check(rows[0].daily_delta === 100_000, 'the delta is views minus the previous views',
        `${rows[0].daily_delta}`);
  check(Math.abs(rows[0].hours_since - 24.008) < 0.002,
        'hours_since is the REAL elapsed time, not an assumed 24',
        `${rows[0].hours_since}`);
  check(rows[0].date === DAY, 'the row carries the reading date', rows[0].date);
}

// ── 2. the first reading of a video ────────────────────────────────────────
// NULL, NOT ZERO. A new video has no previous row, and a 0 delta would read as
// "nobody watched it" on the day it is most watched.
console.log('--- a video with no previous reading');
{
  const { rows } = buildRows(
    [{ id: 'bbbbbbbbbbb', views: 5_000, likes: 1, comments: 0 }],
    { bbbbbbbbbbb: 2 }, {}, NOW, DAY);
  check(rows[0].daily_delta === null, 'daily_delta is null, not 0', `${rows[0].daily_delta}`);
  check(rows[0].hours_since === null, 'and hours_since is null too', `${rows[0].hours_since}`);
}

// ── 3. NULL IS NOT ZERO, and 0 IS NOT NULL ─────────────────────────────────
// The half that is easy to get wrong: `v.likes || null` turns a genuine zero
// into a gap, and `?? 0` turns a hidden count into a fact. Both are wrong.
console.log('--- likes and comments: absent vs genuinely zero');
{
  const { rows } = buildRows([
    { id: 'ccccccccccc', views: 10, likes: 0, comments: 0 },          // really zero
    { id: 'ddddddddddd', views: 10 },                                  // hidden / off
  ], { ccccccccccc: 3, ddddddddddd: 4 }, {}, NOW, DAY);
  const zero = rows.find(r => r.video_ref === 3);
  const miss = rows.find(r => r.video_ref === 4);
  check(zero.like_count === 0,    'a real 0 like count stays 0',        `${zero.like_count}`);
  check(zero.comment_count === 0, 'a real 0 comment count stays 0',     `${zero.comment_count}`);
  check(miss.like_count === null, 'a hidden like count is null',        `${miss.like_count}`);
  check(miss.comment_count === null, 'comments switched off is null',   `${miss.comment_count}`);
}

// ── 4. YouTube recounts, and a negative delta is real ──────────────────────
console.log('--- a negative delta is kept, not clamped');
{
  const { rows } = buildRows(
    [{ id: 'eeeeeeeeeee', views: 900, likes: 1, comments: 1 }],
    { eeeeeeeeeee: 5 }, { 5: [1000, '2026-11-20T00:00:00Z'] }, NOW, DAY);
  check(rows[0].daily_delta === -100,
        'YouTube purges bot views; clamping would hide it', `${rows[0].daily_delta}`);
}

// ── 5. a bogus gap is refused ──────────────────────────────────────────────
// Clock skew or two readings at the same instant. A rate cannot come from it,
// and a wrong hours_since is worse than none because the page DIVIDES by it.
console.log('--- a non-positive gap gives no hours_since');
{
  const { rows } = buildRows(
    [{ id: 'fffffffffff', views: 10, likes: 1, comments: 1 }],
    { fffffffffff: 6 }, { 6: [5, '2026-11-22T00:00:00Z'] }, NOW, DAY);  // "previous" is later
  check(rows[0].hours_since === null, 'hours_since is null rather than negative',
        `${rows[0].hours_since}`);
  check(rows[0].daily_delta === 5, 'but the delta is still recorded', `${rows[0].daily_delta}`);
}

// ── 6. a video with no row id is skipped and counted ───────────────────────
console.log('--- a video the upsert did not return is skipped, not guessed');
{
  const { rows, skipped } = buildRows(
    [{ id: 'ggggggggggg', views: 1 }, { id: 'hhhhhhhhhhh', views: 2 }],
    { ggggggggggg: 7 }, {}, NOW, DAY);
  check(rows.length === 1 && skipped === 1, 'one written, one skipped',
        `${rows.length}/${skipped}`);
}

// ── 7. the two implementations agree on the field set ──────────────────────
// A port that writes a column the other does not, or spells one differently,
// produces rows that look fine and are missing data. Read the Python's own
// literal rather than restating it here.
console.log('--- the same columns as snapshot_youtube.py writes');
{
  const py = readFileSync(root + '.github/scripts/snapshot_youtube.py', 'utf8');
  const block = py.slice(py.indexOf('rows.append({', py.indexOf('def build_rows')));
  const pyFields = new Set([...block.slice(0, block.indexOf('})')).matchAll(/"(\w+)":/g)].map(m => m[1]));
  const { rows } = buildRows([{ id: 'iiiiiiiiiii', views: 1, likes: 1, comments: 1 }],
                             { iiiiiiiiiii: 9 }, {}, NOW, DAY);
  const jsFields = new Set(Object.keys(rows[0]));
  const onlyPy = [...pyFields].filter(f => !jsFields.has(f));
  const onlyJs = [...jsFields].filter(f => !pyFields.has(f));
  check(pyFields.size >= 7, 'read the python row literal', `${pyFields.size} fields`);
  check(onlyPy.length === 0, 'nothing the python writes is missing here', onlyPy.join(', ') || 'none');
  check(onlyJs.length === 0, 'and nothing extra is written', onlyJs.join(', ') || 'none');
}

// ── 8. the backstop cannot clobber the punctual reading ────────────────────
// Without this guard the ~9-hours-late GitHub run would overwrite the midnight
// row every day and silently undo the entire point of the move.
console.log('--- the python backstop skips a date that already has rows');
{
  const py = readFileSync(root + '.github/scripts/snapshot_youtube.py', 'utf8');
  check(/if not FORCE:/.test(py), 'the guard is there and is default-on');
  // The SHAPE of the guard is checked in section 10, which is where it
  // belongs now that it is staleness-based rather than date-based. Here we
  // only need that a guard exists and is default-on.
  check(/newest reading is/.test(py),
        'and it reports why it skipped, rather than skipping silently');
  check(/FORCE = os\.environ\.get\("FORCE"\) == "1"/.test(py),
        'FORCE is opt-in, not the default');
  const wf = readFileSync(root + '.github/workflows/youtube-daily-snapshot.yml', 'utf8');
  check(/FORCE: \$\{\{ github\.event\.inputs\.force \}\}/.test(wf),
        'and the workflow can pass it for a deliberate re-run');
  check(!/cron: '41 4 \* \* \*'/.test(wf), 'the old primary slot is gone');
}

// ── 9. the cron is at midnight KST ─────────────────────────────────────────
// 15:00 UTC is midnight KST: the boundary /vs.html already buckets by, and on
// the evidence the one K-pop Radar uses — the source these figures get checked
// against. The old accidental GitHub timing (~13:40 UTC) sat within ~1.3h of
// it, which is why the dailies matched K-pop Radar day after day.
// Korea has no DST, so it is a fixed UTC instant and cannot drift.
console.log('--- the Vercel cron takes the reading at 15:00 UTC (midnight KST)');
{
  const vj = JSON.parse(readFileSync(root + 'vercel.json', 'utf8'));
  const c = (vj.crons || []).find(x => x.path.includes('youtube-snapshot'));
  check(!!c, 'the cron exists');
  if (c) check(c.schedule === '0 15 * * *',
               'at 15:00 UTC = midnight KST', c.schedule);
  // /vs.html buckets by the SAME instant now. Pinned so the two cannot drift
  // apart silently: KST_OFF of 9h with a day index means midnight KST.
  const vs = readFileSync(root + 'vs.html', 'utf8');
  check(/const KST_OFF = 9 \* 3600000;/.test(vs),
        '/vs.html buckets by midnight KST too — the two pages now agree');
}

// ── 10. the backstop guard does not depend on when either job runs ─────────
// It used to skip when the current DATE already had rows, which is only safe
// while this job is guaranteed to run after the cron on the same UTC date. At
// 15:00 UTC that guarantee is gone — GitHub's 4.5-9h delay puts the backstop
// either side of it — and a date check would let a mid-morning reading write
// the row first, reintroducing exactly the drift the move removed.
console.log('--- the backstop skips on STALENESS, not on the date');
{
  const py = readFileSync(root + '.github/scripts/snapshot_youtube.py', 'utf8');
  check(/STALE_AFTER_H/.test(py), 'it has a staleness threshold');
  check(/order":\s*"captured_at\.desc"/.test(py),
        'and asks for the newest reading, not for today\'s rows');
  check(!/"date":\s*f"eq\.\{day\}"/.test(py),
        'the date-based guard is gone, not merely supplemented');
  check(/age_h < STALE_AFTER_H/.test(py), 'and compares its age');
  check(/if not FORCE:/.test(py), 'the guard is default-on');
  check(/FORCE = os\.environ\.get\("FORCE"\) == "1"/.test(py), 'FORCE is opt-in');
}

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
// THE KEEP RULE, IN BOTH IMPLEMENTATIONS. The floor decides what JOINS the
// catalogue and must not decide what stays: a release under 50M was tracked
// for its first 30 days and then abandoned, which is how JISOO's ADDICTED and
// its dance performance video left the board mid-climb in December 2026 with
// nothing reporting it.
//
// Driven here as well as in test_youtube_keep_rule.py BECAUSE THERE ARE TWO
// COPIES. The Vercel cron takes the real 15:00 UTC reading and the Python is
// the backstop, so fixing one and not the other changes nothing live -- which
// is exactly what the first attempt at this did.
const KV_DAY = 86400000;
const kvAgo = d => new Date(Date.now() - d * KV_DAY).toISOString();
const KV = [
  { id: 'big', kind: 'mv',          views: 2800000000, publishedAt: kvAgo(800) },
  { id: 'add', kind: 'mv',          views: 37639037,   publishedAt: kvAgo(58) },
  { id: 'adp', kind: 'performance', views: 13685162,   publishedAt: kvAgo(45) },
  { id: 'new', kind: 'mv',          views: 1000000,    publishedAt: kvAgo(3) },
  { id: 'str', kind: 'other',       views: 28000000,   publishedAt: kvAgo(400) },
];
const kvIds = r => r.kept.map(v => v.id).sort().join(',');
check(kvIds(keepVideos(KV, new Set())) === 'big,new',
  'keep rule: with nothing tracked an old sub-floor video is dropped (the reported bug)',
  kvIds(keepVideos(KV, new Set())));
check(kvIds(keepVideos(KV, new Set(['add', 'adp']))) === 'add,adp,big,new',
  'keep rule: a tracked video is kept below the floor',
  kvIds(keepVideos(KV, new Set(['add', 'adp']))));
check(!kvIds(keepVideos(KV, new Set(['add']))).includes('str'),
  'keep rule: an untracked sub-floor video is still not admitted');
check(keepVideos([{ id: 'n', views: 10, publishedAt: null }], new Set()).kept.length === 0,
  'keep rule: no publish date is not fresh');
check(keepVideos([{ id: 'b', views: 10, publishedAt: 'yesterday' }], new Set()).kept.length === 0,
  'keep rule: an unparseable publish date is not fresh');
check(keepVideos([{ id: 'v', views: null, publishedAt: kvAgo(400) }], new Set()).kept.length === 0,
  'keep rule: a missing view count is not kept');

console.log('All correct.');
