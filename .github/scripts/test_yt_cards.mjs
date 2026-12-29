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

// ── THE CROSSING CARD'S STACK ──────────────────────────────────────────────
// Asked for 2026-12-29: "can u make the photo bigger? and the 100 million
// views at the bottom? like below the mv info and photo".
//
// GEOMETRY, NOT MARKUP, BECAUSE THERE IS NO MARKUP. Everything on this card
// is one canvas, so "the figure is below the picture" and "the picture is
// wide" are facts about numbers passed to fillText and drawYtThumb and
// nothing else. Every fault this repo has had on a share card -- a kicker
// printed through a headline, a title clipped to an ellipsis, a credit drawn
// over a figure -- was invisible in the source and unmissable in the render,
// so the checks measure the render.
//
// A LONG MILESTONE ON PURPOSE. "900 MILLION VIEWS" is the widest string this
// card can be asked to set, and it is the one that decides whether the
// headline really has the full content width. A fixture built on "2 BILLION
// VIEWS" passes the width check without ever testing it.
const CROSS = { videoId: 'ccc1', title: "ROSÉ - 'On The Ground' M/V", artist: 'ROSÉ',
                kind: 'mv', views: 912000000, next: 1000000000, gap: 88000000,
                pct: 91.2, rate: 440000, days: 200 };

const geom = await page.evaluate(async ({ row }) => {
  delete _ytThumbs[row.videoId];
  await loadYtThumbs([row.videoId]);
  const realThumb = window.drawYtThumb;
  const out = {};
  // THE SHIPPED SIZE, READ FROM THE PAGE, not a number copied into the test.
  // The landscape card's depth is what decides its whole arrangement, so a
  // test holding its own copy would keep passing against the old layout the
  // day somebody changed it.
  //
  // `shallow` is 1200x675 -- what landscape used to be, and what it becomes
  // again if CARD_LANDSCAPE_H is put back. It is here so the FALLBACK is
  // covered too: the rule is "stack only when the picture can span the
  // column", and a suite that only ever renders deep cards cannot tell that
  // rule apart from "always stack".
  const CASES = [['landscape', 1200, cardLandscapeH('ytcross')],
                 ['square', 1080, 1080],
                 ['shallow', 1200, 675]];
  for (const [name, W, H] of CASES) {
    for (const withPic of [true, false]) {
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      const texts = [];
      const real = ctx.fillText.bind(ctx);
      // The box a string really occupies, in the font and alignment ACTIVE AT
      // THE TIME -- a width measured in some other font is a different card's
      // measurement.
      ctx.fillText = (t, x, y) => {
        const w = ctx.measureText(String(t)).width;
        const m = ctx.measureText(String(t));
        const left = ctx.textAlign === 'right' ? x - w : x;
        texts.push({ t: String(t), left, right: left + w, y,
                     top: y - (m.actualBoundingBoxAscent || 0),
                     bot: y + (m.actualBoundingBoxDescent || 0) });
        return real(t, x, y);
      };
      cv.getContext = () => ctx;
      let pic = null;
      window.drawYtThumb = (c, img, x, y, w, h, r) => { pic = { x, y, w, h }; return realThumb(c, img, x, y, w, h, r); };
      const keep = _ytThumbs[row.videoId];
      if (!withPic) _ytThumbs[row.videoId] = null;
      drawYtCrossingCard(cv, row);
      _ytThumbs[row.videoId] = keep;
      out[`${name}:${withPic ? 'pic' : 'nopic'}`] = { W, H, pic, texts };
    }
  }
  window.drawYtThumb = realThumb;
  return out;
}, { row: CROSS });

const bigOf  = g => g.texts.find(t => /MILLION VIEWS$/.test(t.t));
const headOf = g => g.texts.find(t => /ON THE GROUND/.test(t.t));
const kickOf = g => g.texts.find(t => t.t === 'HAS PASSED');

// WHICH ARRANGEMENT EACH CASE OWES. Declared, never read back off the render:
// an expectation derived from the geometry agrees with whatever the code did.
const EXPECT_STACKED = { landscape: true, square: true, shallow: false };

for (const o of ['landscape', 'square', 'shallow']) {
  const wantStack = EXPECT_STACKED[o];
  const g = geom[`${o}:pic`];
  const big = bigOf(g), title = headOf(g), kick = kickOf(g), pic = g.pic;
  const PXo = g.W > g.H ? 66 : 78;
  const RWo = g.W - PXo * 2;

  check(!!pic, `${o}: the picture is drawn`, pic);
  check(!!big && !!title, `${o}: the headline and the title are drawn`, `${!!big} ${!!title}`);
  // THE ASK, HALF ONE. Baselines, not order of drawing: the figure could be
  // drawn first and still land below.
  check(pic && big && big.top > pic.y + pic.h,
        `${o}: the figure sits BELOW the picture`,
        pic && big ? `figure top ${Math.round(big.top)} vs picture bottom ${Math.round(pic.y + pic.h)}` : 'n/a');
  // WHERE THE NAME SITS FOLLOWS THE ARRANGEMENT, and asserting one shape's
  // for both was a check that failed on correct code. A card with the depth
  // to stack puts the name ABOVE the picture; one without puts it BESIDE,
  // because a full-width 16:9 picture at 1200x675 would be 600px tall in a
  // 487px band. Each case is held to its own; what all of them owe is that
  // the name never runs under the picture.
  check(pic && title && (wantStack ? title.bot < pic.y : title.right < pic.x),
        `${o}: the picture sits ${wantStack ? 'below' : 'beside'} the video's name`,
        pic && title
          ? (wantStack ? `title bottom ${Math.round(title.bot)} vs picture top ${Math.round(pic.y)}`
                       : `title right ${Math.round(title.right)} vs picture left ${Math.round(pic.x)}`)
          : 'n/a');
  check(kick && big && kick.y < big.y,
        `${o}: HAS PASSED still leads the figure rather than floating off alone`,
        kick && big ? `${Math.round(kick.y)} vs ${Math.round(big.y)}` : 'n/a');

  // THE ASK, HALF TWO. Expressed as a share of the content column rather than
  // a pixel count, so it survives a change of card size -- and as a FLOOR,
  // because the point is that the picture is no longer dwarfed by the type
  // around it. The pre-change card drew 0.40 of the width in landscape and
  // 0.75 in square.
  const share = pic ? pic.w / RWo : 0;
  check(share >= (wantStack ? 0.98 : 0.46),
        `${o}: the picture spans the content column (${(share * 100).toFixed(0)}% of it)`,
        share.toFixed(3));

  // AND THE REASON BOTH ASKS FIT AT ONCE: with the picture out of its line,
  // the headline is no longer boxed into the column beside it. In landscape
  // its longest form now runs past the picture's own left edge; a headline
  // still confined to `RW - thW` could not.
  if (!wantStack) {
    check(big && pic && big.right > pic.x,
          `${o}: the headline runs the full width, not the column beside the picture`,
          big && pic ? `headline right ${Math.round(big.right)} vs picture left ${Math.round(pic.x)}` : 'n/a');
  } else {
    // Stacked, the picture starts at the gutter, so "runs past its left edge"
    // is true of any headline at all and proves nothing. The guarantee worth
    // holding is that the headline was never squeezed into a side column.
    check(big && (big.right - big.left) > RWo * 0.5,
          `${o}: the headline is set at full width, not squeezed`,
          big ? `${Math.round(big.right - big.left)} of ${RWo}` : 'n/a');
  }

  // NOTHING PRINTS THROUGH THE PICTURE. A fault this exact card has had: a
  // fixed offset put "HAS PASSED" through "2 BILLION VIEWS".
  for (const t of g.texts) {
    if (!pic) break;
    const over = t.right > pic.x && t.left < pic.x + pic.w && t.bot > pic.y && t.top < pic.y + pic.h;
    check(!over, `${o}: "${t.t.slice(0, 22)}" does not print through the picture`,
          `${Math.round(t.left)},${Math.round(t.top)}`);
  }
  // Nor through each other, nor off the bottom of the card.
  const sorted = [...g.texts].sort((a, b) => a.top - b.top);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (b.left > a.right || a.left > b.right) continue;      // different columns
    check(b.top >= a.bot - 1, `${o}: "${b.t.slice(0, 18)}" clears "${a.t.slice(0, 18)}"`,
          `${Math.round(a.bot)} -> ${Math.round(b.top)}`);
  }
  check(big && big.bot < g.H - (g.W > g.H ? 56 : 76),
        `${o}: the figure stays clear of the foot`, big ? Math.round(big.bot) : 'n/a');
}

// A FAILED THUMBNAIL IS A REAL STATE -- not every video has a maxres and a
// reader can be offline -- and the layout above is conditioned on the picture
// at six separate points, so the text-only card is the one that breaks
// silently. It must still draw, and still be CENTRED rather than hung from
// the top of a band sized for a picture that never came.
for (const o of ['landscape', 'square', 'shallow']) {
  const g = geom[`${o}:nopic`];
  const big = bigOf(g), title = headOf(g);
  check(!g.pic, `${o}/no picture: nothing is drawn for it`, g.pic);
  check(!!big && !!title, `${o}/no picture: the card still draws its text`, `${!!big} ${!!title}`);
  const top = Math.min(...g.texts.map(t => t.top));
  const blockTop = Math.min(...g.texts.filter(t => !/BLINKS UNITED/.test(t.t) && !/NOW ON|NEXT UP|VIEWS AS OF/.test(t.t)).map(t => t.top));
  check(blockTop > (g.W > g.H ? 140 : 200),
        `${o}/no picture: the block is centred, not pinned under the eyebrow`, Math.round(blockTop));
  check(top >= 0, `${o}/no picture: nothing is drawn off the top`, Math.round(top));
}

// ── AND THAT THE UI ACTUALLY HANDS IT THAT CANVAS ─────────────────────────
// THE GEOMETRY SECTION ABOVE CANNOT SEE THIS, which two mutations proved:
// leaving either sizing site hardcoded at 675 failed NOTHING there, because
// that section builds its own canvas and asks the drawer directly. It shows
// the drawer adapts to the size it is given; it says nothing about the size
// the product gives it. Both routes to the canvas are driven here instead --
// the opener, and the landscape/square toggle, which re-enters on every tap.
//
// THE BOARD CARD IS CHECKED TOO, because a depth meant for one card type and
// applied to all of them is the other way to get this wrong, and it looks
// just as correct from the crossing card's side.
const sizes = await page.evaluate(async () => {
  const cv = document.getElementById('card-canvas');
  const out = { want: cardLandscapeH('ytcross'), board: cardLandscapeH('ytboard') };
  await ytOpenOverlay('ytcross');
  out.openCross = cv.height;
  await ytOpenOverlay('ytboard');
  out.openBoard = cv.height;
  _cardType = 'ytcross';
  setCardFormat('square');  out.crossSquare = cv.height;
  setCardFormat('landscape'); out.crossLand = cv.height;
  _cardType = 'ytboard';
  setCardFormat('landscape'); out.boardLand = cv.height;
  document.getElementById('card-overlay').style.display = 'none';
  return out;
});
check(sizes.want > sizes.board,
      'the crossing card asks for more depth than the board card',
      `${sizes.want} vs ${sizes.board}`);
check(sizes.openCross === sizes.want,
      'the opener gives the crossing card its own depth',
      `${sizes.openCross} (want ${sizes.want})`);
check(sizes.crossLand === sizes.want,
      'the landscape toggle gives the crossing card its own depth',
      `${sizes.crossLand} (want ${sizes.want})`);
check(sizes.openBoard === sizes.board && sizes.boardLand === sizes.board,
      'and the board card is left at its own',
      `open ${sizes.openBoard}, toggle ${sizes.boardLand} (want ${sizes.board})`);
check(sizes.crossSquare === 1080, 'square is untouched by any of it', sizes.crossSquare);

check(errs.length === 0, 'no page errors', errs.slice(0, 2).join(' | '));
console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
await browser.close();
server.close();
process.exit(fails ? 1 : 0);
