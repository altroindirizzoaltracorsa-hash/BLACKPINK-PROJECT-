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
const vercel = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8'));
const rewrites = vercel.rewrites.map(r => r.source);
const spaPaths = new Set(rewrites.filter(s => !s.includes(':')));
const redirects = vercel.redirects || [];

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
  // FOUR, NOT THREE. The story's sleeve collage only earns a slide once there
  // are enough songs to look like a wall rather than a gap, so a three-song
  // fixture skipped it entirely and left that slide untested -- the same
  // fixture-hides-the-feature trap as mocking artwork with a 1x1 square.
  // Live there are twenty.
  songs: [
    { id: 'jump',   plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
    { id: 'ccety',  plays: 40000,  firstDay: '2026-12-04', daysAvailable: 2,   perDay: 20000 },
    { id: 'go',     plays: 30000,  firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
    { id: 'shutdown', plays: 21000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 182.6 },
  ],
  goal: { daysReached: 2, days: ['2026-11-26', '2026-11-28'], bar: 15000,
          note: 'Only days that CROSSED the bar were ever recorded.' },
  // DELIBERATELY STALE, AND KEPT FOR THAT REASON. These two are the OLD
  // Spotify-catalogue payload, removed from the API on 2026-12-05 — and when
  // the artist layout was built on 2026-12-12 the new section reused the
  // `artists` key for a completely different shape. This fixture caught it:
  // the page rendered a section of dashes off catalogue figures that must
  // never reach it. So they stay here as the regression case. §13 asserts
  // both sections still show their waiting card, which can only happen if the
  // shape guards hold.
  artists: [
    { id: 'a1', name: 'BLACKPINK', streams: 412345678 },
    { id: 'a2', name: 'LISA',      streams: 198220104 },
    { id: 'a3', name: 'JISOO',     streams: 88410993 },
  ],
  albums: [
    { album: 'BORN PINK', art: null, streams: 210118004, tracks: 8 },
    { album: 'THE ALBUM', art: null, streams: 120441002, tracks: 8 },
  ],
  votes: { total: 2465927, byAward: [{ award: 'VMAs', votes: 2224890 }], mamaDays: 12 },
  // Deliberately null: a fan with no Last.fm handle has no badge row at all,
  // and the whole point is that this must not render as 0.
  // THREE ROWS, because that is the BADGES card's floor: with `stamps` null
  // its only other figure is the list, and a card whose single number is a
  // dash is not a card. Two rows here meant that card was silently not
  // offered and §18 measured nothing -- caught by its own precondition.
  badges: { stamps: null, days: null, reason: 'no Last.fm account linked',
            byTrack: [{ id: 'jump', times: 47, bestMult: 3 },
                      { id: 'go', times: 12, bestMult: 2 },
                      { id: 'ccety', times: 1, bestMult: 1 }] },
  leaderboard: { daily: 0, weekly: 0, periods: 188, byBoard: [] },
  // Early Supporter badges: not in user_stamps, counted off the auth records.
  // Deliberately out of holder order in the fixture so a renderer that just
  // prints the array cannot pass a ranking check by accident.
  // EVERY OG, with how many are still listed beside it. members > onBoard on
  // purpose: the club is everyone who signed up, and the board is only where
  // some of them still are, so a fixture where the two matched would let a
  // board-scoped count pass.
  og: { members: 168, onBoard: 121, of: 213 },
  // THE TWO WORDMARKS ARE IN HERE ON PURPOSE. Six of the ten badges are wide
  // logos carrying max-width:96px inline, and they are the only ones that can
  // overflow a 72px slot — a fixture of square icons made that bug invisible
  // and the geometry check below refuses to pass without one.
  specialBadges: { ok: true, accounts: 553, list: [
    { id: 'lisa-ccety-presave', song: 'Christmas Came Early This Year — LISA', holders: 141 },
    { id: 'lisa-sawadika-join', song: 'hellosawadika — LISA',                  holders: 120 },
    { id: 'rose-newtrick-presave', song: 'new trick — ROSÉ',                   holders: 97 },
    { id: 'jisoo-click',        song: 'CLICK — JISOO',                         holders: 92 },
    { id: 'jennie-ltal-presave', song: 'Less Than a Lover — JENNIE',           holders: 0 },
  ] },
  // TEN, because the story slide shows up to ten and a two-row fixture would
  // have exercised the fallback caption and never the full list -- which is
  // the case that has to fit on a slide. `alice` stays first so the panel
  // checks below are unchanged.
  topStreamers: [
    { name: 'alice', streams: 9000 }, { name: 'bo', streams: 4000 },
    { name: 'carmen-with-a-long-display-name', streams: 3800 }, { name: 'dae', streams: 3100 },
    { name: 'eun', streams: 2600 }, { name: 'fay', streams: 2200 },
    { name: 'gi', streams: 1800 }, { name: 'hana', streams: 1500 },
    { name: 'iris', streams: 1200 }, { name: 'jo', streams: 900 },
  ],
  topVoters:    [{ name: 'cass', streams: 120000 }, { name: 'dee', streams: 80000 }],
  caveats: {
    noDailyHistory: ['v12', 'cobra', 'tarantino', 'cutuoff', 'sweat'],
    noDailyHistoryWhy: 'no column',
    windowWhy: 'Starts at the earliest linked account.',
    albumsAre: "Album figures are Spotify's catalogue streams for the whole world, not what this fandom played.",
    artistsAre: 'Artist figures on this panel are Spotify catalogue streams too.',
  },
};

// THE SIGNED-IN PANEL, which no check here used to reach.
//
// §7 below covers the signed-OUT case, and that was the whole of the YOU
// coverage — so the entire wrRenderYou() path, which is the only thing a
// signed-in fan ever sees, was never run in a browser at all. The reported
// symptom ("'you' is totally empty now") is exactly what a throw in there
// looks like, and it would have been indistinguishable from the display bug
// that actually caused it.
//
// Figures are deliberately unlike the community ones, so a panel filled from
// the wrong payload reads as a wrong STRING rather than a plausible number.
const MOCK_PERSONAL = {
  scope: 'personal',
  appUserId: 'fixture-uid',
  window: { from: '2026-06-30', to: '2026-12-05' },
  votes: { total: 311, byAward: [{ award: 'VMAs', votes: 300 }], mamaDays: 4 },
  badges: { stamps: 62, days: 51, reason: '',
            byTrack: [{ id: 'jump', times: 47, bestMult: 3 },
                      { id: 'go', times: 15, bestMult: 1 }] },
  leaderboard: { daily: 9, weekly: 2, periods: 188,
                 byBoard: [{ id: 'all', times: 7 }, { id: 'jump', times: 4 }] },
  // A rank among ALL the OG, matching the fandom tile's `members` above --
  // the two must be the same population or the page tells a fan they are one
  // of a number it never shows them. 222 is the count of OG HANDLES and is
  // not a number of people, which is what the "not 222" check below guards.
  og: { rank: 7, total: 168, signedUpAt: '2026-07-12T09:14:00.000Z' },
  you: {
    plays: 7531,
    daysActive: 96,
    longestStreak: 31,
    firstDay: '2026-07-02',
    bestDay: { day: '2026-10-08', plays: 412 },
    daily: Array.from({ length: 30 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 10, 1) + i * 86400000).toISOString().slice(0, 10),
      plays: 10 + i,
    })),
    // FOUR, so the personal path renders its sleeve collage. At two it was
    // skipped entirely and the slide went untested on the side it matters
    // most -- the same fixture-too-small trap as the community songs and the
    // pre-save badges.
    songs: [
      { id: 'jump', plays: 3001, firstDay: '2026-08-13', daysAvailable: 115, perDay: 26.1 },
      { id: 'go',   plays: 1200, firstDay: '2026-08-13', daysAvailable: 115, perDay: 10.4 },
      { id: 'shutdown', plays: 900, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7.8 },
      { id: 'ddududu',  plays: 400, firstDay: '2026-08-13', daysAvailable: 115, perDay: 3.5 },
    ],
    shareOfCommunity: 0.0032,
  },
  allTime: { perSong: { jump: 90210, go: 4004 }, note: 'All-time, no dates inside.' },
  community: {
    totalPlays: MOCK_COMMUNITY.totalPlays, fans: MOCK_COMMUNITY.fans,
    songs: MOCK_COMMUNITY.songs, busiestDay: MOCK_COMMUNITY.busiestDay,
    goal: MOCK_COMMUNITY.goal,
  },
  caveats: MOCK_COMMUNITY.caveats,
};

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  // ARTWORK, so the story's sleeves have something to put in them. A sleeve
  // is hidden until an image lands (an empty grey square would be worse than
  // none), so without this the hero slide has no picture and section 7d
  // cannot tell "the sleeve is broken" from "there was nothing to show".
  // A 2x2 PNG: the geometry under test is the SLOT's, and the slot must not
  // take its size from the image -- which is exactly the bug 7d caught.
  if (p === '/api/artwork') {
    const ids = (new URL('http://x' + req.url).searchParams.get('ids') || '').split(',').filter(Boolean);
    const px = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP8z8DAxIAEmJAYAB8gATsbfxH3AAAAAElFTkSuQmCC';
    const art = {};
    for (const id of ids) art[id] = 'data:image/png;base64,' + px;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ art, missing: [] }));
  }
  // A REAL PLAYLIST, so the fixed banner EXISTS in the test. It did not
  // before: this endpoint fell through to the 404 below, loadTodaysPlaylist
  // threw, the bar never mounted, and the takeover was measured on a page
  // that production never serves. The pile shipped with its top sliced off
  // by that bar and nothing here failed.
  if (p === '/api/playlist') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: 'testplaylistid', day: 9,
      url: 'https://open.spotify.com/playlist/testplaylistid' }));
  }
  if (p === '/api/wrapped') {
    // Keyed on the parameter the page actually sends, so a request built
    // without it is served the community payload here exactly as in production.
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
console.log('\n--- 1. the page is a real URL, not only a click target');
check(spaPaths.has('/recap'),
      'vercel.json rewrites /recap to index.html',
      spaPaths.has('/recap') ? '' : 'a shared link would 404 for every fan');
// THE OLD PATH REDIRECTS, it does not merely serve. The page was /wrapped
// until 2026-12-13, renamed because "Wrapped" is Spotify's registered mark
// and their developer policy forbids the word. Links already shared and cards
// already downloaded carry the old URL, so it cannot 404 -- but serving the
// page AT the old URL would leave the word in the address bar, and every
// share made from that tab would carry it onwards. A 308 both rescues the old
// link and retires it.
const oldRedirect = redirects.find(r => r.source === '/wrapped');
check(!!oldRedirect && oldRedirect.destination === '/recap',
      '/wrapped redirects to /recap rather than serving the page',
      oldRedirect ? `-> ${oldRedirect.destination}` : 'no redirect: the old word would stay in the URL');
check(!!oldRedirect && oldRedirect.permanent === true,
      'and permanently, so it is cached and search engines move the page',
      String(oldRedirect && oldRedirect.permanent));

// EVERY RECAP PAGE IN THIS FILE NOW OPENS WITH A STORY OVER IT.
//
// Signed out it plays the fandom's year, signed in it plays the fan's own —
// that is the feature, and sections 7b and 7c are where it is tested. But it
// is a modal with full-bleed tap zones, so any click elsewhere in this file
// lands on "next slide" instead. Playwright calls that "subtree intercepts
// pointer events", which reads like a layout bug and is not one.
//
// So every page that goes on to interact dismisses it here, and ASSERTS it
// was there on the way past. Dismissing blindly would mean that if the
// autoplay ever stopped firing, these lines would quietly protect nothing and
// 7c would be the only witness left.
async function dismissAutoStory(p, label) {
  const was = await p.evaluate(() =>
    getComputedStyle(document.getElementById('wr-story')).display !== 'none');
  check(was, `the story autoplays on ${label} (dismissed so the rest can click)`);
  if (was) { await p.keyboard.press('Escape'); await p.waitForTimeout(250); }
}

const resp = await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
check(resp.status() === 200, 'a direct visit to /recap serves the app', `HTTP ${resp.status()}`);
await page.waitForTimeout(3500);

// BOTH PATHS LAND ON THE PAGE, not just both rewrites existing. A rewrite
// that serves index.html while the SPA's own router sends the reader to the
// home page is a 200 that is still a broken link, and that is exactly what
// renaming the route does if the old path is not kept in the lookup.
const PATHS = await page.evaluate(() => ({
  recap: pathToPage('/recap'), old: pathToPage('/wrapped'),
}));
check(PATHS.recap === 'wrapped', 'and /recap routes to the page', PATHS.recap);
// STILL NEEDED ALONGSIDE THE REDIRECT, for a different reason: the edge is
// not involved when the browser walks its own history. A reader who was on
// /wrapped before the redirect deployed, and presses Back to it, is routed
// entirely in the page.
check(PATHS.old === 'wrapped',
      'and /wrapped still maps to it in the client router, for history entries',
      PATHS.old);

// THE LAST.FM BANNER IS WITHHELD ON BOTH PATHS. It is suppressed on this page
// only -- it took about 550px of the first 950 on a phone -- and the route
// test for it lives in lfm-notice.js as a regex. Renaming the page without
// widening that regex puts a long red warning back on top of the Recap for
// exactly the readers arriving from a pre-rename share, which is the quietest
// possible way to undo the fix.
{
  const notice = await readFile(new URL('../../lfm-notice.js', import.meta.url), 'utf8');
  const m = notice.match(/return\s+(\/\^[^;]+?\/)\.test\(window\.location\.pathname/);
  check(!!m, 'lfm-notice.js still tests the pathname with a regex',
        m ? m[1] : 'pattern not found — the quiet-route check was restructured');
  if (m) {
    // eslint-disable-next-line no-eval
    const re = eval(m[1]);
    check(re.test('/recap'), 'and it silences the banner on /recap', String(re));
    check(re.test('/wrapped'), 'and on /wrapped, for links shared before the rename', String(re));
    check(re.test('/soon'), 'and on /soon, the landing takeover', String(re));
    check(!re.test('/badges'), 'but nowhere else, so the warning still reaches everyone else',
          '/badges -> ' + re.test('/badges'));
  }
}

// THE AUTOPLAYED STORY IS DISMISSED BEFORE THE REST OF THIS FILE RUNS.
//
// This page is signed out, which now means the fandom story opens over it by
// itself. That is the feature, and section 7c is where it is tested — but it
// is a modal with full-bleed tap zones, so every click below would land on
// "next slide" instead of the thing it meant to click. Playwright reports it
// as "subtree intercepts pointer events", which reads like a layout bug and
// is not one.
//
// Asserted on the way past rather than dismissed blindly: if the autoplay
// ever stops firing, this says so here instead of leaving 7c as the only
// witness and this line as dead weight that silently protects nothing.
await dismissAutoStory(page, 'the main signed-out page');

// ── 2. the page is actually showing ─────────────────────────────────────
console.log('\n--- 2. the panel renders from the API');
// THE DEFAULT PANEL MUST ACTUALLY SHOW SOMETHING, and this is checked
// BEFORE any tab is clicked.
//
// When YOU became the default the page rendered blank: wrRender() set only
// the COMMUNITY panel's display, and showing YOU lived solely in the tab
// handler, so nothing ever displayed it on load. Both panels were hidden.
//
// The first version of this check clicked straight through to the fandom
// tab — which navigated away from the broken default before testing
// anything, and made the suite pass over a blank page. A test that moves off
// the thing it is meant to check is worse than no test.
{
  const D = await page.evaluate(() => {
    const vis = (id) => {
      const el = document.getElementById(id);
      return !!el && el.offsetParent !== null;
    };
    return {
      tab: document.querySelector('.wr-scope-btn.active')?.textContent?.trim(),
      you: vis('wr-you'), community: vis('wr-community'),
      // Signed out, the honest content of YOU is the sign-in prompt.
      gate: vis('wr-signin'),
      text: (document.getElementById('wr-you')?.textContent || '').trim().length,
    };
  });
  check(D.tab === 'YOU', 'the page opens on YOU, not the fandom', D.tab);
  check(D.you, 'and the YOU panel is actually VISIBLE on load',
        D.you ? '' : 'blank page: nothing displayed it');
  check(!D.community, 'while the fandom panel is hidden');
  check(D.gate || D.text > 40, 'and it has content, not an empty box',
        D.gate ? 'sign-in prompt' : `${D.text} chars`);
}

// Everything below tests the fandom panel, so switch to it.
await page.click('#wr-tab-community');
await page.waitForTimeout(600);
{
  const after = await page.evaluate(() => ({
    tab: document.querySelector('.wr-scope-btn.active')?.textContent?.trim(),
    community: document.getElementById('wr-community')?.offsetParent !== null,
  }));
  check(after.tab === 'THE FANDOM', 'the tab switch highlights the right button', after.tab);
  check(after.community, 'and shows the fandom panel');
}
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
// The caption must say WHAT the number is. It used to argue for the ordering
// in a sentence and a half and the reply was "i don't understand this", so
// what is pinned now is that it names the measure plainly and stays short
// enough to read under a toggle.
check(/total/i.test(R.sortNote) && R.sortNote.length < 90,
      'the note names the measure, briefly', R.sortNote);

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
check(/a day/i.test(P.unit), 'and every row is labelled with its unit', P.unit);
// No decimals: "2,593.24 plays a day" is exactly what confused a reader.
check(!/\./.test(P.value), 'and the rate is a whole number', P.value);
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
    // Read from the page rather than written here: a literal 1080x1920 in
    // this file says the canvas is the size the TEST expects, which is the
    // one thing it cannot usefully assert. These are what the card layouts
    // are drawn against.
    wantW: WR_CARD_W, wantH: WR_CARD_H,
    fmtToggleHidden: document.getElementById('card-fmt-toggle').style.display === 'none',
    label: document.getElementById('card-box-label').textContent,
  };
});
// 9:16, THE STORY FRAME. 4:5 posted to a story sits letterboxed under the
// app's own furniture, and every card it will be seen beside is 9:16.
check(C.w === C.wantW && C.h === C.wantH && C.w === 1080 && C.h === 1920,
      'the canvas is the 1080x1920 story frame', `${C.w}x${C.h}`);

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
//
// ── TWO WINDOWS, AND BOTH ARE LOAD-BEARING ───────────────────────────────
// Y FROM 295, not 320. The hero caption's baseline moved from 374 to 318 when
// the card's 184px void was closed, which put its ink at ~303-318 — ABOVE the
// old scan start. The guard did not fail; it silently stopped looking at one
// of the two blocks it was written for (the caption printed through the
// total), and the count still matched because the caption's band went missing
// at the same moment a song row's sleeve added one. A scan window tied to a
// layout is the same trap as the hardcoded bands this replaced.
// The floor stays below the second title line: 'WRAPPED' on the community
// card has a 104px cap ending at 286, and counting a title as a block would
// make the expectation scope-dependent.
//
// RE-TUNED AGAIN FOR THE 1080x1920 STORY FRAME, and that is now TWICE this
// window has had to move because the layout did. It is the known weakness of
// a scan-window guard and the reason both bounds are derived from what the
// card draws rather than rounded off: the floor clears the title (128px caps
// ending at 236), the ceiling clears the footer block (logo at H-118), and
// the left edge clears the row sleeves. If a card is re-laid-out again, read
// these four numbers against it before trusting a passing count.
//
// X FROM 215, not 72. The song rows carry a 128px sleeve at x=72-200, and
// a sleeve is a filled rectangle whose top and bottom edges do not line up
// with the row's text — so it splits each row into two bands and the count
// goes up by five for a layout that overlaps nothing. The guard is about TEXT
// colliding with text, so it reads the text column and leaves the art gutter
// out. Keep this clear of the sleeve if the sleeve ever grows.
//
// PANELS ARE SUPPRESSED FOR THE MEASUREMENT, and that is what keeps this
// guard meaningful now that the stat tiles sit on rounded surfaces. A panel
// is a translucent fill spanning the whole scan width; against a mesh ground
// it crosses the ink threshold in some columns and not others, so the stats
// row shattered into six meaningless fragments and the count went 9 -> 14.
// Chasing it with a higher threshold is the wrong fix: the question this
// guard asks is whether two pieces of TEXT print through each other, and a
// surface is not text. wrCardPanel is a top-level function declaration, so it
// really is window.wrCardPanel and can be stubbed for one render — the same
// distinction as drawNoise below, and the opposite of the `let`s, which
// cannot be reached through window at all.
const BANDS = await page.evaluate(() => {
  const cv = document.getElementById('card-canvas');
  const ctx = cv.getContext('2d');
  const panel = window.wrCardPanel;
  window.wrCardPanel = () => {};
  const noise = window.drawNoise;
  window.drawNoise = () => {};
  try {
  window.wrCardRedraw();
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const ink = (y) => {
    const d = ctx.getImageData(0, y, cv.width, 1).data;
    const bg = lum(d, 20 * 4);
    let n = 0;
    for (let i = 215 * 4; i < (cv.width - 72) * 4; i += 4) if (lum(d, i) > bg + 28) n++;
    return n;
  };
  const bands = [];
  let cur = null;
  for (let y = 300; y <= 1760; y++) {
    const has = ink(y) > 2;
    if (has && !cur) cur = { from: y };
    else if (!has && cur) { cur.to = y - 1; bands.push(cur); cur = null; }
  }
  if (cur) { cur.to = 1760; bands.push(cur); }
  // Drop 1-2px antialiasing fragments shed by the larger glyphs.
  return { card: wrCardCur().id, stats: JSON.stringify(_wrCardData.stats),
           songs: (_wrCardData.songs || []).length,
           bands: bands.filter(b => b.to - b.from >= 3).map(b => `${b.from}-${b.to}`) };
  } finally {
    window.wrCardPanel = panel;
    window.drawNoise = noise;
    window.wrCardRedraw();
  }
});
// Five fixed blocks — the hero caption, the total, the stat labels, the stat
// values and the MOST PLAYED label — plus one per song row the card draws.
// Derived from the fixture rather than hardcoded: a literal count silently
// becomes wrong the moment the fixture gains a song, and then gets "fixed" by
// bumping the number, which retires the check.
const EXPECT_BANDS = 5 + Math.min(5, MOCK_COMMUNITY.songs.filter(s => s.plays > 0).length);
// THE MESSAGE NAMES WHICH CARD IT MEASURED. It used to print only the band
// list, so when this failed there was no way to tell a real overlap from the
// guard having been pointed at a different card -- which is the first thing to
// rule out, and cost four wrong hypotheses on 2027-01-01.
check(BANDS.bands.length === EXPECT_BANDS,
      'every block on the card is separated from its neighbours',
      `${BANDS.bands.length} ink bands (expected ${EXPECT_BANDS}) on "${BANDS.card}" ` +
      `stats=${BANDS.stats} songs=${BANDS.songs}: ${BANDS.bands.join(' ')}`);

check(C.fmtToggleHidden, 'the square/landscape toggle is hidden for a portrait card');
check(C.lit > 200, 'the footer band is drawn, so nothing fell off the bottom', `${C.lit} lit pixels`);
check(/RECAP/.test(C.label), 'the card is labelled', C.label);

// ── the card picker ───────────────────────────────────────────────────────
console.log('\n--- 6b. five cards, and each one actually draws');

// EVERY CARD IS RENDERED AND MEASURED, not just counted. A draw function that
// throws half way leaves the ground and the footer on the canvas and nothing
// else, which from outside looks exactly like a card that simply has little
// on it. So each one is required to put real ink in the BODY of the card —
// the band between the eyebrow and the footer rule, which the shared chrome
// never touches.
// THESE REACH THE PAGE'S BINDINGS BY BARE NAME, NEVER THROUGH `window`.
// _wrCardIdx, _wrCardData and _cardShareBlob are top-level `let`s, which live
// in the global LEXICAL environment and are never window properties. Writing
// window._wrCardIdx therefore creates a second, unrelated variable: the page
// keeps its own, the picker never moves, and every assertion here reports on
// card 1 while claiming to walk all five. It passed nothing and looked like
// three product bugs. (Functions declared at top level DO become window
// properties, which is why window.openWrappedCard works and is what makes the
// mixture so easy to get wrong.)
const CARDS = await page.evaluate(async () => {
  await window.openWrappedCard('community');
  const cv = document.getElementById('card-canvas');
  const ctx = cv.getContext('2d');
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const bodyInk = () => {
    let n = 0;
    for (let y = 300; y < 1180; y += 4) {
      const d = ctx.getImageData(0, y, cv.width, 1).data;
      const bg = lum(d, 20 * 4);
      for (let i = 70 * 4; i < (cv.width - 70) * 4; i += 16) if (lum(d, i) > bg + 28) n++;
    }
    return n;
  };
  const out = [];
  const list = window.wrCards();
  for (let i = 0; i < list.length; i++) {
    _wrCardIdx = i;
    window.wrCardRedraw();
    out.push({ id: list[i].id, label: list[i].label, ink: bodyInk(),
               nav: document.getElementById('wr-card-nav-label').textContent });
  }
  return out;
});
// NO "HAS IT OPENED YET" BRANCH ANY MORE, and its absence is the point. There
// used to be one constant here that eight checks branched on; three of those
// were written with the pre-launch answer hardcoded and went red by
// themselves on 31 December, which is how the dead teaser share buttons were
// found -- and the fix for THAT then took the share cards off /soon
// altogether. The teaser cards are gated on the PAGE now rather than on a
// date, so every check below makes one claim in both phases, and the two that
// really do differ either side of the launch (the card's date line) drive the
// instant instead of reading the clock.
// FIVE, IN BOTH PHASES, and that is a claim rather than a count: the two
// teasers are gated on `teaserOnly`, which this fixture's real payload is
// not, so they belong to /soon and never to the Recap's own gallery. It used
// to be seven before the launch and five after it, off a date gate -- the gate
// that left /soon with no share cards at all.
//
// NOT TEN: TOP ALBUMS and TOP ARTISTS are in the picker, and this fixture's
// `artists`/`albums` carry the Spotify CATALOGUE shape on purpose (see the
// comment on them), which both cards refuse. That is a property worth having
// here rather than a gap -- the positive case is §15, and this count going to
// ten would mean a catalogue-shaped payload had reached a share image.
//
// EIGHT SINCE 2027-01-01: numbers, all, top5, song, chart, badges, votes,
// streamers. EVERYTHING, BADGES and VOTES were added when the owner went
// through the gallery and found all three missing from both tabs.
const wantCards = 8;
check(CARDS.length === wantCards,
      `the community scope offers ${wantCards} cards`, CARDS.map(c => c.id).join(','));

// THE TEASER BELONGS TO /soon AND NOWHERE ELSE, which is the only part of the
// gate worth a test now. It used to retire on the launch date, and the three
// instants driven here were driving that -- the gate that took the share
// cards off /soon the moment the Recap opened. The condition is `teaserOnly`,
// set by wrBuildCardData when there is no Recap payload, so it is asked both
// ways and at both instants: a payload must never put a teaser in the
// gallery, and the absence of one must offer it whatever the date says.
const TEASE = await page.evaluate(() => {
  // BOTH of them, driven together: two cards with one gate between them is
  // one card offered in a place the other is not.
  const ids = ['teaser', 'teaserus'];
  const cards = ids.map(id => WR_CARDS.find(c => c.id === id));
  const d = { ..._wrCardData, scope: 'community' };
  const soon = { scope: 'community', teaserOnly: true, songs: [], daily: [],
                 streamers: [], albums: [], artists: [], stats: [],
                 name: null, fandom: null, total: null, window: null };
  const at = (t, dd) => { const real = Date.now; Date.now = () => t;
                      try { return cards.map(c => c.ok(dd)); } finally { Date.now = real; } };
  const all = (a) => a.every(Boolean), none = (a) => a.every(v => v === false);
  return {
    found: cards.every(Boolean),
    launch: WR_RECAP_LAUNCH,
    // On /soon: offered before the launch AND after it.
    soonBefore: all(at(WR_RECAP_LAUNCH - 86400000, soon)),
    soonAfter:  all(at(WR_RECAP_LAUNCH + 86400000, soon)),
    // In the gallery, where a real payload has been fetched: never, at either
    // instant. Pre-launch the date gate did put them here.
    galleryBefore: none(at(WR_RECAP_LAUNCH - 86400000, d)),
    galleryAfter:  none(at(WR_RECAP_LAUNCH + 86400000, d)),
    // BOTH SCOPES, and that is the change rather than an oversight: the
    // fandom's teaser is the one a signed-out visitor shares, and the
    // personal one is what a fan posts about their own -- neither reads a
    // figure, so neither needs a payload to be honest.
    personal: all(at(WR_RECAP_LAUNCH + 86400000, { ...soon, scope: 'you' })),
    noEyebrow: cards.every(c => c.noEyebrow === true),
    draws: cards.map(c => c.draw && c.draw.name),
  };
});
check(TEASE.found, 'both teaser cards exist', TEASE.draws.join(' / '));
check(new Set(TEASE.draws).size === 2,
      'and they are two different drawings, not one card listed twice',
      TEASE.draws.join(' / '));
check(TEASE.launch === Date.UTC(2026, 11, 31),
      'the launch date is 31 December 2026, in UTC like everything else here',
      new Date(TEASE.launch).toISOString());
check(TEASE.soonBefore === true && TEASE.soonAfter === true,
      'both are offered on /soon, before the launch and after it',
      `before: ${TEASE.soonBefore}, after: ${TEASE.soonAfter}`);
check(TEASE.galleryBefore === true && TEASE.galleryAfter === true,
      'and never in the Recap\'s own gallery, at either instant',
      `before: ${TEASE.galleryBefore}, after: ${TEASE.galleryAfter}`);
check(TEASE.personal === true,
      'and both are offered on a fan\'s own cards too, since neither reads a figure',
      String(TEASE.personal));
// It announces a date; the shared eyebrow announces a window. Two dates at
// the top of one poster is the reader working out which is which.
check(TEASE.noEyebrow, 'and it opts out of the window eyebrow', String(TEASE.noEyebrow));

// NO FIGURES ON THE TEASER. Asked for, and the reason outlives the request: a
// teaser that shows the numbers has spent the thing it is teasing, since the
// Recap's whole payload IS figures.
//
// Checked by rendering it twice -- once against the real payload, once
// against one where every figure has been poisoned -- and requiring the two
// images to be identical. That is the actual property ("this card is not a
// function of the data"), rather than a search for digits, which would pass
// happily on a card showing a count that happened to be spelled out.
// drawNoise is stubbed because wrCardGround lays Math.random() over
// everything and no two renders are otherwise alike.
//
// THE PAYLOAD IS FLAGGED `teaserOnly`, WHICH IS WHAT MAKES THIS A TEST AT ALL.
// The card is gated on that flag now, so against the gallery's own payload
// wrCards() never offers it and this whole section would skip -- reporting
// green while asserting nothing, which is the shape this file keeps losing
// to. Flagging a payload that is otherwise FULL of real figures is also the
// stronger fixture: the real /soon payload carries none, so poisoning it
// would be poisoning nulls.
const TEASE_BLIND = await page.evaluate(() => {
  const cv = document.getElementById('card-canvas');
  const noise = window.drawNoise; window.drawNoise = () => {};
  const keep = _wrCardData, keepIdx = _wrCardIdx;
  try {
    const asSoon = { ...keep, teaserOnly: true };
    _wrCardData = asSoon;
    const i = wrCards().findIndex(c => c.id === 'teaser');
    if (i < 0) return { skip: true, why: 'teaser not offered on a teaserOnly payload' };
    _wrCardIdx = i;
    drawWrappedCard(cv, asSoon, _cardLogo);
    const real = cv.toDataURL('image/png');
    _wrCardData = { ...asSoon,
      total: 999999999, songs: [], daily: [], streamers: [], stats: [['X', '1'], ['Y', '2'], ['Z', '3']],
      window: { from: '2001-01-01', to: '2001-01-02', daysWithPlays: 1 },
      // `name` IS NOT POISONED, and that is not a loophole. It feeds the
      // shared watermark down the right edge of every card, which is chrome
      // rather than a figure -- setting it made this check fail on a
      // correct card. The window IS poisoned, because the teaser printing
      // the window is exactly the thing that was removed.
      bestDay: null, fandom: null, unit: 'perday' };
    // THE INDEX HAS TO BE RE-RESOLVED, not reused. wrCards() filters on
    // _wrCardData, so emptying `streamers` drops that card out of the list
    // and every index after it shifts -- the first version of this check
    // held index 5 and compared the teaser against whatever card had moved
    // into its slot. Two cards differing is not the finding this is after.
    _wrCardIdx = wrCards().findIndex(c => c.id === 'teaser');
    if (_wrCardIdx < 0) return { skip: true, why: 'teaser gone from the poisoned list' };
    drawWrappedCard(cv, _wrCardData, _cardLogo);
    const poisoned = cv.toDataURL('image/png');
    return { skip: false, same: real === poisoned };
  } finally { window.drawNoise = noise; _wrCardData = keep; _wrCardIdx = keepIdx; wrCardRedraw(); }
});
check(!TEASE_BLIND.skip && TEASE_BLIND.same,
      'and it draws nothing from the payload, so it cannot leak a figure',
      TEASE_BLIND.skip ? TEASE_BLIND.why : `identical: ${TEASE_BLIND.same}`);

// A TEASER IS A PROMISE, and the cheapest way to break one is to list a
// section that is not built. "Your top artist" is exactly that -- the artist
// and album sections are blocked on Last.fm being Pro-gated, so a card
// promising them would be lying to every fan who opened it on the day.
// NO .catch() AND NO `if` AROUND THE CHECKS. The first version wrapped this
// in both: the evaluate threw (it called wrYouSlides on the signed-out page,
// where _wrYouData is null), the catch turned that into null, the `if`
// skipped every assertion, and the run printed nothing at all where two oks
// should have been. A check that can quietly not run is worse than no check.
const LINES = await page.evaluate(() => ({
  mine: WR_TEASER_LINES.slice(), ours: WR_TEASER_LINES_US.slice(),
}));
const ALL = [...LINES.mine, ...LINES.ours];
check(LINES.mine.length >= 4, 'the teaser lists what is inside', `${LINES.mine.length} lines`);
// THE RECAP IS TWO RECAPS, and the fandom half needs no account at all. A
// teaser that lists only the personal sections tells a visitor with no
// scrobbler that there is nothing here for them, by omission.
check(LINES.ours.length >= 3, 'including the fandom\'s own half',
      `${LINES.ours.length} lines: ${LINES.ours.join(' · ')}`);
check(LINES.ours.every(l => !/\bYOUR\b/i.test(l)),
      'and the fandom half is worded as the fandom, not as the fan',
      LINES.ours.filter(l => /\bYOUR\b/i.test(l)).join(', ') || 'none');
// ARTIST AND ALBUM ARE NOW TEASED, asked for 2026-12-14. This check used to
// assert the OPPOSITE -- that neither was named, because neither had data --
// and it fired on the change, which is the tripwire working rather than a
// test to delete. What replaces it is the condition that actually has to
// hold now: a teased section must EXIST on the page. The sections are built
// and render a "waiting" card until Last.fm clears, so the promise is about
// their DATA arriving, not about a page that was never written. A line
// naming a section with no container at all would be a promise of nothing.
const ART = ALL.filter(l => /\bARTISTS?\b|\bALBUMS?\b/i.test(l));
check(ART.length >= 2, 'the teaser names the artist and album sections', ART.join(', '));
const SECTIONS = await page.evaluate(() => ['wr-c-soon-albums', 'wr-y-soon-albums',
  'wr-c-soon-members', 'wr-y-soon-members'].filter(id => !document.getElementById(id)));
check(SECTIONS.length === 0,
      'and every one of them is a section that exists on the page, in both scopes',
      SECTIONS.length ? `missing: ${SECTIONS.join(', ')}` : 'all four containers present');

// NO PILL CAN OUTGROW THE CARD. The labels are six editable strings packed
// by measurement, and packing alone cannot save one that is wider than the
// card -- it gets a row to itself and still runs off both edges. Driven with
// a deliberately absurd label, because the real six fit and would prove
// nothing.
const PILLS = await page.evaluate(() => {
  const cv = document.createElement('canvas');
  cv.width = WR_CARD_W; cv.height = WR_CARD_H;
  const ctx = cv.getContext('2d');
  const real = wrTeaserPills(ctx, WR_CARD_W, [...WR_TEASER_LINES, ...WR_TEASER_LINES_US], 1016, 46, 96);
  const huge = wrTeaserPills(ctx, WR_CARD_W,
    ['YOUR PLACE IN THE WHOLE OF THE BLINKS UNITED FANDOM ACROSS THE ENTIRE YEAR'], 1016, 46, 96);
  return { real, huge, limit: WR_CARD_W - 120 };
});
check(PILLS.real.widest <= PILLS.limit, 'every pill fits inside the card',
      `widest ${Math.round(PILLS.real.widest)} of ${PILLS.limit}`);
check(PILLS.huge.widest <= PILLS.limit,
      'and a label too long for any row is clipped rather than drawn off the edge',
      `widest ${Math.round(PILLS.huge.widest)} of ${PILLS.limit}`);
// AND IT HAS TO FIT DOWNWARDS, which the width check says nothing about. The
// card is a fixed 1920 tall and everything below the first group is placed
// from where that group ENDED, so adding one category pushes the second
// heading, the second group and the whole call-to-action panel down together.
// Nothing clips -- it just draws off the bottom edge, silently.
// MEASURED BY DRAWING THE REAL CARDS, not by re-deriving their geometry
// here. The first version of this check modelled the combined card's
// constants (868/40/76) -- and when the card was split in two, those numbers
// described a layout nothing drew any more, so it went on reporting a
// comfortable fit for a card that no longer existed. A fit check pinned to
// copied constants measures the copy.
const FIT = await page.evaluate(() => {
  const out = {};
  for (const [name, fn] of [['mine', 'drawWrCardTeaser'], ['ours', 'drawWrCardTeaserUs']]) {
    const cv = document.createElement('canvas');
    cv.width = WR_CARD_W; cv.height = WR_CARD_H;
    const ctx = cv.getContext('2d');
    // The pills are the lowest thing on the card now that the call-to-action
    // panel is gone, and the draw returns where they ended.
    out[name] = Math.round(window[fn](ctx, WR_CARD_W, WR_CARD_H, {}, null));
  }
  out.H = WR_CARD_H;
  return out;
});
// 1860 leaves the footer rule and the watermark their own room at the foot of
// the card; the panel reaching the very edge is already too far.
check(FIT.mine > 0 && FIT.ours > 0, 'both teaser cards report where they ended',
      `${FIT.mine} / ${FIT.ours}`);
check(FIT.mine <= 1860 && FIT.ours <= 1860,
      'and the whole of each still fits above the foot of the card',
      `yours ends at ${FIT.mine}, the fandom's at ${FIT.ours}, of ${FIT.H}`);
// The fandom card is personal-only BY DESIGN: a community card has no OG
// rank, no streak and no share-of-itself, so it would render four dashes.
check(!CARDS.some(c => c.id === 'fandom'),
      'and not the fandom card, which has no community meaning',
      CARDS.map(c => c.id).join(','));
for (const c of CARDS) {
  check(c.ink > 400, `${c.label} draws a card, not an empty frame`, `${c.ink} ink samples`);
  check(c.nav.includes(c.label), 'and the picker names the card it is showing', c.nav);
}

// THE FANDOM GETS A TOP STREAMERS CARD, the personal scope does not: the
// personal payload carries no topStreamers at all, so there would be nothing
// to draw on it.
check(CARDS.some(c => c.id === 'streamers'),
      'the community scope offers a top streamers card', CARDS.map(c => c.id).join(','));

// TWO-DIGIT RANKS DO NOT RUN INTO THE NAME. This list goes to ten and the
// rank column was a fixed offset, so "10" overlapped row ten's name while
// rows 1-9 looked perfect -- the kind of thing that ships because nine
// tenths of the card is right. The name's x is measured from the rank now,
// and this drives the real draw at ten rows to prove it.
const RANK10 = await page.evaluate(() => {
  const i = wrCards().findIndex(c => c.id === 'streamers');
  if (i < 0) return { skip: true };
  const rows = _wrCardData.streamers || [];
  if (rows.length < 10) return { skip: true, rows: rows.length };
  const cv = document.createElement('canvas');
  cv.width = WR_CARD_W; cv.height = WR_CARD_H;
  const ctx = cv.getContext('2d');
  // Measure the same way the draw does, at the same size, for ranks 9 and 10.
  const size = Math.round(Math.min(136, (1740 - 380) / rows.length) * 0.74);
  ctx.font = `${Math.round(size * 0.55)}px "Bebas Neue", sans-serif`;
  const w9 = ctx.measureText('9').width, w10 = ctx.measureText('10').width;
  const x = (r) => 72 + Math.max(ctx.measureText(r).width, size * 0.26) + Math.round(size * 0.20);
  return { skip: false, w9, w10, start9: x('9'), start10: x('10'),
           clear10: x('10') >= 72 + w10 };
});
check(!RANK10.skip, 'and the fixture has ten of them, which is the case that collides',
      RANK10.skip ? `only ${RANK10.rows} rows` : 'ten');
check(!RANK10.skip && RANK10.w10 > RANK10.w9,
      'a two-digit rank really is wider than a one-digit one', `${RANK10.w10} vs ${RANK10.w9}`);
check(!RANK10.skip && RANK10.clear10,
      'and row ten\'s name starts clear of its rank',
      `name at ${Math.round(RANK10.start10 || 0)}, rank ends at ${Math.round(72 + (RANK10.w10 || 0))}`);
// THE CHECK ABOVE MIRRORS THE FORMULA, so it cannot notice the formula being
// removed -- it would go on computing a correct x while the card drew a fixed
// one. wrCardRankList lives inside no module and cannot be imported, so the
// source is asserted next to it: same pattern as the statsfm matcher.
{
  const src = await readFile(ROOT + '/index.html', 'utf8');
  const fn = src.slice(src.indexOf('function wrCardRankList'),
                       src.indexOf('function wrCardRankList') + 2200);
  check(/measureText\(rank\)\.width/.test(fn),
        'and the draw measures the rank rather than assuming its width',
        /measureText\(rank\)/.test(fn) ? 'measured' : 'a fixed offset is back');
}

// THE SHARED BLOB MUST FOLLOW THE FLIP. Share and Copy read _cardShareBlob,
// not the canvas, so a picker that redraws without re-arming it posts the
// card the fan was looking at two taps ago — right picture on screen, wrong
// picture in the tweet, and nothing about the page looks wrong.
const BLOB = await page.evaluate(async () => {
  const sizeOf = () => (_cardShareBlob ? _cardShareBlob.size : 0);
  _wrCardIdx = 0; window.wrCardRedraw();
  await new Promise(r => setTimeout(r, 450));
  const a = sizeOf();
  window.wrCardStep(1);
  await new Promise(r => setTimeout(r, 450));
  const b = sizeOf();
  return { a, b };
});
check(BLOB.a > 0 && BLOB.b > 0 && BLOB.a !== BLOB.b,
      'flipping a card re-arms the blob that Share and Copy send',
      `${BLOB.a} -> ${BLOB.b}`);

// THE CHART'S PEAK COMES FROM THE SERIES, NOT FROM bestDay. These are two
// sources for one claim and they agree in production — so the only way to
// test it is to make them disagree and require the picture not to move. The
// first version of this card marked the tallest bar and labelled it from
// bestDay; in a fixture where the two differed it drew a white bar on 30
// November under a label reading 8 OCTOBER, which is wrong in the one way
// nobody re-checks, because each half looks right on its own.
//
// THE GROUND IS STUBBED OUT FOR THE COMPARISON, because wrCardGround() lays
// Math.random() noise over the whole card. Two renders of an identical card
// are never byte-identical, so the first version of this check failed against
// correct code and would have been "fixed" by loosening it into something
// that proved nothing. drawNoise is a top-level FUNCTION declaration, so it
// genuinely is window.drawNoise and can be swapped — unlike the `let`s above,
// which is the same distinction, from the other side.
const PEAK = await page.evaluate(async () => {
  const cv = document.getElementById('card-canvas');
  const idx = window.wrCards().findIndex(c => c.id === 'chart');
  if (idx < 0) return { skipped: true };
  const noise = window.drawNoise;
  window.drawNoise = () => {};
  try {
    _wrCardIdx = idx; window.wrCardRedraw();
    const before = cv.toDataURL('image/png');
    const keep = _wrCardData.bestDay;
    _wrCardData.bestDay = { day: '2026-01-01', plays: 999999 };
    window.wrCardRedraw();
    const after = cv.toDataURL('image/png');
    _wrCardData.bestDay = keep;
    return { same: before === after, skipped: false };
  } finally { window.drawNoise = noise; }
});
check(!PEAK.skipped && PEAK.same,
      'the chart card ignores bestDay, so its marked bar and its label cannot disagree',
      PEAK.skipped ? 'no chart card offered' : `identical: ${PEAK.same}`);

// The toggle must come back for every other card type.
await page.evaluate(() => window.closeCard());
const restored = await page.evaluate(() =>
  document.getElementById('card-fmt-toggle').style.display);
check(restored === 'flex', 'and closing the card restores it for other cards', restored);
const navHidden = await page.evaluate(() =>
  document.getElementById('wr-card-nav').style.display);
check(navHidden === 'none', 'and hides the card picker, which belongs to this card only', navHidden);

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
// The gate is the first thing a signed-out visitor sees now that YOU is the
// default panel, so it has to offer the panel that IS open to them.
const gateOut = await page.evaluate(() =>
  document.getElementById('wr-signin').innerHTML);
check(/wrSetScope\('community'\)/.test(gateOut),
      'and it offers the fandom panel, which needs no account');

// Hoisted so section 7c can sign a page in too. One definition: two copies of
// a Supabase stub drift, and a test signing in differently from the test
// beside it is a difference nobody would think to look for.
const SIGNED_IN_STUB = () => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_vma_guide_seen', '1');
      localStorage.setItem('ltal_reminder_dismissed_v1', '1');
    } catch (e) {}
    // Chainable and awaitable no-ops for every other caller of sb on the page,
    // so signing in here does not take the page down somewhere unrelated.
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
          getUser:    async () => ({ data: { user: { id: 'fixture-uid' } } }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({}),
          signInWithOtp: async () => ({}),
        },
        from: () => q(),
        rpc:  () => q(),
        channel: () => ({ on() { return this; }, subscribe() { return this; } }),
        removeChannel: () => {},
      }),
    };
  };

// ── 7b. the SIGNED-IN YOU panel actually fills ──────────────────────────
console.log('\n--- 7b. signed in, every block on YOU is filled');
{
  // THE SEAM IS `window.supabase`, NOT `sb`.
  //
  // `sb` is a top-level `const`, so it cannot be reassigned from outside, and
  // it is `null` here anyway: it is built only if the Supabase CDN script
  // loaded, which this fixture server does not serve. That is also why §7's
  // signed-out path passes — `sb.auth` throws, the catch swallows it, and the
  // gate shows. Patching `sb` was tried and fails on `undefined`.
  //
  // So the fake client is installed BEFORE the page's scripts run, which means
  // its own page: this stub would otherwise sign the whole suite in and change
  // every other section's starting state.
  const signedIn = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
  });
  const sErrs = [];
  signedIn.on('pageerror', e => sErrs.push(e.message));
  await signedIn.addInitScript(SIGNED_IN_STUB);
  await signedIn.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await signedIn.waitForTimeout(4000);
  const S = await signedIn.evaluate(() => {
    const t = (id) => (document.getElementById(id)?.textContent || '').trim();
    const el = document.getElementById('wr-y-chart');
    return {
      gate:    document.getElementById('wr-signin')?.offsetParent !== null,
      body:    document.getElementById('wr-you-body')?.offsetParent !== null,
      err:     document.getElementById('wr-error')?.offsetParent !== null,
      total:   t('wr-y-total'),
      share:   t('wr-y-share'),
      days:    t('wr-y-days'),
      streak:  t('wr-y-streak'),
      first:   t('wr-y-first'),
      bigday:  t('wr-y-bigday-date'),
      songs:   document.querySelectorAll('#wr-y-songs .wr-song').length,
      badges:  t('wr-y-badges'),
      boards:  t('wr-y-boards'),
      extras:  t('wr-y-extras'),
      alltime: t('wr-y-alltime-songs'),
      chart:   el ? el.innerHTML.length : 0,
    };
  });
  check(!S.gate && S.body, 'the gate gives way to the panel');
  check(!S.err, 'and nothing is reported as an error');
  // Every assertion is on the VALUE, not on the element existing. A panel that
  // renders its placeholder dashes is exactly the bug being guarded against,
  // and "the node is there" passes straight through it.
  check(/7,531/.test(S.total), 'the hero carries the fan\'s own total', S.total);
  check(/0\.32%/.test(S.share), 'and its share of the fandom', S.share);
  check(/\b96\b/.test(S.days),   'days active', S.days);
  check(/\b31\b/.test(S.streak), 'longest streak', S.streak);
  check(/Jul/.test(S.first),     'the first day, in UTC not the reader\'s zone', S.first);
  check(/8 Oct/.test(S.bigday),  'and the loudest day, likewise', S.bigday);
  check(S.songs === MOCK_PERSONAL.you.songs.length, 'every one of the fan\'s songs is listed',
        `${S.songs} of ${MOCK_PERSONAL.you.songs.length}`);
  check(S.chart > 100, 'the chart is drawn', `${S.chart} bytes of svg`);
  // WHICH badge and WHICH board, not just how many — the thing the user asked
  // for, and a total would satisfy a looser check.
  check(/JUMP/i.test(S.badges) && /47/.test(S.badges),
        'the badge rows name the track and the count', S.badges.replace(/\s+/g, ' ').slice(0, 70));
  // The count and its unit run together in textContent ("7times"), so a \b
  // between them never matches — assert the pair, not a bare word-bounded digit.
  check(/Overall/.test(S.boards) && /7\s*times/.test(S.boards),
        'the board rows name the board and the count', S.boards.replace(/\s+/g, ' ').slice(0, 70));
  check(/311/.test(S.extras) && /62/.test(S.extras) && /\b11\b/.test(S.extras),
        'votes, badges and the 9+2 wins are tiled', S.extras.replace(/\s+/g, ' ').slice(0, 90));
  check(/90,210/.test(S.alltime), 'and the all-time block has its own figures',
        S.alltime.replace(/\s+/g, ' ').slice(0, 60));

  // THE OG BADGE SAYS HOW BIG THE CLUB IS AND WHERE THE FAN SITS IN IT.
  // Asked for by the owner as "You're one of N og" plus a #N. Three separate
  // assertions because each has its own way of going wrong: the total can be
  // taken from the handle count (222, not a number of people), the rank can
  // be rendered as a bare ordinal with no scale, and the date can be read in
  // the reader's zone (this page is pinned to Sao Paulo, so a UTC-morning
  // stamp slipping back a day shows as 11 July).
  check(/one of 168 OG/i.test(S.badges), 'the OG row says how many OG there are',
        (S.badges.match(/[Oo]ne of[^·\n]{0,24}/) || ['(no "one of" anywhere)'])[0]);
  // (?!\d), not \b: the value and its unit run together in textContent
  // ("#7to sign up"), and 7 and t are both word characters, so \b never
  // matches there -- the same trap this file already hit on "7times".
  check(/#7(?!\d)/.test(S.badges), 'and where this fan comes in the signup queue',
        (S.badges.match(/#\d+/) || ['(no rank)'])[0]);
  check(/12 Jul/.test(S.badges), 'and dates them in UTC, not the reader\'s zone',
        (S.badges.match(/HERE SINCE [^·\n]{0,18}/) || ['(no date)'])[0]);
  // NOT 222. A fan who relinked holds an OG row under each handle, so the
  // row count overstates the club nearly twofold. If this ever fails, the
  // denominator has been swapped for a handle count.
  check(!/one of 222/i.test(S.badges), 'and counts entries, not handles');

  // AND THE SENTENCE IS NOT CUT OFF. The ellipsis works, which is the
  // problem: "You're one of 121 OG" needed 150px in a 141px column and
  // rendered as "You're one of 121...", dropping the one word that says what
  // the number counts. A truncated label is not a layout nit here -- it is
  // the figure losing its noun. Measured on the row rather than assumed from
  // the string length, because the column width depends on the art slot
  // beside it, which has changed twice.
  const ogClip = await signedIn.evaluate(() => {
    const rows = [...document.querySelectorAll('#wr-y-badges .wr-song')];
    const row = rows.find(r => /one of/i.test(r.textContent || ''));
    if (!row) return { found: false };
    const t = row.querySelector('.wr-song-title');
    return { found: true, text: t.textContent, over: t.scrollWidth - t.clientWidth };
  });
  check(ogClip.found, 'the OG row is on the page to measure');
  check(ogClip.found && ogClip.over <= 1, 'and its title is not clipped',
        `"${ogClip.text}" overflows by ${ogClip.over}px`);
  // A throw inside wrRenderYou is the failure this section exists for, and it
  // leaves the panel half-filled rather than visibly broken.
  const wrErrs = sErrs.filter(m => /wr|wrapped/i.test(m));
  check(wrErrs.length === 0, 'and nothing threw on the way',
        wrErrs.join(' | ').slice(0, 160));

  // ── the story plays itself ───────────────────────────────────────────────
  // Opening /wrapped should START a signed-in fan's animated year rather than
  // land them on a page with a play button. Measured on the overlay's own
  // display, not on a flag: the flag being set and the story being visible
  // are different claims and only the second is what a fan gets.
  const auto = await signedIn.evaluate(() => {
    const st = document.getElementById('wr-story');
    return {
      open:   st ? getComputedStyle(st).display !== 'none' : false,
      slides: document.querySelectorAll('#wr-story-bars .wr-story-bar').length,
      locked: document.body.style.overflow === 'hidden',
      text:   (document.getElementById('wr-story')?.innerText || '').slice(0, 120),
    };
  });
  check(auto.open, 'the YOU story opens by itself on load');
  check(auto.slides > 1, 'with the fan\'s slides in it', `${auto.slides} slides`);
  check(auto.locked, 'and the page behind it is locked, so a swipe does not scroll it');

  // ESCAPE MUST GET OUT, and must not be re-opened behind them. A story that
  // reappears is a trap rather than a welcome.
  await signedIn.keyboard.press('Escape');
  await signedIn.waitForTimeout(250);
  let closed = await signedIn.evaluate(() =>
    getComputedStyle(document.getElementById('wr-story')).display === 'none');
  check(closed, 'Escape closes it');
  // Switching tabs calls loadWrappedYou again — the exact path that would
  // re-trigger an autoplay keyed on anything but "once per page load".
  await signedIn.click('#wr-tab-community'); await signedIn.waitForTimeout(300);
  await signedIn.click('#wr-tab-you');       await signedIn.waitForTimeout(900);
  closed = await signedIn.evaluate(() =>
    getComputedStyle(document.getElementById('wr-story')).display === 'none');
  check(closed, 'and changing tabs does not start it again');
  check(await signedIn.evaluate(() => document.body.style.overflow !== 'hidden'),
        'and the page is scrollable again afterwards');

  await signedIn.close();
}

// ── 7d. the story has pictures in it ──────────────────────────────────────
console.log('\n--- 7d. the story is not ten screens of centred text');
{
  // Every check here is on a RENDERED BOX, never on the markup existing. The
  // sleeve shipped with its width computing correctly and doing nothing,
  // because .wr-song-art sets no display of its own: on the page it is a flex
  // item and gets blockified for free, in the story it stayed inline and an
  // inline box ignores width and height. "The element is there" would have
  // passed that, and did.
  const look = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await look.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await look.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await look.waitForTimeout(3800);

  const seen = { sleeve: null, collage: 0, chart: 0, tones: new Set(), thumbs: null };
  const total = await look.evaluate(() => document.querySelectorAll('.wr-story-bar').length);
  for (let i = 0; i < total; i++) {
    const f = await look.evaluate(() => {
      const st = document.getElementById('wr-story');
      const sl = document.querySelector('.wr-s-sleeve');
      const r  = sl?.getBoundingClientRect();
      return {
        tone: st.dataset.tone || '',
        sleeve: sl && r.width > 0 ? [Math.round(r.width), Math.round(r.height)] : null,
        collage: [...document.querySelectorAll('.wr-s-collage .wr-song-art')]
                   .filter(e => e.getBoundingClientRect().width > 20).length,
        // THE LAYOUT BOX, which is the row's direct child -- the sleeve
        // inside it is a flip card and is mid-rotation half the time, so
        // measuring that reports 32px wide and fails on the animation
        // rather than on the geometry.
        thumbs: [...document.querySelectorAll('.wr-s-row > .wr-flip, .wr-s-row > .wr-song-art')]
                  .map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
        chart: document.querySelectorAll('.wr-s-chart svg rect').length,
      };
    });
    if (f.tone) seen.tones.add(f.tone);
    if (f.sleeve) seen.sleeve = f.sleeve;
    if (f.thumbs?.length) seen.thumbs = f.thumbs;
    seen.collage = Math.max(seen.collage, f.collage);
    seen.chart   = Math.max(seen.chart, f.chart);
    if (i < total - 1) { await look.evaluate(() => wrStoryStep(1)); await look.waitForTimeout(700); }
  }

  check(!!seen.sleeve, 'a song slide shows its cover art at a real size',
        seen.sleeve ? `${seen.sleeve[0]}x${seen.sleeve[1]}` : '(never laid out)');
  // Square, and not the raw image's own size. 198 is min(46vw, 220px) at 430.
  check(seen.sleeve && seen.sleeve[0] === seen.sleeve[1] && seen.sleeve[0] < 240,
        'and it is a square that obeys the slot, not the image\'s own size',
        seen.sleeve ? `${seen.sleeve[0]}x${seen.sleeve[1]}` : '-');
  // THE TOP-FIVE THUMBNAILS, which shipped as wide bars. The row's own `span`
  // rule sets `flex: 1`, that applies to the sleeve span too, and
  // flex-basis:0% governs the main size however important the width is — so
  // every thumbnail stretched and ate the title beside it. A check on the
  // sleeve alone passed straight through it.
  check(seen.thumbs?.length > 0, 'the top-five rows carry their sleeves',
        `${seen.thumbs?.length || 0} thumbs`);
  check(seen.thumbs?.every(([w, h]) => w === h && w > 10 && w < 60),
        'and they are small squares, not stretched bars',
        (seen.thumbs || []).map(t => t.join('x')).join(' '));
  check(seen.collage >= 4, 'there is a wall of sleeves', `${seen.collage} tiles`);
  check(seen.chart > 5, 'and the year is drawn as a shape, not described',
        `${seen.chart} bars`);
  // A story that is one colour throughout is the thing this replaced.
  check(seen.tones.size >= 3, 'and the screen changes colour as it goes',
        [...seen.tones].join(', '));
  await look.close();
}

// ── 7g. the badges are shown, as badges ───────────────────────────────────
console.log('\n--- 7g. the story shows the badges themselves');
{
  const bg = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await bg.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await bg.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await bg.waitForTimeout(3800);

  let found = false, shot = null;
  for (let i = 0; i < 20; i++) {
    shot = await bg.evaluate(() => {
      const cards = [...document.querySelectorAll('.wr-s-badges .wr-flip')];
      if (!cards.length) return null;
      return {
        n: cards.length,
        // TURNED OVER. A badges-only slide matched none of the conditions
        // that trigger the flip, so every card shipped invisible the first
        // time -- visibility:hidden, grid laid out, nothing in it.
        went: cards.filter(c => c.classList.contains('wr-flip-go')).length,
        visible: cards.filter(c => getComputedStyle(c).visibility === 'visible').length,
        // Real artwork, not a fallback glyph. These are <img> tags from
        // SPECIAL_BADGES, the same markup the badges page uses.
        imgs: cards.filter(c => c.querySelector('.wr-flip-front img')).length,
        delays: cards.map(c => getComputedStyle(c.querySelector('.wr-flip-in')).animationDelay),
        names: document.querySelector('.wr-s-badge-names')?.textContent.trim() || '',
        tall: Math.round(cards[0].getBoundingClientRect().height),
      };
    });
    if (shot) { found = true; break; }
    await bg.evaluate(() => wrStoryStep(1)); await bg.waitForTimeout(200);
  }
  check(found, 'the story has a badge slide');
  check(shot?.n >= 2, 'with the badges on it', `${shot?.n} cards`);
  check(shot?.visible === shot?.n && shot?.went === shot?.n,
        'every card is turned over and actually visible',
        `${shot?.went} turned, ${shot?.visible} visible of ${shot?.n}`);
  check(shot?.imgs >= 2, 'showing the real badge artwork, not a fallback glyph',
        `${shot?.imgs} of ${shot?.n} carry an image`);
  check(new Set(shot?.delays || []).size > 1, 'dealt in sequence like the song cards',
        (shot?.delays || []).join(' '));
  check(/SAWADIKA|CLICK|NEW TRICK/i.test(shot?.names || ''),
        'and they are named underneath', (shot?.names || '').slice(0, 70));
  // A wordmark is wider than it is tall; a card sized like the song sleeves
  // would squash six of the ten badges into a smudge.
  check(shot?.tall > 50 && shot?.tall < 110, 'on cards shaped for a wordmark',
        `${shot?.tall}px tall`);

  // THE OG COUNT GETS ITS OWN SLIDE. It is the one badge nobody can earn any
  // more, so it is not one tile among four.
  let og = null;
  for (let i = 0; i < 20; i++) {
    og = await bg.evaluate(() => {
      const t = document.getElementById('wr-story-stage').innerText.replace(/\s+/g, ' ');
      return /very start/i.test(t) ? t : null;
    });
    if (og) break;
    await bg.evaluate(() => wrStoryStep(1)); await bg.waitForTimeout(200);
  }
  check(!!og, 'the OG count has a slide of its own', (og || '(not found)').slice(0, 90));
  // READ AFTER THE COUNT-UP LANDS. The final figure goes into the DOM first
  // and the animation then rewrites it from a lower number, so sampling the
  // instant the slide appears catches it mid-flight -- this read 75 on its
  // way to 168. That ordering is deliberate (a reader whose animation never
  // runs still sees the real number); the test just has to wait for it.
  await bg.waitForTimeout(1600);
  const ogSettled = await bg.evaluate(() =>
    document.getElementById('wr-story-stage').innerText.replace(/\s+/g, ' '));
  check(/168/.test(ogSettled), 'naming every OG, not just the ones still listed',
        ogSettled.slice(0, 90));
  check(/121/.test(ogSettled), 'with how many are still on the board beside it',
        ogSettled.slice(0, 90));
  await bg.close();

  // THE PERSONAL BADGE SLIDE. Which badges a fan holds is decided in the
  // browser by each badge's own check(), so it is not in the payload and the
  // story reads what the panel resolved. Driven directly here, because the
  // fixture cannot make those checks pass.
  const mine = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await mine.addInitScript(SIGNED_IN_STUB);
  await mine.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await mine.waitForTimeout(3800);
  const personal = await mine.evaluate(() => {
    // COMPARED, NOT COUNTED. Two slides now carry badges -- the pre-saves
    // and the OG one -- so "how many slides have badges" no longer isolates
    // the thing under test. The difference between the same story built with
    // and without a resolved list is exactly the pre-save slide, whatever
    // else is on either side of it.
    const withBadges = (ls) => ls.filter(s => 'badges' in s);
    _wrEarnedSpecial = null;
    const unresolved = withBadges(wrYouSlides(_wrYouData)).length;
    // [] is the fan who earned none, and it is truthy -- `if (_wrEarnedSpecial)`
    // pushes a headed, empty grid for them.
    _wrEarnedSpecial = [];
    const none = withBadges(wrYouSlides(_wrYouData)).length;
    // SIX, not two. The ask is "all the pre-saves", and a two-badge fixture
    // cannot tell a slide that shows every one from a slide that caps at
    // four -- the cap was invisible here until the fixture outgrew it. Six
    // also puts the grid into its three-column form.
    const WANT = 6;
    _wrEarnedSpecial = (typeof SPECIAL_BADGES !== 'undefined' ? SPECIAL_BADGES : []).slice(0, WANT);
    const two = wrYouSlides(_wrYouData);
    const added = withBadges(two).find(s => s.badges.length > 1 && !/og/i.test(s.kicker || ''));
    const og    = withBadges(two).find(s => /og/i.test(s.kicker || ''));
    const all = wrYouSlides(_wrYouData);
    return {
      want: WANT, unresolved, none, resolved: withBadges(two).length,
      cards: added?.badges?.length || 0, kicker: added?.kicker || '',
      ogKicker: og?.kicker || '', ogSub: og?.sub || '', ogCards: og?.badges?.length || 0,
      // The stamp count and the most-earned list, which are new.
      stampBig: all.find(s => /collected/i.test(s.kicker || '')) || null,
      mostList: all.find(s => /earned most/i.test(s.kicker || '')) || null,
      order: {
        collage:    all.findIndex(s => s.collage?.length),
        wins:       all.findIndex(s => /topped a? ?\w* ?board/i.test(s.kicker || '')),
        firstBadge: all.findIndex(s => 'badges' in s || /collected/i.test(s.kicker || '')),
        votes:      all.findIndex(s => /you voted/i.test(s.kicker || '')),
      },
      collage: (() => {
        const c = all.find(s => s.collage?.length);
        return { tiles: c?.collage?.length || 0, sub: c?.sub || '',
                 songs: (_wrYouData.you?.songs || []).length };
      })(),
    };
  });
  check(personal.unresolved === personal.none,
        'an unresolved badge list and an empty one add no pre-save slide',
        `${personal.unresolved} vs ${personal.none}`);
  check(personal.resolved === personal.unresolved + 1,
        'and a resolved one adds exactly one',
        `${personal.unresolved} -> ${personal.resolved}`);
  check(personal.cards === personal.want,
        'carrying EVERY pre-save, not the first few',
        `${personal.cards} of ${personal.want}`);
  check(/pre-save/i.test(personal.kicker), 'named as pre-saves', personal.kicker);

  // THE OG BADGE SAYS IT IS THE OG BADGE. It used to open "And before any of
  // it" over a bare "#7" -- a rank on a slide with no badge in sight, which
  // a fan has no way to connect to the star on their leaderboard row.
  check(/og badge/i.test(personal.ogKicker), 'the OG slide names the badge',
        personal.ogKicker || '(no OG slide)');
  check(personal.ogCards === 1, 'and shows it', `${personal.ogCards} card`);
  check(/og badge/i.test(personal.ogSub), 'and says so again where it explains itself',
        personal.ogSub.slice(0, 80));

  // THE COUNT, and it is stamps -- a daily stamp is collected again every
  // day, a pre-save badge is one per release. One figure covering both would
  // mean two different things at once.
  check(!!personal.stampBig && personal.stampBig.big > 0,
        'the stamp count gets its own slide', `${personal.stampBig?.big}`);
  check(/stamp/i.test(personal.stampBig?.suffix || '') || /stamp/i.test(personal.stampBig?.sub || ''),
        'and says stamps, not just "badges"',
        `${personal.stampBig?.suffix} / ${personal.stampBig?.sub}`.slice(0, 80));
  check(!!personal.mostList && personal.mostList.list?.length > 1,
        'and the ones earned most are listed', `${personal.mostList?.list?.length} rows`);
  // Ordered, and by the stamp count rather than left in payload order.
  const mv = (personal.mostList?.list || []).map(r => r.value);
  check(mv.length > 1 && mv.every((v, i) => i === 0 || mv[i - 1] >= v),
        'most-earned first', mv.join(' > '));
  // A BARE NUMBER ON A BADGE ROW IS UNREADABLE. "24" was read by the owner
  // as 24 top-tier badges; it is the number of days that song earned its
  // daily stamp. The row carries the unit and the slide says it in words.
  check(/day/i.test(personal.mostList?.listUnit || ''),
        'and each figure says what it counts', personal.mostList?.listUnit || '(no unit)');
  // IT MUST LOOK LIKE A BADGE LIST, NOT A SECOND SONG LIST. With album
  // sleeves on the cards this slide was indistinguishable from the top five
  // apart from its numbers, and was reported unclear twice. The badges page
  // shows these as the TIER ICON the fan reached, so this does too.
  const mrows = personal.mostList?.list || [];
  check(mrows.length > 0 && mrows.every(r => r.face),
        'each row shows the badge itself, not the album sleeve',
        mrows.map(r => r.face || '(sleeve)').join(' '));
  check(mrows.every(r => r.id && !/^http/.test(String(r.face || ''))),
        'and the face is the tier icon');
  // And each row says which tier, rather than leaving the icon to be decoded.
  // SAYS "DAILY GOAL", not "tier". The owner asked what "BEST TIER ×3" meant
  // and whether it was the daily or the weekly one -- "tier" is internal
  // vocabulary with no referent on the page, and the ambiguity was real,
  // since weekly tiers exist. These stamps come from DAILY_TIERS only.
  check(mrows.every(r => /daily goal/i.test(r.note || '')),
        'each row names the DAILY goal it is measured against',
        mrows.map(r => r.note || '(none)').join(' / '));
  check(!mrows.some(r => /\btier\b/i.test(r.note || '')),
        'and does not fall back on the word "tier"',
        mrows.map(r => r.note || '').join(' / '));
  check(/daily play goal/i.test(personal.mostList?.sub || ''),
        'and the caption says what earns one', (personal.mostList?.sub || '').slice(0, 80));

  // ORDER: topping the board is a streaming result and closes the streaming
  // run. It sat after the votes purely because that is where it was written,
  // and the jump from voting back to listening read as a mistake.
  check(personal.order.wins > personal.order.collage &&
        personal.order.wins < personal.order.firstBadge,
        'the board wins close the streaming run, before the badges',
        `songs ${personal.order.collage} < wins ${personal.order.wins} < badges ${personal.order.firstBadge}`);
  check(personal.order.wins < personal.order.votes,
        'and come before the votes, not after them',
        `wins ${personal.order.wins}, votes ${personal.order.votes}`);

  // THE COLLAGE IS EVERYTHING, OR SAYS WHAT FRACTION IT IS. Six covers under
  // "Everything you played" beside "16 songs, on repeat" read as those six
  // BEING the sixteen.
  check(personal.collage.tiles === personal.collage.songs ||
        new RegExp(`${personal.collage.tiles} of the`).test(personal.collage.sub),
        'the collage shows every song, or says how many of them it is showing',
        `${personal.collage.tiles} tiles, ${personal.collage.songs} songs — "${personal.collage.sub}"`);
  // AND THE BRANCH A REAL FAN HITS. The fixture's four songs all fit, so the
  // "showing 16 of N" wording is never exercised by it -- driven here with a
  // payload big enough to trip it, because that caption is the whole point
  // of the fix and would otherwise ship unread.
  const big = await mine.evaluate(() => {
    const d = JSON.parse(JSON.stringify(_wrYouData));
    d.you.songs = Array.from({ length: 20 }, (_, i) => ({
      id: ['jump','go','shutdown','ddududu','ltal','click','sawadika','newtrick',
           'heaven','fallenangel','addicted','sth','lwm','powertrip','sunshowers',
           'ccety','v12','cobra','tarantino','sweat'][i],
      plays: 1000 - i * 10, firstDay: '2026-08-13', daysAvailable: 115, perDay: 10 - i * 0.1,
    }));
    const c = wrYouSlides(d).find(s => s.collage?.length);
    return { tiles: c?.collage?.length || 0, sub: c?.sub || '' };
  });
  check(big.tiles === 16, 'a big catalogue fills the grid without overflowing it',
        `${big.tiles} tiles`);
  check(/16 of the 20/.test(big.sub),
        'and the caption says it is showing a part, not the whole', big.sub);

  // THE GALLERY DOES NOT WAIT ON ARTWORK. Five sleeve fetches used to stand
  // between landing on the page and seeing that the cards exist at all; on a
  // cold cache that is seconds of empty space where the gallery should be,
  // and being FOUND is this gallery's entire purpose. Driven with the art
  // loader stalled for ever, so a thumbnail that appears is one that did not
  // wait for it. (_wrLoadCardArt is a top-level function declaration, so it
  // genuinely is window._wrLoadCardArt and can be stubbed.)
  // HOW MANY THE PERSONAL PAYLOAD OFFERS, ASKED OF THE PAGE. It used to be
  // `wantCards`, the fandom's count, which was the same number right up until
  // it was not: on 2027-01-01 the fandom went to eight while a fan's list is
  // its own length, and the wait loops below stop at `want` and then COUNT
  // what is there -- so a low number does not fail, it samples a half-built
  // gallery and reports the sample. The comment inside NOART already records
  // that happening once when the second teaser was added; a literal is what
  // let it happen again.
  const wantYouCards = await mine.evaluate(() => {
    const keep = _wrCardData;
    _wrCardData = wrBuildCardData('you');
    const n = wrCards().length;
    _wrCardData = keep;
    return n;
  });
  check(wantYouCards >= 5, 'the personal payload offers a gallery to build',
        `${wantYouCards} cards`);

  const NOART = await mine.evaluate(async (want) => {
    const real = window._wrLoadCardArt;
    window._wrLoadCardArt = () => new Promise(() => {});   // never resolves
    window.wrStripInvalidate();
    try {
      wrRenderCardStrip('you');
      const el = document.getElementById('wr-y-cards');
      // WAIT FOR THE WHOLE LIST, not for a number written here. The strip
      // paints one card per animation frame, so a hardcoded target silently
      // measures a half-built gallery the moment a card is added -- which is
      // exactly what adding the second teaser did.
      for (let i = 0; i < 50 && el.children.length < want; i++) {
        await new Promise(r => setTimeout(r, 100));
      }
      const btns = [...el.querySelectorAll('.wr-card-thumb')];
      return {
        count: btns.length,
        ink: btns.map(b => {
          const c = b.querySelector('canvas');
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 40) if (d[i] > 45 || d[i+1] > 45 || d[i+2] > 45) n++;
          return n;
        }),
      };
    } finally { window._wrLoadCardArt = real; }
  }, wantYouCards);
  check(NOART.count === wantYouCards, 'the gallery appears before the artwork does',
        `${NOART.count} thumbnails with art still loading`);
  check(NOART.ink.every(n => n > 400), 'and those thumbnails are drawn, with placeholder sleeves',
        NOART.ink.join(', '));

  // ── SWIPING THE CARD FLIPS IT ───────────────────────────────────────────
  // The arrows worked; the thing a thumb is already on is the card. Driven
  // through real touch events on the canvas rather than by calling
  // wrCardStep, which would test nothing but that the function exists.
  const SWIPE = await mine.evaluate(async () => {
    await window.openWrappedCard('you');
    for (let i = 0; i < 40 && !_wrCardData; i++) await new Promise(r => setTimeout(r, 100));
    const cv = document.getElementById('card-canvas');
    const r = cv.getBoundingClientRect();
    const cy = r.top + r.height / 2;
    const touch = (type, x, y) => {
      const t = new Touch({ identifier: 1, target: cv, clientX: x, clientY: y });
      cv.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true,
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], targetTouches: type === 'touchend' ? [] : [t],
      }));
    };
    const swipe = (dx, dy = 0) => {
      const x = r.left + r.width / 2;
      touch('touchstart', x, cy);
      touch('touchend', x + dx, cy + dy);
    };
    const start = _wrCardIdx;
    swipe(-140);                 const left  = _wrCardIdx;
    swipe(140);                  const back  = _wrCardIdx;
    // A mostly-vertical drag is a scroll, not a page turn.
    swipe(-70, 160);             const vert  = _wrCardIdx;
    // A nudge is not a swipe.
    swipe(-20);                  const tiny  = _wrCardIdx;
    const n = wrCards().length;
    // And it wraps rather than stopping at the end.
    _wrCardIdx = n - 1; wrCardRedraw();
    swipe(-140);                 const wrap  = _wrCardIdx;
    window.closeCard();
    return { start, left, back, vert, tiny, wrap, n };
  });
  check(SWIPE.left === SWIPE.start + 1, 'swiping left moves to the next card',
        `${SWIPE.start} -> ${SWIPE.left}`);
  check(SWIPE.back === SWIPE.start, 'and swiping right moves back', `${SWIPE.left} -> ${SWIPE.back}`);
  // THESE TWO ARE THE POINT. A swipe handler that fires on anything is worse
  // than none: the card box scrolls vertically on a short screen, so a
  // mostly-vertical drag must stay a scroll, and a shaky tap must stay a tap.
  check(SWIPE.vert === SWIPE.back, 'a mostly-vertical drag stays a scroll', String(SWIPE.vert));
  check(SWIPE.tiny === SWIPE.back, 'and a nudge is not a page turn', String(SWIPE.tiny));
  check(SWIPE.wrap === 0, 'swiping past the last card wraps to the first',
        `${SWIPE.n - 1} -> ${SWIPE.wrap}`);

  // ── A BYLINE MUST NOT REPEAT THE HEADLINE ───────────────────────────────
  // The name falls back to null, never to a placeholder: the first version
  // used 'MY WRAPPED', which printed MY WRAPPED directly beneath the title MY
  // WRAPPED — for every signed-in fan who has not set a display name, which
  // is the DEFAULT, not an edge case.
  //
  // THIS LIVES HERE BECAUSE IT HAS TO. The first version of this check sat in
  // the card section above, which runs on the SIGNED-OUT page: there
  // openWrappedCard('you') returns early for want of _wrYouData, _wrCardData
  // is still the community card, and its name is null for a different reason
  // entirely. It read `ok (null)` and it passed against the placeholder put
  // back. A check must be shown the case it is about -- `scope` is asserted
  // first so it can never again report on a card it was not looking at.
  // ── THE CARD GALLERY ────────────────────────────────────────────────────
  // The cards have to be reachable without replaying the story. They were
  // nominally reachable before this too -- a button at the BOTTOM of an
  // ~8000px panel -- so this checks the strip is BUILT and DRAWN, not merely
  // present in the markup.
  const STRIP = await mine.evaluate(async (want) => {
    const el = document.getElementById('wr-y-cards');
    el.scrollIntoView({ block: 'center' });
    // The observer fires on a frame, then one card per frame after that --
    // so this waits for the full list, not merely for the first thumbnail.
    for (let i = 0; i < 40 && el.children.length < want; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    const btns = [...el.querySelectorAll('.wr-card-thumb')];
    const inkOf = (c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 40) if (d[i] > 45 || d[i+1] > 45 || d[i+2] > 45) n++;
      return n;
    };
    return {
      display: getComputedStyle(el).display,
      count: btns.length,
      labels: btns.map(b => b.querySelector('span')?.textContent),
      ink: btns.map(b => inkOf(b.querySelector('canvas'))),
    };
  }, wantYouCards);
  check(STRIP.count === wantYouCards, 'every card is offered on the page, not only in the story',
        `${STRIP.count} thumbnails: ${STRIP.labels.join(', ')}`);
  // A THUMBNAIL THAT DREW NOTHING IS THE FAILURE THAT LOOKS LIKE SUCCESS: the
  // button is there, it is the right size, it opens the right card, and it is
  // a blank rectangle. Every one has to carry real ink.
  check(STRIP.ink.every(n => n > 400), 'and each thumbnail is drawn, not an empty canvas',
        STRIP.ink.join(', '));

  // THE DEADLOCK, PINNED. `.wr-cards-strip:empty { display: none }` is the
  // obvious way to stop an unbuilt strip leaving a gap, and it is a trap: the
  // strip starts empty, display:none means it never intersects, the observer
  // never fires, it is never filled, and it stays empty for ever. It cost
  // three wrong diagnoses before the CSS was the thing looked at. An empty
  // strip must keep a box.
  const EMPTY = await mine.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'wr-cards-strip';
    document.getElementById('wr-you-body').appendChild(probe);
    const cs = getComputedStyle(probe);
    const out = { display: cs.display, h: probe.getBoundingClientRect().height };
    probe.remove();
    return out;
  });
  check(EMPTY.display !== 'none' && EMPTY.h > 0,
        'an empty strip still occupies a box, or the observer can never fire',
        `display:${EMPTY.display} height:${EMPTY.h}`);

  // A thumbnail opens ITS OWN card, not card 1 -- which is the whole point of
  // showing them all.
  //
  // FOUND BY LABEL, NOT BY POSITION. This tapped `btns[2]` and demanded
  // `song`, which was true of the list as it stood and of nothing else: the
  // card added at index 1 on 2027-01-01 shifted every later card along and
  // this failed against correct code. CLAUDE.md records the same shape three
  // times on the share cards -- a check whose expectation is a property of
  // today's arrangement. The claim is "the thumbnail you tap is the card you
  // get", so the test asks which thumbnail SONG OF THE YEAR is.
  const TAP = await mine.evaluate(async () => {
    const btns = [...document.querySelectorAll('#wr-y-cards .wr-card-thumb')];
    const want = btns.findIndex(b => /SONG OF THE YEAR/i.test(b.querySelector('span')?.textContent || ''));
    if (btns.length < 3 || want < 1) return { skip: true, labels: btns.length };
    btns[want].click();
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (document.getElementById('card-overlay').style.display === 'flex'
          && _wrCardData && _wrCardIdx === want) break;
    }
    const r = { skip: false, want, idx: _wrCardIdx, id: wrCardCur().id,
                nav: document.getElementById('wr-card-nav-label').textContent };
    window.closeCard();
    return r;
  });
  check(!TAP.skip && TAP.idx === TAP.want && TAP.id === 'song',
        'and tapping one opens the modal on that card, not on the first',
        `${TAP.id} @ ${TAP.idx} (wanted ${TAP.want}) (${TAP.nav})`);

  const NAME = await mine.evaluate(async () => {
    await window.openWrappedCard('you');
    return { scope: _wrCardData.scope, name: _wrCardData.name };
  });
  check(NAME.scope === 'you', 'the personal card is the one under test', NAME.scope);
  check(NAME.name === null || !/^MY WRAPPED$/i.test(String(NAME.name)),
        'and a fan with no display name gets no byline rather than a repeated title',
        String(NAME.name));
  await mine.close();
}

// ── 7h. the share names what it is a share of ─────────────────────────────
console.log('\n--- 7h. no percentage dangles off the slide before it');
{
  // REPORTED FROM THE LIVE SITE: "YOU TOPPED THE BOARD / 170 TIMES" followed
  // by "WHICH IS / 8.81%", which reads as 8.81% of first places. It is the
  // fan's share of the fandom's plays, and the slide had drifted eleven
  // slides away from the number it refers to as others were inserted.
  const sh = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await sh.addInitScript(SIGNED_IN_STUB);
  await sh.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await sh.waitForTimeout(3800);

  const seq = await sh.evaluate(() => {
    const sl = wrYouSlides(_wrYouData);
    const i = sl.findIndex(s => typeof s.lede === 'string' && /%$/.test(s.lede));
    const plays = sl.findIndex(s => s.kicker === 'You streamed');
    return { i, plays, kicker: sl[i]?.kicker || '', sub: sl[i]?.sub || '',
             total: sl.length };
  });
  check(seq.i >= 0, 'the share slide exists', `at ${seq.i} of ${seq.total}`);
  // IT NAMES ITS DENOMINATOR ITSELF. This is the half that survives somebody
  // inserting a slide between the two next year.
  // NAMES A SET, rather than a specific word: the denominator's wording has
  // moved twice (from "the whole fandom" to "every campaign stream") and a
  // test pinned to either spelling fails on an improvement.
  check(/^of /i.test(seq.kicker.trim()),
        'and says what it is a share of, above the figure', seq.kicker);
  check(!/^which is$/i.test(seq.kicker.trim()),
        'rather than pointing at whatever slide came last', seq.kicker);
  // AND IT SITS NEXT TO THAT NUMBER. Adjacency is what makes it read; the
  // wording is what makes it safe.
  check(seq.plays >= 0 && seq.i - seq.plays === 1,
        'and it follows the fan\'s own play count directly',
        `plays at ${seq.plays}, share at ${seq.i}`);

  // ── THE TOTALS NAME THEIR SCOPE ─────────────────────────────────────────
  // Reported by the owner: "118,315" under "YOU STREAMED", and sixteen
  // covers under "Everything you played". Both count only the campaign songs
  // this site tracks, and both read as a claim about everything the fan
  // listened to all year -- which makes the figure look absurd to anyone who
  // listens to anything else, and is simply untrue. The same rule CLAUDE.md
  // sets for percentages: a figure must say what it is a figure OF.
  const scope = await sh.evaluate(() => {
    const sl = wrYouSlides(_wrYouData);
    const txt = (s) => `${s?.kicker || ''} ${s?.sub || ''}`;
    return {
      intro:   txt(sl[0]),
      plays:   txt(sl.find(s => /you streamed/i.test(s.kicker || ''))),
      collage: txt(sl.find(s => s.collage?.length)),
    };
  });
  for (const [where, text] of Object.entries(scope)) {
    check(/campaign/i.test(text), `the ${where} slide says these are campaign songs`,
          text.trim().slice(0, 80));
  }
  // And the old absolute claim is gone, not merely joined by a caveat.
  // The lookbehind matters: "NOT everything you listened to" is the
  // clarifying half of the fix, and a bare search for the phrase flags the
  // very copy it is meant to protect.
  check(!/(?<!not )everything you (have )?(streamed|played|listened)/i.test(
          Object.values(scope).join(' ')),
        'and no longer claims to be everything they played',
        Object.values(scope).join(' | ').slice(0, 100));
  await sh.close();
}

// ── 7f. the cards turn over ───────────────────────────────────────────────
console.log('\n--- 7f. the reveal flips, and rests face up');
{
  const fp = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await fp.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await fp.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await fp.waitForTimeout(3800);

  // Walk to the reveal (the slide with the hero sleeve).
  let at = -1;
  for (let i = 0; i < 20; i++) {
    if (await fp.evaluate(() => !!document.querySelector('.wr-s-sleeve'))) { at = i; break; }
    await fp.evaluate(() => wrStoryStep(1)); await fp.waitForTimeout(200);
  }
  check(at >= 0, 'the reveal slide is reached', `slide ${at}`);
  await fp.waitForTimeout(1400);   // let the flip finish

  const card = await fp.evaluate(() => {
    const w = document.querySelector('.wr-s-sleeve');
    const inner = w?.querySelector('.wr-flip-in');
    const front = w?.querySelector('.wr-flip-front');
    const back  = w?.querySelector('.wr-flip-back');
    const cs = inner ? getComputedStyle(inner) : null;
    return {
      went:  w?.classList.contains('wr-flip-go') || false,
      anim:  cs?.animationName || '',
      // The settled transform. A finished flip is the identity matrix.
      xform: cs?.transform || '',
      hasImg: !!w?.querySelector('.wr-flip-front img'),
      frontHidden: front ? getComputedStyle(front).backfaceVisibility : '',
      backHidden:  back  ? getComputedStyle(back).backfaceVisibility  : '',
      w: Math.round(w?.getBoundingClientRect().width || 0),
    };
  });
  check(card.went, 'the card turned over once its artwork arrived');
  check(card.anim === 'wrFlipCard', 'using the flip animation', card.anim || '(none)');
  check(card.hasImg, 'and the front face holds the cover');
  // THE RESTING STATE IS FACE UP. If the animation never runs -- blocked,
  // throttled, a reader arriving late -- the cover must be what is there.
  // "matrix(1, 0, 0, 1, 0, 0)" or "none" both mean settled at 0 degrees.
  check(card.xform === 'none' || /^matrix\(1,\s*0,\s*0,\s*1,/.test(card.xform),
        'and it rests face up, not mid-rotation', card.xform);
  check(card.backHidden === 'hidden' && card.frontHidden === 'hidden',
        'both faces hide their backs, so the card never shows through itself',
        `front ${card.frontHidden} / back ${card.backHidden}`);
  check(card.w > 150, 'and the card is still the full sleeve size', `${card.w}px`);

  // THE TOP FIVE TURN TOO, AND NOT ALL AT ONCE.
  for (let i = 0; i < 6; i++) {
    if (await fp.evaluate(() => document.querySelectorAll('.wr-s-row .wr-flip').length > 1)) break;
    await fp.evaluate(() => wrStoryStep(1)); await fp.waitForTimeout(200);
  }
  const rows = await fp.evaluate(() => {
    const f = [...document.querySelectorAll('.wr-s-row .wr-flip')];
    const r = [...document.querySelectorAll('.wr-s-list .wr-s-row')];
    const ms = (v) => Math.round(parseFloat(v) * (/\dms$/.test(v) ? 1 : 1000));
    return {
      n: f.length,
      delays: f.map(e => getComputedStyle(e.querySelector('.wr-flip-in')).animationDelay),
      backs: f.map(e => e.querySelector('.wr-flip-back')?.textContent.trim()),
      // THE THREE BEATS INSIDE EACH ROW, in the order they are meant to
      // land: rank, then the count, then the title (and the card, which
      // turns on the title's beat).
      beats: r.map(e => ({
        rank:  ms(getComputedStyle(e.querySelector(':scope > b')).animationDelay),
        count: ms(getComputedStyle(e.querySelector(':scope > em')).animationDelay),
        title: ms(getComputedStyle(e.querySelector(':scope > span')).animationDelay),
        anim:  getComputedStyle(e.querySelector(':scope > b')).animationName,
        card:  ms(getComputedStyle(e.querySelector('.wr-flip-in')).animationDelay),
      })),
      rowDelays: r.map(e => ms(getComputedStyle(e.querySelector(':scope > b')).animationDelay)),
      size: Math.round(f[0]?.getBoundingClientRect().width || 0),
      // What the slide is given to run for, read off the progress bar so it
      // is the figure the reader actually experiences.
      barDur: getComputedStyle(document.querySelector('.wr-story-bar.live i')).animationDuration,
    };
  });
  check(rows.n >= 3, 'the top-five rows are cards too', `${rows.n} cards`);
  check(new Set(rows.delays).size > 1, 'dealt in sequence, not snapped at once',
        rows.delays.join(' '));
  // The back of each row card shows its rank, so the stagger reads as a
  // countdown rather than as five identical blanks.
  check(rows.backs?.[0] === '1' && rows.backs?.[1] === '2',
        'and each card back carries its position', rows.backs.join(','));

  // BIGGER. At 34px these were thumbnails beside the numbers rather than
  // part of the slide people stop on and screenshot.
  check(rows.size >= 45, 'the sleeves are big enough to be the point', `${rows.size}px`);
  // SLOWER, and measured as the gap between consecutive rows rather than as
  // "the delays differ" -- 110ms apart also differs, and that is the pacing
  // this replaced.
  const gaps = rows.rowDelays.slice(1).map((d, i) => d - rows.rowDelays[i]);
  check(gaps.length > 0 && gaps.every(g => g >= 700),
        'and they arrive one at a time, not almost together',
        `${gaps.join('/')}ms apart`);
  // THE ORDER WITHIN A ROW: rank, then how many times, then the title with
  // its cover. The count landing while the song is still unknown is the
  // whole trick, and showing the title first throws it away.
  check(rows.beats.every(b => b.anim === 'wrPartIn'),
        'each part of a row arrives on its own beat',
        rows.beats.map(b => b.anim).join(','));
  check(rows.beats.every(b => b.rank < b.count && b.count < b.title),
        'rank first, then the count, then the title',
        rows.beats.map(b => `${b.rank}/${b.count}/${b.title}`).join(' '));
  // THE CARD TURNS ON THE TITLE'S BEAT. Earlier and the cover names the song
  // before the title does; later and the song is named twice.
  check(rows.beats.every(b => b.card === b.title),
        'and the cover turns over with the title, not before it',
        rows.beats.map(b => `card ${b.card} vs title ${b.title}`).join(' '));
  // The beats must be far enough apart to be read as separate.
  check(rows.beats.every(b => b.count - b.rank >= 200 && b.title - b.count >= 200),
        'with enough between the beats to see them land',
        rows.beats.map(b => `${b.count - b.rank}/${b.title - b.count}`).join(' '));
  // AND THE SLIDE LASTS LONGER THAN IT TAKES TO DEAL. The last row lands
  // around 2.2s in; on the default 5.2s that leaves half the slide, and the
  // bar must carry the same figure or it empties early and the slide looks
  // stuck.
  const barMs = Math.round(parseFloat(rows.barDur) * 1000);
  // The last thing to settle is the final row's card, 880ms after its title.
  const lastSettled = rows.beats[rows.beats.length - 1].title + 880;
  check(barMs - lastSettled > 3000,
        'and the slide holds long enough to read after the last one lands',
        `${barMs}ms total, last settles at ${lastSettled}ms`);
  await fp.close();

  // REDUCED MOTION GETS NO ROTATION, but still gets the artwork.
  const still = await browser.newPage({ viewport: { width: 430, height: 950 }, reducedMotion: 'reduce' });
  await still.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await still.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await still.waitForTimeout(3000);
  await still.evaluate(() => wrOpenStory('community'));
  await still.waitForTimeout(400);
  for (let i = 0; i < 20; i++) {
    if (await still.evaluate(() => !!document.querySelector('.wr-s-sleeve'))) break;
    await still.evaluate(() => wrStoryStep(1)); await still.waitForTimeout(150);
  }
  await still.waitForTimeout(900);
  const calm = await still.evaluate(() => {
    const inner = document.querySelector('.wr-s-sleeve .wr-flip-in');
    return { anim: inner ? getComputedStyle(inner).animationName : '(no card)',
             img: !!document.querySelector('.wr-s-sleeve .wr-flip-front img') };
  });
  check(calm.anim === 'none', 'reduced motion gets no rotation', calm.anim);
  check(calm.img, 'but still gets the cover');
  await still.close();
}

// ── 7i. the chart draws itself, and the slides are branded ────────────────
console.log('\n--- 7i. the year appears a day at a time, under the brand');
{
  const ch = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await ch.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await ch.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await ch.waitForTimeout(3800);

  // THE SLIDE ASSEMBLES, PART BY PART. The whole thing arrived in one fade,
  // which is why it read as a picture of a story rather than a story. Two
  // things are pinned: that the parts really are staggered, and -- far more
  // important -- that a reader whose animations never run still gets a
  // COMPLETE slide. The invisible state lives only in the keyframe, so the
  // base rule must never carry it; if it ever does, this check is what says
  // so instead of a fan seeing a blank screen.
  {
    const order = await ch.evaluate(() => {
      const names = ['.wr-s-kicker', '.wr-s-big', '.wr-s-sub', '.wr-s-sign'];
      const out = {};
      for (const n of names) {
        const el = document.querySelector('.wr-s-anim > ' + n);
        if (!el) continue;
        const cs = getComputedStyle(el);
        out[n] = { delay: Math.round(parseFloat(cs.animationDelay) * 1000),
                   anim: cs.animationName,
                   // The base rule's own opacity, with the animation
                   // discounted: this is what a reader with animations off
                   // would see.
                   fill: cs.animationFillMode };
      }
      return out;
    });
    const seen = Object.entries(order);
    check(seen.length >= 3, 'the slide has parts to stagger', `${seen.length} parts`);
    check(seen.every(([, v]) => v.anim === 'wrPartIn'), 'each part arrives on its own',
          seen.map(([k, v]) => `${k}=${v.anim}`).join(' '));
    // STRICTLY INCREASING. Equal delays would be the one-fade entrance this
    // replaced, and every other check here would still pass.
    const delays = seen.map(([, v]) => v.delay);
    check(delays.every((d, i) => i === 0 || d > delays[i - 1]),
          'and in order down the slide, not all at once', delays.join('ms → ') + 'ms');
    check(seen.every(([, v]) => /both|backwards/.test(v.fill)),
          'held at its start until its turn, so nothing flashes in early',
          seen.map(([, v]) => v.fill).join(','));

    // THE ONE THAT MATTERS: animations off, slide still complete. Compared
    // against the SETTLED values rather than against 1, because .wr-s-sign
    // deliberately rests at 0.75 -- asserting "everything is 1" failed on
    // correct code and would have been "fixed" by brightening the mark.
    const settled = await ch.evaluate(() => {
      const names = ['.wr-s-kicker', '.wr-s-big', '.wr-s-sub', '.wr-s-sign'];
      return Object.fromEntries(names.map(n => {
        const el = document.querySelector('.wr-s-anim > ' + n);
        return [n, el ? +parseFloat(getComputedStyle(el).opacity).toFixed(2) : null];
      }));
    });
    await ch.emulateMedia({ reducedMotion: 'reduce' });
    const lit = await ch.evaluate(() => {
      const names = ['.wr-s-kicker', '.wr-s-big', '.wr-s-sub', '.wr-s-sign'];
      return names.map(n => {
        const el = document.querySelector('.wr-s-anim > ' + n);
        if (!el) return null;
        return { n, op: +parseFloat(getComputedStyle(el).opacity).toFixed(2),
                 anim: getComputedStyle(el).animationName };
      }).filter(Boolean);
    });
    check(lit.every(x => x.op > 0.01), 'with animations off no part is invisible',
          lit.map(x => `${x.n}=${x.op}`).join(' '));
    check(lit.every(x => x.op === settled[x.n]),
          'and each sits at exactly the opacity it settles to with them on',
          lit.map(x => `${x.n}: ${x.op} vs ${settled[x.n]}`).join(' · '));
    check(lit.every(x => x.anim === 'none'), 'and none of them is still animating',
          lit.map(x => x.anim).join(','));
    await ch.emulateMedia({ reducedMotion: 'no-preference' });
  }

  // THE VISUAL LAYER. The slides were reported as empty three times, and the
  // first two answers -- bigger type, a richer ground -- were both about how
  // the TEXT was set. Neither worked, because a slide carrying three lines
  // has nothing on it to look at however well those lines are set. These
  // shapes are the something to look at, so they are load-bearing now rather
  // than ornament, which is why they are tested at all.
  const deco = await ch.evaluate(() => {
    const d = document.querySelector('.wr-story-deco');
    if (!d) return null;
    const stage = document.getElementById('wr-story-stage');
    const zOf = (el) => parseInt(getComputedStyle(el).zIndex, 10) || 0;
    const shapes = [...d.children].map(el => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { w: Math.round(r.width), h: Math.round(r.height),
               anim: cs.animationName,
               // A shape the viewport has entirely scrolled past is a shape
               // nobody sees; the point is that they are ON the slide.
               onSlide: r.bottom > 0 && r.top < innerHeight &&
                        r.right > 0 && r.left < innerWidth };
    });
    return { n: shapes.length, shapes,
             biggest: Math.max(...shapes.map(x => x.w)) / innerWidth,
             behind: zOf(d) < zOf(stage),
             clicks: getComputedStyle(d).pointerEvents,
             // Two kinds on purpose: blurred blooms are atmosphere, a hard
             // edge is composition. Blooms alone read as a glow filter.
             blooms: d.querySelectorAll('.wr-d-bloom').length,
             rings: d.querySelectorAll('.wr-d-ring').length };
  });
  check(!!deco, 'the slide has something on it besides words');
  check(deco?.n >= 3, 'more than one thing', `${deco?.n} shapes`);
  check(deco?.blooms >= 2 && deco?.rings >= 2,
        'of both kinds -- soft blooms and hard edges',
        `${deco?.blooms} blooms, ${deco?.rings} rings`);
  check(deco?.shapes?.every(x => x.onSlide), 'all of them actually on the slide',
        deco?.shapes?.filter(x => !x.onSlide).length + ' off-screen');
  check(deco?.biggest >= 0.5, 'and big enough to compose the frame, not speckle it',
        `widest is ${Math.round((deco?.biggest || 0) * 100)}% of the screen`);
  check(deco?.behind, 'behind the content, never over it');
  check(deco?.clicks === 'none', 'and unable to take a tap meant for the story');
  // UNDER REDUCED MOTION THE SHAPES STAY AND ONLY STOP MOVING. The reflex is
  // to hide a decorative layer there, and that would hand this reader back
  // the empty slide everyone else no longer gets -- the shapes are the
  // slide's composition now, not an animation.
  {
    await ch.emulateMedia({ reducedMotion: 'reduce' });
    const still = await ch.evaluate(() => {
      const els = [...document.querySelectorAll('.wr-story-deco > *')];
      return { shown: els.filter(e => {
                 const cs = getComputedStyle(e), r = e.getBoundingClientRect();
                 return cs.display !== 'none' && cs.visibility !== 'hidden' &&
                        parseFloat(cs.opacity) > 0.01 && r.width > 0;
               }).length,
               moving: els.filter(e => getComputedStyle(e).animationName !== 'none').length };
    });
    check(still.shown >= 3, 'the shapes stay for a reader who refuses motion',
          `${still.shown} still shown`);
    check(still.moving === 0, 'and they stop moving', `${still.moving} still animating`);
    await ch.emulateMedia({ reducedMotion: 'no-preference' });
  }

  // THE SIGNATURE. It used to live in the story chrome, in the top-left
  // corner, where it was enlarged twice and noticed neither time -- a corner
  // is where a reader has learnt an app keeps its furniture. It is now part
  // of each slide's content, under it. A watermark behind the content was
  // tried in between and was over the fan's own figures, which is the one
  // place branding on this page must not be: hence `clearOfContent` below,
  // which a watermark would fail.
  const sign = await ch.evaluate(() => {
    const g = document.querySelector('.wr-s-sign');
    if (!g) return null;
    const r = g.getBoundingClientRect();
    const img = g.querySelector('img'), sp = g.querySelector('span');
    const kick = document.querySelector('.wr-s-kicker')?.getBoundingClientRect();
    const big  = document.querySelector('.wr-s-big')?.getBoundingClientRect();
    return { text: g.innerText.replace(/\s+/g, ' ').trim(),
             logo: Math.round(img?.getBoundingClientRect().width || 0),
             wordPx: parseFloat(getComputedStyle(sp).fontSize),
             shadow: getComputedStyle(sp).textShadow,
             onScreen: r.width > 0 && r.bottom <= innerHeight + 1 && r.top >= 0,
             // UNDER the content, and not overlapping it. The second half is
             // what rules out a watermark: "visible" was reached once by
             // putting the brand behind the numbers, and it buried them.
             belowContent: kick ? r.top > kick.bottom : false,
             clearOfContent: big ? r.top >= big.bottom : true,
             flows: getComputedStyle(g).position === 'static',
             // THE TWO THE COMPLAINT WAS ACTUALLY ABOUT. "The slides feel
             // empty" was a layout fault: three lines centred in a 900px
             // frame, with the rest black. Neither was caught by anything
             // here -- both mutations below passed against a slide that had
             // gone back to a centred island -- because every other check
             // asks where the mark is RELATIVE TO the content, which stays
             // true however small a patch of screen the pair occupy.
             fills: (document.querySelector('.wr-s-anim')?.getBoundingClientRect().height || 0)
                    / document.getElementById('wr-story-stage').getBoundingClientRect().height,
             // AGAINST THE STAGE, NOT THE VIEWPORT, since 2026-12-29. The mark
             // signs the CONTENT, and the stage stopped being the whole screen
             // when the year strip started growing into the room a bare slide
             // is not using -- so a viewport fraction now says "nothing is
             // below the stage", which is false on purpose. Measured against
             // the viewport this read 56% and failed on a slide that was
             // better, not worse.
             atFoot: (() => {
               const st = document.getElementById('wr-story-stage').getBoundingClientRect();
               return (r.top - st.top) / st.height;
             })(),
             // AND THE OTHER HALF, which the viewport fraction used to carry
             // on its own: the composition still has to reach the bottom edge.
             // Without this, relaxing the line above would pass a slide whose
             // whole stage had shrunk to a band in the middle of the screen --
             // the original complaint, arriving through the fix for it.
             reachesFoot: (() => {
               const y = document.getElementById('wr-year');
               const b = y && y.getBoundingClientRect().bottom;
               const st = document.getElementById('wr-story-stage').getBoundingClientRect();
               return Math.max(b || 0, st.bottom) / innerHeight;
             })(),
             // It is a block with a width inside a plain block, so it needs
             // its own auto margins; without them it sits ~20px left, which
             // reads as a wonky rule rather than as a bug.
             offCentre: Math.abs((r.left + r.right) / 2 - innerWidth / 2) };
  });
  check(!!sign, 'the slide is signed');
  check(/blinksunited\.com/i.test(sign?.text || ''), 'naming the site', sign?.text);
  // DELIBERATELY LOW FLOORS. These used to read `logo >= 52` and `wordPx >=
  // 26`, which encoded a goal -- make the mark big -- that was tried on the
  // real slides and rejected: a 60px logo in a glowing ring over a rule is
  // most of what made them look cheap. What is worth pinning is that the
  // mark is there, in the same place on every slide, and above the size at
  // which it stops being readable on a phone. How loud it is, is a taste
  // call and does not belong in a test.
  check(sign?.logo >= 20, 'with a logo still big enough to make out', `${sign?.logo}px`);
  check(sign?.wordPx >= 9, 'and text above the size it stops being readable at',
        `${sign?.wordPx}px`);
  check(/rgb/.test(sign?.shadow || '') && sign?.shadow !== 'none',
        'it stays legible over sleeve art, not only over the dark slides', sign?.shadow);
  check(sign?.onScreen, 'fully on screen, not clipped off an edge');
  check(sign?.belowContent, 'under the content, where someone reading the slide reaches it');
  check(sign?.clearOfContent, 'and beside the fan\'s figures, never behind them');
  check(sign?.flows, 'laid out in the flow, not floated back into a corner');
  check(sign?.fills >= 0.9, 'the slide fills its frame rather than floating in the middle of it',
        `${Math.round((sign?.fills || 0) * 100)}% of the stage`);
  check(sign?.atFoot >= 0.6, 'and the mark sits at the foot of it, not under the caption',
        `${Math.round((sign?.atFoot || 0) * 100)}% down the stage`);
  check(sign?.reachesFoot >= 0.9, 'and the composition reaches the bottom edge',
        `${Math.round((sign?.reachesFoot || 0) * 100)}% down the screen`);
  check(sign?.offCentre < 6, 'and centred', `${Math.round(sign?.offCentre ?? -1)}px off`);

  // THE KICKER IS SET AS A TITLE. It was DM Mono at 0.8rem with 0.26em of
  // tracking -- a label. On a value slide the number carries the slide, so
  // that was survivable and nobody looked; on the chart slides the kicker IS
  // the heading and there is no number, which is where it was reported.
  // Three things, because enlarging the label without changing the face was
  // the first fix and it did not answer the complaint.
  const kick = await ch.evaluate(() => {
    const k = document.querySelector('.wr-s-kicker');
    if (!k) return null;
    const cs = getComputedStyle(k);
    return { fam: cs.fontFamily, px: parseFloat(cs.fontSize),
             track: parseFloat(cs.letterSpacing) / parseFloat(cs.fontSize),
             balance: cs.textWrap || cs.textWrapStyle };
  });
  check(!!kick, 'the kicker is on screen');
  check(/bebas/i.test(kick?.fam || ''), 'set in the display face, not the mono label face', kick?.fam);
  check(kick?.px >= 24, 'at title size', `${kick?.px}px`);
  // Tracking that makes a small mono label legible pulls a condensed display
  // face apart. The two go together; changing the face alone looks worse than
  // the label did.
  check(kick?.track < 0.12, 'with tracking a condensed face can carry',
        `${(kick?.track || 0).toFixed(3)}em`);

  // THE CHART SWEEPS. Walk to it and read the bars' delays.
  let bars = null;
  for (let i = 0; i < 20; i++) {
    bars = await ch.evaluate(() => {
      const r = [...document.querySelectorAll('.wr-s-chart rect')];
      if (!r.length) return null;
      const ms = (v) => Math.round(parseFloat(v) * (/\dms$/.test(v) ? 1 : 1000));
      const d = r.map(x => ms(getComputedStyle(x).animationDelay));
      return { n: r.length, first: d[0], last: d[d.length - 1],
               anim: getComputedStyle(r[0]).animationName,
               box: getComputedStyle(r[0]).transformBox,
               origin: getComputedStyle(r[0]).transformOrigin,
               bar: getComputedStyle(document.querySelector('.wr-story-bar.live i')).animationDuration };
    });
    if (bars) break;
    await ch.evaluate(() => wrStoryStep(1)); await ch.waitForTimeout(200);
  }
  check(!!bars && bars.n > 20, 'the chart slide is reached', `${bars?.n} bars`);
  check(bars?.anim === 'wrBarIn', 'and every bar animates in', bars?.anim);
  // ONE AFTER ANOTHER. Equal delays would be the whole chart appearing at
  // once, which is what this replaced.
  check(bars?.last > bars?.first, 'each day after the one before it',
        `${bars?.first}ms → ${bars?.last}ms`);
  // transform-box is what makes transform-origin mean anything on an SVG
  // rect; without it every bar scales from the viewport corner and flies in
  // diagonally. It looks like a different bug entirely.
  check(bars?.box === 'fill-box', 'growing from their own base, not the viewport corner',
        `${bars?.box} / ${bars?.origin}`);
  // THE SLIDE OUTLASTS THE SWEEP. A chart still drawing when the slide
  // changes is worse than no animation at all.
  const barMs = Math.round(parseFloat(bars?.bar || '0') * 1000);
  check(barMs - bars?.last > 2500, 'and the slide stays up well past the last bar',
        `${barMs}ms slide, last bar at ${bars?.last}ms`);
  // Walked LAST and from a fresh load: stepping to the end closes the
  // story, so doing this earlier left every later check in 7i reading an
  // empty stage -- five failures that looked like the chart was broken.
  await ch.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await ch.waitForTimeout(3800);
  // EVERY SLIDE, not just this one. A slide carrying only badges, only a
  // chart or only a quiz is built down a different branch, and an unsigned
  // slide is exactly the one a fan would screenshot.
  {
    const total = await ch.evaluate(() => document.querySelectorAll('.wr-story-bar').length);
    const unsigned = [];
    for (let i = 0; i < total; i++) {
      const got = await ch.evaluate(() => {
        const st = document.getElementById('wr-story-stage');
        return { signed: !!st.querySelector('.wr-s-sign'),
                 what: (st.innerText || '').replace(/\s+/g, ' ').slice(0, 42) };
      });
      if (!got.signed) unsigned.push(`#${i} ${got.what}`);
      await ch.evaluate(() => wrStoryStep(1));
      await ch.waitForTimeout(120);
    }
    check(total > 8, 'the walk covered the whole story', `${total} slides`);
    check(unsigned.length === 0, 'and every slide carries the mark',
          unsigned.length ? unsigned.slice(0, 3).join(' | ') : `${total}/${total} signed`);
  }

  await ch.close();
}

// ── 7e. the guess ─────────────────────────────────────────────────────────
console.log('\n--- 7e. it asks before it tells');
{
  const q = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await q.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await q.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await q.waitForTimeout(3800);

  // Walk to the question.
  const total = await q.evaluate(() => document.querySelectorAll('.wr-story-bar').length);
  let found = -1;
  for (let i = 0; i < total; i++) {
    if (await q.evaluate(() => document.querySelectorAll('.wr-s-opt').length > 0)) { found = i; break; }
    await q.evaluate(() => wrStoryStep(1));
    await q.waitForTimeout(220);
  }
  check(found >= 0, 'the story asks which song they played most', `slide ${found}`);

  const opts = await q.evaluate(() =>
    [...document.querySelectorAll('.wr-s-opt')].map(b => b.textContent.trim()));
  check(opts.length >= 3, 'with enough options to be a question', `${opts.length} options`);
  // THE RIGHT ANSWER HAS TO BE AMONG THEM. A shuffle that drops it turns the
  // question into one nobody can get right, and it would look completely
  // normal.
  check(opts.some(t => /JUMP/i.test(t)), 'and the real answer is one of them', opts.join(' | '));

  // IT MUST WAIT. The rest of the story advances on a timer; timing a
  // question out answers it for the reader, on the slowest one's behalf every
  // time. Six seconds is longer than the slide interval.
  const before = await q.evaluate(() => _wrAt);
  await q.waitForTimeout(6200);
  const after = await q.evaluate(() => _wrAt);
  check(before === after, 'and it waits for an answer instead of timing out',
        `slide ${before} -> ${after}`);

  // Answer WRONG on purpose: the interesting branch is the one that has to
  // name what they said without claiming they were right.
  const wrongIdx = await q.evaluate(() =>
    [...document.querySelectorAll('.wr-s-opt')].findIndex(b => !/JUMP/i.test(b.textContent)));
  await q.evaluate((i) => document.querySelectorAll('.wr-s-opt')[i].click(), wrongIdx);
  await q.waitForTimeout(500);
  const rev = await q.evaluate(() => ({
    text: document.getElementById('wr-story-stage').innerText.replace(/\s+/g, ' '),
    verdict: document.querySelector('.wr-s-verdict')?.className || '',
  }));
  check(/You said/i.test(rev.text), 'answering moves straight to the reveal and names the guess',
        rev.text.slice(0, 110));
  check(/wrong/.test(rev.verdict) && !/right/.test(rev.verdict),
        'a wrong guess is not congratulated', rev.verdict || '(no verdict)');
  check(/JUMP/i.test(rev.text), 'and the real answer is still the headline', rev.text.slice(0, 80));
  await q.close();

  // SKIPPING IS ALLOWED. Tapping past without answering must reach the same
  // reveal with no verdict at all, rather than a line about a guess nobody
  // made.
  const sk = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await sk.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await sk.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await sk.waitForTimeout(3800);
  for (let i = 0; i < 20; i++) {
    if (await sk.evaluate(() => document.querySelectorAll('.wr-s-opt').length > 0)) break;
    await sk.evaluate(() => wrStoryStep(1)); await sk.waitForTimeout(200);
  }
  await sk.evaluate(() => wrStoryStep(1));
  await sk.waitForTimeout(400);
  const skipped = await sk.evaluate(() => ({
    verdict: !!document.querySelector('.wr-s-verdict'),
    text: document.getElementById('wr-story-stage').innerText.replace(/\s+/g, ' ').slice(0, 80),
  }));
  check(!skipped.verdict, 'skipping the question says nothing about a guess', skipped.text);
  check(/JUMP/i.test(skipped.text), 'and still reveals the song', skipped.text);
  await sk.close();
}

// ── 7c. the autoplay knows when not to ────────────────────────────────────
console.log('\n--- 7c. the story does not play itself when it should not');
{
  // SIGNED OUT. There is no `you` to animate, so they get THE FANDOM'S year
  // rather than a sign-in wall as a first impression. This page has no
  // supabase stub at all, which is the signed-out path.
  const out = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await out.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_vma_guide_seen', '1'); } catch (e) {}
  });
  await out.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await out.waitForTimeout(3500);
  const anon = await out.evaluate(() => {
    const st = document.getElementById('wr-story');
    return {
      open: st ? getComputedStyle(st).display !== 'none' : false,
      text: (st?.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
      gate: document.getElementById('wr-signin')?.offsetParent !== null,
    };
  });
  check(anon.open, 'a signed-out visitor gets the fandom story, not a wall');
  // IT MUST BE THE FANDOM'S, NOT A HALF-EMPTY PERSONAL ONE. Asserted on the
  // content, because "a story opened" is satisfied by one built from the
  // `you` payload that nobody has — which would render as a column of
  // dashes and look like a bug rather than a welcome.
  check(/fandom|we |us\b/i.test(anon.text), 'and it is the fandom\'s year',
        anon.text.slice(0, 90));
  check(anon.gate, 'with the sign-in gate waiting behind it');
  // Closing it leaves them somewhere useful rather than nowhere.
  await out.keyboard.press('Escape');
  await out.waitForTimeout(250);
  check(await out.evaluate(() => getComputedStyle(document.getElementById('wr-story')).display === 'none'
                              && document.getElementById('wr-signin')?.offsetParent !== null),
        'and closing it leaves them on the gate, which is now an invitation');
  await out.close();

  // REDUCED MOTION. The story advances on a timer and cannot be read at the
  // reader's own pace while it does, so someone who asked their system for
  // less motion has already answered this. They keep the play button.
  const calm = await browser.newPage({
    viewport: { width: 430, height: 950 }, reducedMotion: 'reduce',
  });
  await calm.addInitScript(SIGNED_IN_STUB);
  await calm.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await calm.waitForTimeout(3500);
  check(await calm.evaluate(() => getComputedStyle(document.getElementById('wr-story')).display === 'none'),
        'prefers-reduced-motion is a refusal, not a preference to override');
  check(await calm.evaluate(() => !!document.querySelector('#wr-you .wr-play')),
        'and the play button is still there to start it by hand');
  await calm.close();
}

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
  // No dismissal here: this page asks for reduced motion, so the autoplay
  // correctly never fires. Adding one was tried and the helper's own
  // assertion caught it, which is the argument for asserting rather than
  // pressing Escape and hoping.
  // This section inspects the fandom panel, which is no longer the default.
  // Without the switch the chart does not exist and getComputedStyle(null)
  // throws — a crash, which the suite runner reports the same way as a
  // failure only because it checks the exit code. It would be silent to any
  // runner that greps for the word FAIL.
  await rm.click('#wr-tab-community');
  await rm.waitForTimeout(600);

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
  check(vals.songs === MOCK_COMMUNITY.songs.length, 'and every song row is present',
        `${vals.songs} rows of ${MOCK_COMMUNITY.songs.length}`);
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

// ── 12. open, but not advertised ────────────────────────────────────────
console.log('\n--- 12. anyone with the URL gets in; nothing points them at it');
{
  const vis = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await vis.addInitScript(() => { try { localStorage.setItem('bu_tutorial_seen', '1'); } catch (e) {} });
  await vis.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await vis.waitForTimeout(3000);
  await dismissAutoStory(vis, 'the direct-URL page');
  // The figure checked here lives on the fandom panel, which is no longer
  // the default — switch first, or this reads the markup's placeholder dash
  // and calls an open page gated.
  await vis.click('#wr-tab-community');
  await vis.waitForTimeout(600);
  const V = await vis.evaluate(() => ({
    total:   document.getElementById('wr-c-total')?.textContent,
    // Read the inline display the markup sets, NOT offsetParent: at 430px the
    // whole menu is behind the hamburger and offsetParent is null either way,
    // so that version of this check could not have failed.
    nav:     document.getElementById('nav-wrapped-li')?.style.display,
    noindex: document.querySelector('meta[name="robots"]')?.content || '',
  }));
  check(V.total === '2,345,678', 'a fresh visitor with no key sees the page', V.total);
  check(V.nav === 'none', 'but it is not in the menu', `display="${V.nav}"`);
  check(/noindex/.test(V.noindex), 'and it asks not to be indexed', V.noindex || '(none)');

  // The noindex must not follow the reader off the page: <head> is shared by
  // every route of this SPA, so one left behind drops the whole site out of
  // search.
  await vis.evaluate(() => window.showPage('leaderboard'));
  await vis.waitForTimeout(400);
  const after = await vis.evaluate(() => document.querySelector('meta[name="robots"]')?.content || '');
  check(after === '', 'and navigating away removes the noindex', after || '(removed)');
  await vis.close();
}

// ── 13. the fandom panel is OURS, with nothing from Spotify ────────────
console.log('\n--- 13. scrobble sections only, and the empty ones say so');
{
  const E = await page.evaluate(() => ({
    heads: [...document.querySelectorAll('#wr-community .wr-section-title')]
             .map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
    soon:  [...document.querySelectorAll('#wr-community .wr-soon')].length,
    gone:  ['wr-c-artists', 'wr-c-albums'].filter(id => document.getElementById(id)),
    tiles: [...document.querySelectorAll('#wr-c-extras .wr-stat')].map(el => ({
      label: el.querySelector('.wr-stat-label')?.textContent,
      value: el.querySelector('.wr-stat-value')?.textContent,
    })),
  }));

  // Decided 2026-12-05: this is a Blinks United Wrapped, not a Spotify one.
  // Those sections caused nearly every misreading the page produced, and a
  // catalogue total scoped to six months reads as wrong rather than partial
  // (BORN PINK gained 102M against a lifetime 3.58B).
  check(E.gone.length === 0, 'the Spotify artist and album lists are gone', E.gone.join(','));
  check(!E.heads.some(h => /spotify/i.test(h)),
        'and no heading mentions Spotify', E.heads.filter(h => /spotify/i.test(h)).join(' | '));
  check(!E.heads.some(h => /worldwide/i.test(h)), 'nor worldwide');
  // Two things at once: the sections are honest while the data is missing,
  // AND the stale catalogue fixture above cannot sneak into either of them.
  check(E.soon === 2, 'the two waiting sections are present', `${E.soon} placeholders`);

  const votes  = E.tiles.find(t => /votes/i.test(t.label));
  const badges = E.tiles.find(t => /badges/i.test(t.label));
  check(votes?.value === '2,465,927', 'the vote total renders', votes?.value);
  // THE ONE THAT MATTERS. Badges come from Last.fm handles, so a fan
  // reachable only through Stats.fm or the extension has no row — and 0
  // would tell them they earned none, which the data does not say.
  check(badges?.value === '—', 'an unknown badge count shows a dash, NOT a zero', badges?.value);
}

// ── 13a. the artist layout, driven with the shape it is waiting for ────
console.log('\n--- 13a. the artist section, once the figures exist');
{
  // Built 2026-12-12 ahead of the data. The source assertions live in
  // test_wrapped_artists.mjs; this is the half that asks whether any of it
  // reaches the screen, which is the distinction `ccety` taught this repo.
  //
  // The figures are chosen so a mix-up shows as a WRONG STRING rather than a
  // plausible number: the three totals are an order of magnitude apart, and
  // the campaign set is deliberately NOT a subset-looking fraction of the
  // all-songs one.
  const R = await page.evaluate(() => {
    // BARE IDENTIFIER, not window._wrData: it is declared `let` at the top
    // level of a classic script, so it lives in the global LEXICAL
    // environment and never becomes a property of window. The first version
    // used window._wrData and died on "Cannot set properties of undefined" --
    // which reads like the page failing to load rather than like the test
    // reaching for the wrong thing.
    /* eslint-disable no-undef */
    _wrData.artists = {
      totals: {
        all:      { complete: 111000, group: 22000, solo: 3300 },
        campaign: { complete: 444000, group: 55000, solo: 6600 },
      },
      members: [
        { name: 'LISA',      streams: 900 },
        { name: 'BLACKPINK', streams: 80 },
        { name: 'ROSÉ',      streams: 20 },
      ],
    };
    window.wrRender();
    const read = () => {
      const root = document.getElementById('wr-c-soon-members');
      return {
        soon:   root.classList.contains('wr-soon'),
        tiles:  [...root.querySelectorAll('.wr-stat')].map(el => ({
                  label: el.querySelector('.wr-stat-label')?.textContent,
                  value: el.querySelector('.wr-stat-value')?.textContent })),
        rows:   [...root.querySelectorAll('.wr-song')].map(el => ({
                  name: el.querySelector('.wr-song-title')?.textContent,
                  sub:  el.querySelector('.wr-song-artist')?.textContent,
                  val:  el.querySelector('.wr-song-value')?.textContent })),
        btns:   [...root.querySelectorAll('.wr-artset .wr-sort-btn')]
                  .map(b => `${b.textContent}${b.classList.contains('active') ? '*' : ''}`),
        text:   root.textContent.replace(/\s+/g, ' '),
      };
    };
    const all = read();
    window.wrSetArtSet('campaign');
    const campaign = read();
    window.wrSetArtSet('all');
    return { all, campaign, back: read() };
  });

  check(R.all.soon === false, 'the waiting card gives way to the real layout');
  check(R.all.tiles.length === 3, 'three totals', `${R.all.tiles.length} tiles`);
  check(R.all.tiles[0]?.value === '111,000' && R.all.tiles[1]?.value === '22,000'
        && R.all.tiles[2]?.value === '3,300',
        'each reading its own figure', R.all.tiles.map(t => t.value).join(' / '));
  check(R.all.btns.join(' ') === 'ALL SONGS* CAMPAIGN',
        'with the track set on ALL SONGS', R.all.btns.join(' '));

  // THE TOGGLE MOVES THE TOTALS.
  check(R.campaign.tiles[0]?.value === '444,000' && R.campaign.tiles[1]?.value === '55,000',
        'switching to CAMPAIGN moves the totals',
        R.campaign.tiles.map(t => t.value).join(' / '));
  check(R.back.tiles[0]?.value === '111,000', 'and switching back restores them',
        R.back.tiles[0]?.value);

  // AND IT MUST NOT MOVE THE MEMBER RANKING. The 21 campaign tracks are
  // spread LISA 8 · JENNIE 5 · BLACKPINK 4 · JISOO 3 · ROSÉ 1, so a
  // per-member ranking over them puts ROSÉ last for having one tracked song
  // rather than for anything anyone played. There is no campaign variant in
  // the payload at all — if this ever fails, somebody has given it one.
  check(R.all.rows.length === 3, 'the five are ranked', `${R.all.rows.length} rows`);
  check(JSON.stringify(R.campaign.rows) === JSON.stringify(R.all.rows),
        'and CAMPAIGN leaves the ranking untouched — it is all songs, always',
        R.campaign.rows.map(r => `${r.name} ${r.val}`).join(' | '));
  check(R.all.rows[0]?.name === 'LISA' && /90%/.test(R.all.rows[0]?.sub || ''),
        'ranked by plays, with a share that names its denominator',
        `${R.all.rows[0]?.name} ${R.all.rows[0]?.sub}`);
  check(/of the five/.test(R.all.rows[0]?.sub || ''),
        'and the denominator is the five rows themselves', R.all.rows[0]?.sub);

  // Both surprises stated where the figures are, not in a footnote.
  check(/not the other two added together/i.test(R.all.text),
        'the deduped total says so on screen');
  check(/counts for both/i.test(R.all.text),
        'and the dual-credit double count says so too');
}

// ── 13b. which badge, which board, which fan ───────────────────────────
console.log('\n--- 13b. counts name the thing they counted');
{
  const R = await page.evaluate(() => {
    const read = (id) => [...document.querySelectorAll(`#${id} .wr-song`)].map(el => ({
      title: el.querySelector('.wr-song-title')?.textContent,
      sub:   el.querySelector('.wr-song-artist')?.textContent || '',
      value: el.querySelector('.wr-song-value')?.textContent,
    }));
    return { badges: read('wr-c-badges'), streamers: read('wr-c-streamers'), voters: read('wr-c-voters') };
  });

  // "Badges earned: 12,494" cannot tell a fan they got JUMP ×3 on 47 days.
  // The breakdown is the fact worth having; the total is a headline.
  // The title now carries the TIER, because that is the badge's actual name
  // on the badges page: a fan earned "JUMP ×3", not "JUMP". Asked for as "in
  // the badges show the actual badges".
  check(R.badges[0]?.title === 'JUMP ×3', 'the badge ranking names the badge, tier and all', R.badges[0]?.title);
  check(/47/.test(R.badges[0]?.value || ''), 'and how many times', R.badges[0]?.value);

  // THE BADGE ITSELF, NOT A LINE OF TEXT ABOUT IT. A count is not a badge;
  // the fan earned a thing with a picture on it and the picture is what they
  // recognise.
  const art = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#wr-c-badges .wr-song')];
    return {
      withArt: rows.filter(r => r.querySelector('.wr-badge-art')).length,
      total:   rows.length,
      first:   rows[0]?.querySelector('.wr-badge-art')?.textContent?.trim() || '',
      special: rows.map(r => ({
        title: r.querySelector('.wr-song-title')?.textContent,
        sub:   r.querySelector('.wr-song-artist')?.textContent,
        value: r.querySelector('.wr-song-value')?.textContent,
        img:   !!r.querySelector('.wr-badge-art img'),
      })),
      songArt: document.querySelectorAll('#wr-c-songs .wr-song-art').length,
      songRows: document.querySelectorAll('#wr-c-songs .wr-song').length,
    };
  });
  check(art.withArt === art.total && art.total > 0,
        'every badge row carries the badge art', `${art.withArt}/${art.total}`);
  // The tier icon, not a generic mark: ×3 must show the third tier.
  check(art.first === '💗', 'and a stamp shows the tier it actually reached', art.first);

  // THE EARLY SUPPORTER BADGES ARE IN THE RANKING. They were left out on the
  // reasoning that they are "one each by design" — true of one fan, false of
  // the fandom, where the interesting figure is how many pre-saved.
  const es = art.special.filter(r => r.sub === 'EARLY SUPPORTER');
  // Derived from the fixture, not written as a literal: the count moved the
  // moment two wordmark badges were added for the geometry check below, and a
  // hardcoded number turns every fixture edit into an unrelated red test.
  const esExpected = MOCK_COMMUNITY.specialBadges.list.filter(b => b.holders > 0).length;
  check(es.length === esExpected, 'the Early Supporter badges are ranked too',
        `${es.length} rows, expected ${esExpected} (the holder-less badge must be left out)`);
  check(/Christmas/.test(es[0]?.title || '') && /141/.test(es[0]?.value || ''),
        'ranked by how many fans hold each', `${es[0]?.title} ${es[0]?.value}`);
  check(/fans/.test(es[0]?.value || '') && /\bfan\b/.test(es[1]?.value || '') === false,
        'and counted in fans, not in times', es[0]?.value);
  check(es.every(r => r.img), 'each with that campaign\'s own artwork');
  // A floor, not a census — said where the figures are.
  const note = await page.evaluate(() =>
    document.getElementById('wr-c-badges')?.textContent || '');
  check(/floors?\./.test(note) && /never signed in/.test(note),
        'and the page says the count is a floor');

  // ⭐ OG on the fandom panel: a count of the people who were here first.
  // Checked for the SCALE as well as the number — a bare "121" says nothing,
  // and the denominator is what makes it mean something.
  const extras = await page.evaluate(() =>
    (document.getElementById('wr-c-extras')?.textContent || '').replace(/\s+/g, ' '));
  check(/Here from the start/.test(extras), 'the fandom panel counts the OG members');
  // THE TILE AND THE FAN'S OWN ROW MUST NAME THE SAME POPULATION. They are
  // built from different fields on different payloads, so nothing but this
  // stops one counting every OG while the other counts the board's share --
  // and a fan told "one of 168" beside a tile reading 121 has no way to tell
  // which is the club. The subtitle carries the board figure instead.
  check(/\b168\b/.test(extras), 'with every OG, not just the ones still listed',
        (extras.match(/Here from the start[^A-Z]{0,40}/) || ['(not found)'])[0].replace(/\s+/g, ' '));
  check(/121 still on the board/.test(extras),
        'and says how many of them are still on the board',
        (extras.match(/\d+ still on the board/) || ['(no board figure)'])[0]);
  // The board SIZE (213) is no longer the scale on this tile: once the count
  // became every OG rather than the board's share, "N of 213" was comparing
  // two different populations. The overlap figure above is the scale now, and
  // the two checks it replaced are gone rather than loosened.

  // Cover art on the song ranking, one slot per row, drawn whether or not
  // the image arrives so the list cannot reflow as twenty covers resolve.
  check(art.songArt === art.songRows && art.songRows > 0,
        'every song row has a sleeve slot', `${art.songArt}/${art.songRows}`);

  // NO ROW RUNS THROUGH ITS OWN NUMBER. Caught by screenshot, not by any
  // assertion here: .wr-song-title and .wr-song-artist were inline spans, so
  // the text-overflow: ellipsis on them never applied — ellipsis needs a
  // block box. Short campaign titles hid it for months, and then "Christmas
  // Came Early This Year — LISA" in the badge ranking ran straight through
  // the count and out past the card border.
  //
  // Measured as geometry rather than as a CSS property, because `display:
  // block` is one of several ways to be correct and the thing that matters
  // is that the text stops before the number does.
  //
  // MEASURED ON THE VISIBLE PANEL. Section 7 switched this page to YOU, and a
  // display:none element reports every rect as 0 — so the first version of
  // this check ran against a hidden panel, found 0 > 0 false everywhere and
  // passed against the very CSS it was written for. Geometry is only
  // meaningful on something that is laid out.
  await page.click('#wr-tab-community');
  await page.waitForTimeout(800);
  const overlap = await page.evaluate(() => {
    const bad = [];
    const shown = document.getElementById('wr-c-badges')?.offsetParent !== null;
    if (!shown) return ['the fandom panel is not visible, so nothing was measured'];
    for (const row of document.querySelectorAll('#wr-c-badges .wr-song, #wr-c-songs .wr-song')) {
      const box   = row.getBoundingClientRect();
      const value = row.querySelector('.wr-song-value')?.getBoundingClientRect();
      for (const sel of ['.wr-song-title', '.wr-song-artist']) {
        const el = row.querySelector(sel);
        if (!el) continue;
        // THE ELEMENT'S OWN RECT, and a Range is the wrong tool here even
        // though it looks like the more precise one. A Range measures the
        // FULL text extent and ignores clipping, so it flags a title that
        // text-overflow has correctly ellipsised — it failed the fixed CSS
        // and would have been "fixed" by loosening the tolerance until it
        // stopped noticing anything. The box is what must stay inside the
        // row; whether the glyphs inside it are clipped is the point of the
        // ellipsis.
        const r = el.getBoundingClientRect();
        // A couple of pixels of tolerance for sub-pixel layout.
        if (value && r.right > value.left + 2) bad.push(`${sel} "${el.textContent.trim().slice(0, 24)}" overruns the number`);
        if (r.right > box.right + 2) bad.push(`${sel} "${el.textContent.trim().slice(0, 24)}" leaves the card`);
      }
    }
    return bad;
  });
  check(overlap.length === 0, 'no row\'s text runs through its number or out of the card',
        overlap.slice(0, 2).join(' | '));

  // AND NO BADGE RUNS THROUGH THE TITLE BESIDE IT. A different overflow from
  // the one above and invisible to it: the art spills out of its own slot and
  // lands ON the title, so the title's rect is untouched and every assertion
  // above still passes. Reported by the owner from a phone, as a screenshot of
  // four wordmarks lying across four song names.
  //
  // The cause is that SPECIAL_BADGES[].icon is an <img> carrying its own
  // inline style (height:20px; max-width:96px) for the badges page, and an
  // inline style beats a stylesheet rule — so the Wrapped's slot was advisory
  // until its rule was made !important.
  //
  // MEASURED AGAINST THE REAL ARTWORK. The screenshot harness mocks /api/artwork
  // with a 1x1 PNG, and a 1x1 cannot overflow anything: a square fixture made
  // this bug unobservable and would do so again. These badge images are real
  // files in the repo, served by the server above, so the geometry here is the
  // geometry a fan gets.
  const badgeArt = await page.evaluate(() => {
    const bad = []; let measured = 0, wide = 0;
    for (const slot of document.querySelectorAll('#wr-c-badges .wr-badge-art')) {
      const img = slot.querySelector('img');
      if (!img) continue;                       // an emoji tier icon, nothing to clip
      const s = slot.getBoundingClientRect(), r = img.getBoundingClientRect();
      if (!s.width || !r.width) continue;       // not laid out; the hidden-panel trap
      measured++;
      if (img.naturalWidth > img.naturalHeight * 2) wide++;
      if (r.left   < s.left   - 2) bad.push(`${img.getAttribute('src')} spills ${Math.round(s.left - r.left)}px past the left of its slot`);
      if (r.right  > s.right  + 2) bad.push(`${img.getAttribute('src')} spills ${Math.round(r.right - s.right)}px past the right of its slot`);
      if (r.height > s.height + 2) bad.push(`${img.getAttribute('src')} is ${Math.round(r.height - s.height)}px taller than its slot`);
    }
    return { bad, measured, wide };
  });
  // VACUOUS OTHERWISE. With no image measured, or none wider than it is tall,
  // this passes on everything — including the inline style it exists to beat.
  check(badgeArt.measured > 0, 'badge artwork was actually measured', `${badgeArt.measured} images`);
  check(badgeArt.wide > 0, 'and at least one is a wide wordmark, which is the case that overflows',
        `${badgeArt.wide} of ${badgeArt.measured}`);
  check(badgeArt.bad.length === 0, 'no badge image escapes its slot and lands on the title',
        badgeArt.bad.slice(0, 3).join(' | '));
  // Singular when it happened once — "1 times" reads as a bug and makes a
  // reader distrust the rest of the number.
  const once = R.badges.find(r => /^1\D/.test(r.value || ''));
  check(once && /time(?!s)/.test(once.value), 'and says "time" not "times" for one', once?.value);

  check(R.streamers[0]?.title === 'alice', 'the streamer ranking names fans', R.streamers[0]?.title);
  check(R.voters[0]?.title === 'cass', 'and so does the voter ranking', R.voters[0]?.title);
  // These lists are fans, not Spotify — the denominator must not say otherwise.
  check(!/spotify/i.test(R.streamers[0]?.sub || ''),
        'and neither is labelled as Spotify data', R.streamers[0]?.sub);
}

// ── 14. a zero is never dressed up as an achievement ────────────────────
console.log('\n--- 13b1. the landing takeover');
{
  const TK = await page.evaluate(() => {
    // RESET TO HOME FIRST. routeInitial() on `/` deliberately does nothing --
    // on a real load #page-home already carries .active in the markup, so
    // there is nothing to switch to. Calling it repeatedly on one live page
    // without resetting leaves whatever the previous case activated still
    // active, and the assertion then reports on that instead. The first
    // version of this did exactly that and failed against correct code.
    const at = (t, path) => {
      showPage('home');
      const real = Date.now; Date.now = () => t;
      try {
        history.replaceState({}, '', path);
        routeInitial();
        return { path: location.pathname,
                 active: [...document.querySelectorAll('.page.active')].map(e => e.id) };
      } finally { Date.now = real; }
    };
    try { sessionStorage.removeItem('bu_recap_soon_seen_v1'); } catch (e) {}
    const before = at(WR_RECAP_LAUNCH - 86400000, '/');
    // A DEEP LINK IS SOMEBODY WHO ASKED FOR A PAGE. Redirecting those would
    // break every shared link on the site for a fortnight.
    const deep = at(WR_RECAP_LAUNCH - 86400000, '/badges');
    // Continue, then come back to `/` in the same tab.
    try { sessionStorage.setItem('bu_recap_soon_seen_v1', '1'); } catch (e) {}
    const skipped = at(WR_RECAP_LAUNCH - 86400000, '/');
    try { sessionStorage.removeItem('bu_recap_soon_seen_v1'); } catch (e) {}
    // THE TWO HANDOVERS, driven at the instant rather than near it. Each is
    // a different page on the other side of one millisecond.
    const stillTeaser = at(WR_TAKEOVER_END - 1, '/');
    const atRecap     = at(WR_TAKEOVER_END, '/');
    const lastRecap   = at(WR_LANDING_END - 1, '/');
    const after       = at(WR_LANDING_END, '/');
    // The skip still gets a reader to the site during the Recap phase, which
    // is the only thing honouring that flag in both phases buys.
    try { sessionStorage.setItem('bu_recap_soon_seen_v1', '1'); } catch (e) {}
    const skippedRecap = at(WR_TAKEOVER_END, '/');
    try { sessionStorage.removeItem('bu_recap_soon_seen_v1'); } catch (e) {}
    // The deep-link rule, asked again in the second phase. The Recap landing
    // is a bigger claim on the domain than the teaser was, so the one rule
    // that keeps every shared link on the site working has to hold in both.
    const deepRecap = at(WR_TAKEOVER_END, '/badges');
    return { before, deep, skipped, stillTeaser, atRecap, lastRecap, after, skippedRecap, deepRecap,
             ends: { takeover: WR_TAKEOVER_END, landing: WR_LANDING_END } };
  });
  check(TK.before.path === '/soon' && TK.before.active.includes('page-recapsoon'),
        'blinksunited.com lands on the Recap takeover before launch',
        `${TK.before.path} ${TK.before.active.join(',')}`);
  check(TK.deep.path === '/badges' && !TK.deep.active.includes('page-recapsoon'),
        'but a deep link is left alone, so shared links still work',
        `${TK.deep.path} ${TK.deep.active.join(',')}`);
  check(TK.skipped.path === '/' && TK.skipped.active.includes('page-home'),
        'and once you continue past it, the home page stays reachable in that tab',
        `${TK.skipped.path} ${TK.skipped.active.join(',')}`);
  // TWO PHASES, AND THE SECOND ONE IS THE PART THAT USED TO BE "over".
  // Asked for 2026-12-31: the teaser runs to the UTC reset and the Recap
  // itself takes the landing after it. Driven at both instants, because a
  // handover is a claim about one millisecond and a check taken a day either
  // side of it passes on any date arithmetic at all.
  check(TK.ends.takeover === Date.UTC(2027, 0, 1) && TK.ends.landing === Date.UTC(2027, 0, 7),
        'the two handovers are the dates they are meant to be, in UTC',
        `${new Date(TK.ends.takeover).toISOString()} → ${new Date(TK.ends.landing).toISOString()}`);
  check(TK.stillTeaser.path === '/soon' && TK.stillTeaser.active.includes('page-recapsoon'),
        'the teaser holds the landing right up to the reset',
        `${TK.stillTeaser.path} ${TK.stillTeaser.active.join(',')}`);
  check(TK.atRecap.path === '/recap' && TK.atRecap.active.includes('page-wrapped'),
        'and from the reset the bare domain IS the Recap',
        `${TK.atRecap.path} ${TK.atRecap.active.join(',')}`);
  check(TK.lastRecap.path === '/recap',
        'which holds until the landing window closes', TK.lastRecap.path);
  // IT ENDS BY ITSELF. No server redirect is involved, so there is nothing
  // cached in a browser or a crawler to undo on the day.
  check(TK.after.path === '/' && TK.after.active.includes('page-home'),
        'and then the home page is the home page again, with nothing to undo',
        `${TK.after.path} ${TK.after.active.join(',')}`);
  check(TK.deepRecap.path === '/badges' && !TK.deepRecap.active.includes('page-wrapped'),
        'a deep link is left alone in the second phase too, so shared links keep working',
        `${TK.deepRecap.path} ${TK.deepRecap.active.join(',')}`);
  check(TK.skippedRecap.path === '/' && TK.skippedRecap.active.includes('page-home'),
        'and a reader who already continued past the teaser is not sent to the Recap either',
        `${TK.skippedRecap.path} ${TK.skippedRecap.active.join(',')}`);
}

console.log('\n--- 13b1a. the takeover cards arrive and keep moving');
{
  // `settle` waits past the float's delay before reading. Without it the
  // entrance is still holding its end state (fill: both) and the transform
  // read back is the RESTING one -- so a float that had dropped the tilt
  // looked perfectly tilted. Caught by mutating the float keyframes and
  // watching nothing fail.
  const read = (settle = 0) => page.evaluate(async (ms) => {
    history.replaceState({}, '', '/soon');
    showPage('recapsoon');
    if (ms) await new Promise(r => setTimeout(r, ms));
    return [...document.querySelectorAll('.rs-pile i')].map(e => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return { names: cs.animationName, iter: cs.animationIterationCount,
               opacity: Number(cs.opacity), transform: cs.transform,
               w: Math.round(r.width), h: Math.round(r.height) };
    });
  }, settle);
  const PILE = await read(1600);   // past the entrance AND the float's delay
  check(PILE.length === 3, 'the takeover has its three cards', `${PILE.length}`);
  check(PILE.every(c => /rsIn/.test(c.names)), 'each one animates in',
        PILE.map(c => c.names).join(' | '));
  // "MOVE" MEANS KEEPS MOVING. An entrance alone is a page that is still
  // again a second later, which is what was asked against.
  check(PILE.every(c => /rsFloat/.test(c.names) && /infinite/.test(c.iter)),
        'and keeps floating afterwards, not just on arrival',
        PILE.map(c => c.iter).join(' | '));
  // THE TILT HAS TO SURVIVE THE ANIMATION. A keyframe that animates transform
  // REPLACES it rather than composing with it, so a single shared translateY
  // keyframe would silently flatten the two outer cards the moment it ran.
  // Each card's keyframes carry its own resting transform; this is what says
  // so. matrix(a,b,...) with b≈0 is an untilted card.
  const tilt = (t) => Math.abs(Number((t.match(/matrix\(([^,]+), *([^,]+)/) || [0, 0, 0])[2]));
  check(tilt(PILE[0].transform) > 0.05 && tilt(PILE[2].transform) > 0.05,
        'and the outer two are still tilted while it runs',
        `${PILE[0].transform.slice(0, 28)} / ${PILE[2].transform.slice(0, 28)}`);

  // REDUCED MOTION MUST LEAVE THEM VISIBLE, not still -- and the honest
  // version of that: the `opacity: 1` in the reduced-motion block is NOT what
  // makes this work. The base rule has no opacity, so it is already 1, and
  // removing the line fails nothing (mutated, and it did not). It is written
  // explicitly, and this check is kept, as a guard against a future base rule
  // that starts the cards hidden -- at which point `animation: none` really
  // would leave three invisible boxes for exactly the readers who asked for
  // less movement.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const CALM = await read();
  check(CALM.every(c => c.names === 'none'), 'with reduced motion nothing animates',
        CALM.map(c => c.names).join(' | '));
  check(CALM.every(c => c.opacity === 1 && c.w > 0 && c.h > 0),
        'and the cards are still there, not left invisible by the entrance',
        CALM.map(c => `${c.opacity} ${c.w}x${c.h}`).join(' | '));
  await page.emulateMedia({ reducedMotion: null });
}

console.log('\n--- 13b1bb. nothing is opened on top of the takeover');
{
  // THE TUTORIAL COVERED IT. `maybeShowTutorial()` fires on a first visit,
  // which is precisely the visit the takeover exists for, so the five-step
  // welcome modal opened over the teaser and dimmed the whole page behind
  // it. Caught by screenshotting the landing instead of trusting that the
  // teaser renders -- every programmatic check passed, because the teaser
  // DID render; it was just behind a scrim. The tour runs when the visitor
  // continues to the site.
  const t = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await t.goto(base + '/soon', { waitUntil: 'domcontentloaded' });
  await t.waitForTimeout(2200);   // past the site's own intro splash, which fades out
  const seen = () => t.evaluate(() => {
    const over = [...document.querySelectorAll('body > *')].filter(e => {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      // pointer-events:none is the site's confetti layer and the intro splash
      // on its way out -- neither takes the page away from the reader. What
      // this is looking for is a MODAL.
      if (cs.pointerEvents === 'none') return false;
      if (cs.position !== 'fixed') return false;
      const r = e.getBoundingClientRect();
      return r.width > innerWidth * 0.6 && r.height > innerHeight * 0.4;
    }).map(e => e.id || e.className || e.tagName);
    const host = document.getElementById('recap-soon');
    return { over, pills: host ? host.querySelectorAll('.rs-pills span').length : 0 };
  });
  // AND THE BAR IS REALLY THERE in this run -- asserted, because the whole
  // point of mocking the playlist is defeated silently if it is not.
  const BAR = await t.evaluate(() => {
    const b = document.getElementById('playlist-banner');
    const pile = document.querySelector('#recap-soon .rs-pile');
    if (!b || getComputedStyle(b).display === 'none') return { bar: false };
    const nav = document.querySelector('nav');
    const br = b.getBoundingClientRect(), pr = pile.getBoundingClientRect();
    const nr = nav.getBoundingClientRect();
    const cs = getComputedStyle(document.documentElement);
    return { bar: true, barBottom: Math.round(br.bottom), pileTop: Math.round(pr.top),
             navBottom: Math.round(nr.bottom), navH: Math.round(nr.height),
             reservedNav: cs.getPropertyValue('--site-nav-h').trim(),
             reserved: cs.getPropertyValue('--pl-banner-h').trim(),
             h: Math.round(br.height) };
  });
  check(BAR.bar, 'the playlist bar is mounted, so this is the real page', BAR.bar ? 'shown' : 'NOT SHOWN');
  check(BAR.reserved === `${BAR.h}px`,
        'and the space reserved for it is its measured height, not a constant',
        `--pl-banner-h: ${BAR.reserved} vs ${BAR.h}px`);
  // THE REPORTED BUG. The bar is fixed, so it paints over the top of the
  // takeover; the card pile was sliced in half by it on a phone.
  check(BAR.reservedNav === `${BAR.navH}px`,
        'and the nav is measured too, not assumed to be 80px',
        `--site-nav-h: ${BAR.reservedNav} vs ${BAR.navH}px`);
  check(BAR.pileTop >= BAR.barBottom && BAR.pileTop >= BAR.navBottom,
        'and the card pile starts below both, not underneath them',
        `pile top ${BAR.pileTop}, bar bottom ${BAR.barBottom}, nav bottom ${BAR.navBottom}`);

  const LAND = await seen();
  check(LAND.over.length === 0,
        'the takeover lands with nothing covering it',
        LAND.over.join(', ') || 'nothing over the page');
  check(LAND.pills > 0, 'and the categories are the thing on screen', `${LAND.pills} boxes`);
  // ONE SUBTITLE, ONE WORDING. The home block and the takeover tease the same
  // thing and used to carry their own copy of the line; this is the surface a
  // visitor reads first, so a drift between them is a drift in what the Recap
  // claims to be. It also must not describe the Recap by ONE of its inputs --
  // it said 'your year in campaign songs', which leaves out the badges, the
  // votes and the board wins the Recap gives back.
  const SUB = await t.evaluate(() => {
    const rs = document.querySelector('#recap-soon .rs-sub');
    return { rs: rs && rs.textContent.trim(),
             want: typeof WR_TEASER_SUB === 'string' ? WR_TEASER_SUB : null };
  });
  // ONE SURFACE NOW. The home page carries a label rather than a second copy
  // of the teaser, so there is no longer a pair to keep in step -- §13b2
  // pins that it stayed a label.
  check(SUB.want && SUB.rs === SUB.want,
        'the takeover carries the shared subtitle',
        `takeover "${SUB.rs}"`);
  check(!!SUB.want && !/campaign songs/i.test(SUB.want),
        'which names the Recap, not just the streams inside it',
        SUB.want || 'no WR_TEASER_SUB');
  // AND THE TOUR IS HELD BACK, NOT LOST. A first-time visitor still needs the
  // account walkthrough; it runs when they continue.
  const AFTER = await t.evaluate(async () => {
    leaveRecapSoon();
    await new Promise(r => setTimeout(r, 700));
    const m = document.getElementById('tutorial-overlay') || document.querySelector('.tutorial-overlay, #tutorial');
    return { shown: !!m && getComputedStyle(m).display !== 'none', page: document.querySelector('.page.active')?.id || '' };
  });
  check(AFTER.page === 'page-home', 'continuing leaves the takeover for the site', AFTER.page);
  check(AFTER.shown, 'and the welcome tour runs there instead of being skipped',
        AFTER.shown ? 'tutorial opened on home' : 'NOT SHOWN -- the tour was lost, not deferred');
  await t.close();
}

console.log('\n--- 13b1ba. the three cards carry a question mark');
{
  const q = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await q.goto(base + '/soon', { waitUntil: 'domcontentloaded' });
  await q.waitForTimeout(900);
  const MARK = await q.evaluate(() => {
    const read = (sel) => [...document.querySelectorAll(sel)].map(e => {
      const cs = getComputedStyle(e, '::after');
      return { content: cs.content, size: parseFloat(cs.fontSize),
               box: Math.round(e.getBoundingClientRect().height) };
    });
    return { soon: read('#recap-soon .rs-pile i'), home: read('#home-recap .hr-pile i'),
             aria: document.querySelector('#recap-soon .rs-pile')?.getAttribute('aria-hidden') };
  });
  const isQ = (r) => /\?/.test(r.content);
  check(MARK.soon.length === 3 && MARK.soon.every(isQ),
        'all three cards on the takeover carry a "?"',
        MARK.soon.map(r => r.content).join(' '));
  // The home page no longer carries a pile at all -- it is a label now --
  // so there is nothing to check there, and asserting three cards would fail
  // on the absence rather than on a missing mark.
  check(MARK.home.length === 0,
        'and the home page carries no pile to mark, being a label now',
        `${MARK.home.length} cards in the home block`);
  // BIG, which is the whole request -- a small one reads as a footnote. Half
  // the card's height is the floor; the mark is set at ~5.4rem on a 174px
  // card, so this has room before it bites on a tweak.
  check(MARK.soon.every(r => r.size >= r.box * 0.35),
        'and it is big against the card it sits on, not a footnote',
        MARK.soon.map(r => `${Math.round(r.size)}px on ${r.box}px`).join(', '));

  // CENTRED ON ITS INK, which is not the same as centred by the box. Flex
  // centres the LINE BOX; Bebas draws the '?' entirely above the baseline
  // (ascent ~62 of 86, descent 0), so a perfectly box-centred mark paints
  // high -- reported as "the ? should be more centred". Computed from the
  // browser's own metrics, so a font change or a wrong nudge both fail here
  // rather than being noticed on a phone.
  const INK = await q.evaluate(() => {
    const card = document.querySelector('#recap-soon .rs-pile i');
    const cs = getComputedStyle(card, '::after');
    const size = parseFloat(cs.fontSize);
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    ctx.font = `${size}px ${cs.fontFamily}`;
    const m = ctx.measureText('?');
    // Where the line box puts the baseline, then where the ink sits on it.
    const lineH = parseFloat(cs.lineHeight);
    const halfLead = (lineH - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2;
    const baselineFromLineTop = halfLead + m.fontBoundingBoxAscent;
    const inkMidFromLineTop = baselineFromLineTop - (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    // The nudge the rule applies, in px.
    const tr = cs.transform;
    const shift = tr && tr !== 'none' ? parseFloat(tr.split(',')[5] || '0') : 0;
    return { off: (inkMidFromLineTop + shift) - lineH / 2, size, shift,
             asc: m.actualBoundingBoxAscent, desc: m.actualBoundingBoxDescent };
  });
  check(Math.abs(INK.off) <= 2.5,
        'and it is centred on its INK, not on its line box',
        `ink centre is ${INK.off.toFixed(1)}px off (nudge ${INK.shift.toFixed(1)}px, ascent ${INK.asc}, descent ${INK.desc})`);
  // ::after RATHER THAN A CHARACTER IN THE MARKUP. The pile is decoration
  // (aria-hidden), and three literal '?' in the DOM is three question marks
  // read out to anyone on a screen reader.
  check(MARK.aria === 'true', 'the pile stays decoration, not three spoken question marks',
        `aria-hidden: ${MARK.aria}`);

  // NOTHING ON THE TAKEOVER MAY OVERLAP ANYTHING ELSE. The call to action
  // landed ON TOP of the last pill once the list grew -- `:last-of-type`
  // picks the LAST .rs-pills block, and with the groups the earlier one
  // stops matching, so the margin that separated the pills from the button
  // moved to the wrong element. Measured as boxes, because the page still
  // looks plausible in a screenshot until you notice the pink button has a
  // pill behind it.
  const LAYOUT = await q.evaluate(() => {
    const host = document.getElementById('recap-soon');
    const pills = [...host.querySelectorAll('.rs-pills span')];
    const cta = host.querySelector('.rs-cta');
    const share = host.querySelector('.rs-share');
    const r = (e) => { const b = e.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom) }; };
    const lowestPill = Math.max(...pills.map(p => r(p).b));
    return { lowestPill, cta: cta && r(cta), share: share && r(share) };
  });
  check(LAYOUT.cta && LAYOUT.cta.t >= LAYOUT.lowestPill,
        'the call to action sits clear of the last category, not on top of it',
        `pills end ${LAYOUT.lowestPill}, button starts ${LAYOUT.cta && LAYOUT.cta.t}`);
  // THE BUTTONS ARE THERE IN BOTH PHASES, and the claim is that they sit
  // below the call to action rather than through it. They have been wrong in
  // both directions: drawn unconditionally while the cards they open gated
  // themselves on the launch date (two buttons opening nothing), then gated
  // on the same date (no share cards on /soon at all, reported the same day).
  // Both the buttons and the cards are gated on the PAGE now.
  check(LAYOUT.share && LAYOUT.share.t >= LAYOUT.cta.b,
        'and the share buttons sit below it, not through it',
        `button ends ${LAYOUT.cta && LAYOUT.cta.b}, share ${LAYOUT.share ? 'starts ' + LAYOUT.share.t : 'absent'}`);
  await q.close();
}

console.log('\n--- 13b1bc. the takeover can actually share the two cards');
{
  const t = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await t.goto(base + '/soon', { waitUntil: 'domcontentloaded' });
  await t.waitForTimeout(900);

  // THE PAYLOAD IS NOT THERE ON THIS PAGE, and that is the whole difficulty:
  // /soon is a landing page, the Recap API is never fetched, and
  // wrBuildCardData used to answer null -- so a share button here would have
  // opened nothing at all, silently, which is worse than no button.
  const GATE = await t.evaluate(() => {
    const d = wrBuildCardData('community');
    return { teaserOnly: !!(d && d.teaserOnly),
             offers: d ? WR_CARDS.filter(c => c.ok(d)).map(c => c.id) : null };
  });
  check(GATE.teaserOnly, 'without a Recap payload the card data says so',
        GATE.offers ? GATE.offers.join(',') : 'null');
  // AND ONLY THE CARDS THAT READ NOTHING SURVIVE IT. `numbers` has no gate of
  // its own (`ok: () => true` before this), so it would have drawn a poster
  // of dashes on a page that has no figures at all.
  check(GATE.offers && GATE.offers.length === 2 &&
        GATE.offers.every(id => id === 'teaser' || id === 'teaserus'),
        'and only the two teasers are offered from it, never a card of dashes',
        (GATE.offers || []).join(',') || '(none)');

  const BTNS = await t.evaluate(() =>
    [...document.querySelectorAll('#recap-soon .rs-share button')].map(b => b.textContent.trim()));
  check(BTNS.length === 2, 'the takeover offers both share cards',
        BTNS.join(' | ') || '(none)');

  // A BUTTON THAT SURVIVES ITS CARD MUST NOT THROW. It cannot be reached
  // through this page any more -- buttons and cards are gated on the same
  // condition -- but openWrappedCard is called from the gallery and the story
  // too, and the fallback it used to take (wrCardCur() -> WR_CARDS[0] -> read
  // d.window) threw mid-draw and left an empty modal open over the page.
  const DEAD = await t.evaluate(async () => {
    try {
      await openTeaserCard('teaser');
      const ov = document.getElementById('card-overlay');
      const shown = getComputedStyle(ov).display !== 'none';
      if (shown) closeCard();
      return { threw: false, shown };
    } catch (e) { return { threw: true, shown: null, why: String(e && e.message) }; }
  });
  check(DEAD.threw === false, 'opening a card no gate offers throws nothing',
        DEAD.threw ? DEAD.why : 'no throw');
  check(DEAD.shown === true, 'and the modal opens',
        `overlay shown: ${DEAD.shown}`);

  // DOES IT OPEN? Pressing it is the test; a button wired to a function that
  // returns early looks identical from the markup.
  //
  // IN BOTH PHASES. These four checks were once skipped after the launch, on
  // the reasoning that there was no surface left to press -- which was true
  // of the bug and not of the feature.
  const OPENED = [];
  for (const id of ['teaser', 'teaserus']) {
    const r = await t.evaluate(async (which) => {
      // THE NOISE LAYER IS RANDOM, so two renders of ONE card differ by a few
      // hundred bytes -- which means the "two different cards" comparison
      // below passed against two IDENTICAL drawings until this was stubbed.
      // Caught by mutating both list entries to the same draw function and
      // watching the comparison report `5370214 vs 5370394` as a difference.
      // A check that can never fail is worse than no check.
      const realNoise = window.drawNoise;
      window.drawNoise = () => {};
      try {
      await openTeaserCard(which);
      const ov = document.getElementById('card-overlay');
      const cv = document.getElementById('card-canvas');
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 400) if (d[i] > 45 || d[i+1] > 45 || d[i+2] > 45) ink++;
      const label = document.getElementById('wr-card-nav-label')?.textContent || '';
      const out = { shown: getComputedStyle(ov).display !== 'none', ink, label,
                    w: cv.width, h: cv.height,
                    png: cv.toDataURL('image/png') };
      closeCard();
      return out;
      } finally { window.drawNoise = realNoise; }
    }, id);
    OPENED.push(r);
  }
  check(OPENED.every(o => o.shown), 'and pressing one opens the card modal',
        OPENED.map(o => o.shown).join(', '));
  check(OPENED.every(o => o.w === 1080 && o.h === 1920),
        'in the 9:16 story frame both cards are laid out to',
        OPENED.map(o => `${o.w}x${o.h}`).join(', '));
  check(OPENED.every(o => o.ink > 400), 'with a drawn card in it, not an empty frame',
        OPENED.map(o => o.ink).join(', '));
  // THE SAME '?' ON THE CARD. The second check below reads as the important
  // one -- textBaseline is canvas-wide, so leaving it on 'middle' would move
  // the title and every pill half a line up -- and it is NOT load-bearing:
  // the mark is drawn inside a ctx.save()/ctx.restore() pair, and restore()
  // puts textBaseline back by itself. Mutated by deleting the explicit line:
  // nothing failed. It stays written out, and this check stays, as a guard
  // for a future edit that draws the mark outside that pair.
  const PILE = await t.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = WR_CARD_W; cv.height = WR_CARD_H;
    const ctx = cv.getContext('2d');
    const drawn = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (txt, x, y) => { drawn.push(String(txt)); return realFill(txt, x, y); };
    // Capture where the mark was asked to land, in the card's own frame, AND
    // THE FONT IT WAS ASKED IN. Reading ctx.font after the draw gives
    // whatever the pile restored, and measuring the glyph in the wrong size
    // reported a 47px error against correct code -- a check that was wrong
    // about the thing it was checking.
    let markY = null, markFont = null;
    ctx.fillText = (txt, x, y) => {
      drawn.push(String(txt));
      if (txt === '?' && markY === null) { markY = y; markFont = ctx.font; }
      return realFill(txt, x, y);
    };
    wrTeaserPile(ctx, WR_CARD_W / 2, 300, 330);
    // The pile translates to each card's centre, so y is relative to it; the
    // ink's midpoint should land on 0.
    const keep = ctx.font;
    if (markFont) ctx.font = markFont;
    const m = ctx.measureText('?');
    ctx.font = keep;
    const inkMid = markY === null ? NaN : markY - (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    return { marks: drawn.filter(t => t === '?').length, baseline: ctx.textBaseline,
             inkOff: inkMid, markFont };
  });
  check(PILE.marks === 3, 'the card\'s own pile draws a "?" on each of its three cards',
        `${PILE.marks} marks`);
  // THE SAME CENTRING ON THE CANVAS, and here it is measured at draw time
  // rather than nudged: `textBaseline = 'middle'` centres the em square, not
  // the ink. The y the card passes must put the ink's own midpoint on the
  // card's centre.
  check(Math.abs(PILE.inkOff) <= 1.5,
        'and centres it on its ink, not on the em square',
        `${PILE.inkOff.toFixed(1)}px off centre`);
  check(PILE.baseline === 'alphabetic',
        'and puts textBaseline back, so nothing below it shifts half a line',
        PILE.baseline);
  // THE TWO ARE DIFFERENT CARDS. Two buttons opening one drawing is the
  // likeliest way this ships wrong, and it looks perfectly healthy: both
  // open, both draw, both share.
  check(OPENED[0].png !== OPENED[1].png,
        'and they are two different cards, not one card behind two buttons',
        `${OPENED[0].png.length} vs ${OPENED[1].png.length} bytes, identical: ${OPENED[0].png === OPENED[1].png}`);
  // SHARE/COPY/DOWNLOAD ALL GO THROUGH toBlob, which throws on a tainted
  // canvas -- so a card that renders perfectly can still be unshareable.
  // toDataURL above would have thrown too; this says so explicitly.
  //
  // THE PRECONDITION IS ASSERTED, because openTeaserCard returning without
  // drawing would leave toBlob measuring whatever was last on the shared
  // canvas -- green, and about nothing. This block was once skipped after the
  // launch for that reason; the cards are offered here in both phases now, so
  // the honest version is to require the modal and then read the canvas.
  const CLEAN = await t.evaluate(async () => {
    await openTeaserCard('teaserus');
    const cv = document.getElementById('card-canvas');
    const shown = getComputedStyle(document.getElementById('card-overlay')).display !== 'none';
    const okBlob = await new Promise(r => { try { cv.toBlob(b => r(!!b)); } catch (e) { r(false); } });
    closeCard();
    return { shown, okBlob };
  });
  check(CLEAN.shown && CLEAN.okBlob,
        'and the canvas is clean, so Share, Copy and Download work',
        `modal shown: ${CLEAN.shown}, toBlob: ${CLEAN.okBlob}`);

  // THE WRONG ASK IS THE POINT OF SPLITTING THEM. The fandom's half needs no
  // account; telling its reader to link a scrobbler says the Recap is for
  // somebody else.
  const CTA = await t.evaluate(() => {
    const read = (fn, at) => {
      const cv = document.createElement('canvas');
      cv.width = WR_CARD_W; cv.height = WR_CARD_H;
      const ctx = cv.getContext('2d');
      const said = [];
      const realFit = window.fillTextFit, realLabel = window.wrCardLabel;
      const realNow = Date.now;
      window.fillTextFit = (c, t) => { said.push(String(t)); };
      window.wrCardLabel = (c, t) => { said.push(String(t)); };
      if (at != null) Date.now = () => at;
      try { fn(ctx, WR_CARD_W, WR_CARD_H, {}, null); }
      finally { window.fillTextFit = realFit; window.wrCardLabel = realLabel; Date.now = realNow; }
      return said.join(' | ');
    };
    return { mine: read(drawWrCardTeaser), ours: read(drawWrCardTeaserUs),
             // THE DATE LINE AT BOTH INSTANTS, driven rather than branched on
             // today's date. Every check here that was written against one
             // side of the launch went red of its own accord on 31 December.
             dayBefore: read(drawWrCardTeaser, WR_RECAP_LAUNCH - 86400000),
             dayAfter:  read(drawWrCardTeaser, WR_RECAP_LAUNCH + 86400000),
             launchDate: _wrDate(new Date(WR_RECAP_LAUNCH).toISOString().slice(0, 10), true).toUpperCase() };
  });
  // THE CARD STOPS SAYING "COMING" WHEN THE RECAP IS OPEN. These two no
  // longer retire on the launch date -- they are the landing page's cards and
  // the landing page outlives the launch -- so the one sentence on them that
  // could be flatly wrong is the date, and it has to flip with the page's own
  // kicker. A card promising a Recap a reader can already open is worse than
  // no card.
  check(CTA.dayBefore.split(' | ').includes(`COMING ${CTA.launchDate}`),
        'the day before, the card still names the launch date',
        CTA.dayBefore.split(' | ').slice(0, 5).join(' | '));
  // AND FROM THE LAUNCH THERE IS NO DATE LINE AT ALL. This asserted OUT NOW
  // until 2026-12-31, when the owner had it removed in answer to the clock
  // below it: "why does it say out now and there's a countdown?". INVERTED
  // RATHER THAN DELETED, because the hazard is permanent and specific -- a
  // bare countdown on a teaser card defaults to "left until it is out", so
  // OUT NOW directly above it is read as a contradiction, and the misreading
  // is accidentally accurate besides (WR_WINDOW_END and WR_TAKEOVER_END are
  // the same instant, so the clock really does also count to /soon becoming
  // /recap). If a card ever needs to say the Recap is open again, the fix is
  // to give the big line an object, not to put OUT NOW back above it.
  check(!/OUT NOW/.test(CTA.dayAfter) && !/COMING/i.test(CTA.dayAfter),
        'and from the launch it carries no date line: not OUT NOW, not a past date',
        CTA.dayAfter.split(' | ').slice(0, 6).join(' | '));
  // NEITHER CARD CARRIES AN INSTRUCTION, asked for 2026-12-14. An image is
  // the one surface where "link a scrobbler" cannot be followed -- nobody
  // taps a screenshot -- so the ask lives on the page, where it is a link.
  // This used to assert the opposite on the personal card, and the change is
  // deliberate rather than a check that rotted.
  check(!/SCROBBLER/i.test(CTA.mine) && !/SCROBBLER/i.test(CTA.ours),
        'neither share card prints an instruction nobody can follow from an image',
        `${CTA.mine.slice(0, 80)} || ${CTA.ours.slice(0, 80)}`);
  check(!/ACCOUNT NEEDED/i.test(CTA.ours),
        'and the fandom card drops its own call to action with it',
        CTA.ours.slice(0, 120));
  // THE HEADING ITSELF, not "the card mentions the word somewhere". The page
  // reads "AND THE FANDOM'S" because it follows the personal group; standing
  // alone on its own card that is a sentence continuing from nothing, so the
  // card must carry the solo wording.
  check(/\| THE FANDOM'S \|/.test(` | ${CTA.ours} | `.replace(/ \| /g, ' | ')) ||
        CTA.ours.split(' | ').includes("THE FANDOM'S"),
        'the fandom card heads with the solo wording, not the page\'s "AND ..." form',
        CTA.ours.split(' | ').slice(0, 5).join(' | '));
  check(!CTA.ours.split(' | ').includes("AND THE FANDOM'S"),
        'and never the continuing form', CTA.ours.split(' | ').slice(0, 5).join(' | '));
  check(CTA.mine.split(' | ').includes('YOURS'),
        'while the personal card heads with YOURS', CTA.mine.split(' | ').slice(0, 5).join(' | '));

  // ── THE CUTOFF COUNTDOWN ────────────────────────────────────────────────
  //
  // Asked for 2026-12-31 and scoped by the owner to these two cards. Driven at
  // instants rather than branched on today's date, for the reason the date-line
  // checks above record in their own comment: every check in this file that was
  // written against one side of a campaign date went red of its own accord on
  // the day it was supposed to matter.
  //
  // THE y COORDINATES ARE CAPTURED, not just the strings. The first render of
  // this block was correct in every line and unreadable: the deadline sat the
  // same distance from the figure it qualifies as from the group heading it has
  // nothing to do with, so four lines read as one crowded block. That is
  // invisible to a text check and the whole reason the spacing is pinned.
  const CLOCK = await t.evaluate(() => {
    const read = (at) => {
      const cv = document.createElement('canvas');
      cv.width = WR_CARD_W; cv.height = WR_CARD_H;
      const ctx = cv.getContext('2d');
      const said = [];
      const realFit = window.fillTextFit, realLabel = window.wrCardLabel;
      const realNow = Date.now;
      window.fillTextFit  = (c, txt, x, y, size) => { said.push({ t: String(txt), y, size }); return size; };
      window.wrCardLabel  = (c, txt, x, y, size) => { said.push({ t: String(txt), y, size }); };
      Date.now = () => at;
      try { drawWrCardTeaser(ctx, WR_CARD_W, WR_CARD_H, {}, null); }
      finally { window.fillTextFit = realFit; window.wrCardLabel = realLabel; Date.now = realNow; }
      return said;
    };
    const MIN = 60000, HOUR = 3600000;
    return {
      end:     WR_WINDOW_END,
      lastDay: new Date(WR_WINDOW_END - 1).toISOString().slice(0, 10),
      stamp:   wrCountdownStamp(),
      // DRIVEN AT AN UNRELATED INSTANT, which is the only thing that can tell
      // a spelled deadline from a hardcoded one. Recomputing today's stamp
      // from today's constant is a mirror: a mutation replacing the whole
      // function body with the literal '00:00 UTC 1 JAN' passed every other
      // check in this file, because the literal and the derivation agree for
      // as long as nobody moves the constant.
      stampAt: wrCountdownStamp(Date.UTC(2027, 2, 5, 13, 45)),
      // The formatter on its own, so a format fault is told apart from a
      // card that simply never drew it.
      fmt: {
        hm:    wrCountdownText(WR_WINDOW_END - (12 * HOUR + 7 * MIN)).big,
        mOnly: wrCountdownText(WR_WINDOW_END - 40 * MIN).big,
        under: wrCountdownText(WR_WINDOW_END - 30000).big,
        days:  wrCountdownText(WR_WINDOW_END - 26 * HOUR).big,
        past:  wrCountdownText(WR_WINDOW_END + HOUR),
      },
      running: read(WR_WINDOW_END - (12 * HOUR + 7 * MIN)),
      past:    read(WR_WINDOW_END + HOUR),
      pre:     read(WR_RECAP_LAUNCH - 86400000),
    };
  });
  const said   = rows => rows.map(r => r.t);
  const hasCd  = rows => said(rows).some(t => /LEFT$|^2026 IS FINAL$/.test(t));

  check(said(CLOCK.running).includes('12H 7M LEFT'),
        'the card says how long is left to add to 2026',
        said(CLOCK.running).slice(0, 6).join(' | '));
  // A CANVAS CARD IS A FROZEN SNAPSHOT, so the countdown alone is a figure a
  // reader cannot date. The absolute instant beside it is the half that stays
  // true however long the image is passed around.
  check(said(CLOCK.running).includes(`COUNTING STOPS ${CLOCK.stamp}`),
        'and the deadline beside it, which a screenshot cannot make stale',
        said(CLOCK.running).slice(0, 6).join(' | '));
  check(CLOCK.fmt.mOnly === '40M LEFT',
        'under an hour it drops the hours instead of reading 0H 40M', CLOCK.fmt.mOnly);
  check(CLOCK.fmt.under === 'UNDER A MINUTE LEFT',
        'and under a minute it says so, never 0M LEFT', CLOCK.fmt.under);
  check(CLOCK.fmt.days === '1D 2H LEFT',
        'a window more than a day out counts days, not 26H', CLOCK.fmt.days);
  // PAST THE CUTOFF IT STOPS, instead of counting down into last week. A card
  // that outlives its own deadline is the one sentence on it that can be
  // flatly wrong -- the same objection that replaced "COMING 31 DECEMBER".
  check(CLOCK.fmt.past.closed === true && /FINAL/.test(CLOCK.fmt.past.big) &&
        !/LEFT|-/.test(CLOCK.fmt.past.big),
        'past the cutoff it says the year is closed, never a negative countdown',
        `${CLOCK.fmt.past.big} / ${CLOCK.fmt.past.sub}`);
  check(hasCd(CLOCK.past), 'and the card still draws that line rather than nothing',
        said(CLOCK.past).slice(0, 6).join(' | '));
  // IT PAIRS WITH "OUT NOW" AND NEVER WITH "COMING". Before the launch a clock
  // counting the year down sits above a Recap nobody can open, which reads as a
  // deadline to do something the card does not let you do.
  check(!hasCd(CLOCK.pre),
        'and before the Recap opened there is no clock on the card at all',
        said(CLOCK.pre).slice(0, 6).join(' | '));

  // THE DEADLINE IS SPELLED FROM THE CONSTANT. Recomputed here from
  // WR_WINDOW_END as the page reports it, so a hand-typed "1 JAN" left behind
  // after the constant moved is a mismatch rather than a caption nobody
  // re-reads. The constant itself is pinned against the server below.
  {
    const d = new Date(CLOCK.end);
    const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    const want = `${String(d.getUTCHours()).padStart(2, '0')}:`
               + `${String(d.getUTCMinutes()).padStart(2, '0')} UTC `
               + `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
    check(CLOCK.stamp === want, 'the deadline on the card is spelled from the constant',
          `${CLOCK.stamp} vs ${want}`);
    check(CLOCK.stampAt === '13:45 UTC 5 MAR',
          'and it really is spelled, not a literal that happens to match today',
          CLOCK.stampAt);
  }

  // ── AND THE CARD'S CUTOFF IS THE SERVER'S ───────────────────────────────
  //
  // Two copies of one date, and the duplication is forced: these cards are
  // drawn for a signed-out visitor with no payload, so `window.to` -- the one
  // field that would have carried it -- is exactly what they cannot read. So
  // the copies are compared instead, the way test_linked_account_sources.mjs
  // compares the CHECK constraint against the sources the server writes.
  //
  // A CARD PROMISING A CUTOFF THE SERVER DOES NOT ENFORCE is the failure this
  // guards: the window was uncapped until the countdown was asked for, and a
  // clock saying "counting stops tonight" above figures that kept climbing
  // into January would have been worse than no clock.
  {
    const api = await readFile(ROOT + '/api/wrapped.js', 'utf8');
    const m = api.match(/^export const WINDOW_TO\s*=\s*'([\d-]+)'/m);
    check(!!m, 'api/wrapped.js exports a WINDOW_TO the card can be checked against',
          m ? m[1] : 'no export found');
    check(!!m && m[1] === CLOCK.lastDay,
          'and the card counts down to the end of exactly that day',
          `server ${m ? m[1] : '?'} / card's last day ${CLOCK.lastDay}`);
    // THE BOUND IS A QUERY FILTER, NOT A LABEL. winnersIndex carried `windowTo`
    // as a returned field and a cache-key ingredient while reading every row
    // from WINDOW_FROM onward, so `to:` asserted a window nothing applied.
    const bounded = /\.lte\('day_key',\s*WINDOW_TO\)/.test(api);
    check(bounded, 'and the row read is bounded by it, not merely labelled with it',
          bounded ? 'allRows carries .lte(day_key, WINDOW_TO)' : 'no upper bound on the row read');
  }

  // ── THE TWO LINES ARE A PAIR, AND THE GAPS SAY SO ───────────────────────
  //
  // Pinned because the first render spaced all four evenly and read as one
  // block. The claim is not "48px": it is that the deadline belongs to the
  // figure above it rather than to the group heading below it, which survives
  // any later retuning of the numbers themselves.
  {
    const at = txt => CLOCK.running.find(r => r.t === txt);
    const big = at('12H 7M LEFT'), sub = at(`COUNTING STOPS ${CLOCK.stamp}`);
    // THE TITLE IS THE UPPER ANCHOR, because OUT NOW used to be and is gone.
    const title = at('RECAP'), head = at('YOURS');
    const ok = big && sub && title && head;
    check(!!ok, 'the countdown, the deadline, the title and the heading all drew',
          ok ? 'all four' : `big ${!!big} sub ${!!sub} title ${!!title} head ${!!head}`);
    if (ok) {
      check(title.y < big.y && big.y < sub.y && sub.y < head.y,
            'the clock sits under the title and above the category heading',
            `RECAP ${title.y} -> ${big.y} -> ${sub.y} -> heading ${head.y}`);
      check(sub.y - big.y < head.y - sub.y,
            'and the deadline is closer to its own figure than to the heading below',
            `${sub.y - big.y}px above vs ${head.y - sub.y}px below`);
      // IT IS ITS OWN BAND, NOT A SUBTITLE OF "RECAP". With OUT NOW gone the
      // clock was first left where it was, 136px under the title and 64px over
      // the heading, so it grouped with the pills list it has nothing to do
      // with; pulled all the way up it sat under RECAP and invited a worse
      // reading still -- that the RECAP expires tonight. Both were visible only
      // in the render. The claim pinned is the one that survives retuning.
      // THE CLAIM IS "NO NEARER THE TITLE THAN THE HEADING", which is exactly
      // "not a second line of RECAP" and leaves the safe direction free. A
      // first version allowed anything past 0.6 of the lower gap and PASSED
      // against the very layout it was written to reject.
      check(big.y - title.y >= head.y - big.y,
            'and it stands clear of the title rather than reading as its subtitle',
            `${big.y - title.y}px under RECAP, ${head.y - big.y}px over the heading`);
      // CONTRAST, NOT ONLY POSITION. At 0.42 the deadline was the dimmest text
      // on the card -- below the group heading's 0.45 -- which is the wrong way
      // round for the only line that is still true a week later.
      const alpha = await t.evaluate(() => {
        const src = String(wrTeaserCardBase);
        const m = src.match(/wrCardLabel\(ctx,\s*cd\.sub,[^)]*?,\s*21,\s*([\d.]+),/);
        return m ? Number(m[1]) : null;
      });
      check(alpha !== null && alpha >= 0.55,
            'and it is drawn brightly enough to be read, not as small print',
            `alpha ${alpha}`);
    }
  }

  // ── THE SAME CLOCK ON THE PAGE THE CARDS COME FROM ──────────────────────
  //
  // The ask was the cards; this is the page a reader lands on from one. A card
  // saying "11H 20M LEFT" whose own landing page mentions no deadline reads as
  // a figure invented for an image.
  const PAGECLOCK = await t.evaluate(() => {
    const read = () => {
      const el = document.getElementById('rs-clock');
      if (!el) return null;
      const big = el.querySelector('.rs-clock-big');
      const sub = el.querySelector('.rs-clock-sub');
      const alphaOf = n => {
        const m = getComputedStyle(n).color.match(/rgba?\(([^)]+)\)/);
        const p = m ? m[1].split(',').map(v => parseFloat(v)) : [];
        return p.length === 4 ? p[3] : 1;
      };
      const sizeOf = n => parseFloat(getComputedStyle(n).fontSize);
      const grp = document.querySelector('#recap-soon .rs-group');
      const kick = document.querySelector('#recap-soon .rs-kicker');
      return { big: big && big.textContent, sub: sub && sub.textContent,
               subSize: sub && sizeOf(sub), subAlpha: sub && alphaOf(sub),
               grpSize: grp && sizeOf(grp), grpAlpha: grp && alphaOf(grp),
               kicker: kick ? kick.textContent.trim() : null,
               bigFamily: big && getComputedStyle(big).fontFamily.split(',')[0] };
    };
    const now = read();
    // BEFORE THE LAUNCH THERE IS NO CLOCK, same rule as the card: a deadline
    // above a Recap nobody can open yet asks for something the page does not
    // let anyone do. Driven at the instant rather than branched on today.
    const realNow = Date.now;
    let pre, preKicker;
    try {
      Date.now = () => WR_RECAP_LAUNCH - 86400000;
      renderRecapSoon();
      pre = !!document.getElementById('rs-clock');
      const k = document.querySelector('#recap-soon .rs-kicker');
      preKicker = k ? k.textContent.trim() : null;
    } finally { Date.now = realNow; renderRecapSoon(); }
    return { now, pre, preKicker };
  });
  check(!!PAGECLOCK.now && /LEFT$|FINAL$/.test(PAGECLOCK.now.big || ''),
        'the takeover page carries the same clock the cards are drawn with',
        PAGECLOCK.now ? `${PAGECLOCK.now.big} / ${PAGECLOCK.now.sub}` : 'no #rs-clock');
  check(!PAGECLOCK.pre,
        'and it is absent before the Recap opens, exactly as on the card',
        PAGECLOCK.pre ? 'a clock rendered pre-launch' : 'absent');
  // THE PAGE IS CUT WITH THE CARD, NOT LEFT BEHIND IT. "Out now" came off the
  // kicker on 2026-12-31 for the same reason it came off the card -- it sits
  // directly above this clock and reads as a contradiction. The two are one
  // decision off one constant, and nothing asserted the page half at all until
  // now, so a later edit could have put the kicker back above the clock with
  // the card left alone and no run would have gone red. The pre-launch kicker
  // is pinned in the same check, because deleting it outright would be the
  // other way to make this pass.
  check(PAGECLOCK.now && PAGECLOCK.now.kicker === null,
        'and the page carries no "Out now" kicker above it, as on the card',
        PAGECLOCK.now ? `kicker ${JSON.stringify(PAGECLOCK.now.kicker)}` : '-');
  check(typeof PAGECLOCK.preKicker === 'string' && /^Coming /.test(PAGECLOCK.preKicker),
        'while before the launch the page still names the date',
        JSON.stringify(PAGECLOCK.preKicker));
  // THE DEADLINE LINE IS NOT SMALL PRINT. This file has twice had to rescue
  // load-bearing copy from a treatment picked for decoration -- the scrobbler
  // sheet at 0.56rem/20%, and the card's own 0.42 alpha a few checks above.
  // The claim is relative so it survives a type-scale change: the line that
  // stays true after a screenshot outranks the decorative group label.
  check(PAGECLOCK.now && PAGECLOCK.now.grpSize != null &&
        PAGECLOCK.now.subSize > PAGECLOCK.now.grpSize &&
        PAGECLOCK.now.subAlpha > PAGECLOCK.now.grpAlpha,
        'and the deadline under it outranks the decorative labels beside it',
        PAGECLOCK.now ? `clock ${PAGECLOCK.now.subSize}px/${PAGECLOCK.now.subAlpha} vs group ${PAGECLOCK.now.grpSize}px/${PAGECLOCK.now.grpAlpha}` : '-');

  // ONE TIMER, CLEARED BEFORE IT IS SET. renderRecapSoon runs on every
  // showPage('recapsoon') and the service worker reloads the document a second
  // or two after a fresh build, so without the clear a reader who navigates
  // back and forth accumulates timers all writing to the same element.
  const TICK = await t.evaluate(() => {
    const realSet = window.setInterval, realClear = window.clearInterval;
    let sets = 0, clears = 0;
    const ids = [];
    window.setInterval = (fn, ms) => { sets++; const id = realSet(fn, ms); ids.push(id); return id; };
    window.clearInterval = (id) => { clears++; return realClear(id); };
    try { renderRecapSoon(); renderRecapSoon(); }
    finally {
      window.setInterval = realSet; window.clearInterval = realClear;
      ids.forEach(realClear);
    }
    return { sets, clears };
  });
  check(TICK.sets === 2 && TICK.clears >= 1,
        'rendering the page twice leaves one ticker, not two',
        `${TICK.sets} set, ${TICK.clears} cleared`);

  await t.close();
}

console.log('\n--- 13b1c. the category boxes deal out and keep drifting');
{
  // THE BOXES THE USER MEANT. "Make boxes appear and move" was first read as
  // the card pile above; it was the CATEGORY pills. Both groups are listed --
  // the fandom half needs no account, so a teaser that animates only the
  // personal pills still reads as "nothing here for me".
  const read = (settle = 0) => page.evaluate(async (ms) => {
    history.replaceState({}, '', '/soon');
    showPage('recapsoon');
    if (ms) await new Promise(r => setTimeout(r, ms));
    const host = document.getElementById('recap-soon');
    return [...host.querySelectorAll('.rs-pills span')].map(e => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return { names: cs.animationName, iter: cs.animationIterationCount,
               delay: cs.animationDelay, opacity: Number(cs.opacity),
               w: Math.round(r.width), h: Math.round(r.height) };
    });
  }, settle);
  // SETTLE TIME DERIVED FROM THE LIST, not written down. At 70ms a pill the
  // last one lands at 0.5s + 70ms x (n-1) + 0.5s, so a hardcoded wait is
  // correct until somebody adds a category -- and the symptom is not a clear
  // failure, it is one pill reading `opacity: 0.999968` and a test that goes
  // red for no reason anyone can see. Caught by mutating two extra lines in.
  const nPills = await page.evaluate(() => WR_TEASER_LINES.length + WR_TEASER_LINES_US.length);
  const PILLS = await read(1200 + 70 * nPills + 900);   // past the stagger AND the drift's delay
  const WANT = (await page.evaluate(() => WR_TEASER_LINES.length + WR_TEASER_LINES_US.length));
  check(PILLS.length === WANT, 'every category is a box on the takeover',
        `${PILLS.length} of ${WANT}`);
  check(PILLS.every(c => /rsPillIn/.test(c.names)), 'each one appears',
        PILLS.map(c => c.names).join(' | '));
  check(PILLS.every(c => /rsPillDrift/.test(c.names) && /infinite/.test(c.iter)),
        'and keeps drifting afterwards, not only on arrival',
        PILLS.map(c => c.iter).join(' | '));
  // THEY DEAL OUT, they do not all land at once -- and the stagger has to run
  // ACROSS both groups, or the fandom's five start over from zero and the two
  // halves arrive on top of each other.
  const ds = PILLS.map(c => parseFloat(c.delay));
  check(new Set(ds).size === PILLS.length && ds.every((v, i) => i === 0 || v > ds[i - 1]),
        'and they arrive in sequence, the stagger running across both groups',
        ds.join(', '));
  check(PILLS.every(c => c.w > 0 && c.h > 0 && c.opacity === 1),
        'and all of them are visible once settled',
        PILLS.map(c => `${c.opacity} ${c.w}x${c.h}`).join(' | '));

  // REDUCED MOTION. The `opacity: 1` in that block reads as load-bearing --
  // `rsPillIn` starts at opacity 0 -- and it is NOT, for the same reason as
  // the pile's: `animation: none` means the keyframe never applies at all, so
  // the element falls back to the base rule, which sets no opacity and is
  // therefore already 1. Mutated by removing the line: nothing failed. It
  // stays written out, and this check stays, as a guard against a future base
  // rule that starts the boxes hidden.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const CALM = await read();
  check(CALM.every(c => c.names === 'none'), 'with reduced motion nothing animates',
        CALM.map(c => c.names).join(' | '));
  check(CALM.length === WANT && CALM.every(c => c.opacity === 1 && c.w > 0),
        'and every box is still legible, not left at the keyframe\'s opacity 0',
        CALM.map(c => c.opacity).join(' | '));
  await page.emulateMedia({ reducedMotion: null });

  if (process.env.SHOT_SOON) {
    // Both share cards too, drawn by the real draw functions on a real canvas.
    for (const [name, fn] of [['teaser-card', 'drawWrCardTeaser'], ['teaser-card-us', 'drawWrCardTeaserUs']]) {
      const cardPng = await page.evaluate(async (which) => {
        const cv = document.createElement('canvas');
        cv.width = WR_CARD_W; cv.height = WR_CARD_H;
        const ctx = cv.getContext('2d');
        wrCardGround(ctx, WR_CARD_W, WR_CARD_H);
        window[which](ctx, WR_CARD_W, WR_CARD_H, { scope: 'community', name: null }, null);
        wrCardFooter(ctx, WR_CARD_W, WR_CARD_H, null);   // 4th arg is the LOGO, not the payload
        return cv.toDataURL('image/png').split(',')[1];
      }, fn).catch(e => { console.log('  (' + fn + ' render failed: ' + e.message.slice(0, 160) + ')'); return null; });
      if (cardPng) {
        const { writeFile } = await import('node:fs/promises');
        await writeFile(`${process.env.SHOT_SOON}/${name}.png`, Buffer.from(cardPng, 'base64'));
      }
    }
    const sh = await browser.newPage({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
    await sh.goto(base + '/soon', { waitUntil: 'domcontentloaded' });
    await sh.waitForTimeout(400);
    let prev = 0;
    for (const [i, ms] of [700, 1000, 1400, 3200].entries()) {
      await sh.waitForTimeout(ms - prev); prev = ms;
      await sh.screenshot({ path: `${process.env.SHOT_SOON}/soon-f${i}.png`, fullPage: true });
    }
    await sh.close();
  }
}

console.log('\n--- 13b1b. the Last.fm bar is really gone, not just marked hidden');
{
  // THE OLD CHECK PASSED AGAINST A VISIBLE BAR. lfm-notice sets the host's
  // layout inline with !important -- including `display: block` -- which
  // outranks the `display:none` that the `hidden` attribute gets from the UA
  // stylesheet. So `el.hidden = true` set the attribute, cleared the body
  // padding, satisfied every assertion anyone wrote, and left the bar
  // painted over the top of the page. Asserting on el.hidden is exactly how
  // that shipped looking correct, so this measures the BOX.
  const BAR = await page.evaluate(async () => {
    const read = () => {
      const el = document.getElementById('lfm-notice');
      if (!el) return { absent: true };
      const r = el.getBoundingClientRect();
      return { absent: false, attr: el.hidden,
               display: getComputedStyle(el).display, h: Math.round(r.height) };
    };
    history.replaceState({}, '', '/soon');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise(r => setTimeout(r, 400));
    return read();
  });
  if (BAR.absent) {
    check(true, 'no Last.fm bar on this build to hide', 'not mounted');
  } else {
    check(BAR.display === 'none' && BAR.h === 0,
          'on the takeover it takes no space and is not painted',
          `display:${BAR.display} height:${BAR.h} hidden:${BAR.attr}`);
  }
}

console.log('\n--- 13b2. the Recap label on the home page');
{
  // IT IS A LABEL NOW, not the teaser. The bare domain already lands on the
  // /soon takeover, so by the time anybody reaches the home page they have
  // read the whole teaser once -- repeating it there was the second telling
  // in one session. What has to survive is the LINK: the home page must
  // still name the Recap and must not open it early.
  const HOME = await page.evaluate(() => {
    const el = document.getElementById('home-recap');
    if (!el) return { missing: true };
    const read = () => ({
      hidden: el.hidden,
      cta: el.querySelector('a')?.getAttribute('href'),
      label: (el.querySelector('a')?.textContent || '').trim(),
      // Everything the teaser used to put here, which must be gone.
      teaserBits: ['.hr-pile', '.hr-pills', '.hr-share', '.hr-title']
        .filter(sel => el.querySelector(sel)),
      height: Math.round(el.getBoundingClientRect().height),
    });
    const at = (t) => { const real = Date.now; Date.now = () => t;
                        try { renderHomeRecap(); return read(); } finally { Date.now = real; } };
    const out = { missing: false,
                  before: at(WR_RECAP_LAUNCH - 86400000), after: at(WR_RECAP_LAUNCH) };
    renderHomeRecap();
    return out;
  });
  check(!HOME.missing, 'the home page carries a Recap label');
  check(HOME.before.hidden === false, 'and it is shown once filled, not an empty box',
        `hidden: ${HOME.before.hidden}`);
  check(HOME.before.teaserBits.length === 0,
        'and it is a label, not the whole teaser repeated',
        HOME.before.teaserBits.join(', ') || 'no pile, pills, share row or title');
  // SMALL. The complaint was that the Recap took over the home page; a block
  // that merely lost its pills and kept the rest would read the same.
  //
  // MEASURED ON THE HOME PAGE ITSELF. The fixture above sits on /recap, where
  // #page-home is not active and every box in it is 0 -- which read as a
  // pass-shaped failure ("0px tall") rather than as a measurement. A size
  // check has to be taken somewhere the thing is actually laid out.
  const SIZE = await (async () => {
    const h = await browser.newPage({ viewport: { width: 430, height: 950 } });
    await h.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await h.waitForTimeout(900);
    const out = await h.evaluate(() => {
      showPage('home');
      renderHomeRecap();
      const el = document.getElementById('home-recap');
      const a  = el.querySelector('a');
      return { block: Math.round(el.getBoundingClientRect().height),
               link:  Math.round(a ? a.getBoundingClientRect().height : 0) };
    });
    await h.close();
    return out;
  })();
  check(SIZE.block > 0 && SIZE.block < 140,
        'and it is small enough to be a line on the page',
        `${SIZE.block}px tall, link ${SIZE.link}px`);
  check(/recap/i.test(HOME.before.label) && /2026/.test(HOME.before.label),
        'it names the thing it links to', HOME.before.label);
  // IT MUST NOT OPEN THE RECAP EARLY. The page is unlisted until it launches,
  // and a link that quietly goes straight in has opened it for everyone who
  // reads carefully. Before the launch it points at the takeover instead --
  // so the LABEL may say Recap (that is the point of it) while the
  // DESTINATION may not be /recap.
  check(HOME.before.cta === '/soon',
        'before launch it points at the takeover, not into the Recap',
        HOME.before.cta);
  // AND IT BECOMES THE DOOR rather than vanishing: a label that disappears
  // leaves the home page with no mention of the thing it spent a fortnight
  // promising. The destination is the ONLY thing that moves on the day.
  check(HOME.after.cta === '/recap', 'from the launch instant it opens the Recap', HOME.after.cta);
  check(HOME.after.hidden === false, 'and is still shown', `hidden: ${HOME.after.hidden}`);
  check(HOME.after.label === HOME.before.label,
        'with the same wording either side of it, so nothing needs editing on the day',
        `"${HOME.before.label}" -> "${HOME.after.label}"`);
}

console.log('\n--- 13c. the fandom story names who streamed the most');
{
  const ST = await page.evaluate(async () => {
    const slides = wrCommunitySlides(_wrData);
    // BY KEY, NOT BY `names`. The member ranking is a names slide too since
    // 2026-12-29 and is pushed earlier, so "the first slide with names"
    // silently started measuring the artist chart -- three checks failed
    // against correct code because the test identified a slide by a property
    // of the arrangement rather than by what it is.
    const i = slides.findIndex(x => x.key === 'streamers');
    if (i < 0) return { missing: true };
    wrOpenStory('community');
    wrStoryShow(i);
    await new Promise(r => setTimeout(r, 3600));
    const list = document.querySelector('.wr-s-names');
    const foot = document.querySelector('.wr-story-foot');
    const r = list.getBoundingClientRect(), f = foot.getBoundingClientRect();
    const out = {
      rows: list.children.length,
      kicker: document.querySelector('.wr-s-kicker')?.textContent || '',
      sub: slides[i].sub || '',
      // TEN ROWS IS THE TALL CASE, and the thing to measure is the VIEWPORT,
      // not the footer. Measured: a story slide GROWS to fit its content --
      // at a 7rem row gap the list ran to 1479px and the footer obligingly
      // moved to 1531, so "does the list overlap the footer" stayed false
      // while five rows sat below the fold. The first version of this check
      // asserted exactly that and passed against a layout nobody could read.
      // What a reader experiences is rows off the bottom of the screen.
      lastBottom: Math.round(list.lastElementChild.getBoundingClientRect().bottom),
      kickerTop: Math.round((document.querySelector('.wr-s-kicker')?.getBoundingClientRect().top) ?? 0),
      vh: window.innerHeight,
      footTop: Math.round(f.top),
      // Every row visible at rest -- the stagger must not leave the tail at
      // opacity 0 if its animation never runs.
      hidden: [...list.children].filter(c => +getComputedStyle(c).opacity < 0.9).length,
      first: list.children[0]?.querySelector('span')?.textContent,
    };
    wrCloseStory();
    return out;
  });
  check(!ST.missing, 'the fandom story has a who-streamed-the-most slide');
  check(ST.rows === 10, 'with all ten of them', `${ST.rows} rows`);
  check(ST.lastBottom <= ST.vh, 'and the tenth row is on screen, which is the tall case',
        `last row ends at ${ST.lastBottom} of ${ST.vh}`);
  check(ST.kickerTop >= 0, 'without pushing the kicker off the top', `kicker at ${ST.kickerTop}`);
  check(ST.lastBottom <= ST.footTop, 'and clear of the footer', `${ST.lastBottom} vs ${ST.footTop}`);
  check(ST.hidden === 0, 'and every row is visible once the stagger has run',
        `${ST.hidden} still faded`);
  check(/ten/i.test(ST.kicker), 'the kicker says ten when there are ten', ST.kicker);
  // THE FIGURE NAMES WHAT IT COUNTS. These are campaign-song plays this site
  // logged, not a fan's whole listening -- the same rule the headline figures
  // on the story already follow.
  check(/campaign/i.test(ST.sub), 'and the caption says which plays these are', ST.sub);

  // THE GATE. topStreamers drops fans with no board entry to name, so a short
  // list is a real outcome; three names is not a top ten and a slide that
  // says so is worse than no slide.
  const SHORT = await page.evaluate(() => {
    const d = JSON.parse(JSON.stringify(_wrData));
    d.topStreamers = [{ name: 'solo', streams: 10 }];
    const one = wrCommunitySlides(d).some(x => x.key === 'streamers');
    d.topStreamers = [{ name: 'a', streams: 3 }, { name: 'b', streams: 2 }, { name: 'c', streams: 1 }];
    const three = wrCommunitySlides(d).find(x => x.key === 'streamers');
    return { one, three: !!three, kicker: three?.kicker || '' };
  });
  check(SHORT.one === false, 'one streamer is not a ranking, so no slide is built');
  check(SHORT.three === true, 'but three are', String(SHORT.three));
  check(!/ten/i.test(SHORT.kicker),
        'and the kicker does not promise ten above three rows', SHORT.kicker);
}

// ── §13d · THE ARTIST AND ALBUM CHARTS ARE IN THE STORY TOO ───────────────
//
// Asked for 2026-12-29 ("show them in the story mode too"). The panel had both
// charts, with pictures, and the story had neither -- while WR_TEASER_LINES has
// promised YOUR TOP ARTIST / YOUR TOP ALBUMS all along.
//
// BOTH BUILDERS, because the personal one is where the last bug in this feature
// lived: wrRenderYou read the figures off `d.you` when the payload puts them at
// its top level, so every fan saw a waiting card. A check that drives only the
// community path and reports on "the story's charts" as a class is the fault
// this repo keeps paying for.
console.log('\n--- 13d. the artist and album charts, in the story');
{
  const SH = await page.evaluate(() => {
    const art = {
      members: [{ name: 'BLACKPINK', streams: 900, art: 'https://img/bp.jpg' },
                { name: 'JISOO', streams: 400 }, { name: 'LISA', streams: 120 }],
    };
    // One cover, one without, and a third so the grid gate is cleared -- the
    // mixed case is the only one that can catch an <img> drawn with no src.
    const alb = [{ album: 'DEADLINE', artist: 'BLACKPINK', streams: 561, art: 'https://img/dl.jpg' },
                 { album: 'rosie', artist: 'ROSÉ', streams: 234 },
                 { album: 'ME', artist: 'JISOO', streams: 99 }];
    const look = (slides) => ({
      artists: slides.find(s => s.key === 'artists') || null,
      albums:  slides.find(s => s.key === 'albums')  || null,
    });
    const us  = (a, b) => look(wrCommunitySlides(Object.assign(
      JSON.parse(JSON.stringify(_wrData)), { artists: a, albums: b })));
    // The personal builder needs the minimum `you` block it reads, and the
    // charts deliberately go BESIDE it rather than inside, which is the whole
    // point of the fixture.
    const mine = (a, b) => look(wrYouSlides({
      window: { from: '2026-06-30', to: '2026-12-31' },
      you: { plays: 10, daysActive: 2, songs: [], daily: [] },
      artists: a, albums: b,
    }));
    return {
      us: us(art, alb), mine: mine(art, alb),
      // THE GATES. Each is a real outcome, and a slide that says "your top
      // album" over one cover is worse than no slide.
      oneMember: !!us({ members: [{ name: 'BLACKPINK', streams: 5 }] }, alb).artists,
      twoAlbums: !!us(art, alb.slice(0, 2)).albums,
      noCapture: !!us(undefined, undefined).artists || !!us(undefined, undefined).albums,
      // The Spotify catalogue shape, which this page refuses to render: an
      // album row carrying a `tracks` key is a catalogue row, and those were
      // removed on 2026-12-05 for reading as wrong rather than as partial.
      catalogue: !!us(art, alb.map(a => ({ ...a, tracks: 8 }))).albums,
    };
  });
  check(!!SH.us.artists && !!SH.us.albums, 'the fandom story carries both charts',
        `artists=${!!SH.us.artists} albums=${!!SH.us.albums}`);
  check(!!SH.mine.artists && !!SH.mine.albums, 'and so does YOUR story',
        `artists=${!!SH.mine.artists} albums=${!!SH.mine.albums}`);
  // THE SCOPE, which is the one thing on these two slides that can mislead.
  // Every other figure in this story is campaign songs only and says so;
  // these count every BLACKPINK song scrobbled, so unlabelled they read as
  // campaign figures and look absurd beside them.
  for (const [who, g] of [['us', SH.us], ['you', SH.mine]]) {
    check(/not only the campaign/i.test(g.artists?.sub || ''),
          `the ${who} artist slide says it is not campaign-only`, g.artists?.sub || '(absent)');
  }
  check(SH.oneMember === false, 'one artist is not a ranking, so no slide is built');
  check(SH.twoAlbums === false, 'and two albums do not fill the grid');
  check(SH.noCapture === false, 'a fan with nothing captured gets neither slide');
  check(SH.catalogue === false, 'and a catalogue-shaped album list is refused');

  // RENDERED, because none of the above says a picture reaches the screen.
  const RE = await page.evaluate(async () => {
    _wrData.artists = { members: [{ name: 'BLACKPINK', streams: 900, art: 'https://img/bp.jpg' },
                                  { name: 'JISOO', streams: 400 }, { name: 'LISA', streams: 120 }] };
    _wrData.albums = [{ album: 'DEADLINE', artist: 'BLACKPINK', streams: 561, art: 'https://img/dl.jpg' },
                      { album: 'rosie', artist: 'ROSÉ', streams: 234 },
                      { album: 'ME', artist: 'JISOO', streams: 99 }];
    const slides = wrCommunitySlides(_wrData);
    wrOpenStory('community');
    const read = (key) => {
      wrStoryShow(slides.findIndex(s => s.key === key));
      const st = document.getElementById('wr-story-stage');
      return {
        text: st.textContent,
        faces: [...st.querySelectorAll('.wr-s-face img')].map(i => i.getAttribute('src')),
        emptyFaces: [...st.querySelectorAll('.wr-s-face')].filter(e => !e.querySelector('img')).length,
        // GEOMETRY, because neither fault this caught was visible in the
        // markup. `.wr-s-name span` matched the face too, so `flex: 1` beat
        // its width and every circle rendered as a wide ellipse; rewriting
        // that as `:not(.wr-s-face)` then matched the no-face SPACER, which
        // grew and shoved that row's name to the right. Both render from
        // perfectly correct HTML.
        faceBoxes: [...st.querySelectorAll('.wr-s-face')].map(e => {
          const r = e.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        }),
        nameLefts: [...new Set([...st.querySelectorAll('.wr-s-nm')]
          .map(e => Math.round(e.getBoundingClientRect().left)))],
        covers: [...st.querySelectorAll('.wr-s-cover > span img')].map(i => i.getAttribute('src')),
        cells: st.querySelectorAll('.wr-s-cover').length,
        blankSrc: [...st.querySelectorAll('.wr-s-cover img')].filter(i => !i.getAttribute('src')).length,
      };
    };
    const a = read('artists'), b = read('albums');
    wrCloseStory();
    return { a, b };
  });
  check(RE.a.faces.length === 1 && RE.a.faces[0] === 'https://img/bp.jpg',
        'the artist slide draws the face it has', JSON.stringify(RE.a.faces));
  check(RE.a.emptyFaces === 0,
        'and no empty circle on the rows without one', `${RE.a.emptyFaces} empty`);
  check(RE.a.faceBoxes.length > 0 && RE.a.faceBoxes.every(([w, h]) => w === h && w >= 24),
        'the face is a circle, not a stretched ellipse', JSON.stringify(RE.a.faceBoxes));
  // ONE LEFT EDGE ACROSS A MIXED LIST. The fixture deliberately has a row
  // with no face: omitting its slot outright pulls that name left, and a
  // spacer that grows pushes it right. Both are a broken column and neither
  // is visible in the HTML.
  check(RE.a.nameLefts.length === 1,
        'and every name starts at the same edge, face or no face',
        JSON.stringify(RE.a.nameLefts));
  // ASSERT A FIGURE, not a name: a kicker or a caption can carry a member's
  // name, so a name alone cannot tell a rendered chart from placeholder prose.
  check(/900/.test(RE.a.text) && /BLACKPINK/.test(RE.a.text),
        'and the ranking itself', RE.a.text.slice(0, 60).replace(/\s+/g, ' '));
  check(RE.b.cells === 3 && RE.b.covers.length === 1 && RE.b.covers[0] === 'https://img/dl.jpg',
        'the album slide draws one cover across three cells',
        `cells=${RE.b.cells} covers=${JSON.stringify(RE.b.covers)}`);
  check(RE.b.blankSrc === 0, 'and never an <img> with no src', `${RE.b.blankSrc} blank`);
  check(/DEADLINE/.test(RE.b.text) && /561/.test(RE.b.text),
        'with the album named and counted', RE.b.text.slice(0, 60).replace(/\s+/g, ' '));
}

console.log('\n--- 14. the story skips what did not happen');
{
  // The fixture has leaderboard.daily = 0. "Times you were #1: 0" is a slide
  // that stops a year-in-review to tell a fan they never got there, which is
  // not a thing to put in front of someone unprompted. The slide is built
  // only when they actually won one.
  const txt = await page.evaluate(async () => {
    window.wrOpenStory('community');
    await new Promise(r => setTimeout(r, 300));
    const n = document.querySelectorAll('.wr-story-bar').length;
    const out = [];
    for (let i = 0; i < n; i++) {
      window.wrStoryShow(i);
      await new Promise(r => setTimeout(r, 40));
      out.push(document.getElementById('wr-story-stage').textContent);
    }
    window.wrCloseStory();
    return out;
  });
  check(!txt.some(t => /topped the board/i.test(t)),
        'no "you topped the board" slide in the community story');

  // THE SLIDE LIVES IN wrYouSlides, so the community story above could never
  // have exercised it — the first version of this check passed against a
  // mutation that showed the slide unconditionally, because the mutated line
  // never ran. The YOU panel needs a signed-in session the test does not
  // have, so the builder is called directly instead.
  const youSlides = await page.evaluate(() => {
    const payload = (wins) => ({
      window: { from: '2026-06-30', to: '2026-12-05' },
      votes: { total: 100, byAward: [], mamaDays: 0 },
      leaderboard: { daily: wins, weekly: 0, periods: 188 },
      you: {
        plays: 500, daysActive: 20, longestStreak: 3, firstDay: '2026-08-13',
        bestDay: { day: '2026-10-08', plays: 90 }, daily: [],
        songs: [{ id: 'jump', plays: 300, firstDay: '2026-08-13', daysAvailable: 100, perDay: 3 }],
        artists: [{ name: 'BLACKPINK', streams: 300 }],
        shareOfCommunity: 0.01,
      },
    });
    const text = (p) => window.wrYouSlides(p)
      .map(s => `${s.kicker || ''} ${s.lede || ''} ${s.big ?? ''} ${s.sub || ''}`).join(' | ');
    return { none: text(payload(0)), some: text(payload(4)) };
  });
  // Matched on "topped" rather than the full phrase: the kicker went from
  // "topped the board" to "topped a streaming board" and three checks were
  // pinned to the old spelling, so a wording improvement read as a
  // regression in all three.
  check(!/topped a? ?\w* ?board/i.test(youSlides.none),
        'and none in YOUR story when you never won one');
  check(/topped a? ?\w* ?board/i.test(youSlides.some) && /\b4\b/.test(youSlides.some),
        'but it IS there when you did', youSlides.some.match(/You topped[^|]*/)?.[0]?.trim() || '(absent)');
  // AND IT SAYS WHICH BOARD. The site has voting boards too, and this slide
  // sits between the votes and the badges with nothing to disambiguate it.
  check(/streaming board/i.test(youSlides.some),
        'and says which kind of board it was',
        youSlides.some.match(/You topped[^|]*/)?.[0]?.trim() || '(absent)');
  // The artist slide is GONE on purpose. It ranked members on the 21 campaign
  // tracks, which are spread LISA 8 / JENNIE 5 / BLACKPINK 4 / JISOO 3 /
  // ROSÉ 1 — so it put ROSÉ last for having one tracked song. The section is
  // a placeholder until per-member counts from a scrobbler are available.
  check(!/artist of the year/i.test(youSlides.none),
        'no artist slide: a campaign-track ranking is not a member ranking');
  // The Spotify artist and album slides were removed with their sections.
  check(!txt.some(t => /Most streamed of the five/i.test(t)),
        'no Spotify artist slide');
  check(!txt.some(t => /album of the year/i.test(t)), 'no Spotify album slide');
  check(txt.some(t => /And we voted/i.test(t)), 'and the votes slide');
}

// ── §14 · THE PERSONAL CHARTS RENDER THE PERSONAL PAYLOAD ──────────
//
// wrRenderYou binds `const y = d.you` and then read the member and album
// figures off `y.artists` / `y.albums`. The server puts `artists`, `albums`
// and `topSongs` at the payload's TOP LEVEL, beside `you` rather than inside
// it, so both were `undefined` for EVERY fan however much they had captured,
// and the two cards showed the waiting state permanently while the identical
// community cards above them filled in.
//
// NOTHING IN THE SUITE COULD HAVE CAUGHT IT. Both halves were individually
// correct, the guards fell back honestly, and "this fan has no captured rows"
// is a real state that looks exactly the same on the page -- so the bug was
// indistinguishable from the feature working as designed. Every existing
// check exercised the COMMUNITY path, which reads `d.albums` and was right
// all along, while reporting on "the Wrapped's charts" as a class. A test
// that covers one of two paths and names the class is worse than no test,
// which is this repo's own most-repeated lesson, arriving again.
//
// So this drives the PERSONAL renderer against a payload that HAS the
// figures and requires them on the page. It cannot pass on a fan with no
// data, and it cannot be satisfied by the community panel.
{
  // Its own page: `mine` is block-scoped to §7b and is long gone by here.
  const you = await browser.newPage({ viewport: { width: 430, height: 950 } });
  await you.addInitScript(SIGNED_IN_STUB);
  await you.goto(base + '/wrapped', { waitUntil: 'domcontentloaded' });
  await you.waitForFunction(() => typeof _wrYouData !== 'undefined' && _wrYouData?.you,
                            null, { timeout: 30000 });
  // EVERY READ RETRIES, because the page navigates under it. index.html
  // reloads itself on the service worker's `controllerchange`, one to two
  // seconds after load on a fresh build -- so `page.evaluate` throws
  // "Execution context was destroyed" and the whole harness dies with a Node
  // stack and ZERO `FAIL` lines, which anything counting failures scores as a
  // pass. It is a race: one run of this section was clean and the next one
  // crashed with the code unchanged. CLAUDE.md records the same thing costing
  // test_chartsfy_library_flag a real investigation.
  const read = async (fn) => {
    let last;
    for (let i = 0; i < 6; i++) {
      try {
        await you.waitForFunction(() => typeof _wrYouData !== 'undefined' && _wrYouData?.you,
                                  null, { timeout: 30000 });
        return await you.evaluate(fn);
      } catch (e) {
        last = e;
        if (!/Execution context was destroyed|Target closed|detached/i.test(String(e))) throw e;
        await you.waitForTimeout(700);
      }
    }
    throw last;
  };
  const shaped = await read(() => {
    const d = JSON.parse(JSON.stringify(_wrYouData));
    // Top level, exactly where api/wrapped.js puts them for a signed-in fan.
    d.artists = {
      totals: { all:      { complete: 1768, group: 900, solo: 868 },
                campaign: { complete: 1200, group: 700, solo: 500 } },
      // ONE ROW CARRIES A FACE AND THE REST DO NOT, which is the realistic
      // mixed case and the only one that can catch an `<img src="">` drawn
      // for a row with no picture.
      members: [ { name: 'BLACKPINK', streams: 900, art: 'https://img/bp.jpg' },
                 { name: 'JISOO', streams: 400 },
                 { name: 'JENNIE', streams: 300 },    { name: 'LISA', streams: 120 },
                 { name: 'ROSÉ', streams: 48 } ],
    };
    // No `tracks` key on an album: that is what wrScrobbleAlbums() tests to
    // tell a scrobble chart from the Spotify catalogue shape it refuses.
    // The key is `album`, not `name` -- api/wrapped.js builds
    // { album, artist, streams }. The first fixture here said `name` and the
    // card rendered "undefined 561", which is the check doing its job: a
    // chart drawn from the right object with the wrong field names looks
    // populated and says nothing.
    // Same mixed case for the covers: `art` is optional on every row because
    // a release with no sleeve anywhere is a real outcome, and a blank card is
    // the honest answer to it.
    d.albums = [ { album: 'DEADLINE', artist: 'BLACKPINK', streams: 561, art: 'https://img/deadline.jpg' },
                 { album: 'rosie',    artist: 'ROSÉ',      streams: 234 } ];
    // DELIBERATELY LEFT EMPTY. If the renderer ever reads these the test
    // still passes, which would hide the very confusion being fixed -- so
    // `you` carries no artists/albums and cannot stand in for the real ones.
    d.you.artists = undefined;
    d.you.albums  = undefined;
    const prev = _wrYouData;
    _wrYouData = d;
    wrRenderYou();
    const members = document.getElementById('wr-y-soon-members');
    const albums  = document.getElementById('wr-y-soon-albums');
    const srcs = (el) => [...el.querySelectorAll('img')].map(i => i.getAttribute('src'));
    const out = {
      membersText:  members.textContent,
      albumsText:   albums.textContent,
      membersSoon:  members.classList.contains('wr-soon'),
      albumsSoon:   albums.classList.contains('wr-soon'),
      albumsStyled: albums.classList.contains('wr-albums'),
      albumSrcs:    srcs(albums),
      faceSrcs:     [...members.querySelectorAll('.wr-face img')].map(i => i.getAttribute('src')),
      memberImgs:   srcs(members).length,
      // The ranking's own rows, to prove a row without a picture is not given
      // an empty box: `.wr-song-art` is a 40px bordered square and five of
      // them with nothing inside would be five holes down the chart.
      emptyArtBoxes: [...members.querySelectorAll('.wr-song-art')].filter(e => !e.querySelector('img')).length,
      // ALBUMS BEFORE THE MEMBER on this panel (asked for 2026-12-29), and
      // each box's own heading read from the markup rather than assumed.
      // Swapping the two boxes and leaving the headings put is the failure
      // worth catching: both sections still render, both fill with real
      // figures, and the page simply calls the album chart "your member of the
      // year" -- a label asserting something nobody checked, which is this
      // file's own most-repeated fault. An order check alone would pass on it.
      albumsFirst: !!(albums.compareDocumentPosition(members) & Node.DOCUMENT_POSITION_FOLLOWING),
      albumsHeading:  albums.previousElementSibling?.textContent?.trim(),
      membersHeading: members.previousElementSibling?.textContent?.trim(),
    };
    _wrYouData = prev;
    wrRenderYou();
    return out;
  });
  // ASSERT A FIGURE, NOT A NAME. The first version of this check looked for
  // "BLACKPINK" and "ROS" in the rendered text and PASSED against the bug,
  // because the waiting card's own prose explains the member ranking and
  // names both -- so the check was satisfied by the very card it exists to
  // rule out. Only the class check caught M1. A rendered total cannot appear
  // in placeholder copy, so these are the fixture's own numbers.
  check(/1,768/.test(shaped.membersText) && /900/.test(shaped.membersText),
        'your member chart renders from the personal payload',
        shaped.membersText.slice(0, 70).replace(/\s+/g, ' '));
  // The waiting copy and the built layout are one expression, so the class
  // and the content can never disagree -- asserted, because they did once on
  // the community side and the comment there says so.
  check(shaped.membersSoon === false,
        'and loses the waiting-card class when it has figures');
  check(/DEADLINE/.test(shaped.albumsText) && /561/.test(shaped.albumsText)
          && !/undefined/.test(shaped.albumsText),
        'your album chart renders from the personal payload',
        shaped.albumsText.slice(0, 70).replace(/\s+/g, ' '));
  check(shaped.albumsSoon === false && shaped.albumsStyled === true,
        'and is styled as a chart rather than as a waiting card',
        `soon=${shaped.albumsSoon} albums=${shaped.albumsStyled}`);
  check(shaped.albumsFirst === true,
        'on YOUR panel the albums come before the artist ranking',
        `albumsFirst=${shaped.albumsFirst}`);
  // ARTIST, NOT MEMBER (renamed 2026-12-29): the top row of this ranking is
  // BLACKPINK, so "member" was wrong about the answer it was labelling. The
  // check matches the word that distinguishes the two boxes, not the whole
  // sentence, so the copy can still be reworded without a red run.
  check(/albums/i.test(shaped.albumsHeading || '')
          && /artist/i.test(shaped.membersHeading || '')
          && !/member/i.test(shaped.membersHeading || ''),
        'and each box still sits under its own heading, which names an artist',
        `albums="${shaped.albumsHeading}" members="${shaped.membersHeading}"`);
  // THE OTHER HALF, and the one that makes the four above mean something: a
  // fan with nothing captured must STILL get the honest waiting card. A fix
  // that rendered an empty chart would pass every check so far and would be
  // worse than the bug -- an empty layout says "you played no albums", which
  // is a claim the data never made.
  const bare = await read(() => {
    const d = JSON.parse(JSON.stringify(_wrYouData));
    delete d.artists; delete d.albums;
    const prev = _wrYouData;
    _wrYouData = d;
    wrRenderYou();
    const members = document.getElementById('wr-y-soon-members');
    const albums  = document.getElementById('wr-y-soon-albums');
    const out = { membersSoon: members.classList.contains('wr-soon'),
                  albumsSoon:  albums.classList.contains('wr-soon'),
                  albumsText:  albums.textContent };
    _wrYouData = prev;
    wrRenderYou();
    return out;
  });
  check(bare.membersSoon === true && bare.albumsSoon === true,
        'a fan with nothing captured still gets the honest waiting card',
        `members=${bare.membersSoon} albums=${bare.albumsSoon}`);
  check(!/DEADLINE/.test(bare.albumsText),
        'and no chart content leaks into it');

  // ── the pictures ────────────────────────────────────────────────────────
  // Both renderers took an optional `art` from the day they were written and
  // NOTHING EVER SET IT, so every card was text on a dark rectangle for as
  // long as the charts existed -- and a card with no <img> is exactly what a
  // card for a coverless album looks like, which is why nothing reported it.
  // These check the drawing; test_wrapped_charts checks the resolving.
  check(shaped.albumSrcs.length === 1 && shaped.albumSrcs[0] === 'https://img/deadline.jpg',
        'an album carrying a cover draws it, and only that one',
        JSON.stringify(shaped.albumSrcs));
  check(!shaped.albumSrcs.includes('') && !shaped.albumSrcs.includes(null),
        'and the coverless album draws no empty <img> in its place');
  check(shaped.faceSrcs.length === 1 && shaped.faceSrcs[0] === 'https://img/bp.jpg',
        'a member carrying a face draws it, round', JSON.stringify(shaped.faceSrcs));
  // THE PROPERTY THAT KEEPS THIS SAFE FOR THE OTHER CALLER. wrRankRows also
  // draws the Spotify list, whose rows have no `art`; a face box emitted
  // unconditionally would put four empty 40px squares down this chart and a
  // row of them down that one.
  check(shaped.emptyArtBoxes === 0 && shaped.memberImgs === 1,
        'and the four rows without one get no empty box at all',
        `empty=${shaped.emptyArtBoxes} imgs=${shaped.memberImgs}`);
  await you.close();
}

// ── §15 · THE TOP ALBUMS AND TOP ARTISTS SHARE CARDS ──────────────────────
//
// Asked for 2026-12-31, alongside the title-track fix: "for the sharing cards
// also add the ones that we added with albums and artists".
//
// THREE THINGS CAN GO WRONG HERE AND NONE OF THEM THROWS.
//   · the card is offered against the Spotify CATALOGUE shape, and a share
//     image goes out carrying figures this page removed on 2026-12-05 for
//     reading as wrong rather than as partial;
//   · the covers are drawn straight from i.scdn.co / mzstatic, which TAINTS
//     the canvas -- the card renders perfectly and then Share, Copy and
//     Download all fail together at the one moment nobody is watching a
//     console;
//   · the scope caveat goes missing, and an all-catalogue total sits in a
//     picker where every other figure is the campaign tracks.
console.log('\n--- 15. the album and artist share cards');
{
  const R = await page.evaluate(async () => {
    const keepA = _wrData.artists, keepB = _wrData.albums;
    const keepData = _wrCardData, keepIdx = _wrCardIdx;
    const offers = (d) => WR_CARDS.filter(c => c.ok(d)).map(c => c.id);
    const out = {};
    try {
      // 1. THE CATALOGUE SHAPE. `artists` as a bare array and album rows
      // carrying `tracks` is what /api/wrapped sent before the scrobble
      // charts existed, and it is what the top of this file's fixture still
      // holds on purpose.
      _wrData.artists = [{ id: 'a1', name: 'BLACKPINK', streams: 9 },
                         { id: 'a2', name: 'LISA', streams: 8 },
                         { id: 'a3', name: 'JISOO', streams: 7 }];
      _wrData.albums = [{ album: 'BORN PINK', streams: 9, tracks: 8 },
                        { album: 'THE ALBUM', streams: 8, tracks: 8 },
                        { album: 'rosie', streams: 7, tracks: 12 }];
      out.catalogue = offers(wrBuildCardData('community'));

      // 2. THE SCROBBLE SHAPE. One row without a picture in each list, which
      // is the only case that can catch a card drawing a blank where a
      // placeholder belongs -- the mixed fixture, same as the story's.
      _wrData.artists = { members: [
        { name: 'BLACKPINK', streams: 900, art: 'https://i.scdn.co/bp.jpg' },
        { name: 'JISOO', streams: 400, art: 'https://i.scdn.co/js.jpg' },
        { name: 'LISA', streams: 120 }] };
      _wrData.albums = [
        { album: 'DEADLINE', artist: 'BLACKPINK', streams: 5610, art: 'https://i.scdn.co/dl.jpg' },
        { album: 'rosie', artist: 'ROSÉ', streams: 2340 },
        { album: 'ME', artist: 'JISOO', streams: 990 }];
      const d = wrBuildCardData('community');
      out.shaped = offers(d);
      out.rows = { albums: d.albums.length, artists: d.artists.length };

      // 3. SAME-ORIGIN ART. The property is "nothing is loaded from the
      // upstream host", so the loader is driven with the two hosts
      // /api/wrapped really hands back and the URLs it asks for are read.
      const realLoad = window.loadImg;
      const seen = [];
      window.loadImg = (u) => { seen.push(u); return Promise.reject(new Error('no net')); };
      try {
        _wrUrlArt = {};
        const urls = ['https://i.scdn.co/bp.jpg', 'https://is1-ssl.mzstatic.com/y.jpg'];
        await _wrLoadUrlArt(urls);
        out.asked = seen.slice();
        // A remembered miss, or every blank cover is re-fetched on every flip.
        await _wrLoadUrlArt(urls);
        out.askedAgain = seen.length;
      } finally { window.loadImg = realLoad; }

      // 4. RENDERED. Canvas has no DOM to read, so every fillText is captured
      // and the strings are the card's content.
      const cv = document.getElementById('card-canvas');
      cv.width = WR_CARD_W; cv.height = WR_CARD_H;
      const noise = window.drawNoise; window.drawNoise = () => {};
      const proto = CanvasRenderingContext2D.prototype;
      const realFill = proto.fillText;
      // WHICH TILE EACH LIST DREW. A round portrait in a column of square
      // sleeves is the one thing that separates the artist card from a second
      // album card with the wrong titles on it, and it is invisible to every
      // string check above -- `opts.round` could stop being read and nothing
      // else here would move.
      const realFace = window.wrCardFace, realSleeve = window.wrCardSleeve;
      const draw = (id) => {
        const i = wrCards().findIndex(c => c.id === id);
        if (i < 0) return { missing: true, strings: [], png: '', faces: 0, sleeves: 0 };
        const strings = [];
        let faces = 0, sleeves = 0;
        // WHAT A TILE WITH NO PICTURE FALLS BACK TO. Every cover in this
        // fixture fails to load, so every tile is a placeholder -- which is
        // the only state in which this is visible at all.
        const marks = [];
        proto.fillText = function (t, ...rest) {
          strings.push(String(t)); return realFill.call(this, t, ...rest);
        };
        // (ctx, img, x, y, s, mark, shadow) -- index 5. The first version read
        // a[4] and collected the tile SIZE, which is a number and therefore
        // looked like a rank: 186,186,186 against an expected 1,2,3.
        window.wrCardFace = (...a) => { faces++; marks.push(a[5]); return realFace(...a); };
        window.wrCardSleeve = (...a) => { sleeves++; marks.push(a[5]); return realSleeve(...a); };
        try { _wrCardIdx = i; drawWrappedCard(cv, d, _cardLogo); }
        finally {
          proto.fillText = realFill;
          window.wrCardFace = realFace; window.wrCardSleeve = realSleeve;
        }
        return { missing: false, strings, png: cv.toDataURL('image/png'), faces, sleeves, marks };
      };
      _wrCardData = d;
      try { out.alb = draw('albums'); out.art = draw('artists'); }
      finally { window.drawNoise = noise; }
      return out;
    } finally {
      _wrData.artists = keepA; _wrData.albums = keepB;
      _wrCardData = keepData; _wrCardIdx = keepIdx;
    }
  });

  check(!R.catalogue.includes('albums') && !R.catalogue.includes('artists'),
        'the catalogue shape takes BOTH cards off the picker',
        R.catalogue.join(','));
  check(R.shaped.includes('albums') && R.shaped.includes('artists'),
        'and the scrobble shape puts both on it', R.shaped.join(','));
  check(R.rows.albums === 3 && R.rows.artists === 3,
        'with every row the payload carried',
        `albums=${R.rows.albums} artists=${R.rows.artists}`);

  check(R.asked.length === 2 && R.asked.every(u => u.startsWith('/api/proxy-image?url=')),
        'covers and faces are fetched through our own origin, never from the upstream host',
        JSON.stringify(R.asked));
  check(R.asked.every(u => /%3A%2F%2F/.test(u)),
        'and the upstream URL is encoded into it rather than concatenated raw',
        JSON.stringify(R.asked));
  check(R.askedAgain === 2, 'a failed cover is remembered, not re-fetched on every flip',
        `asked ${R.askedAgain} time(s) across two passes`);

  check(!R.alb.missing && !R.art.missing, 'both cards draw');
  for (const [who, g, want] of [
    ['albums', R.alb, ['OUR TOP ALBUMS', 'DEADLINE', 'ROSIE', 'ME', '5,610', '2,340', '990']],
    ['artists', R.art, ['OUR TOP ARTISTS', 'BLACKPINK', 'JISOO', 'LISA', '900', '400', '120']],
  ]) {
    const missing = want.filter(w => !g.strings.includes(w));
    check(missing.length === 0, `the ${who} card prints its own rows and figures`,
          missing.length ? `missing: ${missing.join(', ')}` : want.join(' · '));
    // THE CAVEAT, which is the one thing on these two cards that can mislead.
    check(g.strings.some(s => /NOT ONLY THE CAMPAIGN TRACKS/i.test(s)),
          `and the ${who} card says it is not campaign-only`,
          g.strings.find(s => /CAMPAIGN/i.test(s)) || '(absent)');
    // A value column sized for one card and reused by the other is how a
    // title ends up clipped on exactly one of them.
    const cut = g.strings.filter(s => /…$/.test(s));
    check(cut.length === 0, `and nothing on the ${who} card is clipped at this width`,
          cut.join(' | ') || 'none');
  }
  check(R.alb.png !== R.art.png && R.alb.png.length > 1000,
        'and they are two different images, not one card listed twice');
  check(R.alb.sleeves > 0 && R.alb.faces === 0,
        'the album card draws square sleeves', `sleeves=${R.alb.sleeves} faces=${R.alb.faces}`);
  check(R.art.faces === 3 && R.art.sleeves === 0,
        'and the artist card draws round portraits, one per row',
        `faces=${R.art.faces} sleeves=${R.art.sleeves}`);
  // A FACE WITH NO PICTURE SHOWS THE NAME'S INITIAL, not the rank -- the rank
  // is already printed beside it at twice the size, and two "3"s a few pixels
  // apart read as a rendering fault. A sleeve still shows the rank, which is
  // what every other card here has always done.
  check(R.art.marks.join(',') === 'B,J,L',
        'a portrait with no picture falls back to the name\'s initial',
        R.art.marks.join(','));
  check(R.alb.marks.slice(-3).join(',') === '1,2,3',
        'while a sleeve with no cover still falls back to its rank',
        R.alb.marks.join(','));
}

// ── §15 · THE GALLERY DRAWS EACH CARD EXACTLY ONCE ────────────────────
//
// Reported 2027-01-01 with screenshots of the YOU panel: THE NUMBERS, TOP
// FIVE, TOP FIVE, SONG OF THE YEAR, SONG OF THE YEAR, TOP ALBUMS, TOP
// ALBUMS ... thirteen thumbnails for seven cards.
//
// ONE OF THE FIRST AND THEN PAIRS IS THE WHOLE DIAGNOSIS. wrRenderCardStrip
// clears the strip and appends one thumbnail per animation frame, and its
// `_wrStripDone` guard was only set after two awaits -- so a second caller
// passed the guard, its clear wiped the single thumbnail the first had
// appended by then, and from there both loops appended into the same row.
// Two entrants interleaving is the only thing that produces that shape; a
// scatter, or a clean doubling from the first card, would each mean something
// else.
//
// SO THE TEST DRIVES TWO CONCURRENT RENDERS. Nothing about the shipped page
// makes the race reliable -- it needs the scope switch and the personal fetch
// to land inside the same few hundred milliseconds -- so waiting for it to
// happen on its own would be a test that passes by not reproducing the bug.
// Calling the renderer twice without awaiting the first IS the condition, and
// it is exactly what two observer callbacks do.
console.log('\n--- 16. the card gallery draws each card exactly once');
{
  const gal = await browser.newPage({
    viewport: { width: 430, height: 950 }, timezoneId: 'America/Sao_Paulo',
  });
  await gal.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_vma_guide_seen', '1');
      localStorage.setItem('ltal_reminder_dismissed_v1', '1');
    } catch (e) {}
  });
  await gal.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await gal.waitForTimeout(3500);
  await dismissAutoStory(gal, 'the gallery page');

  // EVERY READ RETRIES. The service worker reloads the document a second or
  // two after load on a fresh build, which destroys the evaluation context
  // mid-call -- page.evaluate throws "Execution context was destroyed", the
  // harness dies with a Node stack and NO `FAIL` line, and anything counting
  // failures reads the crash as a pass.
  const tryEval = async (fn, arg) => {
    for (let i = 0; i < 6; i++) {
      try { return await gal.evaluate(fn, arg); }
      catch (e) {
        if (!/context was destroyed|Execution context/i.test(e.message)) throw e;
        await gal.waitForTimeout(600);
      }
    }
    throw new Error('context kept being destroyed');
  };

  // THE FANDOM PANEL HAS TO BE ASKED FOR. A fresh /recap lands with `_wrScope`
  // on 'you', so `#wr-community` is display:none, the strip has no
  // offsetParent and the renderer correctly declines -- measured, after a
  // first draft of this section assumed the fandom tab was the default and
  // spent a run reporting an empty strip as a failure of the fix.
  await tryEval(() => wrApplyScope('community'));
  await gal.waitForTimeout(2500);

  const race = await tryEval(async () => {
    // READ BY ID AT EVERY USE, never through a held reference.
    const strip = () => document.getElementById('wr-c-cards');
    const caps  = () => [...strip().querySelectorAll('.wr-card-thumb span')]
                          .map(s => s.textContent);

    // HOW MANY CARDS THIS PAYLOAD OFFERS, asked the way openWrappedCard asks
    // it. wrCards() filters on `_wrCardData`, which is MODULE state owned by
    // the modal -- outside a render it is whatever was last restored, very
    // often null, and then wrCards() answers 0 for a payload full of figures.
    // Borrowing it the way the real callers do is the only reading that means
    // anything.
    const offered = (() => {
      const keep = _wrCardData;
      _wrCardData = wrBuildCardData('community');
      const n = wrCards().length;
      _wrCardData = keep;
      return n;
    })();

    // Let the page's own first build settle, so the reset below starts from a
    // finished strip rather than racing the one the observer already started.
    for (let i = 0; i < 40 && caps().length < offered; i++) {
      await new Promise(r => setTimeout(r, 250));
    }
    const first = caps();

    // Back to the state a fresh visit leaves, WITHOUT wrStripInvalidate(),
    // which now re-kicks the renderer itself and would be a third entrant.
    _wrStripDone.community = false;
    strip().innerHTML = '';
    // The two callers, neither awaited -- the shape the observer produces.
    const a = wrRenderCardStrip('community');
    const b = wrRenderCardStrip('community');
    await Promise.all([a, b]);
    await new Promise(r => setTimeout(r, 1500));   // the artwork repaint pass
    return { first, labels: caps(), thumbs: strip().querySelectorAll('.wr-card-thumb').length, cards: offered };
  });

  // THE PRECONDITION, or every check below passes on an empty strip.
  check(race.cards >= 5,
        'the fandom payload offers a gallery to build',
        `${race.cards} cards`);
  check(race.first.length === race.cards,
        'and the page builds it once on its own before anything is forced',
        race.first.join(' · ') || 'nothing drawn');
  check(race.thumbs === race.cards,
        'two concurrent renders still leave one thumbnail per card',
        `${race.thumbs} thumbnails for ${race.cards} cards`);
  // THE DUPLICATE CHECK IS NOT THE COUNT CHECK. A render that appended seven
  // thumbnails of the SAME card would satisfy the count and be just as wrong,
  // and a future fix that truncates the row rather than preventing the second
  // run would pass the count and lose cards.
  check(new Set(race.labels).size === race.labels.length,
        'and no card is drawn twice',
        race.labels.join(' · ') || 'nothing drawn');

  // AND AN INVALIDATE REBUILDS IT. `observe()` on an already-observed element
  // is a documented no-op, so it raises no new intersection event: before
  // this, flipping the sort cleared the strip and nothing put it back until
  // the fan happened to scroll it out of view and in again.
  const after = await tryEval(async () => {
    const strip = () => document.getElementById('wr-c-cards');
    wrStripInvalidate();
    await new Promise(r => setTimeout(r, 2500));
    return {
      thumbs: strip().querySelectorAll('.wr-card-thumb').length,
      labels: [...strip().querySelectorAll('.wr-card-thumb span')].map(s => s.textContent),
    };
  });
  check(after.thumbs === race.cards,
        'and wrStripInvalidate() rebuilds the strip rather than emptying it',
        `${after.thumbs} thumbnails`);
  check(new Set(after.labels).size === after.labels.length,
        'still with no card drawn twice',
        after.labels.join(' · ') || 'nothing drawn');

  await gal.close();
}

// ── §17 · THE RECAP REEL ──────────────────────────────────────────────
//
// Asked for 2027-01-01: "yes build the card reel, fix the android file type
// first".
//
// WHAT THIS CAN AND CANNOT CHECK, said plainly because the gap is the whole
// risk. Playwright's Chromium ships WITHOUT H.264, so neither encoder can
// actually produce an MP4 here -- `VideoEncoder.isConfigSupported` refuses
// every avc1 config and `MediaRecorder.isTypeSupported('video/mp4')` is
// false. A test that waited for a file would therefore pass by measuring the
// webm fallback and say nothing at all about the thing that was asked for.
//
// So what is pinned is the DECISION rather than the output: that every mp4
// type is preferred to every webm one, that the chooser really returns an mp4
// when the browser offers one, that it still falls back when it does not, and
// that a webm result is labelled as unpostable instead of passed off as a
// video that works. The one thing no machine here can settle is whether
// Instagram accepts the file, and that is in CLAUDE.md as a fan's test.
console.log('\n--- 17. the Recap reel');
{
  const reel = await browser.newPage({
    viewport: { width: 430, height: 950 }, timezoneId: 'America/Sao_Paulo',
  });
  await reel.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_vma_guide_seen', '1');
      localStorage.setItem('ltal_reminder_dismissed_v1', '1');
    } catch (e) {}
  });
  await reel.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await reel.waitForTimeout(3500);
  await dismissAutoStory(reel, 'the reel page');

  const R = await reel.evaluate(async () => {
    await openWrappedCard('community');
    await new Promise(r => setTimeout(r, 1500));
    const btn = document.getElementById('wr-reel-btn');
    const shown = !!btn && getComputedStyle(btn).display !== 'none';
    const firstLabel = btn ? btn.textContent : '';

    // THE ORDERING, which is the Android fix on the MediaRecorder path.
    const mimes = WR_REEL_MIMES.slice();
    const lastMp4   = mimes.map((m, i) => m.startsWith('video/mp4')  ? i : -1).reduce((a, b) => Math.max(a, b), -1);
    const firstWebm = mimes.findIndex(m => m.startsWith('video/webm'));

    // AND THAT THE CHOOSER HONOURS IT. A list in the right order is not the
    // same claim as a function that reads it: `find` over a list nothing
    // consults would pass the check above and ship webm.
    const realSupported = MediaRecorder.isTypeSupported;
    MediaRecorder.isTypeSupported = () => true;
    const pickedAll = wrReelMime();
    MediaRecorder.isTypeSupported = (t) => !String(t).startsWith('video/mp4');
    const pickedNoMp4 = wrReelMime();
    MediaRecorder.isTypeSupported = realSupported;

    // THE PAINTER. Sampled at the middle of each card's turn, shrunk to a
    // thumbnail first -- seven full-size data URLs is most of a megabyte
    // crossing into Node for a comparison that only needs them to differ.
    const keep = _wrCardData, keepIdx = _wrCardIdx;
    _wrCardData = wrBuildCardData('community');
    const list = wrCards();
    const p = wrReelPainter(_wrCardData, list);
    const holdF = Math.round(WR_REEL_HOLD_MS / 1000 * WR_REEL_FPS);
    const tiny = document.createElement('canvas');
    tiny.width = 36; tiny.height = 64;
    const tctx = tiny.getContext('2d');
    const sample = (f) => {
      const cv = p.paint(f);
      tctx.clearRect(0, 0, 36, 64);
      tctx.drawImage(cv, 0, 0, 36, 64);
      return tiny.toDataURL('image/png');
    };
    const perCard = list.map((_, i) => sample(i * holdF + Math.floor(holdF / 2)));
    const w = p.canvas.width, h = p.canvas.height;
    const total = p.total;
    const idxAfter = _wrCardIdx;
    _wrCardData = keep; _wrCardIdx = keepIdx;

    closeCard();
    const hiddenAfter = getComputedStyle(document.getElementById('wr-reel-btn')).display === 'none';
    return { shown, firstLabel, mimes, lastMp4, firstWebm, pickedAll, pickedNoMp4,
             cards: list.length, total, holdF, w, h,
             distinct: new Set(perCard).size, idxAfter, keptIdx: keepIdx, hiddenAfter };
  });

  check(R.shown && /video/i.test(R.firstLabel),
        'the Recap card modal offers a video',
        R.firstLabel || 'no button');
  check(R.cards >= 3 && R.total === R.cards * R.holdF,
        'the reel is every card, each with its own turn',
        `${R.cards} cards x ${R.holdF} frames = ${R.total}`);
  // THE CHECK THAT CATCHES A PAINTER THAT NEVER ADVANCES. A reel stuck on
  // card one encodes cleanly, plays, and is wrong -- and every duration and
  // frame-count check in this section passes on it.
  check(R.distinct === R.cards,
        'and every card really appears in it, not just the first',
        `${R.distinct} distinct frames across ${R.cards} segments`);
  check(R.w === 1080 && R.h === 1920,
        'at the story frame the cards are drawn for',
        `${R.w}x${R.h}`);
  // MP4 BEFORE WEBM, the whole of "fix the android file type first". Chrome
  // on Android defaults to webm, and Instagram and TikTok refuse that
  // container outright -- a fan would get a file that saves, plays and
  // cannot be posted, with nothing saying why.
  check(R.firstWebm > R.lastMp4 && R.lastMp4 >= 0,
        'every mp4 type is preferred to every webm one',
        R.mimes.join(' · '));
  check(String(R.pickedAll).startsWith('video/mp4'),
        'and a browser that offers mp4 is given mp4',
        String(R.pickedAll));
  check(String(R.pickedNoMp4).startsWith('video/webm'),
        'while one that does not still gets a file rather than nothing',
        String(R.pickedNoMp4));
  check(R.idxAfter === R.keptIdx,
        'the painter puts the card picker back where it found it',
        `${R.idxAfter} vs ${R.keptIdx}`);
  check(R.hiddenAfter,
        'and closing the card takes the button away again',
        String(R.hiddenAfter));

  // SOURCE, for the two properties no headless browser here can observe.
  {
    const html = await readFile(ROOT + '/index.html', 'utf8');
    const src = html.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    // fastStart is the entire reason the WebCodecs path exists rather than
    // MediaRecorder's own mp4: it writes the moov atom at the FRONT, which is
    // Meta's published requirement and what a fragmented mp4 does not do.
    check(/fastStart:\s*'in-memory'/.test(src),
          'the muxer is asked for a moov-at-the-front mp4, not a fragmented one',
          (src.match(/fastStart:\s*'[^']*'/) || ['absent'])[0]);
    // A blocked CDN, an ad blocker or an offline fan must fall through to
    // MediaRecorder. A loader that rejects would take the button down with it.
    check(/s\.onerror\s*=\s*\(\)\s*=>\s*res\(null\)/.test(src),
          'and a CDN that never answers resolves to null rather than throwing',
          /s\.onerror/.test(src) ? '' : 'no onerror handler at all');
    // PINNED TO AN EXACT VERSION. A range or a tag would let a future
    // publish change what this page loads without a commit here.
    //
    // ASKED OF THE RAW SOURCE, NOT THE COMMENT-STRIPPED COPY, and this failed
    // against correct code before it was: `//` inside `https://` is what the
    // line-comment regex matches, so stripping comments deletes the rest of
    // every URL in the file and this read `absent` for a constant that is
    // plainly there. Anchoring on the declaration is what keeps the raw read
    // honest -- a URL sitting in a comment cannot satisfy it.
    const pin = /const WR_MUXER_SRC\s*=\s*'https:\/\/[^']*mp4-muxer@\d+\.\d+\.\d+\/[^']*'/;
    check(pin.test(html),
          'and the muxer URL names an exact version',
          (html.match(/mp4-muxer@[^/'"]*/) || ['absent'])[0]);
  }

  await reel.close();
}

// ── §18 · BADGES, VOTES AND EVERYTHING ────────────────────────────────
//
// Added 2027-01-01 after the owner went through the gallery card by card and
// found all three absent from BOTH tabs. The figures had been in the payload
// and in the story the whole time; only the fan's own badge and vote counts
// had a card, and only as two tiles on ME IN THE FANDOM.
//
// WHAT MAKES THIS MORE THAN "IS THE CARD THERE". Each one can be offered,
// draw, and be wrong in a way a presence check sails past: BADGES must show
// DAILY STAMPS and never fold in the pre-save badges, which are one per fan
// per release and a different thing entirely; EVERYTHING must carry figures
// that appear on no other card, or it is a second THE NUMBERS; and a figure
// nobody could read has to come out as a dash, because "0 stamps" is a claim
// about the fan the data never made.
console.log('\n--- 18. badges, votes and everything');
{
  const cards = await browser.newPage({
    viewport: { width: 430, height: 950 }, timezoneId: 'America/Sao_Paulo',
  });
  await cards.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_vma_guide_seen', '1');
      localStorage.setItem('ltal_reminder_dismissed_v1', '1');
    } catch (e) {}
  });
  await cards.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await cards.waitForTimeout(3500);
  await dismissAutoStory(cards, 'the new-cards page');

  const C = await cards.evaluate(async () => {
    // EVERY STRING THE CARD DRAWS, through both routes. wrCardTitle and the
    // rank list go to ctx.fillText; the headline figures and the labels go
    // through fillTextFit and wrCardLabel, so intercepting one of the three
    // reads half a card and reports on the other half by omission.
    const cap = async (cardId) => {
      const said = [];
      const cv = document.getElementById('card-canvas');
      const ctx = cv.getContext('2d');
      const rf = ctx.fillText.bind(ctx);
      const rFit = window.fillTextFit, rLab = window.wrCardLabel;
      ctx.fillText = (t, x, y) => { said.push(String(t)); return rf(t, x, y); };
      window.fillTextFit = (c, t, x, y, s, w, f) => { said.push(String(t)); return rFit(c, t, x, y, s, w, f); };
      window.wrCardLabel = (c, t, x, y, s, a, k) => { said.push(String(t)); return rLab(c, t, x, y, s, a, k); };
      try {
        await openWrappedCard('community', cardId);
        await new Promise(r => setTimeout(r, 900));
        return { drew: wrCardCur().id, said };
      } finally {
        ctx.fillText = rf; window.fillTextFit = rFit; window.wrCardLabel = rLab;
        closeCard();
      }
    };

    const keep = _wrCardData;
    _wrCardData = wrBuildCardData('community');
    const offered = wrCards().map(c => c.id);
    // THE GATES, driven rather than read. A card whose `ok` never refuses is
    // a card that draws a frame of dashes for a fan who has none of it.
    const gate = (id, data) => {
      const k2 = _wrCardData; _wrCardData = data;
      const on = wrCards().some(c => c.id === id);
      _wrCardData = k2; return on;
    };
    // DRAWN STRAIGHT, against a payload this fixture cannot produce.
    // MOCK_COMMUNITY's `artists`/`albums` carry the Spotify CATALOGUE shape on
    // purpose, which both chart cards refuse -- so the EVERYTHING card
    // correctly leaves its artist and album lines out here, and checking for
    // them through openWrappedCard asserts something the fixture forbids.
    // §15 is the other half of this: there the catalogue shape must take the
    // cards OFF the picker.
    const capDraw = (cardId, data) => {
      const said = [];
      const cv = document.createElement('canvas');
      cv.width = WR_CARD_W; cv.height = WR_CARD_H;
      const ctx = cv.getContext('2d');
      const rf = ctx.fillText.bind(ctx);
      const rFit = window.fillTextFit, rLab = window.wrCardLabel;
      ctx.fillText = (t, x, y) => { said.push(String(t)); return rf(t, x, y); };
      window.fillTextFit = (c, t, x, y, s, w, f) => { said.push(String(t)); return rFit(c, t, x, y, s, w, f); };
      window.wrCardLabel = (c, t, x, y, s, a, k) => { said.push(String(t)); return rLab(c, t, x, y, s, a, k); };
      const k2 = _wrCardData, ki = _wrCardIdx;
      try {
        _wrCardData = data;
        _wrCardIdx = wrCards().findIndex(c => c.id === cardId);
        drawWrappedCard(cv, data, _cardLogo);
        return { drew: wrCardCur().id, said };
      } finally {
        ctx.fillText = rf; window.fillTextFit = rFit; window.wrCardLabel = rLab;
        _wrCardData = k2; _wrCardIdx = ki;
      }
    };

    const base0 = _wrCardData;
    const noBadges = gate('badges', { ...base0, badges: null });
    const noVotes  = gate('votes',  { ...base0, votes: { total: 0, byAward: [] } });
    // `stamps` null with rows is the real shape for a fan whose scrobbler we
    // could not read -- it must still be offered, and must draw a dash.
    const dashBadges = gate('badges', { ...base0,
      badges: { stamps: null, reason: 'no account linked',
                byTrack: [{ id: 'jump', times: 9, bestMult: 2 }, { id: 'go', times: 4, bestMult: 1 },
                          { id: 'shutdown', times: 2, bestMult: 1 }] } });

    // The chart rows a real fan has: `album`/`name` with streams, which is the
    // scrobble shape the catalogue one is deliberately not.
    const withCharts = capDraw('all', { ...base0,
      albums:  [{ album: 'BORN PINK', artist: 'BLACKPINK', streams: 9000 }],
      artists: [{ name: 'BLACKPINK', streams: 9000 }] });

    return { offered, noBadges, noVotes, dashBadges, withCharts,
             all: await cap('all'), badges: await cap('badges'), votes: await cap('votes') };
  });

  const has = (o, re) => o.said.some(s => re.test(s));

  check(['all', 'badges', 'votes'].every(id => C.offered.includes(id)),
        'all three are offered on the fandom tab',
        C.offered.join(', '));

  // EVERYTHING
  check(C.all.drew === 'all', 'the EVERYTHING card opens on itself', C.all.drew);
  check(has(C.all, /ALL OF IT/), 'and says what it is', C.all.said.slice(0, 3).join(' · '));
  // THE POINT OF THE CARD: three figures that are on no other card in the
  // gallery. Without these it is THE NUMBERS with a different title.
  check(has(C.all, /^STAMPS$/) && has(C.all, /^VOTES$/),
        'and carries stamps and votes, which no other card here shows');
  check(has(C.all, /OG BLINKS/),
        'with the fandom\'s own third tile, not a fan\'s board wins');
  check(C.withCharts.drew === 'all' && has(C.withCharts, /TOP ARTIST/) && has(C.withCharts, /TOP ALBUM/),
        'and names the artist and the album that won, when the charts are there',
        C.withCharts.said.filter(t => /^TOP /.test(t)).join(' · ') || 'neither line drawn');
  // AND LEAVES THEM OUT WHEN THEY ARE NOT. A line reading "TOP ALBUM —" for a
  // fan with no captured history is worse than no line, so the band goes.
  check(!has(C.all, /TOP ALBUM/),
        'and leaves both out entirely for a payload with no charts');
  // THE CAVEAT QUALIFIES THOSE TWO LINES AND NOTHING ELSE. Its first version
  // read "CAMPAIGN SONGS · EVERY BLACKPINK SONG WE SCROBBLED" -- two
  // contradictory scopes on one line, saying neither.
  check(has(C.withCharts, /TOP ARTIST & ALBUM: EVERY BLACKPINK SONG/),
        'and scopes them to everything scrobbled, not to the campaign list');
  check(!has(C.withCharts, /^CAMPAIGN SONGS · EVERY/),
        'and does not claim both scopes in one line');

  // BADGES
  check(C.badges.drew === 'badges', 'the BADGES card opens on itself', C.badges.drew);
  check(has(C.badges, /DAILY STAMPS/),
        'and names them DAILY STAMPS, never just "badges"');
  // A stamp is collected again every day a song is played; a pre-save badge
  // is one per fan per release. One figure covering both means two things.
  check(!has(C.badges, /PRE-?SAVE/i),
        'and keeps the pre-save badges off it entirely');
  check(has(C.badges, /THE GOAL|DAILY GOAL/),
        'and says what earned one, rather than the word "tier"');

  // VOTES
  check(C.votes.drew === 'votes', 'the VOTES card opens on itself', C.votes.drew);
  check(has(C.votes, /OUR VOTES/),
        'titled as a card, not with the story\'s kicker',
        C.votes.said.slice(0, 3).join(' · '));
  check(has(C.votes, /WHERE THEY WENT/),
        'and breaks them down by award');

  // THE GATES
  check(C.noBadges === false, 'no badge data means no badge card');
  check(C.noVotes === false,  'and no votes means no votes card');
  check(C.dashBadges === true,
        'but an unreadable stamp count with rows to show is still offered');

  await cards.close();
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
