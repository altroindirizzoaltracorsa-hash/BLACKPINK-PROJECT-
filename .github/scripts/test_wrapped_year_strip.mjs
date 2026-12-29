// The Recap story's year strip, in a real browser.
//
// Run: node .github/scripts/test_wrapped_year_strip.mjs
//
// WHAT THIS GUARDS, and why none of it is visible in the source.
//
// The strip is one chart held on screen for the whole story that individual
// slides POINT INTO: "the loudest day" flares one cell, "we hit the goal N
// days" flares those N. Everything that can go wrong with that is a claim
// about WHICH CELL, and a wrong cell looks exactly as convincing as a right
// one -- there is no error, no gap, nothing in any log. A reader cannot tell
// a flare on the 8th of October from a flare on the 7th, which is precisely
// why it has to be asserted rather than looked at.
//
// Four failure modes, all pinned below:
//
//   1. NOT CALENDAR-TRUE. wrDrawChart filters out days with no plays, because
//      for "what shape was the year" a quiet stretch is dead space. Reusing
//      that here closes every gap and slides the later days leftward, so the
//      cell a slide lights is no longer where that date falls. The fixture
//      therefore carries a DELIBERATE NINE-DAY GAP: its calendar span is 40
//      days and only 31 of them have plays, so the two numbers cannot be
//      confused for one another. The existing test_wrapped_page fixture has
//      no gap at all and could never have caught this.
//
//   2. A DATE WITH NO CELL NUDGED TO A NEIGHBOUR instead of dropped. The goal
//      history filters on the campaign window, which can begin before the
//      first day that carried a play -- so a goal date outside the strip is a
//      production case, not a contrived one. Snapping it to the nearest cell
//      would put a confident flare on a day that is not the day.
//
//   3. A FLARE LEFT LIT UNDER THE NEXT SLIDE. wrYearMark runs on every slide
//      precisely so a slide with nothing to point at clears the last one's
//      marks. Skip that and "the loudest day" stays lit under a figure it has
//      nothing to do with -- the most plausible-looking wrong picture of all.
//
//   4. A STRIP DRAWN WITH NOTHING IN IT. One cell is a dot, and a dot that
//      looks like a chart is worse than no chart, so under two days it must
//      not render at all rather than render empty.
//
// The API is mocked: this is about the page.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const day = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);

// 40 calendar days from 2026-10-01. Days 12..20 inclusive are ABSENT from the
// series -- not zero-valued, absent, which is how the API really reports a day
// with no rows. So: span 40, play-days 31. Those two numbers being different
// is the whole point of the fixture.
const GAP = new Set([12, 13, 14, 15, 16, 17, 18, 19, 20]);
const SPAN = 40, PLAY_DAYS = SPAN - GAP.size;
const DAILY = [];
for (let i = 0; i < SPAN; i++) {
  if (GAP.has(i)) continue;
  DAILY.push({ day: day(i), plays: i === 30 ? 90000 : 1000 + i });
}

const LOUD = day(30);                 // the one cell "the loudest day" must light
const GOAL_IN = day(5);               // in range, must light
const GOAL_OUT = '2026-07-04';        // before the first day with plays: must light NOTHING

const SONGS = [
  { id: 'jump', plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
  { id: 'go', plays: 30000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
  { id: 'shutdown', plays: 21000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 182.6 },
  { id: 'ddududu', plays: 9000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 78.2 },
];

const MOCK_COMMUNITY = {
  scope: 'community',
  window: { from: '2026-06-30', to: day(SPAN - 1), daysWithPlays: PLAY_DAYS },
  totalPlays: 1234567,
  fans: 213,
  daily: DAILY,
  busiestDay: { day: LOUD, plays: 90000 },
  songs: SONGS,
  goal: { daysReached: 2, days: [GOAL_OUT, GOAL_IN], bar: 15000, note: '' },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

// THE REAL SHAPE: everything about the fan sits under `you`, and the window
// sits at the top level. Built flat first, which is the obvious guess, and the
// story then had no slides at all -- so this fixture is the thing that showed
// the strip was being handed the community key in the personal story.
const MOCK_PERSONAL = {
  scope: 'personal',
  window: MOCK_COMMUNITY.window,
  you: {
    plays: 4321,
    daysActive: PLAY_DAYS,
    longestStreak: 12,
    firstDay: DAILY[0].day,
    bestDay: { day: LOUD, plays: 90000 },
    daily: DAILY,
    songs: SONGS,
    shareOfCommunity: 0.0035,
  },
  community: {
    totalPlays: MOCK_COMMUNITY.totalPlays,
    fans: MOCK_COMMUNITY.fans,
    songs: SONGS,
    busiestDay: MOCK_COMMUNITY.busiestDay,
    goal: MOCK_COMMUNITY.goal,
  },
  votes: [], badges: [], leaderboard: { daily: null, weekly: null, periods: 0, byBoard: [], ok: false },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

// A one-day series, for the "do not draw a dot" case. Served when the request
// asks for it, so both shapes are exercised against the same page.
const THIN_BODY = { ...MOCK_COMMUNITY, daily: [{ day: day(0), plays: 10 }], busiestDay: null };

const vercel = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8'));
const spaPaths = new Set(vercel.rewrites.map(r => r.source).filter(s => !s.includes(':')));

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/api/artwork') {
    const ids = (new URL('http://x' + req.url).searchParams.get('ids') || '').split(',').filter(Boolean);
    const px = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP8z8DAxIAEmJAYAB8gATsbfxH3AAAAAElFTkSuQmCC';
    const art = {};
    for (const id of ids) art[id] = 'data:image/png;base64,' + px;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ art, missing: [] }));
  }
  if (p === '/api/playlist') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: 'testplaylistid', day: 9, url: 'https://open.spotify.com/playlist/testplaylistid' }));
  }
  if (p === '/api/wrapped') {
    const personal = /[?&]appUserId=/.test(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(personal ? MOCK_PERSONAL : MOCK_COMMUNITY));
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

// serviceWorkers BLOCKED. index.html reloads itself on the service worker's
// controllerchange a second or two after load, which destroys the evaluation
// context mid-check -- the harness then dies with a Node stack and NO 'FAIL'
// line, and anything counting failures reads the crash as a pass.
const browser = await chromium.launch();

// Signed in, for the personal story only. `_wrYouData` is fetched only when
// the page has a user, so without this wrOpenStory('you') returns on its first
// line and section 5 measures a story that never opened -- which reads as
// "the slide does not exist" rather than as "the fixture is signed out".
// Applied per page, never suite-wide: signing the whole suite in would change
// every other section's starting state.
const SIGNED_IN_STUB = () => {
  try {
    localStorage.setItem('bu_tutorial_seen', '1');
    localStorage.setItem('bu_vma_guide_seen', '1');
  } catch (e) {}
  const q = () => {
    const o = {};
    for (const k of ['select', 'insert', 'upsert', 'update', 'delete', 'eq', 'neq',
                     'in', 'is', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'order',
                     'limit', 'range', 'contains', 'single', 'maybeSingle', 'filter',
                     'or', 'match', 'returns']) o[k] = () => o;
    o.then = (res) => res({ data: [], error: null });
    return o;
  };
  window.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'fixture-uid' } } } }),
        getUser: async () => ({ data: { user: { id: 'fixture-uid' } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({}),
        signInWithOtp: async () => ({}),
      },
      from: () => q(),
      rpc: () => q(),
      channel: () => ({ on() { return this; }, subscribe() { return this; } }),
      removeChannel: () => {},
    }),
  };
};

async function openStory(scope, { thin = false } = {}) {
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',   // west of UTC: a zone bug shifts every flare by one
    serviceWorkers: 'block',
  });
  if (scope === 'you') await page.addInitScript(SIGNED_IN_STUB);
  await page.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges'])); } catch {}
  });
  // SCOPED TO THE ONE ENDPOINT. A broad page.route('**') aborts the main
  // document too and leaves a near-empty body on which every check but the
  // precondition passes -- a trap this repo has already paid for once. The
  // page's own fetch carries none of our query string, so a thin payload
  // cannot be requested by putting a flag on the page URL.
  if (thin) {
    await page.route('**/api/wrapped*', (r) => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(THIN_BODY),
    }));
  }
  await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.wrOpenStory === 'function', null, { timeout: 30000 });
  // Wait for the payload rather than sleeping: the fetch goes through the
  // page's own loader and a fixed wait is the repo's own recorded mistake.
  //
  // READ AS A BARE IDENTIFIER, NOT OFF `window`. These are top-level `let`s in
  // a classic script, so they live in the global LEXICAL scope and are not
  // properties of window -- `window._wrData` is undefined for ever, and the
  // wait times out against a page that loaded perfectly. (The functions are
  // declarations, so those really are on window; the two look alike and are
  // not.)
  await page.waitForFunction(
    (want) => want === 'you'
      ? (typeof _wrYouData !== 'undefined' && !!_wrYouData)
      : (typeof _wrData !== 'undefined' && !!_wrData),
    scope, { timeout: 30000 });
  await page.evaluate((s) => wrOpenStory(s), scope);
  return page;
}

// Reads the strip's state. Returns cell count, which days are lit, and the
// floor heights, all from the DOM the reader actually gets.
const readStrip = (page) => page.evaluate(() => {
  const el = document.getElementById('wr-year');
  const svg = el && el.querySelector('svg');
  // DAY CELLS ONLY. The axis line is a <rect> as well, and counting it would
  // shift every index here by one -- which would not fail loudly, it would
  // quietly agree with a code path that had made the same mistake.
  const rects = svg ? [...svg.querySelectorAll('rect:not(.wr-year-base)')] : [];
  const base = svg ? svg.querySelectorAll('rect.wr-year-base').length : 0;
  const vb = svg ? svg.getAttribute('viewBox') : null;
  return {
    present: !!svg,
    on: el ? el.classList.contains('wr-year-on') : false,
    lit: el ? el.classList.contains('wr-year-lit') : false,
    tall: el ? el.classList.contains('tall') : false,
    // THE RENDERED HEIGHT, not only the class. The class is the decision and
    // this is whether the decision reached the screen: rename or delete
    // `.wr-year.tall svg` and every class check below still passes over a
    // slide that is as empty as it was before any of this.
    px: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
    cells: rects.length,
    base,
    viewBox: vb,
    litIdx: rects.map((r, i) => r.classList.contains('on') ? i : -1).filter(i => i >= 0),
    // STRICTLY ABOVE ZERO. A zero-height rect is an omission with a
    // placeholder in it -- it occupies the right index and draws nothing, so
    // the gap is invisible to a reader while every count here still adds up.
    // Counting `h <= 1` let exactly that through as a passing mutation.
    floors: rects.map(r => +r.getAttribute('height')).filter(h => h > 0 && h <= 1.5).length,
    minH: Math.min(...rects.map(r => +r.getAttribute('height'))),
    kicker: ((typeof _wrSlides !== 'undefined' && _wrSlides[_wrAt]) || {}).kicker || '',
  };
});

const gotoKicker = (page, k) => page.evaluate((kk) => {
  const list = typeof _wrSlides !== 'undefined' ? _wrSlides : [];
  const i = list.findIndex(s => (s.kicker || '').toLowerCase().includes(kk.toLowerCase()));
  if (i < 0) return -1;
  wrStoryShow(i);
  return i;
}, k);

// ── 1. calendar-true ────────────────────────────────────────────────────────
console.log('\n1. the strip is calendar-true');
{
  const page = await openStory('us');
  const st = await readStrip(page);
  check(st.present && st.on, 'the strip is drawn and shown');
  check(st.cells === SPAN, `one cell per CALENDAR day, gaps included (${st.cells} cells)`,
    st.cells === PLAY_DAYS ? 'got the play-day count: the gap was closed, so every later flare is in the wrong place' : '');
  check(st.viewBox === `0 0 ${SPAN} 60`, 'the viewBox spans the calendar, not the readings', String(st.viewBox));
  check(st.base === 1, 'and there is exactly one axis line under them', `${st.base}`);
  check(st.floors === GAP.size, `each day with no plays is a floor, not an omission (${st.floors})`);
  check(st.minH > 0, `and every cell draws something (shortest ${st.minH})`,
    st.minH === 0 ? 'a cell of zero height is invisible: the gap reads as absent after all' : '');
  await page.close();
}

// ── 2. a slide lights exactly its own day ───────────────────────────────────
console.log('\n2. a slide lights exactly the day it names');
{
  const page = await openStory('us');
  const at = await gotoKicker(page, 'the loudest day');
  check(at >= 0, 'the loudest-day slide exists');
  const st = await readStrip(page);
  check(st.litIdx.length === 1, `exactly one cell is lit (${st.litIdx.length})`);
  check(st.litIdx[0] === 30, `and it is the cell for ${LOUD}`, `lit index ${st.litIdx[0]}, want 30`);
  check(st.lit, 'the rest of the strip steps back while it is lit');
  await page.close();
}

// ── 3. a date with no cell is dropped, never nudged ─────────────────────────
console.log('\n3. a goal date outside the strip lights nothing');
{
  const page = await openStory('us');
  const at = await gotoKicker(page, 'we hit the daily goal');
  check(at >= 0, 'the goal slide exists');
  const st = await readStrip(page);
  check(st.litIdx.length === 1, `one of the two goal days is in range, so one cell lights (${st.litIdx.length})`,
    st.litIdx.length === 2 ? `${GOAL_OUT} was snapped onto a neighbouring day` : '');
  check(st.litIdx[0] === 5, `and it is the cell for ${GOAL_IN}`, `lit index ${st.litIdx[0]}, want 5`);
  await page.close();
}

// ── 4. the flare is cleared by the next slide ──────────────────────────────
console.log('\n4. the flare does not survive into the next slide');
{
  const page = await openStory('us');
  await gotoKicker(page, 'the loudest day');
  const before = await readStrip(page);
  await gotoKicker(page, 'together we streamed');
  const after = await readStrip(page);
  check(before.litIdx.length === 1, 'precondition: the loudest day was lit');
  check(after.litIdx.length === 0, `a slide that names no day clears the marks (${after.litIdx.length} still lit)`);
  check(!after.lit, 'and the strip returns to full contrast');
  await page.close();
}

// ── 5. the personal story points at the fan's own days ─────────────────────
console.log("\n5. the personal story lights the fan's own days");
{
  const page = await openStory('you');
  const at = await gotoKicker(page, 'you showed up on');
  check(at >= 0, 'the days-active slide exists');
  const st = await readStrip(page);
  check(st.litIdx.length === PLAY_DAYS,
    `every day that carried a play is lit, and only those (${st.litIdx.length} of ${SPAN} cells)`,
    st.litIdx.length === SPAN ? 'the gap days were lit too, so the picture disagrees with the number beside it' : '');
  check(!st.litIdx.some(i => GAP.has(i)), 'no day from the gap is lit');
  const big = await gotoKicker(page, 'your biggest day');
  check(big >= 0 && (await readStrip(page)).litIdx.join() === '30', "the fan's biggest day lights one cell");
  await page.close();
}

// ── 6. nothing to draw means nothing drawn ─────────────────────────────────
console.log('\n6. a series with no shape draws no strip');
{
  const page = await openStory('us', { thin: true });
  const st = await readStrip(page);
  check(!st.present, 'one day is a dot, not a chart, so no svg is built');
  check(!st.on, 'and the strip stays hidden rather than showing an empty box');
  await page.close();
}

// ── 7. the strip fills a slide that has nothing else on it ─────────────────
// THE "EMPTY" COMPLAINT, as a measurement. A slide carrying a kicker, a figure
// and a caption was three lines in the middle of a 932px screen with 60-70% of
// the frame left black; one carrying a marks grid or a ranked list was already
// full. So the strip grows on the first kind and stays furniture on the second,
// and the two have to be checked TOGETHER -- a strip that is always tall fixes
// the empty slide and pushes the full ones off the screen, and nothing that
// only measures the bare case can tell those apart.
console.log('\n7. the strip grows into a bare slide and stays thin under a full one');
{
  const page = await openStory('us');
  // The height transition is 650ms; measuring inside it reports a number on
  // the way to the answer rather than the answer.
  const settle = async (k) => { const i = await gotoKicker(page, k); await page.waitForTimeout(900); return i; };

  const bare = await settle('we hit the daily goal');
  const b = await readStrip(page);
  check(bare >= 0, 'the goal slide exists', `#${bare}`);
  check(b.tall, 'a kicker-figure-caption slide is bare, so the strip grows');

  const marks = await settle('it took');
  const m = await readStrip(page);
  check(marks >= 0, 'the marks slide exists', `#${marks}`);
  check(!m.tall, 'a slide with a marks grid keeps the strip as furniture');

  const list = await settle('the top five');
  const l = await readStrip(page);
  check(list >= 0, 'the top-five slide exists', `#${list}`);
  check(!l.tall, 'nor does a ranked list give its room away');

  // The pixel heights, because the classes above are only the decision.
  check(b.px >= 140, 'and the bare slide really gets the height', `${b.px}px`);
  check(m.px > 0 && m.px <= 60, 'while a full slide keeps a thin strip', `${m.px}px`);
  check(b.px >= m.px * 2.5, 'the two differ by enough to be the difference',
        `${b.px}px vs ${m.px}px`);

  // THE FINALE. Nothing left to single out, so it takes the whole year -- and
  // it is bare, so it takes the whole height too.
  const end = await settle('that was our year');
  const e = await readStrip(page);
  check(end >= 0, 'the closing slide exists', `#${end}`);
  check(e.tall, 'the closing slide is bare, so the strip is full height');
  check(e.litIdx.length === PLAY_DAYS,
        'and every day that carried a play is lit one last time',
        `${e.litIdx.length} of ${PLAY_DAYS}`);
  await page.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
