// The scrobbler help sheet opens by itself on home / leaderboard / badges —
// and only there, for every fan once per page per session, never on top of
// another modal, and never consumed by a reload nobody has read yet.
//
// Run: node .github/scripts/test_scrobbler_help_autoopen.mjs
//
// WHY THIS EXISTS. An auto-opening modal is the most intrusive thing a page
// can do, and every one of the four rules below is the difference between
// telling fans something once and nagging them on every page. Each fails
// silently in its own direction:
//
//   wrong pages      a sheet about scrobbling over /streams or /vote
//   never again      one showing per SESSION meant whichever listed page a
//                    fan landed on first was the only one that delivered;
//                    one per PAGE is the ask, and the cap is three
//   stacked modals   the tutorial, the guided tour and the Recap takeover
//                    each own the screen on their own terms; a second sheet
//                    on top is two dialogs deep with no way to read either
//   eaten by a       the page reloads itself on a service-worker
//   reload           controllerchange, one to two seconds after load. A
//                    session stamp written at OPEN time outlives the document
//                    and marks the fan as told; they then see nothing, all
//                    session, on all three pages. §7.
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
// WAIT FOR IT TO OPEN, NEVER SLEEP AND LOOK — and `/` is why. The service
// worker takes control a second or two after load and reloads the document,
// so the timer that opens the sheet is the SECOND document's: on home it
// lands past any fixed sleep tuned to the first. A `settle(); isOpen()` there
// reported the sheet broken while the product was correct, which is the
// mirror image of the bug §7 covers and costs exactly as much to chase.
// waitForFunction also survives the navigation, which page.evaluate does not.
const waitOpen = (page, ms = 12000) => page.waitForFunction(() => {
  const o = document.getElementById('sb-help-overlay');
  return !!o && o.style.display !== 'none';
}, null, { timeout: ms }).then(() => true, () => false);

// ── §1 it opens on each of the three pages, cold ────────────────────────────
for (const [path, label] of [['/', 'home'], ['/leaderboard', 'leaderboard'], ['/badges', 'badges']]) {
  const { ctx, page, ok } = await visit(path);
  check(ok, `${label}: the page loaded and the hook exists`);
  if (ok) check(await waitOpen(page), `${label}: the sheet opened by itself`);
  await ctx.close();
}

// ── §2 and nowhere else ─────────────────────────────────────────────────────
for (const [path, label] of [['/streams', 'streams'], ['/vote', 'vote']]) {
  const { ctx, page, ok } = await visit(path);
  if (ok) { await settle(page); check(!(await isOpen(page)), `${label}: NOT a listed page, so the sheet stays shut`); }
  await ctx.close();
}

// ── §3 a fan who is ALREADY counting is shown it too ────────────────────────
// This section used to assert the opposite, and the inversion is the point.
// It was gated on `lfmNoticeNeeded()` — the outage banner's own "does this
// fan still need telling", false the moment any working scrobbler is linked.
// The owner dropped that on 2026-12-21: the sheet is not only "connect
// something", it is Chartsfy vs the extension and the don't-double-count
// rule, so a fan with one of the two is exactly who still needs the other
// half. It comes off when the fandom is migrated, not before.
//
// THE PAIR IS WHAT MAKES THIS WORTH ANYTHING. "A covered fan sees it" alone
// passes if lfmNoticeNeeded has quietly started returning true for some
// unrelated reason. Asserting that it still says FALSE while the sheet opens
// anyway is what proves the gate is not consulted.
{
  const { ctx, page, ok } = await visit('/badges', { covered: true });
  if (ok) {
    check(await waitOpen(page), 'a fan who already has a working scrobbler is shown it as well');
    check(await page.evaluate(() => window.lfmNoticeNeeded() === false),
          'and the banner still says that fan needs no telling — so the gate really is gone');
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
    check(await waitOpen(page), 'and opens on the next page once that modal has gone');
  }
  await ctx.close();
}

// ── §5 once per PAGE per browsing session: three at most, then quiet ────────
// This section asserted the opposite until 2026-12-21 — one showing per
// session, whichever listed page a fan happened to land on first. The owner
// hit exactly that and reported it: *"i only saw it on the homepage, but not
// on my badges and on the leaderboard"*. Three pages were named when the
// feature was asked for, and only one of them ever delivered.
//
// BOTH HALVES MATTER AND ONLY TOGETHER. "It reopens on the next page" alone
// passes on a sheet with no stamp at all, which is a modal on every single
// navigation; "it stops eventually" alone passes on the old behaviour. So:
// each of the three gets its own showing, and a page already dismissed does
// not come back.
{
  const { ctx, page, ok } = await visit('/badges');
  if (ok) {
    check(await waitOpen(page), 'page 1 of 3: it opened on badges');
    await page.evaluate(() => closeScrobblerHelp());

    await page.evaluate(() => showPage('leaderboard'));
    check(await waitOpen(page), 'page 2 of 3: and again on the leaderboard, having been dismissed on badges');
    await page.evaluate(() => closeScrobblerHelp());

    await page.evaluate(() => showPage('home'));
    check(await waitOpen(page), 'page 3 of 3: and again on home');
    await page.evaluate(() => closeScrobblerHelp());

    // THE CAP. Back round the same three, all dismissed: nothing reopens.
    let reopened = null;
    for (const p of ['badges', 'leaderboard', 'home']) {
      await page.evaluate((x) => showPage(x), p);
      await settle(page);
      if (await isOpen(page)) { reopened = p; break; }
    }
    check(reopened === null, 'and that is the cap — no fourth showing in the same visit',
          reopened ? `reopened on ${reopened}` : 'three, then quiet');
    check((await page.evaluate(() => { try { return sessionStorage.getItem('bu_sb_help_seen_pages_v1'); } catch (e) { return null; } }) || '')
            .split(',').filter(Boolean).sort().join(',') === 'badges,home,leaderboard',
          'and all three pages are recorded, not one flag for the session');
  }
  await ctx.close();
}

// ── §6 it is closeable, and does not leave the page stuck ───────────────────
// openScrobblerHelp sets body.overflow = hidden. An auto-opened sheet whose
// close path failed would leave every fan unable to scroll the site.
{
  const { ctx, page, ok } = await visit('/badges');
  if (ok) {
    await waitOpen(page);
    await page.evaluate(() => closeScrobblerHelp());
    check(!(await isOpen(page)), 'it closes');
    check(await page.evaluate(() => document.body.style.overflow !== 'hidden'),
          'and the page scrolls again afterwards');
  }
  await ctx.close();
}

// ── §7 a reload while it is up must not consume the session ────────────────
// THE BUG THIS FILE WAS GREEN THROUGH, reported as "I don't see the pop up".
//
// index.html reloads itself when a new service worker takes control
// (`controllerchange`), which on a fresh build lands one to two seconds after
// load — the same window the auto-open waits out. Measured on home: the sheet
// opened at ~1800ms and the document was torn down at ~2200ms. The session
// stamp used to be written just BEFORE opening, so it survived in
// sessionStorage while the sheet did not: the fan was marked as told and then
// never told, for the rest of the session, on all three pages.
//
// It is a RACE, so §1 passed on one run and failed on the next — which is the
// worst way for this to be wrong, because the report arrives against a green
// test. page.reload() stands in for the service worker deliberately: same
// class of event, and deterministic, where waiting for a real controllerchange
// would reintroduce the timing that hid it.
{
  const { ctx, page, ok } = await visit('/badges');
  if (ok) {
    check(await waitOpen(page), 'reload: it opened before the reload');
    await page.reload({ waitUntil: 'domcontentloaded' });
    check(await waitOpen(page), 'reload: and opens again in the new document, having never been read');
    check(await page.evaluate(() => { try { return sessionStorage.getItem('bu_sb_help_seen_pages_v1'); } catch (e) { return 'err'; } }) === null,
          'reload: nothing was stamped, because nobody dismissed it');
    // And the stamp still works when a fan really does dismiss it, or this
    // becomes a sheet on every page of every visit.
    await page.evaluate(() => closeScrobblerHelp());
    check(await page.evaluate(() => { try { return sessionStorage.getItem('bu_sb_help_seen_pages_v1'); } catch (e) { return null; } }) === 'badges',
          'reload: dismissing it stamps THAT PAGE, named, not a session flag');
  }
  await ctx.close();
}

await browser.close();
server.close();
console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
