/*
 * TEST: the Daily Five card and nav pill in index.html.
 *
 *   node .github/scripts/test_daily_todo_ui.mjs
 *
 * WHAT IS WORTH TESTING HERE is what renders plausibly while being wrong: a
 * tick that appears on a zero, a ladder that marks a rung nobody reached, a
 * coverage note shown to a fan it does not apply to, a pill that keeps the
 * last fan's score after they sign out, and load-bearing copy set too small to
 * read -- which this site has buried twice.
 *
 * It drives the REAL renderers and the REAL stylesheet, lifted out of
 * index.html by render_daily_todo.mjs, so the thing under test is the thing
 * that ships. A rule restated here would agree with itself for ever.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from './_playwright.mjs';
import { HARNESS_HTML } from './render_daily_todo.mjs';

let fails = 0, checks = 0;
const check = (cond, label, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
  if (!cond) fails++;
};
const run = async (label, fn) => {
  try { await fn(); }
  catch (e) { checks++; fails++; console.log(`FAIL ${label} threw: ${e.message}`); }
};

const src = readFileSync('index.html', 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'bu-todoui-'));
const file = join(dir, 'h.html');
writeFileSync(file, HARNESS_HTML);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 1200 } });
const page = await ctx.newPage();
await page.goto(`file://${file}`);
await page.waitForFunction(() => typeof renderDailyTodo === 'function', { timeout: 8000 });

// PRECONDITION. Every check below reads this card; if the harness stopped
// rendering, they would all pass against an empty page for a reason that is
// the harness's and not the code's.
const filled = await page.evaluate(() => document.getElementById('c-all-five')?.innerHTML.length || 0);
check(filled > 200, 'precondition: the real renderer produced a card', `${filled} bytes`);

const read = (id, sel, prop) => page.evaluate(([id, sel, prop]) => {
  const el = document.querySelector(`#${id} ${sel}`);
  return el ? (prop ? getComputedStyle(el)[prop] : el.textContent.trim()) : null;
}, [id, sel, prop]);
const count = (id, sel) => page.evaluate(([id, sel]) =>
  document.querySelectorAll(`#${id} ${sel}`).length, [id, sel]);

// ── §1 a tick means a play, and only a play ──────────────────────────────
await run('§1', async () => {
  // d-partial: BLACKPINK 1203, JISOO 0, JENNIE 7, ROSÉ 2, LISA 0 -> 3 done.
  check(await count('d-partial', '.todo-row.done') === 3,
        'exactly the artists with a play are marked done',
        `${await count('d-partial', '.todo-row.done')} of 5`);
  check(await read('d-partial', '.todo-title') === '3 OF 5 DONE',
        'and the headline agrees with the rows', await read('d-partial', '.todo-title'));
  // A FRESH DAY IS THE ONE THAT MUST NOT TICK. A renderer testing `n >= 0`
  // instead of `n >= 1` ticks all five on a day nobody has played.
  check(await count('a-fresh-day', '.todo-row.done') === 0,
        'a day with no plays ticks nothing',
        `${await count('a-fresh-day', '.todo-row.done')} ticked`);
  check(await read('a-fresh-day', '.todo-title') === '0 OF 5 DONE',
        'and says so');
});

// ── §2 the ladder marks what was reached, and what is next ───────────────
await run('§2', async () => {
  // c-all-five: min 22 -> rungs 1,5,10,20 reached; 40 is next; 60 neither.
  check(await count('c-all-five', '.todo-rung.got') === 4,
        'the rungs at or below the weakest artist are marked reached',
        `${await count('c-all-five', '.todo-rung.got')} of 6`);
  check(await read('c-all-five', '.todo-rung.next') === '40',
        'the next rung is the first one NOT reached',
        await read('c-all-five', '.todo-rung.next'));
  check(await count('a-fresh-day', '.todo-rung.got') === 0,
        'and a fresh day has reached none of them');
});

// ── §3 the coverage note appears only where it applies ───────────────────
await run('§3', async () => {
  // THE NOTE IS AN EXPLANATION, NOT DECORATION. For a fan we can fully see it
  // would be false -- it would tell them their non-campaign plays are not
  // counted when they are.
  check(await count('d-partial', '.todo-note') === 1,
        'a partly-visible fan is told which songs are being counted');
  check(await count('c-all-five', '.todo-note') === 0,
        'and a fully-visible fan is NOT told something untrue about their day');
  const t = await read('d-partial', '.todo-note');
  check(/campaign songs/i.test(t) && /chartsfy/i.test(t),
        'the note names the limit and the way out', (t || '').slice(0, 52) + '…');

  // ── THE TWO NOTES ARE DIFFERENT SENTENCES AND ONLY ONE CAN BE TRUE ───────
  //
  // `partial` is "we can only see your campaign songs"; `truncated` is "we can
  // see everything, but your scrobbler's window was capped so this is a floor".
  // A fan reading the partial note when their coverage is full is being told to
  // connect something they already have; a fan reading neither when their
  // window was cut short is reading a floor as a count, which on THIS card
  // means an unticked box asserting they did not play ROSÉ.
  check(await count('e-truncated', '.todo-note') === 1,
        'a capped window gets a note of its own');
  const tr = await read('e-truncated', '.todo-note');
  check(/floor/i.test(tr) && /100/.test(tr),
        'and it says the figures are a FLOOR, naming the cap', (tr || '').slice(0, 52) + '…');
  check(!/chartsfy|extension/i.test(tr),
        'it does NOT tell a fully-covered fan to connect something they have',
        (tr || '').slice(0, 52) + '…');
  check(!/campaign songs/i.test(tr),
        'and it does not claim only campaign songs are counted');
  // The partial note, in turn, must not start claiming a cap nobody reported.
  check(!/floor|100 songs/i.test(t),
        'the partial note stays about coverage, not about a cap');
});

// ── §4 the streak label survives phone width ─────────────────────────────
await run('§4', async () => {
  // THE FAULT THIS PINS was shipped and caught by rendering it: at <=520px the
  // label was hidden, leaving a bare pink "12" that says nothing about what 12
  // counts -- and on a fresh day a bare grey "0", which reads as broken.
  const disp = await read('a-fresh-day', '.todo-streak-l', 'display');
  check(disp !== 'none', 'the streak keeps its label at phone width', `display: ${disp}`);
  const txt = await read('a-fresh-day', '.todo-streak-l');
  check(/in a row/i.test(txt || ''), 'and the label says what the number counts',
        JSON.stringify(txt));
  check(await read('a-fresh-day', '.todo-streak-n') === '12',
        'the streak figure is the one the data carried');

  /*
   * AND THE HEADLINE CARRIES THE FLOOR MARK, which for a day it did not.
   * `atEdge` was wired into the per-artist rows and not into the biggest figure
   * on the card, so one run rendered as "186+" on the row and a bare "186"
   * above it -- the same fact marked in one place and asserted as exact in the
   * other. A bare figure there claims the day before the run was a MISS, which
   * nobody checked.
   */
  check(await read('f-rows-open', '.todo-streak-n') === '186+',
        'the headline streak is marked as a floor too, not only the rows',
        await read('f-rows-open', '.todo-streak-n'));
  check(await read('a-fresh-day', '.todo-streak-n') === '12',
        'while an exact run keeps a bare figure');
  // The plural follows the MARK, not the digit: "1+ day" claims the exactness
  // the + exists to deny.
  check(/days/i.test(await read('f-rows-open', '.todo-streak-l') || ''),
        'and a floor is always plural', await read('f-rows-open', '.todo-streak-l'));

  // THE BEST-RUN LINE IS ITS OWN FIGURE WITH ITS OWN FLAG, and it is drawn only
  // when best > current -- so on a fixture where they are equal the mark can be
  // deleted from it and nothing fails. `d-partial` is the pair that drives it:
  // an exact current run of 0 under a best run that reached the oldest day held.
  const foot = await page.evaluate(() => [...document.querySelectorAll('#d-partial .todo-next')]
    .map(e => e.textContent.trim()).find(t => /best run/i.test(t)) || '');
  check(/8\+ days/.test(foot), 'the best-run line carries its own floor mark', foot);
  check(await read('d-partial', '.todo-streak-n') === '0',
        'while the current run beside it stays exact -- the flags are independent',
        await read('d-partial', '.todo-streak-n'));

  // A FAN ON THEIR FIRST DAY is the only shape where the plural rule bites: the
  // run is 1 AND it is a floor, so the digit says singular and the mark says
  // otherwise. "1+ day" claims the exactness the + denies.
  check(await read('c-all-five', '.todo-streak-n') === '1+',
        'a first-day run is a floor too', await read('c-all-five', '.todo-streak-n'));
  check(/days/i.test(await read('c-all-five', '.todo-streak-l') || ''),
        'and its label is plural, because the plural follows the MARK not the digit',
        await read('c-all-five', '.todo-streak-l'));
});

// ── §5 the prose is legible, and is not monospace ────────────────────────
await run('§5', async () => {
  // `body` is --mono on this site, so a paragraph inherits monospace unless it
  // says otherwise. And .settings-hint -- 0.56rem at 20% alpha -- has buried
  // load-bearing copy here twice; these lines say what the next rung needs and
  // when the day resets.
  const fam = await read('d-partial', '.todo-next', 'fontFamily');
  check(/plex|sans|system-ui/i.test(fam) && !/mono/i.test(fam),
        'the explanatory lines are set in the sans face', fam);
  const size = parseFloat(await read('d-partial', '.todo-next', 'fontSize'));
  check(size >= 11, 'at a readable size', `${size}px`);
  const col = await read('d-partial', '.todo-next', 'color');
  const alpha = parseFloat((col || '').match(/[\d.]+\)$/)?.[0]) || 1;
  check(alpha >= 0.6, 'and at a readable contrast', `alpha ${alpha}`);
});

// ── §6 the nav pill ──────────────────────────────────────────────────────
await run('§6', async () => {
  const shown = await page.evaluate(() => getComputedStyle(document.getElementById('todo-dots')).display);
  check(shown !== 'none', 'the pill shows once a signed-in fan has counts', shown);
  check(await page.evaluate(() => document.getElementById('todo-dots-n').textContent) === '5/5',
        'and reports how many of the five are done');
  check(await page.evaluate(() => document.querySelectorAll('#todo-dots-row i.on').length) === 5,
        'with one lit dot per artist played');
  // A PILL WITH NO DATA MUST HIDE, NOT SHOW FIVE DEAD DOTS, which a fan reads
  // as a score of zero rather than as "not loaded".
  const hid = await page.evaluate(() => {
    _todoData = null; renderTodoDots();
    return getComputedStyle(document.getElementById('todo-dots')).display;
  });
  check(hid === 'none', 'and hides itself when there is no data at all', hid);
});

// ── §7 wiring: signed-in only, and sign-out clears it ────────────────────
await run('§7', () => {
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // Source checks, because the wiring lives in the page's auth callback, which
  // a file:// harness has no session to drive.
  check(/if \(session\?\.user\) \{ refreshDailyTodo\(\); \}/.test(bare),
        'the pill refreshes only for a signed-in fan');
  check(/else \{ _todoData = null; _todoAt = 0; renderTodoDots\(\); renderDailyTodo\(\); \}/.test(bare),
        'and signing out clears it, rather than leaving the last fan\'s score up');
  check((bare.match(/refreshDailyTodo\(/g) || []).length >= 3,
        'both surfaces call one refresh', `${(bare.match(/refreshDailyTodo\(/g) || []).length} references`);
  check(/cache: 'no-store'/.test(bare.slice(bare.indexOf('function loadDailyTodo'), bare.indexOf('function renderTodoDots'))),
        'the fetch is no-store -- a fan ticks a box by playing a song and reloads');
  check(/localResetLabel\(nextDailyResetAt\(\)/.test(bare),
        'the reset is shown in the READER\'s own clock, never a named timezone');
  // COMMENTS STRIPPED FIRST. The stylesheet's own comment explains that these
  // lines are deliberately NOT .settings-hint, so a bare search matches the
  // sentence that documents the fix and reports the fix as the bug -- the trap
  // this repo has hit on a probe, a test anchor and a forbid-list before.
  const css = (src.match(/<style id="todo-css">([\s\S]*?)<\/style>/)?.[1] || '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  check(!/Europe\/|America\/|Asia\//.test(css) && !/settings-hint/.test(css),
        'and the card does not reach for the 0.56rem hint class');
});

// ── §8 tapping a row opens that artist's own streak ──────────────────────
//
// Asked for 2027-01-01. Driven in the BROWSER rather than read out of the
// source, because every way this fails looks right in the file: a handler that
// is wired but whose state is rebuilt away on the next render, a line that is
// present and unreadable, a "+" that never appears on a figure that is a floor.
await run('§8', async () => {
  // A REAL CLICK, then the harness re-shows that state. The page re-renders
  // itself; here the state's id is borrowed back before the handler's own
  // renderDailyTodo() runs, so the toggle lands in _todoOpen and nothing is
  // drawn until showState puts the id back. What is under test is the wiring
  // and the state, not the harness's id borrowing.
  const tap = (id, i) => page.evaluate(([id, i]) => {
    // showState FIRST, because §6 leaves _todoData null to prove the pill hides
    // itself -- and todoToggleRow maps its index through _todoData.members, so
    // a click with no data correctly does nothing. On the real page the data is
    // always loaded when a row is on screen; here the state has to be put back.
    showState(id);
    const el = document.querySelectorAll(`#${id} .todo-row`)[i];
    if (!el) return false;
    el.click();
    showState(id);
    return true;
  }, [id, i]);

  // THE GUARD ITSELF, since the line above depends on it: a tap before the
  // fetch lands must do nothing rather than throw into the click handler.
  check(await page.evaluate(() => {
    const keep = _todoData; _todoData = null;
    let threw = false;
    try { todoToggleRow(2); } catch { threw = true; }
    _todoData = keep;
    return !threw;
  }), 'a tap before the data has loaded does nothing, rather than throwing');

  check(await count('f-rows-open', '.todo-rowstreak') === 2,
        'the rows the fixture opened carry a streak line, the shut ones do not',
        `${await count('f-rows-open', '.todo-rowstreak')} of 5`);

  const first = await read('f-rows-open', '.todo-rowstreak');
  // THE FLOOR MARK. BLACKPINK's run reached the oldest day we looked at, so a
  // bare "186 days" would assert that the day before was a miss. This is the
  // row a fan plays daily, so it is the usual case rather than an edge one.
  check(/186\+ days in a row/.test(first || ''),
        'a run at the edge of the window is marked as a floor, not a count', first);
  check(/BLACKPINK/.test(first || ''),
        'and the line names the artist whose row it is', first);

  const lines = await page.evaluate(() =>
    [...document.querySelectorAll('#f-rows-open .todo-rowstreak')].map(e => e.textContent.trim()));
  check(/Best: 52 days/.test(lines[1] || '') && !/52\+/.test(lines[1] || ''),
        'a best run that did NOT start at the edge stays exact', lines[1]);

  // THE TWO IDLE-ROW SENTENCES, which are different facts: a run that ended,
  // and one that never started. Both on rows with NO play today, because the
  // endpoint computes the tick and the streak from one perDay -- "45 ✓" over
  // "no run yet" is a card it cannot produce, and the first fixture here said
  // exactly that until the render showed it.
  const idle = await page.evaluate(() =>
    [...document.querySelectorAll('#d-partial .todo-rowstreak')].map(e => e.textContent.trim()));
  check(/No run going\. Best: 9 days/.test(idle[0] || ''),
        'an idle row with a past best reports the best, not a zero', idle[0]);
  check(/No LISA run yet/.test(idle[1] || ''),
        'and one that never had a run is told how to start it', idle[1]);
  check(!/Best/.test(idle[1] || ''),
        'without a "best: 0" nobody can read', idle[1]);
  // The coverage note and an open row are different sentences about different
  // things and must both survive on one card.
  check(await count('d-partial', '.todo-note') === 1,
        'and the coverage note still shows beneath them');

  // LEGIBILITY. This is the ANSWER to the tap, so it is the last place for the
  // whisper treatment -- this site has buried load-bearing copy twice, at
  // 0.56rem and 20% opacity.
  const size  = parseFloat(await read('f-rows-open', '.todo-rowstreak', 'fontSize'));
  const alpha = parseFloat((await read('f-rows-open', '.todo-rowstreak', 'color'))
    .match(/rgba?\([^)]*?([\d.]+)\)/)?.[1] ?? '1');
  const fam   = await read('f-rows-open', '.todo-rowstreak', 'fontFamily');
  check(size >= 11, 'the streak line is legible at phone width', `${size}px`);
  check(alpha >= 0.6, 'and is not dimmed below the prose around it', `alpha ${alpha}`);
  check(!/mono/i.test(fam), 'and is not monospace', fam);

  // A ROW IS A CONTROL AND SAYS SO -- otherwise nobody discovers the tap.
  check(await read('f-rows-open', '.todo-row', 'cursor') === 'pointer',
        'a row looks tappable');
  check(await page.evaluate(() =>
          document.querySelector('#c-all-five .todo-row')?.getAttribute('role') === 'button'),
        'and is reachable as a button, not only by mouse');

  // TOGGLING, AND SURVIVING THE RE-RENDER. renderDailyTodo rebuilds its whole
  // innerHTML and runs again on every page show and every 60s refresh, so open
  // state kept inside the markup would close every row the fan had opened at a
  // moment nothing on screen explains.
  // _todoOpen is one set for the whole page, so this state starts with whatever
  // the last fixture left open (BLACKPINK and JENNIE). Tapping JISOO adds a
  // third -- which is the check that the handler maps ITS OWN index to the
  // right member, rather than opening whichever row happens to be first.
  await page.evaluate(() => { _todoOpen.clear(); _todoOpen.add('BLACKPINK'); });
  await tap('c-all-five', 1);
  check(await count('c-all-five', '.todo-rowstreak') === 2,
        'tapping a shut row opens it',
        `${await count('c-all-five', '.todo-rowstreak')}`);
  const opened = await page.evaluate(() =>
    [...document.querySelectorAll('#c-all-five .todo-rowstreak')].map(e => e.textContent.trim()));
  check(/JISOO/.test(opened[1] || ''),
        'and it is the row that was tapped, not the first one', opened[1]);
  await page.evaluate(() => showState('c-all-five'));
  check(await count('c-all-five', '.todo-rowstreak') === 2,
        'and a re-render does not shut it again',
        `${await count('c-all-five', '.todo-rowstreak')}`);
  await tap('c-all-five', 1);
  check(await count('c-all-five', '.todo-rowstreak') === 1,
        'tapping again closes that row, and only that row',
        `${await count('c-all-five', '.todo-rowstreak')}`);

  // THE HINT is the only thing that makes the rows discoverable, and it must
  // not be shown by a deploy that predates `streaks` -- that would advertise a
  // tap whose answer is "not in this response".
  check(await count('b-part-way', '.todo-tap') === 1,
        'a shut card tells the fan the rows are tappable');
  check(await count('a-fresh-day', '.todo-tap') === 0,
        'a payload with no per-artist streaks does NOT advertise the tap');
  // AND ITS ROWS ARE NOT CONTROLS EITHER. Hiding only the hint leaves the rows
  // tappable, and the answer to that tap is a sentence about the fan ("no run
  // yet") for a fact that is about us. One condition drives all three.
  check(await count('a-fresh-day', '.todo-row[role="button"]') === 0,
        'and its rows are not tappable at all',
        `${await count('a-fresh-day', '.todo-row[role="button"]')} of 5`);
  check(await read('a-fresh-day', '.todo-row', 'cursor') !== 'pointer',
        'nor do they look it', await read('a-fresh-day', '.todo-row', 'cursor'));
  check(await count('c-all-five', '.todo-row[role="button"]') === 5,
        'while a card that CAN answer makes every row a control');
  check(await count('f-rows-open', '.todo-tap') === 0,
        'and the hint retires once a row has been opened');

  // EVERY OPEN ROW AGREES WITH ITS OWN TICK, on every state at once. This is
  // the invariant the endpoint guarantees (one perDay behind both), and the
  // cheapest place to catch a fixture -- or a renderer -- that breaks it.
  const disagree = await page.evaluate(() => {
    const bad = [];
    for (const w of document.querySelectorAll('.todo-rowwrap')) {
      const line = w.querySelector('.todo-rowstreak');
      if (!line) continue;
      const ticked = w.querySelector('.todo-row').classList.contains('done');
      const hasRun = /\d[\d,]*\+? days? in a row/.test(line.textContent);
      if (ticked !== hasRun) bad.push(w.querySelector('.todo-name').textContent.trim());
    }
    return bad;
  });
  check(disagree.length === 0,
        'no open row states a streak its own tick contradicts', disagree.join(','));
});

await browser.close();
console.log(`\nchecks: ${checks}`);
console.log(`FAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
