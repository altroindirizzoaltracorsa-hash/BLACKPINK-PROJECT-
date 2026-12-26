// test_yt_crossings.mjs -- the two ways milestone detection lies.
//
// Both are about claiming something happened that did not. A view count only
// ever goes up in the happy case, so the naive "is it past a milestone?" test
// looks correct and fires on videos nobody watched today.
import { recentCrossings } from '../../api/youtube-milestones.js';

let fails = 0;
const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${got}`}`); if (!ok) fails++; };

const DAY = 86400000;
const at = d => new Date(Date.now() - d * DAY).toISOString();
const day = d => at(d).slice(0, 10);
const videoById = new Map([['v1', { id: 'v1', video_id: 'abc123', title: "BLACKPINK - 'X' M/V", channel: 'BLACKPINK', kind: 'mv' }]]);
const row = (daysAgo, views) => ({ video_ref: 'v1', date: day(daysAgo), captured_at: at(daysAgo), views });

// 1. A REAL CROSSING.
let c = recentCrossings([row(3, 99_900_000), row(2, 100_200_000)], videoById, 30);
check(c.length === 1, 'a reading below then above a milestone is a crossing', c.length);
check(c[0] && c[0].milestone === 100_000_000, 'and names the milestone it passed', c[0] && c[0].milestone);
check(c[0] && c[0].firstSeenAbove === day(2), 'dated when we first saw it above', c[0] && c[0].firstSeenAbove);

// 2. THE FIRST READING IS NOT A CROSSING. A video added to the board at 2.4B
// has passed every milestone below that, and announcing one of them the day
// we started watching is a claim about our own bookkeeping.
c = recentCrossings([row(1, 2_400_000_000)], videoById, 30);
check(c.length === 0, 'a single first reading above a milestone is NOT a crossing', c.length);
c = recentCrossings([row(2, 2_400_000_000), row(1, 2_400_500_000)], videoById, 30);
check(c.length === 0, 'and neither is a pair that never crosses a step', c.length);

// 3. A RECOUNT TAKING THE TOTAL BACK DOWN. YouTube does this and the schema
// says nothing may "fix" it -- a fall through a milestone is not a crossing.
c = recentCrossings([row(3, 100_200_000), row(2, 99_800_000)], videoById, 30);
check(c.length === 0, 'falling back through a milestone is not a crossing', c.length);

// 4. THE NEWEST UPWARD TRANSITION WINS. A video that crossed 100M, was
// recounted below, and climbed back should report once -- the latest one --
// not twice and not the older one.
c = recentCrossings([row(9, 99_000_000), row(8, 100_500_000), row(5, 99_700_000), row(2, 100_300_000)], videoById, 30);
check(c.length === 1, 'a re-crossing reports once', c.length);
check(c[0] && c[0].firstSeenAbove === day(2), 'and it is the most recent one', c[0] && c[0].firstSeenAbove);

// 5. THE WINDOW. An old crossing must not greet a visitor as news.
c = recentCrossings([row(60, 99_000_000), row(59, 100_200_000)], videoById, 30);
check(c.length === 0, 'a crossing older than the window is dropped', c.length);
check(recentCrossings([row(60, 99e6), row(59, 100.2e6)], videoById, 90).length === 1,
      'but is still found with a wider window', 'n/a');

// 6. SKIPPING A WHOLE STEP. A gap in the snapshot can take a video past a
// milestone between two readings; it still crossed it.
c = recentCrossings([row(5, 99_000_000), row(2, 201_000_000)], videoById, 30);
check(c.length === 1 && c[0].milestone === 200_000_000,
      'a jump spanning several steps reports the one it landed in', c[0] && c[0].milestone);

console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
