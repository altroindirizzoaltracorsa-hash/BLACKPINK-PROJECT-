// The Wrapped page renders, in a real browser.
//
// Run: node .github/scripts/test_wrapped_page.mjs
//
// WHY A BROWSER TEST AS WELL AS test_wrapped.mjs. Those two cover different
// halves and neither is a superset. test_wrapped.mjs asks the API module what
// it computes; this asks whether any of it reaches the screen. The repo has the
// scar: `ccety` passed the text-parsing suite while the Playwright one failed
// on "one listen counts onto its own track" — the card rendered and nothing
// counted onto it.
//
// The specific ways a page like this fails silently, all of them pinned below:
//   · a route added to PAGE_PATHS but not to vercel.json, so the page works
//     when clicked and 404s when a fan opens the shared link — which is the
//     only way anybody else will ever arrive at it;
//   · dates rendered in the reader's zone instead of UTC, so a reader west of
//     UTC sees every day shifted back one and the "loudest day" is named wrong
//     for a third of the world. This was live in the girl-groups chart;
//   · the all-time block blending into the windowed numbers above it;
//   · the share card drawing nothing, or cropping, because the canvas is
//     portrait and the format toggle resized it.
//
// The API is mocked, deliberately: this is about the page, and the figures are
// chosen so a mistake shows up as a wrong STRING rather than as a plausible
// number ("the loudest day" is unambiguous at one day's distance).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');

// Built from vercel.json, NOT hand-written. A hand-kept copy here would let the
// route be missing from the real rewrites while this test happily served it —
// the test passing because of its own fixture is the failure mode.
const rewrites = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8')).rewrites
  .map(r => r.source);
const spaPaths = new Set(rewrites.filter(s => !s.includes(':')));

const MOCK_COMMUNITY = {
  scope: 'community',
  window: { from: '2026-06-30', to: '2026-12-05', daysWithPlays: 159 },
  totalPlays: 2345678,
  fans: 213,
  daily: Array.from({ length: 159 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 5, 30) + i * 86400000).toISOString().slice(0, 10),
    plays: i === 100 ? 99999 : 1000 + i,
  })),
  // 8 Oct 2026 is index 100. Deliberately not the first or last day, so a
  // reader-zone date bug shows up as 7 October rather than as a plausible edge.
  busiestDay: { day: '2026-10-08', plays: 99999 },
  songs: [
    { id: 'jump',   plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
    { id: 'ccety',  plays: 40000,  firstDay: '2026-12-04', daysAvailable: 2,   perDay: 20000 },
    { id: 'go',     plays: 30000,  firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
  ],
  goal: { daysReached: 2, days: ['2026-11-26', '2026-11-28'], bar: 15000,
          note: 'Only days that CROSSED the bar were ever recorded.' },
  caveats: {
    noDailyHistory: ['v12', 'cobra', 'tarantino', 'cutuoff', 'sweat'],
    noDailyHistoryWhy: 'no column',
    windowWhy: 'Starts at the earliest linked account.',
  },
};

// Flipped by the preview-gate section below, so one server can play both the
// launched site and the gated one.
let GATE = false;
const GATE_KEY = 'test-admin-key';

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/api/wrapped') {
    const tok = req.headers['x-wrapped-preview']
      || new URL(req.url, 'http://x').searchParams.get('preview');
    if (GATE && req.headers['x-admin-secret'] !== GATE_KEY && tok !== 'preview-token') {
      res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ error: 'preview', message: 'not public yet' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(MOCK_COMMUNITY));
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
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const browser = await chromium.launch();
// A zone well WEST of UTC. Every date on this page comes from a 'YYYY-MM-DD'
// key, which parses as UTC midnight — so without an explicit timeZone, the
// local render lands on the previous day and every date on the page is wrong by
// one for this reader. São Paulo is UTC-3, which makes that failure visible.
const page = await browser.newPage({
  viewport: { width: 430, height: 950 },
  timezoneId: 'America/Sao_Paulo',
});
await page.addInitScript(() => {
  try {
    localStorage.setItem('bu_tutorial_seen', '1');
    localStorage.setItem('bu_vma_guide_seen', '1');
    localStorage.setItem('ltal_reminder_dismissed_v1', '1');
  } catch (e) {}
});
const errs = [];
page.on('pageerror', e => errs.push(e.message));

// ── 1. the shared link works ────────────────────────────────────────────
console.log('\n--- 1. /wrapped is a real URL, not only a click target');
check(spaPaths.has('/wrapped'),
      'vercel.json rewrites /wrapped to index.html',
      spaPaths.has('/wrapped') ? '' : 'a shared link would 404 for every fan');

const resp = await page.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
check(resp.status() === 200, 'a direct visit to /wrapped serves the app', `HTTP ${resp.status()}`);
await page.waitForTimeout(3500);

// ── 2. the page is actually showing ─────────────────────────────────────
console.log('\n--- 2. the panel renders from the API');
const R = await page.evaluate(() => {
  const t = id => document.getElementById(id)?.textContent?.trim() || '';
  const vis = id => {
    const el = document.getElementById(id);
    return !!el && el.offsetParent !== null;
  };
  return {
    active:   document.getElementById('page-wrapped')?.classList.contains('active'),
    total:    t('wr-c-total'),
    fans:     t('wr-c-fans'),
    goal:     t('wr-c-goal'),
    bigDay:   t('wr-c-bigday-date'),
    eyebrow:  t('wr-eyebrow'),
    caveat:   t('wr-caveat'),
    sortNote: t('wr-c-sort-note'),
    bars:     document.querySelectorAll('#wr-c-chart rect').length,
    songs:    [...document.querySelectorAll('#wr-c-songs .wr-song-title')].map(e => e.textContent),
    firstVal: document.querySelector('#wr-c-songs .wr-song-value')?.textContent || '',
    youVisible: vis('wr-you'),
    docW: document.documentElement.scrollWidth,
    winW: window.innerWidth,
  };
});

check(R.active, 'the wrapped page is the active one');
check(R.total === '2,345,678', 'the hero total renders', R.total);
check(R.fans === '213', 'the fan count renders', R.fans);
check(R.bars === 159, 'the chart draws one bar per day', `${R.bars} bars`);
check(/days/.test(R.goal), 'the goal reads as a count of DAYS, not a bare score', R.goal);

// ── 3. UTC dates ────────────────────────────────────────────────────────
console.log('\n--- 3. dates are UTC, read from São Paulo');
check(R.bigDay === '8 October 2026',
      'the loudest day is 8 October, not 7',
      R.bigDay || '(empty)');
check(/30 June 2026/.test(R.eyebrow) && /5 December 2026/.test(R.eyebrow),
      'the window reads 30 June — 5 December', R.eyebrow);
// A tooltip is the other place a date is formatted, and it is the one a fan
// actually reads off the chart.
await page.locator('#wr-c-chart svg').scrollIntoViewIfNeeded();
const box = await page.locator('#wr-c-chart svg').boundingBox();
await page.mouse.move(box.x + box.width * ((100 + 0.5) / 159), box.y + box.height / 2);
await page.waitForTimeout(250);
const tip = await page.evaluate(() => document.getElementById('wr-c-chart-tip')?.textContent?.trim() || '');
// Gate on non-empty first: an empty tooltip satisfies "does not contain the
// wrong date" and would pass the assertion below while showing nothing. That
// exact false pass happened on the girl-groups chart test.
check(tip.length > 0, 'hovering the chart produces a readout', tip || '(empty)');
check(/8 October 2026/.test(tip), 'and it names the UTC day', tip);
check(/99,999/.test(tip), 'and the right figure', tip);

// ── 4. both rankings ────────────────────────────────────────────────────
console.log('\n--- 4. the ranking says which measure it is using');
check(R.songs[0] === 'JUMP', 'by total, JUMP leads', R.songs.join(' / '));
check(/longest/i.test(R.sortNote), 'and the note says a total favours what has been out longest', R.sortNote.slice(0, 70));

await page.click('#wr-c-sort .wr-sort-btn:nth-child(2)');
await page.waitForTimeout(250);
const P = await page.evaluate(() => ({
  songs: [...document.querySelectorAll('#wr-c-songs .wr-song-title')].map(e => e.textContent),
  unit:  document.querySelector('#wr-c-songs .wr-song-unit')?.textContent || '',
  note:  document.getElementById('wr-c-sort-note')?.textContent || '',
  value: document.querySelector('#wr-c-songs .wr-song-value')?.textContent || '',
}));
// TRACKS titles are UPPERCASE by house convention ('CHRISTMAS CAME EARLY',
// not 'Christmas Came Early'), and textContent is unaffected by CSS, so the
// expected string has to carry that. The first version of this assertion used
// title case, failed, and the page was correct — do not "fix" the page to it.
check(P.songs[0] === 'CHRISTMAS CAME EARLY',
      'by per-day, the two-day-old single leads', P.songs.join(' / '));
check(/per day/i.test(P.unit), 'and every row is labelled per day', P.unit);
check(/20,000/.test(P.value), 'and shows the rate, not the total', P.value);

// ── 5. the missing-history caveat ───────────────────────────────────────
console.log('\n--- 5. the page admits what it does not have');
// Matched against the titles as TRACKS actually spells them, and all five, so
// a caveat that silently listed only some of them fails here.
check(['V12', 'COBRA', 'TARANTINO', 'CUT U OFF', 'SWEAT'].every(t => R.caveat.includes(t)),
      'all five PRESS PLAY tracks are named as having no daily history',
      R.caveat.slice(0, 110));
check(/earliest linked account/i.test(R.caveat),
      'and the window start is explained');

// ── 6. the share card ───────────────────────────────────────────────────
console.log('\n--- 6. the share card draws, portrait, without cropping');
const C = await page.evaluate(async () => {
  await window.openWrappedCard('community');
  await new Promise(r => setTimeout(r, 600));
  const cv = document.getElementById('card-canvas');
  const ctx = cv.getContext('2d');
  // Is anything drawn in the bottom 10%? A card that overflowed its canvas
  // leaves the footer band empty, which is exactly what a wrong height does.
  const d = ctx.getImageData(0, Math.floor(cv.height * 0.9), cv.width, Math.floor(cv.height * 0.1)).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 40 || d[i + 1] > 40 || d[i + 2] > 40) lit++;
  return {
    w: cv.width, h: cv.height, lit,
    fmtToggleHidden: document.getElementById('card-fmt-toggle').style.display === 'none',
    label: document.getElementById('card-box-label').textContent,
  };
});
check(C.w === 1080 && C.h === 1350, 'the canvas is 1080x1350', `${C.w}x${C.h}`);

// NOTHING OVERLAPS. Two elements were printed straight through each other in
// the first version of this card — the hero caption through the total, and
// 'MOST PLAYED' through row 01 — and every assertion above passed while it
// happened, because each piece of text WAS drawn and the figures WERE right.
// It took a screenshot to see.
//
// The first attempt at this guard checked for a clean scanline inside two
// HARDCODED bands, and both mutations passed against it: a band tied to the
// current layout is satisfied the moment an element moves away from it, which
// is exactly what an overlap does. It also used a fixed brightness threshold
// requiring green, so it never saw the #FF0066 total at all and was reporting
// on a gap between two things it could not detect.
//
// So the guard is structural instead: count the horizontal bands of ink on the
// card and require that they stay separate. Any two blocks running together
// merge two bands into one and drop the count. Ink is measured against the
// LOCAL background sampled at x=20 (nothing is drawn inside the 70px margin),
// because the card background is a gradient and the dim labels sit at alpha
// 0.4 over it — a fixed threshold cannot tell those apart.
const BANDS = await page.evaluate(() => {
  const cv = document.getElementById('card-canvas');
  const ctx = cv.getContext('2d');
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const ink = (y) => {
    const d = ctx.getImageData(0, y, cv.width, 1).data;
    const bg = lum(d, 20 * 4);
    let n = 0;
    for (let i = 70 * 4; i < (cv.width - 70) * 4; i += 4) if (lum(d, i) > bg + 28) n++;
    return n;
  };
  const bands = [];
  let cur = null;
  for (let y = 320; y <= 1200; y++) {
    const has = ink(y) > 2;
    if (has && !cur) cur = { from: y };
    else if (!has && cur) { cur.to = y - 1; bands.push(cur); cur = null; }
  }
  if (cur) { cur.to = 1200; bands.push(cur); }
  // Drop 1-2px antialiasing fragments shed by the larger glyphs.
  return bands.filter(b => b.to - b.from >= 3).map(b => `${b.from}-${b.to}`);
});
// Five fixed blocks — the hero caption, the total, the stat labels, the stat
// values and the MOST PLAYED label — plus one per song row the card draws.
// Derived from the fixture rather than hardcoded: a literal count silently
// becomes wrong the moment the fixture gains a song, and then gets "fixed" by
// bumping the number, which retires the check.
const EXPECT_BANDS = 5 + Math.min(5, MOCK_COMMUNITY.songs.filter(s => s.plays > 0).length);
check(BANDS.length === EXPECT_BANDS,
      'every block on the card is separated from its neighbours',
      `${BANDS.length} ink bands (expected ${EXPECT_BANDS}): ${BANDS.join(' ')}`);

check(C.fmtToggleHidden, 'the square/landscape toggle is hidden for a portrait card');
check(C.lit > 200, 'the footer band is drawn, so nothing fell off the bottom', `${C.lit} lit pixels`);
check(/WRAPPED/.test(C.label), 'the card is labelled', C.label);

// The toggle must come back for every other card type.
await page.evaluate(() => window.closeCard());
const restored = await page.evaluate(() =>
  document.getElementById('card-fmt-toggle').style.display);
check(restored === 'flex', 'and closing the card restores it for other cards', restored);

// ── 7. the signed-out YOU panel ─────────────────────────────────────────
console.log('\n--- 7. signed out, YOU asks for a sign-in rather than breaking');
await page.click('#wr-tab-you');
await page.waitForTimeout(1200);
const Y = await page.evaluate(() => ({
  gate: document.getElementById('wr-signin')?.offsetParent !== null,
  body: document.getElementById('wr-you-body')?.offsetParent !== null,
  err:  document.getElementById('wr-error')?.offsetParent !== null,
}));
check(Y.gate, 'the sign-in prompt shows');
check(!Y.body, 'and no empty figures are shown');
check(!Y.err, 'and it is not reported as an error');

// ── 8. phone width ─────────────────────────────────────────────────────
console.log('\n--- 8. no horizontal scroll at phone width');
check(R.docW <= R.winW + 1, 'the page does not scroll sideways at 430px',
      `scrollWidth ${R.docW} vs ${R.winW}`);

// ── 9. the motion never hides a figure ──────────────────────────────────
console.log('\n--- 9. every number is right without waiting for an animation');
{
  // THE FAILURE THIS GUARDS. The easy way to build a count-up is to render 0
  // and animate toward the value on scroll. Then a reader whose observer never
  // fires — script blocked, an old browser, a print, a crawler, or simply a
  // layout where the element never intersects — is shown a ZERO. On a page
  // whose entire content is figures that is not a missing animation, it is a
  // wrong number, and it is wrong silently.
  //
  // Read SYNCHRONOUSLY inside the same evaluate that calls wrRender, before a
  // single animation frame can run. Whatever is in the node at that instant is
  // what a reader with no motion at all would see.
  const sync = await page.evaluate(() => {
    window.wrRender();
    return {
      total: document.getElementById('wr-c-total').textContent,
      fans:  document.getElementById('wr-c-fans').textContent,
      goal:  document.getElementById('wr-c-goal').textContent,
    };
  });
  check(sync.total === '2,345,678', 'the hero total is correct before any frame runs', sync.total);
  check(sync.fans === '213', 'so is the fan count', sync.fans);
  check(/^2 days$/.test(sync.goal), 'and a suffixed figure keeps its suffix', sync.goal);

  // And it still lands exactly after the animation, rather than stopping a
  // few short on the easing curve.
  await page.waitForTimeout(1600);
  const settled = await page.evaluate(() => document.getElementById('wr-c-total').textContent);
  check(settled === '2,345,678', 'and it lands exactly when the count finishes', settled);
}

// ── 10. story mode ──────────────────────────────────────────────────────
console.log('\n--- 10. the story plays, and gives the screen back');
{
  const S = await page.evaluate(async () => {
    window.wrOpenStory('community');
    await new Promise(r => setTimeout(r, 400));
    const bars = document.querySelectorAll('.wr-story-bar').length;
    const live = [...document.querySelectorAll('.wr-story-bar')].findIndex(b => b.classList.contains('live'));
    return {
      open: document.getElementById('wr-story').style.display === 'flex',
      bars, live,
      locked: document.body.style.overflow === 'hidden',
      chatHidden: getComputedStyle(document.getElementById('chat-fab')).display === 'none',
      text: document.getElementById('wr-story-stage').textContent,
      modal: document.getElementById('wr-story').getAttribute('aria-modal'),
    };
  });
  check(S.open, 'the story opens');
  check(S.bars > 3, 'with one progress bar per slide', `${S.bars} bars`);
  check(S.live === 0, 'and starts on the first', `live index ${S.live}`);
  check(S.locked, 'the page behind it is scroll-locked');
  check(S.chatHidden, 'and the floating chat button is out of the way');
  check(S.modal === 'true', 'it announces itself as a modal to a screen reader');

  // Every slide must say something. A slide built from a missing figure shows
  // a kicker over a dash, which is worse than one slide fewer — so the
  // builders skip those, and this checks they really did.
  const slides = await page.evaluate(async () => {
    const out = [];
    const n = document.querySelectorAll('.wr-story-bar').length;
    for (let i = 0; i < n; i++) {
      window.wrStoryShow(i);
      await new Promise(r => setTimeout(r, 60));
      const t = document.getElementById('wr-story-stage').textContent.trim();
      out.push(t);
    }
    return out;
  });
  check(slides.every(t => t.length > 8), 'no slide is empty',
        slides.map((t, i) => t.length < 9 ? `#${i}` : '').filter(Boolean).join(',') || 'all have content');
  // A placeholder dash is checked per ELEMENT, not as a substring of the
  // slide: the intro slide legitimately contains an em dash between the two
  // window dates, and matching that was the first version's own bug.
  const dud = await page.evaluate(async () => {
    const bad = [];
    const n = document.querySelectorAll('.wr-story-bar').length;
    for (let i = 0; i < n; i++) {
      window.wrStoryShow(i);
      await new Promise(r => setTimeout(r, 40));
      for (const el of document.querySelectorAll('.wr-s-big, .wr-s-lede, .wr-s-row em')) {
        const t = el.textContent.trim();
        if (t === '—' || t === '' || /NaN|undefined|null/.test(t)) bad.push(`#${i} "${t}"`);
      }
    }
    return bad;
  });
  check(dud.length === 0, 'no slide shows a placeholder, NaN, undefined or null',
        dud.join(', ') || 'clean');

  // And a figure is right the instant its slide mounts, before any frame runs
  // — the same invariant as the scrolling page, which the slides broke first
  // by rendering a literal 0 and animating up to the real number.
  // The slide list is a module-level `let`, which is not a window property,
  // so the goal slide is found by its text rather than by index.
  const atMount = await page.evaluate(async () => {
    const n = document.querySelectorAll('.wr-story-bar').length;
    for (let i = 0; i < n; i++) {
      window.wrStoryShow(i);
      await new Promise(r => setTimeout(r, 30));
      if (!/daily goal/i.test(document.getElementById('wr-story-stage').textContent)) continue;
      // Re-mount it and read SYNCHRONOUSLY, before a frame can run.
      window.wrStoryShow(i);
      return document.getElementById('wr-s-num').textContent;
    }
    return null;
  });
  check(atMount === null || /^2 days$/.test(atMount),
        'a slide figure is correct before its first animation frame', String(atMount));
  check(slides[slides.length - 1].includes('Share'), 'the last slide offers the card',
        slides[slides.length - 1].slice(0, 40));

  // The goal slide must not read as a score out of the days available, since
  // only the days that crossed were ever recorded.
  const goalSlide = slides.find(t => /daily goal/i.test(t));
  check(!goalSlide || /not a mark out of/.test(goalSlide),
        'the goal slide says it counts crossings, not a score', (goalSlide || '').slice(0, 60));

  // Esc gives the screen back. A story that leaves the body scroll-locked
  // bricks the page behind it.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => ({
    open: document.getElementById('wr-story').style.display !== 'none',
    overflow: document.body.style.overflow,
    chat: getComputedStyle(document.getElementById('chat-fab')).display,
  }));
  check(!after.open, 'Escape closes it');
  check(after.overflow === '', 'and the page can scroll again', `overflow="${after.overflow}"`);
  check(after.chat !== 'none', 'and the chat button comes back', after.chat);
}

// ── 11. reduced motion ──────────────────────────────────────────────────
console.log('\n--- 11. with reduced motion, nothing moves and nothing is lost');
{
  // The setting is a request from someone for whom motion is a problem, not a
  // styling preference — so this checks the two things that actually matter:
  // every figure is still there, and the slides do NOT advance on a timer. A
  // screen that changes under you while you are reading it is the same
  // complaint as a screen that slides, and it is the half that usually gets
  // left in, because CSS handles the transitions and the timer is in JS.
  const rm = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
    reducedMotion: 'reduce',
  });
  await rm.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
  await rm.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await rm.waitForTimeout(3500);

  const vals = await rm.evaluate(() => ({
    total: document.getElementById('wr-c-total').textContent,
    fans:  document.getElementById('wr-c-fans').textContent,
    songs: document.querySelectorAll('#wr-c-songs .wr-song').length,
    // Every reveal must be in its finished state, not waiting on a transition
    // that will never play.
    pending: [...document.querySelectorAll('.wr-rise')].filter(e => !e.classList.contains('wr-in')).length,
    barOpacity: getComputedStyle(document.querySelector('#wr-c-chart rect')).opacity,
  }));
  check(vals.total === '2,345,678', 'the total is shown in full', vals.total);
  check(vals.fans === '213', 'and the fan count', vals.fans);
  check(vals.songs === 3, 'and every song row is present', `${vals.songs} rows`);
  check(vals.pending === 0, 'nothing is left waiting on a transition', `${vals.pending} unrevealed`);

  const adv = await rm.evaluate(async () => {
    window.wrOpenStory('community');
    await new Promise(r => setTimeout(r, 300));
    const first = [...document.querySelectorAll('.wr-story-bar')].findIndex(b => b.classList.contains('live'));
    // WR_SLIDE_MS is 5200; wait comfortably past it.
    await new Promise(r => setTimeout(r, 6200));
    const later = [...document.querySelectorAll('.wr-story-bar')].findIndex(b => b.classList.contains('live'));
    const text = document.getElementById('wr-story-stage').textContent;
    window.wrCloseStory();
    return { first, later, text };
  });
  check(adv.first === 0 && adv.later === 0,
        'the story does not advance on its own',
        `slide ${adv.first} -> ${adv.later} after 6.2s`);
  check(adv.text.length > 8, 'and the slide it is holding on still has its content');

  await rm.close();
}

// ── 12. the preview lock, from the fan's side ───────────────────────────
console.log('\n--- 12. a fan who finds the URL sees "not out yet", not a broken page');
{
  GATE = true;
  const vis = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await vis.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
  const vErrs = [];
  vis.on('pageerror', e => vErrs.push(e.message));
  await vis.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await vis.waitForTimeout(3000);

  const L = await vis.evaluate(() => ({
    locked:  document.getElementById('wr-locked')?.offsetParent !== null,
    error:   document.getElementById('wr-error')?.offsetParent !== null,
    tabs:    document.querySelector('.wr-scope')?.offsetParent !== null,
    panel:   document.getElementById('wr-community')?.offsetParent !== null,
    // Read the inline display the reveal actually sets, NOT offsetParent.
    // At 430px the whole menu lives behind the hamburger, so offsetParent is
    // null whether the link was revealed or not — the first version of this
    // assertion passed for that reason rather than because the link was
    // hidden, which is a check that cannot fail.
    navLink: document.getElementById('nav-wrapped-li')?.style.display,
    text:    document.getElementById('wr-locked')?.textContent || '',
  }));
  check(L.locked, 'the lock panel shows');
  // A 403 here is the NORMAL answer for everyone but the owner, so it must not
  // be dressed as a failure. A red "could not load" on a page that is simply
  // not finished reads as a site that is broken.
  check(!L.error, 'and it is not reported as an error');
  check(!L.panel, 'no figures leak onto the page');
  check(!L.tabs, 'and the scope tabs are hidden too');
  check(L.navLink === 'none', 'the nav link is not shown without a key', `display="${L.navLink}"`);
  check(/not out yet/i.test(L.text), 'the wording is about timing, not permission', L.text.slice(0, 40));

  // Unlocking with a wrong key must say so and must NOT store it — a key kept
  // because it was typed rather than because it worked turns every later
  // request into a silent 403.
  await vis.fill('#wr-key', 'wrong-key');
  await vis.click('#wr-locked .gen-card-btn');
  await vis.waitForTimeout(600);
  const W = await vis.evaluate(() => ({
    err: document.getElementById('wr-key-err').textContent,
    stored: localStorage.getItem('bu_admin_key'),
    stillLocked: document.getElementById('wr-locked')?.offsetParent !== null,
  }));
  check(/refused/i.test(W.err), 'a wrong key is refused out loud', W.err);
  check(W.stored === null, 'and is NOT stored', String(W.stored));
  check(W.stillLocked, 'and the page stays locked');

  // The right key opens it and is remembered.
  await vis.fill('#wr-key', 'test-admin-key');
  await vis.click('#wr-locked .gen-card-btn');
  await vis.waitForTimeout(900);
  const U = await vis.evaluate(() => ({
    locked: document.getElementById('wr-locked')?.offsetParent !== null,
    total:  document.getElementById('wr-c-total')?.textContent,
    stored: localStorage.getItem('bu_admin_key'),
  }));
  check(!U.locked, 'the right key opens it');
  check(U.total === '2,345,678', 'and the figures load', U.total);
  check(U.stored === 'test-admin-key', 'and the key is remembered for next time');

  // And on the next visit the nav link is there.
  await vis.reload({ waitUntil: 'domcontentloaded' });
  await vis.waitForTimeout(2500);
  const N = await vis.evaluate(() => ({
    navLink: document.getElementById('nav-wrapped-li')?.style.display,
    locked:  document.getElementById('wr-locked')?.offsetParent !== null,
  }));
  check(N.navLink === '', 'the nav link appears once the key is stored', `display="${N.navLink}"`);
  check(!N.locked, 'and the page opens straight away');

  const realV = vErrs.filter(e => !/favicon|ERR_|Failed to fetch|supabase/i.test(e));
  check(realV.length === 0, 'no page errors while locked', realV.slice(0, 2).join(' | '));
  await vis.close();

  // ── the private link ─────────────────────────────────────────────────
  // Opening ?preview=<token> once must work with nothing typed, AND must not
  // leave the token in the address bar afterwards: the owner will screenshot
  // this page, and the browser sends the URL onward as a referrer the moment
  // any link on it is followed.
  const link = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await link.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
  await link.goto(base + '/wrapped?preview=preview-token', { waitUntil: 'domcontentloaded' });
  await link.waitForTimeout(3000);
  const K = await link.evaluate(() => ({
    total:  document.getElementById('wr-c-total')?.textContent,
    locked: document.getElementById('wr-locked')?.offsetParent !== null,
    url:    location.href,
    stored: localStorage.getItem('bu_wrapped_preview'),
    noindex: document.querySelector('meta[name="robots"]')?.content || '',
    nav:    document.getElementById('nav-wrapped-li')?.style.display,
  }));
  check(!K.locked && K.total === '2,345,678', 'the private link opens the page with nothing typed', K.total);
  check(!/preview=/.test(K.url), 'and the token is stripped back out of the URL', K.url.replace(base, ''));
  check(K.stored === 'preview-token', 'it is remembered on the device instead', String(K.stored));
  check(/noindex/.test(K.noindex), 'the page asks not to be indexed while unpublished', K.noindex || '(none)');
  check(K.nav === '', 'and the nav link appears for the link holder', `display="${K.nav}"`);

  // Second visit, plain URL, no token anywhere in it.
  await link.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await link.waitForTimeout(2500);
  const K2 = await link.evaluate(() => ({
    total: document.getElementById('wr-c-total')?.textContent,
    locked: document.getElementById('wr-locked')?.offsetParent !== null,
  }));
  check(!K2.locked && K2.total === '2,345,678', 'and the plain URL works from then on', K2.total);
  await link.close();

  // Leaving the page takes the noindex with it, or every other page on this
  // SPA inherits it and the whole site drops out of search.
  const idx = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await idx.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
  await idx.goto(base + '/wrapped?preview=preview-token', { waitUntil: 'domcontentloaded' });
  await idx.waitForTimeout(2500);
  await idx.evaluate(() => window.showPage('leaderboard'));
  await idx.waitForTimeout(400);
  const after = await idx.evaluate(() => document.querySelector('meta[name="robots"]')?.content || '');
  check(after === '', 'and navigating away removes the noindex', after || '(removed)');
  await idx.close();

  GATE = false;
}

console.log('\n--- console errors');
// A page that throws during render can still look populated, because the
// earlier writes already landed.
const real = errs.filter(e => !/favicon|ERR_|Failed to fetch|supabase/i.test(e));
check(real.length === 0, 'no page errors', real.slice(0, 2).join(' | '));

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
