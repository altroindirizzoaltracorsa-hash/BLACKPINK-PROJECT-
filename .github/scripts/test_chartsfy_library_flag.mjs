// `?cfyLibrary=1` survives the router, so the opt-in Chartsfy library scope
// can actually be asked for.
//
// Run: node .github/scripts/test_chartsfy_library_flag.mjs
//
// WHY THIS EXISTS. The flag shipped reading `location.search` at click time
// and could never have worked, because this site's router replaceStates to a
// bare path with no query while it resolves the route. Two separate faults,
// and the first is what the owner hit:
//
//   /account is not a page at all. It is in neither PAGE_PATHS nor
//   pathToPage's special cases, so it resolves to `home` -- which is why
//   visiting /account?cfyLibrary=1 lands on the homepage. The Connect
//   Chartsfy button lives in the settings panel on /badges; /account has only
//   ever been where the OAuth callback lands.
//
//   The query is gone by click time. showPage replaceStates to PAGE_PATHS[page]
//   whenever the current path does not already resolve to the page being
//   shown, and that rewrite carries no query string. So the flag vanishes on
//   /account (rewritten to `/`) and happens to survive on /badges (already its
//   own route) -- a distinction nobody should have to know, which is why it is
//   captured at parse time now instead.
//
// A SOURCE CHECK COULD NOT HAVE CAUGHT EITHER. The flag was read, the body was
// built correctly, and the whole chain was present in the file; what was wrong
// is that the value had been deleted before anything read it. Hence a browser.
//
// WHAT IS NOT DRIVEN HERE, said plainly rather than left as a gap: the click
// itself. connectChartsfy needs a Supabase session and `sb` is a module-level
// const in a classic script, so it is not reachable to stub and no session can
// be obtained offline -- the handler returns "Sign in first" before it would
// fetch. The body it builds from this flag is pinned in
// test_chartsfy_auth.mjs §12b instead; what this file owns is that the flag
// still has a value when that code runs.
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

async function visit(path) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 950 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      sessionStorage.setItem('bu_recap_soon_seen_v1', '1');
    } catch (e) {}
  });
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  // Wait on the condition, never a fixed sleep: this page's third parties are
  // unreachable from a sandboxed session and each must time out before the
  // inline scripts below them run, so the right delay is machine-dependent.
  const ok = await page.waitForFunction(
    () => typeof window.connectChartsfy === 'function' && typeof window.showPage === 'function',
    null, { timeout: 60000 }).then(() => true, () => false);
  return { ctx, page, ok };
}

// THE PAGE NAVIGATES UNDER THE READ, AND RETRYING IS THE ONLY THING THAT
// SURVIVES IT. A cold load reloads itself when the service worker takes
// control, and /badges also re-syncs auth; page.evaluate throws "Execution
// context was destroyed", and waitForFunction is no better here because the
// handle it returns is invalidated before .jsonValue() can read it -- which is
// how this file crashed twice. So: wait for init, read, and on a destroyed
// context go round again against the new document.
//
// THAT RACE IS NOT A TEST ARTEFACT, it is the product behaviour §1b exists for.
// EVERY read goes through this, not just the state read. Patching the calls
// that happened to crash leaves the rest flaking in CI, and a test that fails
// at random teaches people to re-run it rather than read it. `page.$` threw
// here too, one section after the evaluate was fixed.
async function read(page, fn, tries = 6) {
  for (let i = 0; i < tries; i++) {
    try {
      await page.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 60000 });
      return await fn();
    } catch (e) {
      if (i === tries - 1) throw e;
      await page.waitForTimeout(500);
    }
  }
}

const state = (page) => read(page, () => page.evaluate(() => ({
  captured: window.__CFY_LIB === 1,
  stored: (() => { try { return sessionStorage.getItem('bu_cfy_library_v1'); } catch (e) { return 'threw'; } })(),
  liveQuery: new URLSearchParams(location.search).get('cfyLibrary'),
  path: location.pathname,
  // VISIBILITY IS A CLASS, NOT AN INLINE STYLE: `.page { display: none }` with
  // `.page.active { display: block }`. Filtering on `style.display !== 'none'`
  // matches EVERY page, so the first version of §1 passed while asserting
  // nothing -- a check that passes on everything.
  active: [...document.querySelectorAll('.page.active')].map(p => p.id),
  // Read in the same pass as the flag, so the button's presence and the flag's
  // survival are observed on ONE document. Two separate reads can straddle the
  // reload and report a state that never existed.
  hasButton: !!document.getElementById('chartsfy-connect-btn'),
})));

// ── 1. the owner's report, reproduced: /account IS the homepage ─────────────
console.log('\n--- 1. /account?cfyLibrary=1 renders home, and the flag still survives');
{
  const { ctx, page, ok } = await visit('/account?cfyLibrary=1');
  check(ok, 'page initialised');
  if (ok) {
    const s = await state(page);
    // NOT a bug to fix -- /account is deliberately not a route. It is asserted
    // so that the next reader meets the explanation instead of the symptom.
    // Exactly one page, or "resolves to home" would pass on a page showing
    // everything at once.
    check(s.active.length === 1 && s.active[0] === 'page-home',
          '/account resolves to the homepage, as pathToPage says it must', s.active.join(',') || 'none');
    check(s.liveQuery === null,
          'and the router has already deleted the query — so reading location.search here is reading nothing',
          String(s.liveQuery));
    check(s.captured, 'but the parse-time capture holds it: __CFY_LIB === 1');

    // ── 1b. and it survives the reload, which is the half a variable cannot ──
    //
    // The service worker reloads the document on controllerchange, one to two
    // seconds after load on a fresh build -- so on exactly the load somebody
    // uses to try this out. By then the router has deleted the query and the
    // window variable goes with the first document, so a parse-time variable
    // alone leaves the second document asking for the narrow scope. That is
    // silent: from outside it looks identical to Chartsfy refusing the wider
    // scope. Driven here as a navigation to a bare path, which is what the
    // reload amounts to.
    check(s.stored === '1', 'it is also persisted for the tab', String(s.stored));
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    const after = await state(page);
    check(after.liveQuery === null, 'reloaded on a bare path with no query at all');
    check(after.captured, 'and the flag is STILL set — the reload cannot eat it');

    // Navigating on to the page that holds the button keeps it too, which is
    // the route the owner actually takes out of /account.
    await page.goto(base + '/badges', { waitUntil: 'domcontentloaded' });
    check((await state(page)).captured, 'and it carries from /account through to /badges');
  }
  await ctx.close();
}

// ── 2. /badges, where the button actually is ────────────────────────────────
console.log('\n--- 2. /badges?cfyLibrary=1 — the page that holds Connect Chartsfy');
{
  const { ctx, page, ok } = await visit('/badges?cfyLibrary=1');
  check(ok, 'page initialised');
  if (ok) {
    const s = await state(page);
    check(s.captured, 'the flag is captured', `path=${s.path}`);
    check(s.hasButton, 'and the Connect Chartsfy button is on this page');
  }
  await ctx.close();
}

// ── 3. no flag means no flag — the default must not have moved ──────────────
console.log('\n--- 3. without it, nothing is captured');
{
  const { ctx, page, ok } = await visit('/badges');
  check(ok, 'page initialised');
  if (ok) {
    const s = (await state(page)).captured;
    check(s === false, 'no capture at all, so every ordinary link asks for the narrow scope', String(s));
  }
  await ctx.close();
}

// A value that is not exactly '1' must not widen anything either: the flag is
// a deliberate switch, and `?cfyLibrary=0` reading as ON is the kind of thing
// that gets typed once and never noticed.
console.log('\n--- 3b. and only "1" counts');
{
  const { ctx, page, ok } = await visit('/badges?cfyLibrary=0');
  check(ok, 'page initialised');
  if (ok) check((await state(page)).captured === false, 'cfyLibrary=0 does not widen the scope');
  await ctx.close();
}

// ── 4. the handler reads the capture, never the live query ──────────────────
console.log('\n--- 4. connectChartsfy reads the capture (source)');
{
  const raw = await readFile(ROOT + '/index.html', 'utf8');
  // Comments stripped first: the fix is explained in prose directly above the
  // code, so an unstripped search matches the explanation rather than the
  // statement -- the trap that made test_today_server_floor fail on correct
  // code, and the reason this file strips before every source assertion.
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const fn = (src.match(/async function connectChartsfy\(\)[\s\S]{0,2200}?\n\}/) || [''])[0];
  check(fn.length > 200, 'found connectChartsfy', String(fn.length));
  check(/const wantLibrary = window\.__CFY_LIB === 1;/.test(fn),
        'wantLibrary comes from the parse-time capture');
  check(!/cfyLibrary/.test(fn),
        'and the handler never touches location.search for it — that read is always too late');
  // The capture has to happen before the router can rewrite, which means the
  // early inline script in <head>, not anywhere further down the file.
  const head = raw.slice(0, raw.indexOf('<meta charset'));
  check(/cfyQ\.get\('cfyLibrary'\) *=== *'1'/.test(head) && /__CFY_LIB *= *1/.test(head),
        'the capture sits in the head script that runs before the router');
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails.length}`);
process.exit(fails.length ? 1 : 0);
