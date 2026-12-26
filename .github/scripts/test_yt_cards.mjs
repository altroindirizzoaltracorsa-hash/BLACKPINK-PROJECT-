// test_yt_cards.mjs -- drive the real /youtube board in a browser: the buttons must exist, and
// pressing them must open the overlay with a card actually drawn on it.
// A grep for the markup would pass on a button wired to nothing.
import { chromium } from './_playwright.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';

// A FIXTURE, NOT THE LIVE BOARD, so the expectations are stable: two videos
// deliberately sit under their first 100M, because the per-video button must
// be absent exactly there. Shapes and field names are copied from a real
// /api/youtube-milestones response.
const DATA = {
  asOf: '2026-12-26', sortedBy: 'soonest', hasRates: true, step: 100000000,
  counts: { total: 9, shown: 9, droppedStale: 0 },
  blackpink: [
    { videoId: 'aaa1', title: "BLACKPINK - 'How You Like That' M/V", artist: 'BLACKPINK', kind: 'mv',
      views: 2083983402, next: 2100000000, gap: 16016598, pct: 83.9, rate: 391865, days: 40.9 },
    { videoId: 'aaa2', title: "BLACKPINK - 'JUMP' M/V", artist: 'BLACKPINK', kind: 'mv',
      views: 462252954, next: 500000000, gap: 37747046, pct: 62.2, rate: 311000, days: 121.3 },
  ],
  members: [
    { videoId: 'bbb1', title: 'LISA - Tarantino (Official Music Video)', artist: 'LISA', kind: 'mv',
      views: 99483834, next: 100000000, gap: 516166, pct: 99.4, rate: 1000000, days: 0.5 },
    { videoId: 'bbb2', title: 'LISA - SaWaDiKa (Official Music Video)', artist: 'LISA', kind: 'mv',
      views: 281288536, next: 300000000, gap: 18711464, pct: 81.2, rate: 1020000, days: 18.3 },
    { videoId: 'bbb3', title: 'JENNIE - ZEN (Official Video)', artist: 'JENNIE', kind: 'mv',
      views: 98024762, next: 100000000, gap: 1975238, pct: 98.0, rate: 51000, days: 38.6 },
    { videoId: 'bbb4', title: "JENNIE - 'SOLO' M/V", artist: 'JENNIE', kind: 'mv',
      views: 1095073177, next: 1100000000, gap: 4926823, pct: 95.0, rate: 50700, days: 97.1 },
  ],
};

// The page calls history.pushState, which a null (file://) origin refuses, so
// it has to be served over http.
const ROOT = path.resolve(process.cwd());
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  const ext = path.extname(f);
  res.writeHead(200, { 'content-type': ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : 'text/plain' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
let fails = 0;
const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${got}`}`); if (!ok) fails++; };

// A 32x18 PNG, inline so the test needs no asset on disk.
const THUMB_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAASCAIAAAC1qksFAAAAH0lEQVR4nGM4oZFHU8QwasGoBaMW' +
  'jFowasGoBfSwAADuNBOuKRhmXAAAAABJRU5ErkJggg==', 'base64');

const browser = await chromium.launch();
// SERVICE WORKERS BLOCKED. index.html reloads itself on the worker's
// `controllerchange` -- CLAUDE.md records this as a real product event, not a
// harness quirk -- and that reload destroys the execution context along with
// the fetch stub installed in it, one to two seconds after load. Blocking the
// worker is the only way to hold one context for a whole run.
const ctx = await browser.newContext({ serviceWorkers: 'block' });
const page = await ctx.newPage();

// Stand in for the thumbnail proxy, and record every image host asked for.
// Scoped to that one path: a broad page.route('**') in this repo once aborted
// the MAIN DOCUMENT and left a 67-byte body that passed every check but the
// precondition.
const imgHosts = [];
await page.route('**/api/proxy-image*', async route => {
  const u = route.request().url();
  if (!u.includes('yt_thumb=')) return route.continue();
  imgHosts.push(new URL(u).pathname);
  await route.fulfill({ status: 200, contentType: 'image/png', body: THUMB_PNG });
});
page.on('request', r => { if (r.resourceType() === 'image' && /ytimg\.com/.test(r.url())) imgHosts.push('i.ytimg.com'); });
const errs = [];
page.on('pageerror', e => { const m = String(e); if (!/replaceState|History/.test(m)) errs.push(m); });
await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof loadYtViews === 'function' && typeof openYtBoardCard === 'function',
                           { timeout: 60000 });

// Stub only the milestones endpoint; the page's other fetches are left alone.
await page.evaluate(d => {
  const real = window.fetch;
  window.fetch = (u, o) => String(u).includes('/api/youtube-milestones')
    ? Promise.resolve({ ok: true, json: async () => d })
    : real(u, o);
}, DATA);

await page.evaluate(() => showPage('ytviews'));   // the page must be on screen, not merely populated
await page.waitForFunction(() => document.querySelectorAll('#ytv-sections .ytm-card').length > 0, { timeout: 15000 });

const row = await page.evaluate(() => ({
  cards: document.querySelectorAll('#ytv-sections .ytm-card').length,
  boardBtn: !!document.querySelector('#ytv-filters .ytv-share'),
  shareBtns: document.querySelectorAll('#ytv-sections .ytm-share-btn').length,
  // a video under its first 100M must NOT offer one -- the drawer refuses it
  under100m: [...(_ytvRows.blackpink || []), ...(_ytvRows.members || [])].filter(r => r.views < 1e8).length,
}));
check(row.cards > 0, 'the board rendered its cards', row.cards);
check(row.boardBtn, 'the board has a Share board button', row.boardBtn);
check(row.shareBtns === row.cards - row.under100m,
      `only videos past a milestone offer Share (${row.shareBtns} of ${row.cards}, ${row.under100m} under 100M)`,
      `${row.shareBtns} vs ${row.cards - row.under100m}`);

// Pixels, not markup: a button wired to a no-op leaves the canvas blank.
const inked = async () => page.evaluate(() => {
  const cv = document.getElementById('card-canvas');
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) lit++;
  return { lit, w: cv.width, h: cv.height, label: document.getElementById('card-box-label').textContent };
});

await page.evaluate(() => { const c = document.getElementById('card-canvas').getContext('2d');
                            c.clearRect(0, 0, 9999, 9999); });
await page.click('#ytv-filters .ytv-share');
await page.waitForFunction(() => !/GENERATING/.test(document.getElementById('card-box-label').textContent), { timeout: 20000 });
let s = await inked();
check(s.lit > 50, 'Share board draws a card', `lit=${s.lit}`);
check(/YOUTUBE MILESTONES/.test(s.label), 'and labels it', s.label);

// The filter must carry into the card, which is the whole point of the
// girlgroups lesson: the card is the board the reader selected.
await page.evaluate(() => { closeCard && closeCard(); });
await page.evaluate(() => { const b = [...document.querySelectorAll('#ytv-filters .ytv-chip')]
                              .find(c => /LISA/.test(c.textContent)); ytvSetArtist('LISA', b); });
await page.click('#ytv-filters .ytv-share');
await page.waitForFunction(() => !/GENERATING/.test(document.getElementById('card-box-label').textContent), { timeout: 20000 });
s = await inked();
check(/LISA/.test(s.label), 'the artist filter carries into the card', s.label);

// Per-video card.
await page.evaluate(() => { closeCard && closeCard(); ytvSetArtist('all',
  [...document.querySelectorAll('#ytv-filters .ytv-chip')][1]); });
await page.evaluate(() => { const c = document.getElementById('card-canvas').getContext('2d');
                            c.clearRect(0, 0, 9999, 9999); });
await page.click('#ytv-sections .ytm-share-btn');
await page.waitForFunction(() => !/GENERATING/.test(document.getElementById('card-box-label').textContent), { timeout: 20000 });
s = await inked();
check(s.lit > 50, 'a video Share draws a crossing card', `lit=${s.lit}`);

// The square toggle must redraw THIS card, not fall through to another type.
await page.click('#fmt-square');
await page.waitForFunction(() => document.getElementById('card-canvas').width === 1080, { timeout: 20000 });
s = await inked();
check(s.w === 1080 && s.h === 1080, 'square toggle resizes', `${s.w}x${s.h}`);
check(s.lit > 50, 'and redraws the crossing card rather than blanking it', `lit=${s.lit}`);

// THE ONE THAT MATTERS: a cross-origin image taints the canvas and toBlob()
// throws, so a card drawn with a thumbnail straight from i.ytimg.com looks
// perfect on screen and fails the instant the reader presses Share -- the one
// moment nobody has a console open. Proving the canvas still exports is the
// only check that covers it.
const exportable = await page.evaluate(() => new Promise(res => {
  try { document.getElementById('card-canvas').toBlob(b => res(b ? b.size : 0), 'image/jpeg', 0.9); }
  catch (e) { res(`THREW: ${e.name}`); }
}));
check(typeof exportable === 'number' && exportable > 1000,
      'the card with a thumbnail still exports (canvas is not tainted)', exportable);
// THE BOARD'S OWN <img> THUMBNAILS COME FROM i.ytimg.com AND THAT IS CORRECT:
// a DOM image has no canvas to taint. The rule is about the CARD path only, so
// this asserts the card asked the proxy -- the export check above is what
// actually proves nothing cross-origin reached the canvas. An earlier version
// demanded that no ytimg request happen anywhere on the page and failed
// against correct code for exactly this reason.
check(imgHosts.filter(h => h === '/api/proxy-image').length > 0,
      'the card fetches its thumbnails through the same-origin proxy',
      [...new Set(imgHosts)].join(','));

// A missing thumbnail must fall back to the text-only card, not leave a hole
// or throw: not every video has a maxres, and a reader can be offline.
await page.evaluate(() => { closeCard && closeCard(); });
const noThumb = await page.evaluate(async () => {
  for (const k of Object.keys(_ytThumbs)) _ytThumbs[k] = null;   // as a failed load leaves it
  const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
  drawYtCrossingCard(cv, ytFindRow('aaa1'));
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) lit++;
  return lit;
});
check(noThumb > 50, 'a card whose thumbnail failed still draws the text', noThumb);

// AND THE BOARD MUST NOT RESERVE THE COLUMN IT IS NOT USING. With no picture
// loaded the titles have to start at the left margin; reserving the width
// unconditionally narrows every title on a card that then draws nothing
// there, which no pixel check can see because the result is simply a shorter
// title. The x of the first title is the measurement.
const titleX = await page.evaluate(async () => {
  // The fallback check above nulled every entry, and loadYtThumbs skips an id
  // it already holds -- so without clearing the keys the "with thumbnails"
  // half measures nulls and silently compares a case against itself.
  for (const k of Object.keys(_ytThumbs)) delete _ytThumbs[k];
  const all = [...(_ytvRows.blackpink || []), ...(_ytvRows.members || [])];
  await loadYtThumbs(all.map(r => r.videoId));
  const draw = withThumbs => {
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const seen = [];
    const real = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { seen.push({ t: String(t), x }); return real(t, x, y); };
    cv.getContext = () => ctx;                 // the drawer asks for its own context
    for (const k of Object.keys(_ytThumbs)) _ytThumbs[k] = withThumbs ? _thumbKeep[k] : null;
    drawYtMilestoneCard(cv, 'all');
    const row = seen.find(s => /HOW YOU LIKE THAT/.test(s.t));
    return row ? Math.round(row.x) : -1;
  };
  window._thumbKeep = { ..._ytThumbs };
  const without = draw(false);
  const with_ = draw(true);
  return { without, with_ };
});
check(titleX.without === 66, 'with no thumbnail the title starts at the margin', titleX.without);
check(titleX.with_ > titleX.without + 40, 'and is pushed right when there is one',
      `${titleX.with_} vs ${titleX.without}`);

check(errs.length === 0, 'no page errors', errs.slice(0, 2).join(' | '));
console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
await browser.close();
server.close();
process.exit(fails ? 1 : 0);
