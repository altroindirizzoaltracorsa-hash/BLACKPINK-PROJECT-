// The catch-up chart reads out a day on hover, and rings where one group
// passed the other.
//
// Run: node .github/scripts/test_catchup_graph.mjs
//
// Driven in a real browser because every part of this feature is a browser
// behaviour: a pointer event, a getBoundingClientRect, and a date formatted
// against a timezone. Parsing the source would prove none of it.
//
// What this pins, and why each one:
//
//   · THE TOOLTIP DATE IS THE UTC DAY. Every point is parsed as
//     `Date.parse(d + 'T00:00:00Z')`, so formatting it in the reader's own
//     clock shows the PREVIOUS day to anyone behind UTC. The page ran that way
//     until 2026-12-04 (the axis labels did it too). So this page is loaded in
//     America/Sao_Paulo — UTC−3, where the bug is visible — and asserts the
//     label is the day the data is from. Run in UTC, a broken build passes.
//   · THE READOUT FOLLOWS THE POINTER rather than always reporting the last
//     day. Two different x positions must give two different days, or a
//     handler that ignores clientX entirely looks like it works.
//   · THE FIGURES ARE THAT DAY'S. The numbers in the tooltip are checked
//     against the fixture, not merely present.
//   · A CROSSING IS RINGED AND NAMED, and names the right group as the passer.
//     The direction is the one thing a reader cannot check for themselves, and
//     getting it backwards is invisible unless asserted.
//   · NO CROSSING MEANS NO MARKER AND NO SENTENCE. A chart that always claims
//     a pass would be wrong on most pairs and nobody would notice.
//   · THE PAGE STILL SCROLLS. touch-action:pan-y plus no preventDefault is
//     what keeps a phone usable; a chart that traps the scroll is worse than
//     one with no readout.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const T = { html:'text/html', js:'text/javascript', css:'text/css', json:'application/json',
            svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', webp:'image/webp' };
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  try {
    const b = await readFile(ROOT + (p === '/' ? '/index.html' : p));
    res.writeHead(200, { 'content-type': T[p.split('.').pop()] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const is  = (cond, m, d) => cond ? ok(m, d) : bad(m, d);

// Five days, and ILLIT overtakes TWICE between Nov 5 and Nov 6 on the
// all-time totals. Deliberately a crossing BETWEEN two days rather than on
// one, because that is the case interpolation exists for.
const DAYS = ['2026-11-03','2026-11-04','2026-11-05','2026-11-06','2026-11-07'];
const mkSeries = (vals, ytds) => DAYS.map((d, i) => ({ d, v: vals[i], ytd: ytds[i] }));
const TW = mkSeries([10_000_000_000, 10_100_000_000, 10_200_000_000, 10_300_000_000, 10_400_000_000],
                    [3_000_000_000,   3_050_000_000,  3_100_000_000,  3_150_000_000,  3_200_000_000]);
const IL = mkSeries([ 9_400_000_000,  9_800_000_000, 10_150_000_000, 10_600_000_000, 11_100_000_000],
                    [1_400_000_000,   1_450_000_000,  1_500_000_000,  1_550_000_000,  1_600_000_000]);

const RACE = { asOf: '2026-11-07', groups: [
  { name:'TWICE', ytd:3_200_000_000, total:10_400_000_000, gain:100_000_000, spanDays:1, exact:true, series: TW },
  { name:'ILLIT', ytd:1_600_000_000, total:11_100_000_000, gain:500_000_000, spanDays:1, exact:true, series: IL,
    gapToAbove:0 },
  { name:'aespa', ytd: 910_000_000, total: 7_440_000_000, daily:3_100_000, exact:true, series:
    mkSeries([7_000_000_000,7_100_000_000,7_200_000_000,7_300_000_000,7_440_000_000],
             [700_000_000,750_000_000,800_000_000,850_000_000,910_000_000]) }]};

const browser = await chromium.launch();
// UTC−3. The whole point: in UTC a date bug is invisible.
const pg = await browser.newPage({ viewport:{ width:430, height:950 },
                                   timezoneId:'America/Sao_Paulo', serviceWorkers:'block' });
const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.addInitScript(() => { try { localStorage.setItem('bu_admin_key', 'test-key'); } catch {} });
await pg.route('**/api/girlgroups**', r => r.fulfill({ status:200, contentType:'application/json',
  body: JSON.stringify(/view=1b/.test(r.request().url()) ? { floor:0, done:[], tracks:[] } : RACE) }));
await pg.goto(base + '/girlgroups.html', { waitUntil:'load' });
await pg.waitForTimeout(1500);

// Pick the pair whose lines cross, on all-time totals.
const pick = async (chaser, target, mode) => {
  await pg.evaluate(({ chaser, target, mode }) => {
    const idxOf = (sel, name) => [...document.getElementById(sel).options]
      .findIndex(o => o.textContent.trim().startsWith(name));
    document.getElementById('cu-chaser').value = String(idxOf('cu-chaser', chaser));
    document.getElementById('cu-target').value = String(idxOf('cu-target', target));
    const b = [...document.querySelectorAll('#cu-modes .cu-mode')]
      .find(x => x.dataset.mode === mode);
    if (b) b.click(); else document.getElementById('cu-chaser').onchange();
  }, { chaser, target, mode });
  await pg.waitForTimeout(350);
};
await pick('ILLIT', 'TWICE', 'overall');

console.log('--- the chart rendered');
const hasSvg = await pg.locator('#cu-out .cu-spark2').count();
is(hasSvg === 1, 'the catch-up chart is on the page', `${hasSvg} svg`);
if (!hasSvg) { console.log('\nno chart — nothing else can be checked'); await browser.close(); server.close(); process.exit(1); }

console.log('--- a crossing is ringed and named');
const xoRings = await pg.evaluate(() =>
  document.querySelectorAll('#cu-out .cu-spark2 circle[r="4.6"]').length);
is(xoRings === 1, 'exactly one crossing ring is drawn', `${xoRings} ring(s)`);
const xoTxt = (await pg.locator('#cu-out .cu-xover').textContent().catch(() => '') || '').replace(/\s+/g, ' ').trim();
is(/ILLIT passed TWICE/.test(xoTxt), 'and it names ILLIT as the one that passed', xoTxt || '(no sentence)');
// Direction is the assertion that matters: reversed, this reads the same shape
// and is simply false.
is(!/TWICE passed ILLIT/.test(xoTxt), 'and not the other way round');
// THE DATE IS THE DAY THE LEAD CHANGED, NOT THE INTERPOLATED INSTANT.
// TWICE still leads on Nov 5 (10.2B vs 10.15B); ILLIT is ahead from Nov 6.
// The crossing interpolates to somewhere inside that night, which formats as
// "Nov 5" — a day the claim is false on. Reported as confusing by the user,
// who was right: the chart said "ILLIT passed here" above a readout showing
// the other group in front.
is(/Nov 6/.test(xoTxt), 'dated to the first day the new leader is actually ahead', xoTxt);
is(!/Nov 5/.test(xoTxt), 'and NOT to the day the old leader still led', xoTxt);

console.log('--- hovering reads out that day, in UTC');
// SCROLLED INTO VIEW FIRST. On a 430×950 viewport this chart sits at y≈970,
// below the fold — mouse.move to a point outside the viewport dispatches
// nothing, every readout assertion failed, and the timezone check below
// "passed" because an empty string contains no wrong date either. A check
// that can pass on no content is not a check.
const plot = pg.locator('#cu-out .cu-spark2');
await plot.scrollIntoViewIfNeeded();
await pg.waitForTimeout(150);
const box = await plot.boundingBox();
// viewBox x=46..308 of 320 is the plot area; hover its two ends.
const atFrac = async (vbX) => {
  await pg.mouse.move(box.x + (vbX / 320) * box.width, box.y + box.height / 2);
  await pg.waitForTimeout(90);
  return (await pg.locator('#cu-tip').textContent()).replace(/\s+/g, ' ').trim();
};
const first = await atFrac(47);
const last  = await atFrac(307);
is(last.length > 0, 'the readout has content at all', last || '(empty)');
is(/Nov 3/.test(first), 'the left end reads the first day', first);
is(/Nov 7/.test(last),  'the right end reads the last day', last);
is(first !== last, 'the readout follows the pointer rather than pinning one day');
// THE REGRESSION GUARD. Under America/Sao_Paulo a local-clock format turns
// 2026-11-07T00:00:00Z into "Nov 6". Gated on the readout being non-empty so
// it cannot pass by having nothing to be wrong about.
is(last.length > 0 && !/Nov 6/.test(last), 'and is NOT shifted a day by the reader timezone',
   'UTC−3 would render the last point as Nov 6');
is(/2026/.test(last), 'the year is shown, so an old chart cannot be misread as current');

console.log('--- the figures are that day\'s, not any day\'s');
is(/11\.1B|11,100,000,000/.test(last), 'ILLIT\'s last-day total is in the readout', last);
is(/10\.4B|10,400,000,000/.test(last), 'TWICE\'s last-day total is too', last);
is(/ahead by/.test(last), 'and the gap is spelled out', last);
is(/ILLIT ahead by/.test(last), 'naming the group that is in front on that day');

console.log('--- "passed here" lands on exactly one day, the right one');
// Day i sits at viewBox x = 46 + i/4 * 262 across the five-day plot area.
const dayX = i => 46 + (i / 4) * 262;
const nov5 = await atFrac(dayX(2));
const nov6 = await atFrac(dayX(3));
is(/Nov 5/.test(nov5) && /Nov 6/.test(nov6), 'the two days either side of the crossing are reachable',
   `${nov5} || ${nov6}`);
// The exact pairing that was wrong: the note sat on BOTH days, so one tooltip
// read "TWICE ahead by …" and "ILLIT passed here" at the same time.
is(/TWICE ahead by/.test(nov5), 'Nov 5 still shows TWICE in front', nov5);
is(!/passed here/.test(nov5), 'and does NOT claim a pass happened', nov5);
is(/ILLIT ahead by/.test(nov6), 'Nov 6 shows ILLIT in front', nov6);
is(/ILLIT passed here/.test(nov6), 'and that is the day the pass is announced', nov6);

console.log('--- a pair that never crosses claims no crossing');
await pick('aespa', 'TWICE', 'overall');
const noXo = await pg.locator('#cu-out .cu-xover').count();
const noRings = await pg.evaluate(() =>
  document.querySelectorAll('#cu-out .cu-spark2 circle[r="4.6"]').length);
is(noXo === 0, 'no crossing sentence', `${noXo} found`);
is(noRings === 0, 'and no ring', `${noRings} found`);
// The readout must still work — the two features are independent.
await pg.locator('#cu-out .cu-spark2').scrollIntoViewIfNeeded();
await pg.waitForTimeout(150);
const box2 = await pg.locator('#cu-out .cu-spark2').boundingBox();
await pg.mouse.move(box2.x + (307 / 320) * box2.width, box2.y + box2.height / 2);
await pg.waitForTimeout(90);
const tip2 = (await pg.locator('#cu-tip').textContent()).replace(/\s+/g, ' ').trim();
is(/Nov 7/.test(tip2) && /aespa/.test(tip2), 'the readout still works on this pair', tip2);

console.log('--- the chart does not trap the page scroll');
// touch-action must leave vertical panning to the page. Asserted as the
// computed style, since a real two-finger scroll is not reproducible here.
const ta = await pg.evaluate(() =>
  getComputedStyle(document.querySelector('#cu-out .cu-spark2')).touchAction);
is(ta === 'pan-y', 'touch-action is pan-y on the chart', ta);

console.log('--- no page errors');
is(errs.length === 0, 'the page threw nothing', errs.join(' | ') || 'clean');

await browser.close();
server.close();
console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
