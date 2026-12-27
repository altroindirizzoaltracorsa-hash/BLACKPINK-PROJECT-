// test_yt_milestone_pop.mjs -- the homepage milestone popup.
//
// Every rule here is invisible in the source. A grep finds the popup markup
// whether or not it ever opens, whether it opens twice, and whether it opens
// on top of the tutorial. So this drives the real page.
import { chromium } from './_playwright.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';

let fails = 0;
const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${got}`}`); if (!ok) fails++; };

const CROSSING = {
  videoId: 'abc123', title: 'ROSÉ & Bruno Mars - APT. (Official Music Video)',
  channel: 'BLACKPINK', artist: 'ROSÉ', kind: 'mv',
  milestone: 2800000000, firstSeenAbove: '2026-12-12',
  // DETECTED JUST NOW. "An hour ago" was the first version and it broke the
  // whole suite on the day the feature shipped: the start floor is a fixed
  // timestamp, and an hour before the test ran was still before it. A fixture
  // must not be positioned relative to a constant it cannot see.
  capturedAt: new Date().toISOString(),
  views: 2822367102, next: 2900000000, gap: 77632898, daysAgo: 0,
};
// The two ways a crossing is disqualified, which are different rules and are
// tested separately: too old to still be showing, and from before the feature
// existed at all.
const STALE = { ...CROSSING, capturedAt: new Date(Date.now() - 30 * 3600000).toISOString() };
const BOARD = { asOf: '2026-12-26', sortedBy: 'soonest', hasRates: true,
  counts: { total: 1, shown: 1 }, blackpink: [], members: [], crossings: [CROSSING] };

const ROOT = path.resolve(process.cwd());
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  // Serve index.html at any unknown path, like the real SPA. `/index.html` is
  // NOT 'home' to pathToPage, so a test that loads the file directly never
  // runs the real route -- which is how the Recap takeover swallowing the
  // popup went unnoticed through a green suite.
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(200, { 'content-type': 'text/html' });
    return fs.createReadStream(path.join(ROOT, 'index.html')).pipe(res);
  }
  const ext = path.extname(f);
  res.writeHead(200, { 'content-type': ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : 'text/plain' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

const browser = await chromium.launch();
// Service workers blocked: index.html reloads itself on controllerchange,
// which destroys the context and any stub installed in it.
const ctx = await browser.newContext({ serviceWorkers: 'block' });
// A RETURNING VISITOR, in every section but the ones that say otherwise. A
// fresh profile is a FIRST visit, so the tutorial opens and owns the screen --
// and the popup then correctly waits it out, which measures the tutorial
// rather than this feature. These sections passed without it only because the
// Recap takeover used to return before `maybeShowTutorial()` ever ran; letting
// the preview past the takeover exposed that, and two checks began failing on
// correct code.
await ctx.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });

async function freshPage(crossings = [CROSSING], query = '') {
  const page = await ctx.newPage();
  await page.route('**/api/youtube-milestones*', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...BOARD, crossings }),
  }));
  // The thumbnail is decoration here; a 1x1 keeps the test off the network.
  await page.route('**/api/proxy-image*', route => route.fulfill({
    status: 200, contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
  }));
  await page.goto(`http://127.0.0.1:${PORT}/index.html${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof maybeShowMilestonePop === 'function', { timeout: 60000 });
  return page;
}
const popUp = page => page.waitForSelector('#ms-pop', { timeout: 8000 }).then(() => true).catch(() => false);

// 0. PRECONDITION. Every positive check below needs the start floor to be in
// the past; a floor dated into the future would fail them all for a reason
// that has nothing to do with the popup's behaviour, and the failures would
// read as real.
let page0 = await freshPage();
const since = await page0.evaluate(() => ({ since: MS_POP_SINCE, now: Date.now() }));
check(since.since <= since.now, 'the start floor is in the past (precondition)',
      `floor ${new Date(since.since).toISOString()} vs now ${new Date(since.now).toISOString()}`);
await page0.close();

// 1. IT OPENS, and says the thing it exists to say.
let page = await freshPage();
await page.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page.evaluate(() => maybeShowMilestonePop('home'));
check(await popUp(page), 'the popup opens on home for an unseen crossing');
const txt = await page.evaluate(() => {
  const el = document.getElementById('ms-pop');
  return el ? el.innerText.replace(/\s+/g, ' ') : '';
});
check(/2\.8 BILLION/.test(txt), 'it names the milestone passed', txt.slice(0, 90));
check(/APT\./.test(txt), 'and the video', txt.slice(0, 90));
check(/2026-12-12/.test(txt), 'and the date it was passed', txt.slice(0, 120));

// 2. NOT ON ANOTHER PAGE. It is the main page, not every page.
await page.evaluate(() => closeMilestonePop(false));
await page.evaluate(() => maybeShowMilestonePop('ytviews'));
check(!(await popUp(page)), 'it does not open on other pages');

// 3. STAMPED ON DISMISSAL, NOT ON OPEN. index.html reloads itself when the
// service worker takes over -- a second or two after load, which is this
// popup's window. Stamping at open time leaves a fan marked as told and never
// told, for ever, because the stamp survives the reload and the popup does
// not. Asserting the stamp is ABSENT after an undismissed open is the only
// check that catches it; "it reopens" passes on a popup that never stamps.
await page.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page.evaluate(() => maybeShowMilestonePop('home'));
await popUp(page);
let stamp = await page.evaluate(() => localStorage.getItem('bu_ms_pop_seen_v1') || '');
check(stamp === '', 'opening alone does not mark it seen', JSON.stringify(stamp));
await page.evaluate(() => closeMilestonePop());
stamp = await page.evaluate(() => localStorage.getItem('bu_ms_pop_seen_v1') || '');
check(/abc123:2800000000/.test(stamp), 'dismissing marks that crossing seen', JSON.stringify(stamp));

// 4. ONCE PER CROSSING. A crossing is an event, not a message: re-announcing
// it every visit for a fortnight is the nag this design is trying to avoid.
await page.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page)), 'a crossing already seen does not open again');

// 5. ...BUT THE NEXT MILESTONE ON THE SAME VIDEO IS NEW. The key carries the
// milestone, not just the video, or a video would announce once for ever.
await page.evaluate(() => maybeShowMilestonePop('home'));
const page5 = await freshPage([{ ...CROSSING, milestone: 2900000000, views: 2901000000 }]);
await page5.evaluate(() => { try { localStorage.setItem('bu_ms_pop_seen_v1', 'abc123:2800000000'); } catch (e) {} });
await page5.evaluate(() => maybeShowMilestonePop('home'));
check(await popUp(page5), 'the next milestone on the same video is announced');
await page5.close();

// 6. NOT OVER ANOTHER MODAL.
const page6 = await freshPage();
await page6.evaluate(() => {
  try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {}
  const d = document.createElement('div');
  d.className = 'fake-modal-overlay';
  d.style.cssText = 'position:fixed;inset:0;background:#000;z-index:8000';
  d.id = 'fake-blocker';
  document.body.appendChild(d);
});
await page6.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page6)), 'it does not open on top of another full-screen modal');
await page6.close();

// 6b. OLDER THAN 24 HOURS -- tested with the floor moved far back, or it is
// the FLOOR rejecting this crossing and the window is never exercised. The
// floor is a fixed instant, so while it is younger than a day the two rules
// describe exactly the same crossings and each check passes on the other's
// work. Both of these were written that way first and both passed against
// code with the rule deleted.
const page6b = await freshPage([STALE]);
await page6b.evaluate(() => {
  try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {}
  MS_POP_SINCE = Date.UTC(2020, 0, 1);          // long past: only the window can refuse now
});
await page6b.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page6b)), 'a crossing older than 24h does not open (window alone)');
await page6b.close();

// 6c. FROM BEFORE THE FEATURE -- tested with a crossing that is INSIDE the
// 24-hour window and a minute before the floor, so only the floor can refuse
// it. "Only the milestones reached from now on" is a separate rule, and this
// is what stops widening the window from resurrecting October.
const page6c = await freshPage();
await page6c.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
const floorMs = await page6c.evaluate(() => MS_POP_SINCE);
await page6c.close();
const page6d = await freshPage([{ ...CROSSING, capturedAt: new Date(floorMs - 60000).toISOString() }]);
await page6d.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page6d.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page6d)), 'a crossing a minute before the floor never opens (floor alone)');
await page6d.close();

// 7. NOTHING TO SAY, NOTHING SHOWN.
const page7 = await freshPage([]);
await page7.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page7.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page7)), 'no crossings means no popup');
await page7.close();

// 8. THE SHARE BUTTON WORKS FROM THE HOMEPAGE, where neither board has been
// loaded -- so the row has to come from the crossings list itself. This is
// why crossings carry `next` and `gap`.
const page8 = await freshPage();
await page8.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page8.evaluate(() => maybeShowMilestonePop('home'));
await popUp(page8);
await page8.click('#ms-pop .ms-pop-btn.primary');
await page8.waitForFunction(() => !/GENERATING/.test(
  (document.getElementById('card-box-label') || {}).textContent || 'GENERATING'), { timeout: 20000 }).catch(() => {});
const card = await page8.evaluate(() => {
  const cv = document.getElementById('card-canvas');
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let lit = 0;
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) lit++;
  return { lit, label: (document.getElementById('card-box-label') || {}).textContent || '' };
});
check(card.lit > 50, 'Share this draws the crossing card from the homepage', `lit=${card.lit}`);
check(/APT/.test(card.label), 'and labels it with the video', card.label);
await page8.close();

// 9. THE PREVIEW SWITCH relaxes the two eligibility rules and fabricates
// nothing -- so what it shows is a real crossing with its real date. Driven
// with a crossing that BOTH rules reject, because a preview that only defeats
// one of them would look like it worked.
const page9 = await freshPage([{ ...CROSSING, capturedAt: '2026-10-08T15:00:00.000Z', firstSeenAbove: '2026-10-08' }],
                              '?ms_pop_preview=1');
await page9.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page9.evaluate(() => maybeShowMilestonePop('home'));
check(await popUp(page9), 'the preview switch shows an old crossing');
// AND LEAVES NO TRACE. A preview that stamped would silently burn the one
// showing a genuine crossing gets, which is a bug nobody could report: the
// real milestone simply never appears.
await page9.evaluate(() => closeMilestonePop());
const st9 = await page9.evaluate(() => localStorage.getItem('bu_ms_pop_seen_v1') || '');
check(st9 === '', 'a preview does not consume the seen-stamp', JSON.stringify(st9));
await page9.evaluate(() => maybeShowMilestonePop('home'));
check(await popUp(page9), 'and can be reopened');
await page9.close();

// 9b. OFF WITHOUT THE PARAM, on the same crossing -- or the two rules above
// are not rules at all.
const page9b = await freshPage([{ ...CROSSING, capturedAt: '2026-10-08T15:00:00.000Z' }]);
await page9b.evaluate(() => { try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {} });
await page9b.evaluate(() => maybeShowMilestonePop('home'));
check(!(await popUp(page9b)), 'the same crossing stays hidden without the param');
await page9b.close();

// 10. IT WAITS OUT A FULL-SCREEN LAYER THAT IS NAMED BY ID. The home page's
// own splash is `#intro-overlay`: z-index 99999, full screen, and NO class at
// all -- so a class-only scan missed it and the popup opened underneath,
// invisible. A synthetic layer with the same shape is used rather than the
// real splash, because the splash has faded by the time a 2MB page has parsed
// and the check then races it: this exact assertion, written against the real
// one, passed against the broken code.
const page10 = await freshPage();
await page10.evaluate(() => {
  try { localStorage.removeItem('bu_ms_pop_seen_v1'); } catch (e) {}
  const d = document.createElement('div');
  d.id = 'synthetic-overlay';          // the name is in the ID, as #intro-overlay's is
  d.style.cssText = 'position:fixed;inset:0;background:#000;z-index:99999';
  document.body.appendChild(d);
});
page10.evaluate(() => { maybeShowMilestonePop('home'); });   // not awaited: it is meant to wait
await page10.waitForTimeout(1500);
const during = await page10.$('#ms-pop');
check(!during, 'it waits while a full-screen layer named only by id is up', during ? 'opened underneath it' : '');

// AND IT WAITS RATHER THAN REFUSING. The splash is transient and goes on every
// cold load, so refusing would mean the popup never appeared on the commonest
// arrival on the site -- a tempting reading of "not over another modal" that
// is wrong for this particular layer.
await page10.evaluate(() => { const d = document.getElementById('synthetic-overlay'); if (d) d.remove(); });
check(await popUp(page10), 'and opens once it goes (waited, not refused)');

// Playwright calls the popup "visible" while it is completely covered -- it
// has a box and is not display:none -- so ask the browser what is actually
// painted at the popup's centre.
const onTop = await page10.evaluate(() => {
  const el = document.getElementById('ms-pop');
  const card = el && el.querySelector('.ms-pop');
  if (!card) return 'no popup at all';
  const r = card.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit) return 'nothing painted there';
  return el.contains(hit) ? 'clear' : 'covered by ' + (hit.id ? '#' + hit.id : hit.className || hit.tagName);
});
check(onTop === 'clear', 'and nothing is painted over it', onTop);
await page10.close();

// 12. A PENDING MILESTONE SUPERSEDES THE SCROBBLER SHEET. Both auto-open on
// home -- the sheet on a fixed 1200ms timer, this one after a fetch -- so in
// a test with a stubbed endpoint the popup always wins the race and the
// precedence path never runs. The sheet is opened by hand here for that
// reason: without it, both mutations (wait for the sheet; close it but spend
// its showing) passed against broken code.
const page12 = await freshPage();
await page12.evaluate(() => {
  try { localStorage.removeItem('bu_ms_pop_seen_v1'); sessionStorage.removeItem('bu_sb_help_seen_pages_v1'); } catch (e) {}
  sbHelpOpenedFor = 'home';              // what maybeAutoOpenScrobblerHelp sets
  openScrobblerHelp('chartsfy');
});
const sheetUp = await page12.evaluate(() => {
  const o = document.getElementById('sb-help-overlay');
  return !!o && o.style.display !== 'none';
});
check(sheetUp, 'precondition: the scrobbler sheet is open');
await page12.evaluate(() => maybeShowMilestonePop('home'));
check(await popUp(page12), 'a pending milestone supersedes the scrobbler sheet');
const after12 = await page12.evaluate(() => ({
  sheet: (() => { const o = document.getElementById('sb-help-overlay'); return !!o && o.style.display !== 'none'; })(),
  seen: sessionStorage.getItem('bu_sb_help_seen_pages_v1') || '',
}));
check(!after12.sheet, 'the sheet gives way');
// WITHOUT SPENDING ITS SHOWING. The fan did not dismiss it and did not ask for
// the announcement, so they should still meet the sheet on the next page.
check(!/home/.test(after12.seen), 'and keeps its showing for the next page', JSON.stringify(after12.seen));
await page12.close();

// 13. THE PREVIEW SURVIVES THE PAGE RESTARTING ITSELF. index.html reloads on
// the service worker's controllerchange, a second or two in -- and by then
// routeInitial has replaceStated to '/', so the reload lands on a URL with NO
// query. Reading the param once is therefore enough to work for about a second
// and then stop for ever, which is exactly what the live site did while every
// check here was green: they all load the page once.
const ctxS = await browser.newContext({ serviceWorkers: 'block' });
await ctxS.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
const pageS = await ctxS.newPage();
await pageS.route('**/api/youtube-milestones*', r => r.fulfill({ status: 200, contentType: 'application/json',
  body: JSON.stringify({ ...BOARD, crossings: [{ ...CROSSING, capturedAt: '2026-10-08T15:00:00.000Z' }] }) }));
await pageS.route('**/api/proxy-image*', r => r.fulfill({ status: 200, contentType: 'image/png',
  body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') }));
await pageS.goto(`http://127.0.0.1:${PORT}/?ms_pop_preview=1`, { waitUntil: 'domcontentloaded' });
await pageS.waitForFunction(() => typeof maybeShowMilestonePop === 'function', { timeout: 60000 });
check(await pageS.evaluate(() => MS_POP_PREVIEW), 'the preview flag is on for the first load');
// The restart, reproduced exactly: same tab, bare '/', no query -- which is
// what location.reload() does once the router has rewritten the URL.
await pageS.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await pageS.waitForFunction(() => typeof maybeShowMilestonePop === 'function', { timeout: 60000 });
check(await pageS.evaluate(() => MS_POP_PREVIEW), 'and still on after the page restarts at a bare /');
check(await popUp(pageS), 'so the popup still arrives after the restart');
await pageS.close();
// A DIFFERENT TAB IS NOT IN PREVIEW. sessionStorage, not localStorage: asking
// for a preview once must not leave the mode switched on everywhere.
//
// THE SAME CONTEXT, which is the whole point. A new browser CONTEXT has its
// own localStorage too, so it cannot tell the two stores apart and this check
// passed against a localStorage version. A second page in the SAME context is
// a second tab of one profile: shared localStorage, its own sessionStorage.
const pageN = await ctxS.newPage();
await pageN.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await pageN.waitForFunction(() => typeof maybeShowMilestonePop === 'function', { timeout: 60000 });
check(!(await pageN.evaluate(() => MS_POP_PREVIEW)), 'a fresh tab is not left in preview mode');
await pageN.close(); await ctxS.close();

// 11. THE REAL ARRIVAL PATH, through routeInitial rather than by calling the
// hook by hand. Every check above loads `/index.html`, which pathToPage does
// not resolve to 'home', so none of them run the route a fan actually takes --
// and the route has its own gate: while the Recap takeover is live (to 31 Dec)
// a bare `/` renders the teaser and RETURNS BEFORE the popup hook. Reported as
// "I don't see it" against a suite that was entirely green.
const ctxR = await browser.newContext({ serviceWorkers: 'block' });
// A returning visitor: a fresh profile is a first visit, so the tutorial owns
// the screen and the popup correctly waits it out -- which measures the
// tutorial, not this feature.
await ctxR.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
async function coldHome(q = '') {
  const pg = await ctxR.newPage();
  await pg.route('**/api/youtube-milestones*', r => r.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...BOARD, crossings: [CROSSING] }) }));
  await pg.route('**/api/proxy-image*', r => r.fulfill({ status: 200, contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') }));
  await pg.goto(`http://127.0.0.1:${PORT}/${q}`, { waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => typeof maybeShowMilestonePop === 'function', { timeout: 60000 });
  return pg;
}
const takeoverLive = await (async () => {
  const t = await coldHome();
  const live = await t.evaluate(() => typeof WR_RECAP_LAUNCH !== 'undefined' && Date.now() < WR_RECAP_LAUNCH);
  await t.close();
  return live;
})();

// 11a. The preview must reach home even while the teaser owns `/`, or the link
// is unusable for as long as the takeover runs -- which is exactly what was
// reported.
const pageR = await coldHome('?ms_pop_preview=1');
check(await popUp(pageR), 'a cold load of / with the preview param shows the popup');
await pageR.close();

// 11b. Without the param, during the takeover, it arrives when the fan
// continues past the teaser. Skipped once the takeover has expired, when
// there is no teaser to continue past and the cold load delivers it directly.
if (takeoverLive) {
  const pageT = await coldHome();
  const onTeaser = await pageT.evaluate(() => [...document.querySelectorAll('.page')]
    .filter(e => getComputedStyle(e).display !== 'none').map(e => e.id).join(','));
  check(onTeaser === 'page-recapsoon', 'a bare / shows the teaser while the takeover is live', onTeaser);
  check(!(await pageT.$('#ms-pop')), 'and the popup does not open over the teaser');
  await pageT.evaluate(() => leaveRecapSoon());
  check(await popUp(pageT), 'and arrives once the fan continues to the site');
  await pageT.close();
} else {
  const pageD = await coldHome();
  check(await popUp(pageD), 'a bare / delivers the popup (takeover expired)');
  await pageD.close();
}
await ctxR.close();

await page.close();
await browser.close();
server.close();
console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
