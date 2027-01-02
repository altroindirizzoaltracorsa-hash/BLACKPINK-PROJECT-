/*
 * Render the Daily Five card and the nav pill, so they can be LOOKED AT.
 *
 *   node .github/scripts/render_daily_todo.mjs
 *
 * WHY THIS EXISTS: every layout fault this project has shipped was invisible in
 * the source and obvious in the picture -- a credit printed through a figure, a
 * clock that read as a second line of the title, load-bearing copy at 0.56rem.
 * A string check cannot see any of those.
 *
 * It lifts the REAL renderDailyTodo and the REAL stylesheet out of index.html
 * rather than restating either, so what is on screen is what ships. The page's
 * own auth is not fought: `sb` is a module-level const and `_todoData` a
 * script-scoped `let`, so neither is reachable from page.evaluate -- the
 * function is given its data directly instead.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from './_playwright.mjs';

export const STATES_DEFAULT = null; // see STATES below
const html = readFileSync('index.html', 'utf8');
const OUT = '/tmp/claude-0/s/396756838751/scratchpad/todo-render';
mkdirSync(OUT, { recursive: true });

// The real stylesheet.
const css = html.match(/<style id="todo-css">([\s\S]*?)<\/style>/)?.[1];
if (!css) { console.error('FAIL: <style id="todo-css"> not found'); process.exit(1); }

// The real renderer, from `function renderDailyTodo` to its closing brace.
const start = html.indexOf('function renderDailyTodo()');
if (start < 0) { console.error('FAIL: renderDailyTodo not found'); process.exit(1); }
let depth = 0, end = -1;
for (let i = html.indexOf('{', start); i < html.length; i++) {
  if (html[i] === '{') depth++;
  else if (html[i] === '}' && --depth === 0) { end = i + 1; break; }
}
const fn = html.slice(start, end);

/*
 * THE HELPERS THE ROWS CALL, lifted the same way rather than restated.
 * renderDailyTodo reads `_todoOpen` and calls todoStreakLine/todoStreakFig, so
 * a harness that stubbed them would be rendering a card nobody ships -- which
 * is the whole thing this file exists not to do. A missing one is fatal here
 * rather than silently absent: an undefined function throws inside the
 * renderer, every state comes out empty, and the precondition below would be
 * the only thing that noticed.
 */
const lift = (sig) => {
  const i = html.indexOf(sig);
  if (i < 0) { console.error(`FAIL: ${sig} not found in index.html`); process.exit(1); }
  let d2 = 0;
  for (let j = html.indexOf('{', i); j < html.length; j++) {
    if (html[j] === '{') d2++;
    else if (html[j] === '}' && --d2 === 0) return html.slice(i, j + 1);
  }
  console.error(`FAIL: ${sig} never closed`); process.exit(1);
};
const helpers = [
  'function todoStreakFig(',
  'function todoStreakLine(',
  'function todoToggleRow(',
].map(lift).join('\n');
// Same for the pill, so both are the shipped code.
const dstart = html.indexOf('function renderTodoDots()');
depth = 0; let dend = -1;
for (let i = html.indexOf('{', dstart); i < html.length; i++) {
  if (html[i] === '{') depth++;
  else if (html[i] === '}' && --depth === 0) { dend = i + 1; break; }
}
const dotsFn = html.slice(dstart, dend);

const STATES = {
  'a-fresh-day':  { counts: { BLACKPINK: 0, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 }, min: 0,
                    streak: { current: 12, best: 30 }, partial: false },
  'b-part-way':   { counts: { BLACKPINK: 14, JISOO: 6, JENNIE: 3, 'ROSÉ': 1, LISA: 9 }, min: 1,
                    streak: { current: 3, best: 30 }, partial: false },
  'c-all-five':   { counts: { BLACKPINK: 212, JISOO: 64, JENNIE: 41, 'ROSÉ': 22, LISA: 88 }, min: 22,
                    // A FAN ON THEIR FIRST DAY: the run is 1 and it already
                    // reaches the oldest day we hold, so it is a floor. This is
                    // the only shape that drives the plural rule -- "1+ day"
                    // claims the exactness the + exists to deny -- and without
                    // it that branch is never rendered by any fixture.
                    streak: { current: 1, best: 1, atEdge: true, bestAtEdge: true }, partial: false },
  // The long-name + partial-coverage case: the widest member string the card
  // can hold, next to the note a Last.fm-only fan sees.
  'd-partial':    { counts: { BLACKPINK: 1203, JISOO: 0, JENNIE: 7, 'ROSÉ': 2, LISA: 0 }, min: 0,
                    // A BEST RUN THAT IS A FLOOR WHILE THE CURRENT ONE IS
                    // EXACT. Without this pair no fixture ever renders the
                    // "Your best run" line as a floor (it is drawn only when
                    // best > current), so the mark could be removed from it and
                    // nothing would fail -- and it also drives the two flags
                    // apart, which a fixture with both true cannot.
                    streak: { current: 0, best: 8, atEdge: false, bestAtEdge: true }, partial: true,
                    // The two idle-row sentences, side by side: a member with a
                    // past best, and one who has never had a run. Opening
                    // either on a TICKED row would state something the endpoint
                    // cannot -- the tick and the streak come off one perDay.
                    open: ['JISOO', 'LISA'] },
  // A Stats.fm fan whose window hit the 100-distinct-song cap: full coverage,
  // so NOT the partial note, but the figures are a floor and the card has to
  // say so. Two different sentences that must never both appear.
  'e-truncated':  { counts: { BLACKPINK: 46, JISOO: 12, JENNIE: 3, 'ROSÉ': 0, LISA: 5 }, min: 0,
                    streak: { current: 4, best: 11 }, partial: false, truncated: true,
                    open: ['ROSÉ'] },
  // ROWS OPENED, which is the only way the per-artist streaks are ever on
  // screen -- a render of five shut rows says nothing about the thing that was
  // built. Three at once, each a different sentence: a run at the edge of what
  // we looked at, one with a bigger best behind it, and a member with no run.
  'f-rows-open':  { counts: { BLACKPINK: 1071, JISOO: 51, JENNIE: 42, 'ROSÉ': 54, LISA: 45 }, min: 42,
                    streak: { current: 186, best: 186, atEdge: true, bestAtEdge: true }, partial: false,
                    open: ['BLACKPINK', 'JENNIE'] },
};

/*
 * PER-ARTIST STREAKS, ONE SET PER STATE AND CONSISTENT WITH ITS OWN COUNTS.
 *
 * The endpoint derives the tick and the streak from ONE perDay, so a row
 * reading "45 plays ✓" above "no run yet" is a card it cannot produce. A shared
 * table did produce one, and the render is what showed it: a fixture that
 * states something impossible teaches the wrong thing to whoever looks at the
 * picture, and lets a test assert a sentence the product never shows.
 *
 * So: played today => current >= 1, and nothing played today => current 0.
 * Within that they are deliberately different, because each sentence on the
 * card is a different branch -- a run at the edge of what we looked at (the
 * usual case for the artist a fan plays daily), a run with a bigger best
 * behind it, a member idle today with a past best, and one who has never had a
 * run at all.
 */
const E = (current, best, atEdge = false, bestAtEdge = false) =>
  ({ current, best, atEdge, bestAtEdge });
const STREAKS = {
  // every member played today
  'f-rows-open': { BLACKPINK: E(186, 186, true, true), JISOO: E(41, 52), JENNIE: E(1, 52),
                   'ROSÉ': E(12, 12), LISA: E(3, 19) },
  // ROSÉ idle today, with a past best
  'e-truncated': { BLACKPINK: E(7, 30), JISOO: E(7, 30), JENNIE: E(7, 30),
                   'ROSÉ': E(0, 17), LISA: E(7, 30) },
  // JISOO and LISA idle today: one has a best behind her, one never has
  'd-partial':   { BLACKPINK: E(62, 62, true, true), JISOO: E(0, 9), JENNIE: E(2, 14),
                   'ROSÉ': E(2, 14), LISA: E(0, 0) },
  'b-part-way':  { BLACKPINK: E(3, 30), JISOO: E(3, 30), JENNIE: E(3, 30),
                   'ROSÉ': E(3, 30), LISA: E(3, 30) },
  'c-all-five':  { BLACKPINK: E(1, 1), JISOO: E(1, 1), JENNIE: E(1, 1),
                   'ROSÉ': E(1, 1), LISA: E(1, 1) },
  // 'a-fresh-day' deliberately has NONE: a deploy that predates the field must
  // not advertise a tap it cannot answer, and only a fixture can produce that.
};

const page = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;600&display=swap">
<style>
  :root{--pink:#FF0066;--white:#F5F0F0;--muted:rgba(245,240,240,0.45);
        --border:rgba(255,0,102,0.18);--mono:'DM Mono',monospace;
        --display:'Bebas Neue',sans-serif;--sans:'IBM Plex Sans',system-ui,sans-serif}
  body{background:#0a0408;font-family:var(--mono);margin:0;padding:18px;color:var(--white)}
  .lbl{font-family:var(--sans);font-size:11px;color:#888;margin:20px 0 6px;letter-spacing:.1em;text-transform:uppercase}
  nav{display:flex;justify-content:flex-end;padding:8px 0 14px;border-bottom:1px solid var(--border);margin-bottom:8px}
${css}
</style></head><body>
<div class="lbl">nav pill — 3 of 5, then all five</div>
<nav><a id="todo-dots" class="todo-dots"><span class="todo-dots-row" id="todo-dots-row"></span><span class="todo-dots-n" id="todo-dots-n"></span></a></nav>
<nav><a id="todo-dots2" class="todo-dots all"><span class="todo-dots-row"><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i></span><span class="todo-dots-n">5/5</span></a></nav>
${Object.keys(STATES).map(k => `<div class="lbl">${k}</div><div class="todo-card" id="${k}"></div>`).join('\n')}
<script>
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function nextDailyResetAt(){return new Date()}
function localResetLabel(){return '1:00 AM'}
let _todoData=null;
const _todoOpen = new Set();
${helpers}
${fn}
${dotsFn}
const STATES=${JSON.stringify(STATES)};
const STREAKS=${JSON.stringify(STREAKS)};
const MEMBERS=['BLACKPINK','JISOO','JENNIE','ROSÉ','LISA'], TIERS=[1,5,10,20,40,60];
// renderDailyTodo targets #daily-todo, so each state borrows that id in turn.
// Exposed rather than inlined in a loop so a test can re-show ONE state after
// clicking a row: the real page re-renders itself, and here the id is borrowed
// back before the handler's own renderDailyTodo() runs.
function showState(k) {
  const v = STATES[k];
  _todoData={members:MEMBERS,tiers:TIERS,counts:v.counts,min:v.min,streak:v.streak,
             streaks: STREAKS[k],
             coverage:{campaign:true,nonCampaign:v.partial?[]:['extension'],
                       partial:v.partial,truncated:!!v.truncated}};
  const target=document.getElementById(k); target.id='daily-todo';
  renderDailyTodo(); target.id=k;
}
for (const k of Object.keys(STATES)) {
  _todoOpen.clear(); for (const m of (STATES[k].open || [])) _todoOpen.add(m);
  showState(k);
}
_todoData={members:MEMBERS,tiers:TIERS,counts:STATES['b-part-way'].counts,min:1,
           streak:{current:3,best:30},coverage:{partial:false}};
renderTodoDots();
</script></body></html>`;

export { page as HARNESS_HTML, OUT };

// Only take pictures when run directly; the test imports the harness instead.
if (process.argv[1] && process.argv[1].endsWith('render_daily_todo.mjs')) {
writeFileSync(`${OUT}/harness.html`, page);
const browser = await chromium.launch();
for (const [w, tag] of [[430, 'phone'], [960, 'wide']]) {
  const p = await browser.newContext({ viewport: { width: w, height: 1400 }, deviceScaleFactor: 2 });
  const pg = await p.newPage();
  await pg.goto(`file://${OUT}/harness.html`);
  await pg.waitForFunction(() => document.fonts.status === 'loaded', { timeout: 8000 }).catch(() => {});
  await pg.waitForTimeout(400);
  // Did the real renderer actually run? An empty card screenshots as a thin
  // line and reads as a styling problem rather than as a dead function.
  const filled = await pg.evaluate(() => document.getElementById('c-all-five')?.innerHTML.length || 0);
  if (filled < 200) { console.error(`FAIL: the card rendered empty at ${w}px (${filled} bytes)`); process.exit(1); }
  await pg.screenshot({ path: `${OUT}/todo-${tag}.png`, fullPage: true });
  console.log(`rendered ${tag} (${w}px) -> ${OUT}/todo-${tag}.png`);
  await p.close();
}
await browser.close();
}
