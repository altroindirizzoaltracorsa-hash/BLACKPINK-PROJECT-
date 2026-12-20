// The scrobbler help sheet opens by itself on home / leaderboard / badges —
// and only there, only for fans who need it, only once a session, and never
// on top of another modal.
//
// Run: node .github/scripts/test_scrobbler_help_autoopen.mjs
//
// WHY THIS EXISTS. An auto-opening modal is the most intrusive thing a page
// can do, and every one of the four rules below is the difference between
// telling fans something once and nagging them on every page. Each fails
// silently in its own direction:
//
//   wrong pages      a sheet about scrobbling over /streams or /vote
//   wrong fans       a fan already on Chartsfy IS counting, and a sheet
//                    explaining how to start counting tells them their
//                    choice failed — the exact fault the outage banner
//                    shipped with, and far louder in a modal
//   every page       home → leaderboard → badges is ONE visit, not three
//                    interruptions
//   stacked modals   the tutorial, the guided tour and the Recap takeover
//                    each own the screen on their own terms; a second sheet
//                    on top is two dialogs deep with no way to read either
//
// IT IS DRIVEN IN A BROWSER, because none of that is visible in the source.
// A check that greps for the page list passes while the hook is never called,
// while it is called before the overlay guard, and while the session stamp is
// written whether or not the sheet opened.
//
// THE TAKEOVER IS WHY `/` IS NOT LOADED COLD HERE. Until WR_RECAP_LAUNCH a
// bare `/` renders the Recap teaser instead of home, and routeInitial returns
// before the hook — correctly, since that page is a full-screen celebration.
// So the home case is driven through the same skip a reader takes on the way
// out of the teaser, which is how a real fan reaches home today.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const SPA = /^\/(countdowns|voting|vote|streams|charts|badges|leaderboard|account|feedback|soon|recap|wrapped)(\/|$)/;
let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = p === '/' ? '/index.html' : SPA.test(p) ? '/index.html' : p;
  try {
    const b = await readFile(ROOT + file);
    const e = file.split('.').pop();
    res.writeHead(200, { 'content-type': { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[e] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

// The tutorial owns the screen on a genuinely first visit and would block the
// sheet every time — correctly, which is checked on purpose in §4. Marked
// seen in the other sections so they measure THIS feature and not that one.
async function visit(path, { covered = false, tutorial = true, skipTeaser = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 950 } });
  const page = await ctx.newPage();
  await page.addInitScript(([cov, tut, skip]) => {
    try {
      if (cov) localStorage.setItem('bu_lfm_covered_v1', '1');
      if (tut) localStorage.setItem('bu_tutorial_seen', '1');
      if (skip) sessionStorage.setItem('bu_recap_soon_seen_v1', '1');
    } catch (e) {}
  }, [covered, tutorial, skipTeaser]);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  // Wait on the condition, never a fixed sleep: the page's third parties are
  // unreachable from a sandboxed session and must time out before the inline
  // scripts below them run.
  const ok = await page.waitForFunction(
    () => typeof window.maybeAutoOpenScrobblerHelp === 'function' && typeof window.lfmNoticeNeeded === 'function',
    null, { timeout: 60000 }).then(() => true, () => false);
  return { ctx, page, ok };
}
// The hook waits 1200ms before opening, so anything shorter measures nothing.
const settle = (page) => page.waitForTimeout(2200);
const isOpen = (page) => page.evaluate(() => {
  const o = document.getElementById('sb-help-overlay');
  return !!o && o.style.display !== 'none';
});

// ── §1 it opens on each of the three pages, cold ────────────────────────────
for (const [path, label] of [['/', 'home'], ['/leaderboard', 'leaderboard'], ['/badges', 'badges']]) {
  const { ctx, page, ok } = await visit(path);
  check(ok, `${label}: the page loaded and the hook exists`);
  if (ok) { await settle(page); check(await isOpen(page), `${label}: the sheet opened by itself`); }
  await ctx.close();
}

// ── §2 and nowhere else ─────────────────────────────────────────────────────
for (const [path, label] of [['/streams', 'streams'], ['/vote', 'vote']]) {
  const { ctx, page, ok } = await visit(path);
  if (ok) { await settle(page); check(!(await isOpen(page)), `${label}: NOT a listed page, so the sheet stays shut`); }
  await ctx.close();
}

// ── §3 not for a fan who is already counting ────────────────────────────────
// This is the one that matters most: it is the banner's own bug in a modal.
{
  const { ctx, page, ok } = await visit('/badges', { covered: true });
  if (ok) {
    await settle(page);
    check(!(await isOpen(page)), 'a fan with a working scrobbler is not shown it at all');
    check(await page.evaluate(() => window.lfmNoticeNeeded() === false),
          'and lfmNoticeNeeded() is what said so — one rule, shared with the banner');
  }
  await ctx.close();
}

// ── §4 never on top of another modal ────────────────────────────────────────
{
  // Driven from /streams, which §2 shows never auto-opens: that leaves no
  // session stamp to interfere, and avoids the load-time navigation that the
  // badges and leaderboard routes kick off. The guard is page-independent, so
  // the page it is called ON is the argument, not the URL.
  const { ctx, page, ok } = await visit('/streams');
  if (ok) {
    await settle(page);
    // Matched on the class pattern every overlay on this page already uses,
    // so this stands in for the tutorial, the tour and the takeover at once.
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'test-overlay';
      d.style.cssText = 'position:fixed;inset:0;background:#000;z-index:9999';
      document.body.appendChild(d);
    });
    await page.evaluate(() => maybeAutoOpenScrobblerHelp('badges'));
    await settle(page);
    check(!(await isOpen(page)), 'another overlay is open, so the sheet waits');
    // AND IT IS NOT GIVEN UP ON: the stamp must not have been written, or the
    // fan is never told at all because the tutorial happened to be first.
    await page.evaluate(() => document.querySelector('.test-overlay').remove());
    await page.evaluate(() => maybeAutoOpenScrobblerHelp('badges'));
    await settle(page);
    check(await isOpen(page), 'and opens on the next page once that modal has gone');
  }
  await ctx.close();
}

// ── §5 once per browsing session ────────────────────────────────────────────
{
  const { ctx, page, ok } = await visit('/badges');
  if (ok) {
    await settle(page);
    check(await isOpen(page), 'session: it opened the first time');
    await page.evaluate(() => closeScrobblerHelp());
    // Two more listed pages in the same session.
    for (const p of ['leaderboard', 'home']) {
      await page.evaluate((x) => showPage(x), p);
      await settle(page);
    }
    check(!(await isOpen(page)), 'session: and does NOT reopen on the next two listed pages');
  }
  await ctx.close();
}

// ── §6 it is closeable, and does not leave the page stuck ───────────────────
// openScrobblerHelp sets body.overflow = hidden. An auto-opened sheet whose
// close path failed would leave every fan unable to scroll the site.
{
  const { ctx, page, ok } = await visit('/badges');
  if (ok) {
    await settle(page);
    await page.evaluate(() => closeScrobblerHelp());
    check(!(await isOpen(page)), 'it closes');
    check(await page.evaluate(() => document.body.style.overflow !== 'hidden'),
          'and the page scrolls again afterwards');
  }
  await ctx.close();
}

await browser.close();
server.close();
console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
