// CONTENT THAT ESCAPES ITS .page DIV RENDERS ON EVERY ROUTE.
//
// This whole site is one document: each route is a `<div class="page">` and
// `.page { display: none }` hides the ones that are not active. An element
// that ends up OUTSIDE every .page is therefore never hidden by anything --
// it shows on /soon, on /badges, on /streams, on all of them at once.
//
// Shipped 2026-12-15 and reported as "/soon shows half the homepage". The
// cause was one stray `</div>`: a hand-written `<div class="songs-grid">` was
// replaced by a generated host, its opening tag went and its closing tag
// stayed. HTML parsers do not complain -- `</div>` closes the nearest div IN
// SCOPE, and `<section>` is not a scope boundary, so it reached past the
// section and closed `#page-home` itself. Everything after the targets
// section (the catalog total, the milestones, the follow block) fell out of
// the home page and onto every route in the site.
//
// NOTHING WE HAD COULD SEE IT. The markup parses, every id still resolves,
// every element is present, the right page is still `.active`, and the route
// still renders its own content -- so the existing checks all passed and the
// live probes reported /soon as healthy. The symptom is only visible if you
// ask what ELSE is on the page.
//
// So the invariant is structural, not visual: every <section> belongs to some
// .page. One exception, the admin panel, which lives inside an overlay.
import { chromium } from './_playwright.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const ROOT = new URL('../../', import.meta.url).pathname;

const server = createServer(async (req, res) => {
  const p = req.url.split('?')[0];
  if (p.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{}');
  }
  const file = (p === '/' || !p.includes('.')) ? '/index.html' : p;
  try {
    const body = await readFile(ROOT + file.replace(/^\//, ''));
    const ext = file.split('.').pop();
    res.writeHead(200, { 'content-type': {
      html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json',
      png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp',
      woff2: 'font/woff2', mp4: 'video/mp4',
    }[ext] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

let fails = 0;
const check = (cond, name, detail = '') => {
  if (cond) console.log(`  ok   ${name}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${name}${detail ? ` (${detail})` : ''}`); }
};

// The admin panel sits inside the admin overlay, which is chrome rather than a
// route. Anything else outside a .page is a containment bug.
const ALLOWED_OUTSIDE = ['admin-panel'];

const browser = await chromium.launch();

console.log('\n--- 1. every section belongs to a page');
{
  // Service workers blocked: index.html reloads on `controllerchange`, which
  // lands mid-evaluate and kills the run having asserted nothing.
  const p = await browser.newPage({ serviceWorkers: 'block' });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof showPage === 'function', null, { timeout: 15000 });
  await p.waitForTimeout(500);

  const stray = await p.evaluate((allowed) => {
    return [...document.querySelectorAll('body section')]
      .filter(e => !e.closest('.page'))
      .filter(e => !allowed.some(c => e.classList.contains(c)))
      .map(e => 'section' + (e.id ? '#' + e.id : '') +
                (typeof e.className === 'string' && e.className.trim()
                  ? '.' + e.className.trim().split(/\s+/)[0] : ''));
  }, ALLOWED_OUTSIDE);
  check(stray.length === 0,
        'no section sits outside every .page, where nothing can hide it',
        stray.join(', ') || 'all contained');

  // THE PAGE DIVS THEMSELVES must still be siblings. A stray close tag can
  // also nest one page inside another, which hides a whole route whenever its
  // parent is inactive -- same cause, opposite symptom.
  const nested = await p.evaluate(() =>
    [...document.querySelectorAll('.page')]
      .filter(e => e.parentElement.closest('.page'))
      .map(e => e.id));
  check(nested.length === 0, 'and no page is nested inside another page',
        nested.join(', ') || 'all siblings');

  // #page-home is the one that lost half its contents, so it is named.
  const home = await p.evaluate(() => {
    const h = document.getElementById('page-home');
    return { n: h ? h.children.length : null,
             has: ['songs', 'catalog-total-section', 'more-milestones-section', 'follow']
                  .filter(id => { const e = document.getElementById(id);
                                  return e && e.closest('#page-home'); }) };
  });
  check(home.has.length === 4,
        'and the home page still contains all of its own sections',
        home.has.join(', ') || 'none found');
  await p.close();
}

console.log('\n--- 2. a route shows its own content and nothing else');
{
  // THE USER-FACING HALF. The structural check above is what fails first, but
  // this is the sentence the bug was reported in: "/soon shows half the
  // homepage". Asserted on the rendered page, so a future escape by some other
  // mechanism is caught even if it is not a <section>.
  const p = await browser.newPage({ viewport: { width: 412, height: 915 }, serviceWorkers: 'block' });
  await p.goto(base + '/soon', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof showPage === 'function', null, { timeout: 15000 });
  await p.waitForTimeout(2000);

  const onSoon = await p.evaluate(() => {
    const vis = (e) => !!e && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    return {
      active: [...document.querySelectorAll('.page.active')].map(e => e.id).join(','),
      teaser: vis(document.getElementById('page-recapsoon')),
      homeBits: ['songs', 'catalog-total-section', 'more-milestones-section', 'follow']
                .filter(id => vis(document.getElementById(id))),
    };
  });
  check(onSoon.active === 'page-recapsoon', 'the takeover is the active page on /soon', onSoon.active);
  check(onSoon.teaser, 'and the teaser itself is rendered', String(onSoon.teaser));
  check(onSoon.homeBits.length === 0,
        'and no home-page section is visible underneath it',
        onSoon.homeBits.join(', ') || 'none leaked');
  await p.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
