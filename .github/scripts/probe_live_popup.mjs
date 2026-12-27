// probe_live_popup.mjs -- why the milestone popup is or is not on the LIVE page.
//
// READ-ONLY. It loads the real site in a real browser and REPORTS; it clicks
// nothing, signs in to nothing and writes nothing anywhere. It exists because
// three rounds of this were spent reasoning about a local copy: index.html is
// byte-identical to production and the local harness shows the popup, so the
// difference is the live environment -- real third-party scripts, the real
// service worker, the real API, a real JS error -- and none of that is visible
// from here.
//
// It prints aggregates and page state only. No fan data is read.
import { chromium } from './_playwright.mjs';

const URL_ = process.env.PROBE_URL || 'https://www.blinksunited.com/?ms_pop_preview=1';
const WAIT = Number(process.env.PROBE_WAIT || 14000);

const browser = await chromium.launch();
// NOT blocked here, unlike the tests: the service worker is one of the
// suspects, so the probe has to meet it.
const ctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
// BEFORE ANY PAGE SCRIPT RUNS. "The query never arrived" and "the page
// cleared it before our code read it" both end with an empty location.search
// and have completely different fixes, so the earliest possible reading is
// what tells them apart.
await ctx.addInitScript(() => {
  try {
    window.__earlySearch = location.search;
    window.__earlyHref = location.href;
    window.__earlyReadyState = document.readyState;
  } catch (e) {}
});
// A RETURNING VISITOR by default, which is what nearly every real fan is. A
// fresh browser profile is a FIRST visit, so the tutorial opens, legitimately
// owns the screen, and the popup correctly waits it out -- measuring the
// tutorial rather than this feature. Set PROBE_FIRST_VISIT=1 to see that case
// on purpose.
if (!process.env.PROBE_FIRST_VISIT) {
  await ctx.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
}
const page = await ctx.newPage();

const errors = [];
const failedReq = [];
page.on('pageerror', e => errors.push(String(e && e.message || e).slice(0, 200)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160)); });
page.on('requestfailed', r => {
  const u = r.url();
  if (/\/api\//.test(u)) failedReq.push(u.split('?')[0] + ' -- ' + (r.failure()?.errorText || '?'));
});

const apiCalls = [];
page.on('response', async r => {
  if (!/\/api\/youtube-milestones/.test(r.url())) return;
  let crossings = null;
  try { crossings = ((await r.json()).crossings || []).length; } catch (e) {}
  apiCalls.push({ status: r.status(), crossings, url: r.url().replace(/^https?:\/\/[^/]+/, '') });
});

const resp = await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log('HTTP          :', resp && resp.status(), '->', page.url());
// The redirect chain, if any: a canonical-host redirect that drops the query
// is the obvious suspect and is invisible from the final URL alone.
let chain = [], rq = resp && resp.request();
while (rq) { chain.unshift(rq.url()); rq = rq.redirectedFrom(); }
console.log('redirects     :', chain.length > 1 ? chain.join('  ->  ') : '(none)');
const early = await page.evaluate(() => ({
  search: typeof window.__earlySearch === 'string' ? window.__earlySearch : '(init script never ran)',
  href: window.__earlyHref || '?',
  ready: window.__earlyReadyState || '?',
})).catch(() => ({ search: '(unreadable)', href: '?', ready: '?' }));
console.log('search BEFORE page scripts:', JSON.stringify(early.search), ' readyState:', early.ready);
console.log('href  BEFORE page scripts :', early.href);

await page.waitForFunction(() => typeof window.maybeShowMilestonePop === 'function', { timeout: 45000 })
  .then(() => console.log('script parsed : yes'))
  .catch(() => console.log('script parsed : NO -- the deployed page has no maybeShowMilestonePop'));

await page.waitForTimeout(WAIT);

const state = await page.evaluate(() => {
  const area = innerWidth * innerHeight;
  const vis = [...document.querySelectorAll('.page')]
    .filter(e => getComputedStyle(e).display !== 'none').map(e => e.id);
  const blockers = [...document.querySelectorAll(
    '[class*="overlay"],[class*="modal"],[class*="popup"],[id*="overlay"],[id*="modal"],[id*="popup"],dialog[open]')]
    .filter(el => {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0'
        && (cs.position === 'fixed' || cs.position === 'absolute') && r.width * r.height >= area * 0.5;
    })
    .map(el => (el.id ? '#' + el.id : '') + '.' + String(el.className || '').slice(0, 28));
  let seen = '(unreadable)';
  try { seen = localStorage.getItem('bu_ms_pop_seen_v1') || '(empty)'; } catch (e) {}
  let tut = '(unreadable)';
  try { tut = localStorage.getItem('bu_tutorial_seen') ? 'seen' : 'NOT seen -- tutorial will open'; } catch (e) {}
  return {
    pagesVisible: vis.join(',') || '(none)',
    popup: !!document.getElementById('ms-pop'),
    previewFlag: typeof MS_POP_PREVIEW !== 'undefined' ? MS_POP_PREVIEW : '(not defined)',
    // THE THREE FACTS SIDE BY SIDE. They currently contradict each other: the
    // query arrives, the constant reads false. One of these is lying and the
    // probe should say which rather than leave it to be reasoned out.
    searchNow: location.search,
    reTestNow: /[?&]ms_pop_preview=1/.test(location.search || ''),
    fnSaysNow: typeof msPopPreview === 'function' ? msPopPreview() : '(no fn)',
    navEntries: (performance.getEntriesByType('navigation') || []).map(e => e.type).join(','),
    withinHours: typeof MS_POP_WITHIN_HOURS !== 'undefined' ? MS_POP_WITHIN_HOURS : '(not defined)',
    takeoverLive: typeof WR_RECAP_LAUNCH !== 'undefined' ? Date.now() < WR_RECAP_LAUNCH : '(not defined)',
    recapSkipped: typeof recapSoonSkipped === 'function' ? recapSoonSkipped() : '(not defined)',
    crossingsHeld: Array.isArray(window._ytCrossings) ? window._ytCrossings.length : '(not set)',
    blockers, seen, tutorial: tut,
    sw: navigator.serviceWorker && navigator.serviceWorker.controller ? 'controlling' : 'none',
  };
});

console.log('page shown    :', state.pagesVisible);
console.log('POPUP PRESENT :', state.popup ? 'YES' : 'no');
console.log('preview flag  :', state.previewFlag, ' window(h):', state.withinHours);
console.log('search now    :', JSON.stringify(state.searchNow),
            ' regex now:', state.reTestNow, ' msPopPreview():', state.fnSaysNow);
console.log('navigation    :', state.navEntries, '  (reload = the page restarted itself)');
console.log('takeover live :', state.takeoverLive, ' teaser skipped:', state.recapSkipped);
console.log('crossings held:', state.crossingsHeld);
console.log('blockers      :', state.blockers.length ? state.blockers.join(' | ') : '(none)');
console.log('seen-stamp    :', state.seen);
console.log('tutorial      :', state.tutorial);
console.log('service worker:', state.sw);
console.log('API calls     :', apiCalls.length ? JSON.stringify(apiCalls) : '(the page never called it)');
if (failedReq.length) console.log('failed /api/  :', failedReq.join(' | '));
console.log('JS errors     :', errors.length ? errors.slice(0, 6).join(' | ') : '(none)');

await page.screenshot({ path: 'live-popup.png' });
await browser.close();
