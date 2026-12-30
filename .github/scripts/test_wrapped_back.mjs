// BACK CLOSES THE RECAP STORY AND LEAVES THE READER ON THE RECAP.
//
// Run: node .github/scripts/test_wrapped_back.mjs
//
// The story is a full-screen layer over /recap, not a page of its own. The
// router's popstate handler knows nothing about it, so without the hook under
// test the back gesture walks off the article while the overlay stays up over
// whatever loads next -- and the page stays scroll-locked, because only
// wrCloseStory clears `body.overflow`. On a phone, back IS the close gesture,
// so this is the commonest way out of the story and not an edge case.
//
// Four ways it can be wrong while looking fine:
//
//   1. BACK NAVIGATES. The obvious one, and the thing asked for.
//   2. THE X LEAVES ITS ENTRY BEHIND. Open pushes one history entry; if
//      closing by any other route does not consume it, the reader's next back
//      press is spent on an entry that renders nothing. A page that silently
//      stops going back is worse than one that goes back too far, because
//      nothing on screen changes and the reader just presses harder.
//   3. THE UNWIND ROUTES. wrCloseStory calls history.back() itself, which
//      fires popstate like any other. Routing on it re-runs showPage() --
//      which re-renders the page even when the page is unchanged, SCROLLS TO
//      THE TOP, and on /recap can auto-open the story again, i.e. a close
//      that reopens itself.
//   4. TWO OPENS, TWO ENTRIES. The Recap opens the story by itself a beat
//      after the data lands. A reader's own tap landing after that must not
//      cost a second back press.
//
// The API is mocked: this is about the page.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const day = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);
const DAILY = [];
for (let i = 0; i < 20; i++) DAILY.push({ day: day(i), plays: 1000 + i });

const SONGS = [
  { id: 'jump', plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
  { id: 'go', plays: 30000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
  { id: 'shutdown', plays: 21000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 182.6 },
  { id: 'ddududu', plays: 9000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 78.2 },
];
const ART = (n) => `https://img.test/${n}.jpg`;
const MEMBERS = ['BLACKPINK', 'ROSÉ', 'JISOO', 'LISA', 'JENNIE']
  .map((name, i) => ({ name, streams: 8000 - i * 900, art: ART('face' + i) }));
const ALBUMS = ['BORN PINK', 'DEADLINE', 'THE ALBUM', 'rosie', 'Alter Ego', 'ME']
  .map((album, i) => ({ album, streams: 9000 - i * 500, art: ART('album' + i) }));

const MOCK = {
  albums: ALBUMS,
  artists: { members: MEMBERS, totals: { all: { complete: 1 } } },
  scope: 'community',
  window: { from: '2026-06-30', to: day(19), daysWithPlays: 20 },
  totalPlays: 1234567,
  fans: 213,
  daily: DAILY,
  busiestDay: { day: day(5), plays: 90000 },
  songs: SONGS,
  goal: { daysReached: 2, days: [day(3), day(5)], bar: 15000, note: '' },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

const vercel = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8'));
const spaPaths = new Set(vercel.rewrites.map(r => r.source).filter(s => !s.includes(':')));

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/api/artwork') {
    const q = new URL('http://x' + req.url).searchParams;
    if (q.get('preview')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ preview: {}, missing: [] }));
    }
    const art = {};
    for (const id of (q.get('ids') || '').split(',').filter(Boolean)) art[id] = ART('track-' + id);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ art, missing: [] }));
  }
  if (p === '/api/playlist') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: 'testplaylistid', day: 9, url: 'https://open.spotify.com/playlist/testplaylistid' }));
  }
  if (p === '/api/wrapped') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(MOCK));
  }
  const file = p === '/' ? '/index.html' : spaPaths.has(p) ? '/index.html' : p;
  try {
    const b = await readFile(ROOT + file);
    const e = file.split('.').pop();
    res.writeHead(200, { 'content-type': {
      html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json',
      svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
      mp4: 'video/mp4', woff2: 'font/woff2',
    }[e] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

let fails = 0;
const ok = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// serviceWorkers BLOCKED: index.html reloads itself on controllerchange a
// second or two after load, which destroys the evaluation context mid-check --
// the harness then dies with a Node stack and NO 'FAIL' line, and anything
// counting failures reads the crash as a pass.
const browser = await chromium.launch();

// ARRIVE FROM ANOTHER PAGE, which is what makes "did back leave /recap?" a
// question with two possible answers. A test whose first entry is /recap can
// only ever go back to about:blank, so every check about leaving would pass
// for a reason that is the harness's.
async function arrive() {
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges']));
    } catch {}
  });
  await page.goto(base + '/streams', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 30000 });
  await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.wrOpenStory === 'function', null, { timeout: 30000 });
  // READ AS A BARE IDENTIFIER, NOT OFF `window`: these are top-level `let`s in
  // a classic script, so they are in the global LEXICAL scope and never
  // properties of window.
  await page.waitForFunction(() => typeof _wrData !== 'undefined' && !!_wrData, null, { timeout: 30000 });
  // The page opens the story by itself a beat after the data lands. That IS
  // the case under test, so it is waited out rather than pre-empted.
  await page.waitForTimeout(2600);
  // ONE REAL TAP, because a reader has always made one by the time they reach
  // for back -- the story only advances by tapping. It is also what gives the
  // document user activation, without which the entry the open pushes is one
  // Chrome's back GESTURE skips (see wrStoryPushEntry). Section 5 is the case
  // where that tap has NOT happened yet.
  await page.mouse.click(215, 500);
  await page.waitForTimeout(250);
  return page;
}

const state = (page) => page.evaluate(() => ({
  open: document.getElementById('wr-story')?.style.display === 'flex',
  path: location.pathname,
  recapActive: !!document.getElementById('page-wrapped')?.classList.contains('active'),
  locked: document.body.style.overflow === 'hidden',
  scrollY: Math.round(window.scrollY),
}));

console.log('\n1. Back takes the layer off and leaves the reader on the Recap');
{
  const page = await arrive();
  const before = await state(page);
  check(before.open, 'precondition: the story opened by itself');
  check(before.path === '/recap', 'precondition: we are on the Recap', before.path);

  await page.goBack();
  await page.waitForTimeout(700);
  const after = await state(page);
  check(!after.open, 'back closes the story');
  check(after.path === '/recap', 'and stays on /recap', after.path);
  check(after.recapActive, 'with the Recap page still the one showing');
  // ONLY wrCloseStory CLEARS THIS. A back that routed instead would leave the
  // article behind the overlay permanently unscrollable.
  check(!after.locked, 'and the page scrolls again');

  // IT MUST NOT REOPEN. showPage() re-runs its whole body even when the page
  // is unchanged, so a route on this pop can auto-open the story again -- a
  // close that undoes itself a second later, which from the sofa looks like
  // back doing nothing at all.
  await page.waitForTimeout(2600);
  check(!(await state(page)).open, 'and it does not open itself again');
  await page.close();
}

console.log('\n2. Closing with the X costs no extra back press');
{
  const page = await arrive();
  check((await state(page)).open, 'precondition: the story is open');
  await page.click('.wr-story-x');
  await page.waitForTimeout(700);
  const closed = await state(page);
  check(!closed.open, 'the X closes it');
  check(closed.path === '/recap', 'and leaves us on the Recap', closed.path);

  // ONE press, not two: the entry the open pushed has to have been consumed.
  await page.goBack();
  await page.waitForTimeout(900);
  const gone = await state(page);
  check(gone.path !== '/recap', 'and one back press then really leaves the page', gone.path);
  await page.close();
}

console.log('\n3. The unwind does not re-render the page underneath');
{
  // wrCloseStory calls history.back() itself, and that pop fires like any
  // other -- so without the self-pop guard the router handles it and re-runs
  // showPage() on a page that did not change: a re-render, a scroll to the
  // top, and on /recap a chance to auto-open the story again.
  //
  // THE WITNESS IS showPage ITSELF, NOT THE SCROLL POSITION, and the first
  // version of this section used the scroll and caught NOTHING. Both history
  // entries carry the same URL, so when the pop lands the browser restores
  // the scroll it had at that entry -- 206 either way, after showPage had
  // already set it to 0. A side effect that something else quietly undoes is
  // not evidence. Wrapping the real function is: top-level declarations in a
  // classic script are properties of window, so the router's bare
  // `showPage(...)` resolves through the wrapper.
  const page = await arrive();
  await page.evaluate(() => wrCloseStory());
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    window.__routes = [];
    const real = window.showPage;
    window.showPage = function (...a) { window.__routes.push(a[0]); return real.apply(this, a); };
  });
  // The wrapper has to be real: if the assignment did not take, __routes stays
  // empty for ever and every check below passes against anything.
  await page.evaluate(() => { showPage('wrapped', { replace: true }); });
  check((await page.evaluate(() => window.__routes.length)) === 1,
        'precondition: the route counter really counts routes');
  await page.evaluate(() => { window.__routes.length = 0; });

  await page.evaluate(() => window.scrollTo(0, 1200));
  await page.waitForTimeout(300);
  const parked = (await state(page)).scrollY;
  check(parked > 100, 'precondition: the Recap is long enough to scroll at all', parked);

  await page.evaluate(() => wrOpenStory('community'));
  await page.waitForTimeout(600);
  check((await state(page)).open, 'precondition: reopened');
  await page.evaluate(() => wrCloseStory());
  await page.waitForTimeout(900);
  const routes = await page.evaluate(() => window.__routes.slice());
  check(routes.length === 0, 'closing the story routes nowhere', JSON.stringify(routes));
  const back = await state(page);
  check(back.scrollY > 100, 'and the reader is still where they were',
        `${parked} -> ${back.scrollY}`);
  check(back.path === '/recap', 'and on the Recap', back.path);
  await page.close();
}

console.log('\n4. Opening twice pushes one entry, not two');
{
  // The auto-open has already fired by the time arrive() returns. A reader's
  // own tap landing after it must not cost a second back press -- and the
  // race between the two is real, not hypothetical: it is the same re-entry
  // that already cost two checks in the wall suite.
  const page = await arrive();
  check((await state(page)).open, 'precondition: open once, automatically');
  await page.evaluate(() => wrOpenStory('community'));
  await page.waitForTimeout(400);
  check((await state(page)).open, 'and opened again on top of itself');

  await page.goBack();
  await page.waitForTimeout(700);
  const one = await state(page);
  check(!one.open && one.path === '/recap', 'one back closes it', one.path);
  await page.goBack();
  await page.waitForTimeout(900);
  const two = await state(page);
  check(two.path !== '/recap', 'and the next back leaves the page', two.path);
  await page.close();
}

console.log('\n5. The entry waits for a touch, because an untouched one is skipped');
{
  // THE LIVE REPORT, AND NO goBack() CAN SEE IT. Chrome marks a pushState
  // entry made with no user activation "skip on back-forward UI": the back
  // GESTURE jumps past it while a programmatic history.back() steps onto it
  // happily. So the harness said this worked and a phone said it did not.
  //
  // A cold load of /recap auto-opens the story before anyone has touched the
  // document, which is exactly that case. Pushing an entry there is worse
  // than pushing none -- the flag would claim an entry the gesture ignores,
  // and the X would then spend a history.back() on it. So the push waits.
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges']));
    } catch {}
    // THE SIGNAL IS STUBBED, AND THAT IS THE POINT OF THIS SECTION.
    // A real phone reaching /recap from a tab has no TRANSIENT activation by
    // the time the auto-open fires a second later, so Chrome flags the entry.
    // Playwright cannot produce that state: both page.goto() and an in-page
    // nav arrive with activation granted, `isActive` included -- which is
    // exactly why the harness passed while the phone did not. So this drives
    // OUR branch directly and says so, rather than pretending to reproduce
    // the engine. `hasBeenActive` stays true on purpose: reading that one
    // instead is the bug this section exists to pin.
    try {
      Object.defineProperty(navigator, 'userActivation', {
        configurable: true,
        get: () => ({ isActive: false, hasBeenActive: true }),
      });
    } catch {}
  });
  await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.wrOpenStory === 'function', null, { timeout: 30000 });
  await page.waitForFunction(() => typeof _wrData !== 'undefined' && !!_wrData, null, { timeout: 30000 });
  await page.waitForTimeout(2600);

  const cold = await page.evaluate(() => ({
    open: document.getElementById('wr-story')?.style.display === 'flex',
    activated: navigator.userActivation ? navigator.userActivation.isActive : 'unsupported',
    pushed: _wrPushedHistory,
  }));
  check(cold.open, 'precondition: the story auto-opened on a cold load');
  // If the engine ever stops reporting activation this check is meaningless
  // rather than failing, so it is asserted rather than assumed.
  check(cold.activated === false, 'precondition: the stub reports no transient activation', String(cold.activated));
  check(!cold.pushed, 'no entry is pushed while the gesture would skip it');

  await page.mouse.click(215, 500);
  await page.waitForTimeout(300);
  const warm = await page.evaluate(() => ({
    open: document.getElementById('wr-story')?.style.display === 'flex',
    pushed: _wrPushedHistory,
  }));
  check(warm.open, 'the story is still open after the first tap');
  check(warm.pushed, 'and the first touch pushes the entry');

  // And it still behaves: that entry is a real one, so back consumes it.
  await page.goBack();
  await page.waitForTimeout(700);
  const after = await page.evaluate(() => ({
    open: document.getElementById('wr-story')?.style.display === 'flex',
    path: location.pathname,
    locked: document.body.style.overflow === 'hidden',
  }));
  check(!after.open, 'back then closes the story');
  check(after.path === '/recap', 'and leaves the reader on the Recap', after.path);
  check(!after.locked, 'and the page scrolls again');
  await page.close();
}

console.log('\n6. With no entry of ours, back still leaves the reader on the Recap');
{
  // THE SAME-DOCUMENT HALF OF THE REPORT. If the reader reached /recap by
  // tapping a link in the site (so the previous entry is this document's) and
  // swiped back before touching the story, there is no entry of ours to
  // consume: the pop lands on the page BEFORE the Recap. The handler closes
  // the story and puts the URL back, so the reader stays where they were
  // looking. Without that they get the Recap's content under the badges URL.
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges']));
    } catch {}
    try {
      Object.defineProperty(navigator, 'userActivation', {
        configurable: true, get: () => ({ isActive: false, hasBeenActive: true }),
      });
    } catch {}
  });
  await page.goto(base + '/badges', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  // IN PAGE, so the entry behind the Recap belongs to this document and the
  // pop fires popstate instead of tearing the document down.
  await page.evaluate(() => showPage('wrapped'));
  await page.waitForFunction(() => typeof _wrData !== 'undefined' && !!_wrData, null, { timeout: 30000 });
  await page.waitForTimeout(2600);
  const before = await page.evaluate(() => ({
    open: document.getElementById('wr-story')?.style.display === 'flex',
    pushed: _wrPushedHistory, path: location.pathname,
  }));
  check(before.open, 'precondition: the story is open');
  check(!before.pushed, 'precondition: untouched, so no entry of ours', String(before.pushed));
  check(before.path === '/recap', 'precondition: on the Recap', before.path);

  await page.goBack();
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => ({
    open: document.getElementById('wr-story')?.style.display === 'flex',
    path: location.pathname,
    recapActive: !!document.getElementById('page-wrapped')?.classList.contains('active'),
    locked: document.body.style.overflow === 'hidden',
  }));
  check(!after.open, 'back closes the story');
  check(after.path === '/recap', 'and the URL is put back to the Recap', after.path);
  check(after.recapActive, 'with the Recap still the page showing');
  check(!after.locked, 'and the page scrolls again');
  await page.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
