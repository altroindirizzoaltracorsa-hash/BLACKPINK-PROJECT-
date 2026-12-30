// The Recap story's WALL, in a real browser.
//
// Run: node .github/scripts/test_wrapped_wall.mjs
//
// WHAT THIS PROTECTS, and why each half fails silently on its own.
//
// "Still feels empty" was said three times about these slides. A richer
// background, then the daily chart at the foot, then that chart enlarged --
// and the verdict on the chart was "it's grey 90% of the time and doesn't
// really bring anything to the page". What fills a BLACKPINK slide is
// sleeves and faces, so the wall tiles the fan's own album art behind the
// words, with a mask clearing the middle so the imagery frames the type.
//
// Four ways it can be wrong while looking fine:
//
//   1. IT SHOWS EVERYWHERE. A wall behind the albums slide or the song
//      collage is artwork behind artwork, and the slide gets harder to read
//      rather than fuller. So "shown on a bare slide" and "faint on an art
//      slide" are checked TOGETHER; either alone passes the other's bug.
//   2. IT IS BUILT FROM NOTHING. Repeat one sleeve forty times and the result
//      is a tiled background that reads as a mistake. Below four distinct
//      images there must be no wall at all.
//   3. THE FALLBACK IS MISSING. A fan who never captured a chart has no
//      albums and no faces, and is exactly the fan with least else on screen.
//      The campaign sleeves every scope carries are what covers them.
//   4. THE LOOP JUMPS. Each column scrolls half its own height, so its tiles
//      have to be listed twice or the restart is a visible snap.
//
// Also: the poster-size figure, which is only ever ADDED, and only to a short
// figure on a slide with nothing else on it -- "12,884,760" already reaches
// both edges at the base size and would be pushed off them.
//
// The API is mocked: this is about the page.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const day = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);

// 40 calendar days from 2026-10-01. Days 12..20 inclusive are ABSENT from the
// series -- not zero-valued, absent, which is how the API really reports a day
// with no rows. So: span 40, play-days 31. Those two numbers being different
// is the whole point of the fixture.
const GAP = new Set([12, 13, 14, 15, 16, 17, 18, 19, 20]);
const SPAN = 40, PLAY_DAYS = SPAN - GAP.size;
const DAILY = [];
for (let i = 0; i < SPAN; i++) {
  if (GAP.has(i)) continue;
  DAILY.push({ day: day(i), plays: i === 30 ? 90000 : 1000 + i });
}

const LOUD = day(30);                 // the one cell "the loudest day" must light
const GOAL_IN = day(5);               // in range, must light
const GOAL_OUT = '2026-07-04';        // before the first day with plays: must light NOTHING

const SONGS = [
  { id: 'jump', plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
  { id: 'go', plays: 30000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
  { id: 'shutdown', plays: 21000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 182.6 },
  { id: 'ddududu', plays: 9000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 78.2 },
];

// Distinct, identifiable tiles. A real URL is never needed: the wall sets
// them as background-image, and what matters is that the page used the URL
// the payload gave it rather than one of its own.
const ART = (n) => `https://img.test/${n}.jpg`;
const ALBUMS = ['BORN PINK', 'DEADLINE', 'THE ALBUM', 'rosie', 'Alter Ego', 'ME']
  .map((album, i) => ({ album, streams: 9000 - i * 500, art: ART('album' + i) }));
const MEMBERS = ['BLACKPINK', 'ROSÉ', 'JISOO', 'LISA', 'JENNIE']
  .map((name, i) => ({ name, streams: 8000 - i * 900, art: ART('face' + i) }));

const MOCK_COMMUNITY = {
  albums: ALBUMS,
  artists: { members: MEMBERS, totals: { all: { complete: 1 } } },
  scope: 'community',
  window: { from: '2026-06-30', to: day(SPAN - 1), daysWithPlays: PLAY_DAYS },
  totalPlays: 1234567,
  fans: 213,
  daily: DAILY,
  busiestDay: { day: LOUD, plays: 90000 },
  songs: SONGS,
  goal: { daysReached: 2, days: [GOAL_OUT, GOAL_IN], bar: 15000, note: '' },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

// THE REAL SHAPE: everything about the fan sits under `you`, and the window
// sits at the top level. Built flat first, which is the obvious guess, and the
// story then had no slides at all -- so this fixture is the thing that showed
// the strip was being handed the community key in the personal story.
const MOCK_PERSONAL = {
  albums: ALBUMS,
  artists: { members: MEMBERS, totals: { all: { complete: 1 } } },
  scope: 'personal',
  window: MOCK_COMMUNITY.window,
  you: {
    plays: 4321,
    daysActive: PLAY_DAYS,
    longestStreak: 12,
    firstDay: DAILY[0].day,
    bestDay: { day: LOUD, plays: 90000 },
    daily: DAILY,
    // A DIFFERENT TOP SONG FROM THE COMMUNITY'S, and `go` is the one the
    // fixture has no preview for. With both stories topping out on `jump`
    // the "no preview, so no button" check passes without ever meeting the
    // case -- it reported "no such slide" and read as green.
    songs: [{ ...SONGS[1], plays: 999999, perDay: 9999 }, ...SONGS.filter((_, i) => i !== 1)],
    shareOfCommunity: 0.0035,
  },
  community: {
    totalPlays: MOCK_COMMUNITY.totalPlays,
    fans: MOCK_COMMUNITY.fans,
    songs: SONGS,
    busiestDay: MOCK_COMMUNITY.busiestDay,
    goal: MOCK_COMMUNITY.goal,
  },
  votes: [], badges: [], leaderboard: { daily: null, weekly: null, periods: 0, byBoard: [], ok: false },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

// NO CAPTURED CHARTS. The fan who has never been read by the capture job: no
// albums, no faces, and the one with least else on their slides. The wall has
// to come from the campaign sleeves instead, which every scope carries.
const NO_CHARTS = { ...MOCK_COMMUNITY, albums: [], artists: null };

// NOTHING TO TILE. Two campaign songs and no charts, so under the floor --
// there must then be no wall at all rather than one image repeated.
const TOO_FEW = { ...NO_CHARTS, songs: SONGS.slice(0, 2) };

const vercel = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8'));
const spaPaths = new Set(vercel.rewrites.map(r => r.source).filter(s => !s.includes(':')));

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  // BEFORE the art branch, which matches on the path alone and would
  // otherwise answer `?preview=` with an art payload -- which is exactly
  // what "no preview exists" looks like from the page.
  // One song has a preview and the rest do not, so "a button appears" and "no
  // button when there is nothing to play" are both real cases in one fixture.
  if (p === '/api/artwork' && new URL('http://x' + req.url).searchParams.get('preview')) {
    const ids = (new URL('http://x' + req.url).searchParams.get('preview') || '').split(',').filter(Boolean);
    const preview = {};
    for (const id of ids) if (id === 'jump') preview[id] = 'https://audio.test/jump.m4a';
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ preview, missing: ids.filter(i => !preview[i]) }));
  }
  if (p === '/api/artwork') {
    const ids = (new URL('http://x' + req.url).searchParams.get('ids') || '').split(',').filter(Boolean);
    // ONE URL PER ID, and they must differ. wrWallArt dedups, so a fixture
    // handing every song the same sleeve puts the fallback below its own
    // floor and reports "no wall" for a reason that is the fixture's.
    const art = {};
    for (const id of ids) art[id] = `https://img.test/track-${id}.jpg`;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ art, missing: [] }));
  }
  if (p === '/api/playlist') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: 'testplaylistid', day: 9, url: 'https://open.spotify.com/playlist/testplaylistid' }));
  }
  if (p === '/api/wrapped') {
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
const ok = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

// serviceWorkers BLOCKED. index.html reloads itself on the service worker's
// controllerchange a second or two after load, which destroys the evaluation
// context mid-check -- the harness then dies with a Node stack and NO 'FAIL'
// line, and anything counting failures reads the crash as a pass.
const browser = await chromium.launch();

// Signed in, for the personal story only. `_wrYouData` is fetched only when
// the page has a user, so without this wrOpenStory('you') returns on its first
// line and section 5 measures a story that never opened -- which reads as
// "the slide does not exist" rather than as "the fixture is signed out".
// Applied per page, never suite-wide: signing the whole suite in would change
// every other section's starting state.
const SIGNED_IN_STUB = () => {
  try {
    localStorage.setItem('bu_tutorial_seen', '1');
    localStorage.setItem('bu_vma_guide_seen', '1');
  } catch (e) {}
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
        getUser: async () => ({ data: { user: { id: 'fixture-uid' } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({}),
        signInWithOtp: async () => ({}),
      },
      from: () => q(),
      rpc: () => q(),
      channel: () => ({ on() { return this; }, subscribe() { return this; } }),
      removeChannel: () => {},
    }),
  };
};

async function openStory(scope, { body = null } = {}) {
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',   // west of UTC: a zone bug shifts every flare by one
    serviceWorkers: 'block',
  });
  if (scope === 'you') await page.addInitScript(SIGNED_IN_STUB);
  await page.addInitScript(() => {
    try { localStorage.setItem('bu_tutorial_seen', '1'); localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges'])); } catch {}
    // AUDIO IS STUBBED AND RECORDS. Headless Chromium has no output device and
    // the fixture's URL is not a real file, so a real <Audio> would reject and
    // the page would correctly stand the preview down -- which looks exactly
    // like the button being broken. What is under test is which URL the page
    // reaches for and whether it pauses, not whether a sound comes out.
    window.__audio = [];
    window.Audio = function (src) {
      const me = { src, volume: 1, paused: true, plays: 0, pauses: 0,
                   play() { this.paused = false; this.plays++; return Promise.resolve(); },
                   pause() { this.paused = true; this.pauses++; } };
      window.__audio.push(me);
      return me;
    };
  });
  // SCOPED TO THE ONE ENDPOINT. A broad page.route('**') aborts the main
  // document too and leaves a near-empty body on which every check but the
  // precondition passes -- a trap this repo has already paid for once. The
  // page's own fetch carries none of our query string, so a thin payload
  // cannot be requested by putting a flag on the page URL.
  if (body) {
    await page.route('**/api/wrapped*', (r) => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(body),
    }));
  }
  await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.wrOpenStory === 'function', null, { timeout: 30000 });
  // Wait for the payload rather than sleeping: the fetch goes through the
  // page's own loader and a fixed wait is the repo's own recorded mistake.
  //
  // READ AS A BARE IDENTIFIER, NOT OFF `window`. These are top-level `let`s in
  // a classic script, so they live in the global LEXICAL scope and are not
  // properties of window -- `window._wrData` is undefined for ever, and the
  // wait times out against a page that loaded perfectly. (The functions are
  // declarations, so those really are on window; the two look alike and are
  // not.)
  await page.waitForFunction(
    (want) => want === 'you'
      ? (typeof _wrYouData !== 'undefined' && !!_wrYouData)
      : (typeof _wrData !== 'undefined' && !!_wrData),
    scope, { timeout: 30000 });
  await page.evaluate((s) => wrOpenStory(s), scope);
  // LET THE PAGE'S OWN AUTO-OPEN FIRE FIRST. The Recap opens the story by
  // itself a second or two after the data lands, and that re-entry restarts
  // at slide 0 -- so a section that drives straight to a slide is quietly
  // reset underneath itself and reads the cover instead. It cost two checks
  // reporting `undefined` for a figure that was rendering perfectly.
  await page.waitForTimeout(2600);
  return page;
}


// Reads the wall's state out of the DOM the reader actually gets.
const readWall = (page) => page.evaluate(() => {
  const el = document.getElementById('wr-s-wall');
  if (!el) return { present: false };
  const cols = [...el.children];
  const tilesOf = (c) => [...c.children].map(i => {
    const m = /url\(["']?(.*?)["']?\)/.exec(getComputedStyle(i).backgroundImage || '');
    return m ? m[1] : '';
  });
  const cs = getComputedStyle(el);
  return {
    present: true,
    cols: cols.length,
    // HALVES COMPARED, not merely counted. A column with an even number of
    // DIFFERENT tiles passes a count check and still snaps on every loop.
    loops: cols.length > 0 && cols.every(c => {
      const t = tilesOf(c), h = t.length / 2;
      return t.length > 0 && t.length % 2 === 0 && t.slice(0, h).join('|') === t.slice(h).join('|');
    }),
    urls: [...new Set(cols.flatMap(tilesOf))].filter(Boolean),
    on: el.classList.contains('on'),
    dim: el.classList.contains('dim'),
    // THE RENDERED OPACITY, not only the class. Rename or delete the rule and
    // every class check below still passes over a wall nobody can see.
    opacity: +cs.opacity,
    masked: (cs.maskImage || cs.webkitMaskImage || 'none') !== 'none',
    kicker: ((typeof _wrSlides !== 'undefined' && _wrSlides[_wrAt]) || {}).kicker || '',
  };
});

const gotoKicker = (page, k) => page.evaluate((kk) => {
  const list = typeof _wrSlides !== 'undefined' ? _wrSlides : [];
  const i = list.findIndex(s => (s.kicker || '').toLowerCase().includes(kk.toLowerCase()));
  if (i < 0) return -1;
  wrStoryShow(i);
  // Slides turn themselves over every 5.2s. wrStoryShow arms that timer, so
  // it is cleared AFTER the call, never before.
  try { clearTimeout(_wrTimer); } catch (e) {}
  return i;
}, k);

// The wall is built by a function with a fetch in it that the opener does not
// await, so every section waits for tiles rather than sleeping.
const settled = (page) => page.waitForFunction(
  () => (document.getElementById('wr-s-wall')?.childElementCount || 0) > 0,
  null, { timeout: 15000 }).catch(() => {});

// ── 1. it is built from the payload's own art ───────────────────────────────
console.log('\n1. the wall tiles the art the payload carries');
{
  const page = await openStory('us');
  await settled(page);
  const w = await readWall(page);
  check(w.present, 'the wall element exists');
  check(w.cols >= 3, 'in columns', `${w.cols}`);
  check(w.urls.some(u => /album\d/.test(u)), 'album covers are in it',
        w.urls.filter(u => /album/.test(u)).length + ' of them');
  check(w.urls.some(u => /face\d/.test(u)), 'and the member faces');
  check(w.urls.length >= 4, 'with enough distinct images to read as a wall', `${w.urls.length}`);
  check(w.loops, 'every column lists its tiles twice, so the scroll loops seamlessly');
  check(w.masked, 'and a mask clears the middle, so the words are not on top of a cover');
  await page.close();
}

// ── 2. shown on a bare slide, faint on one with its own artwork ─────────────
// BOTH, TOGETHER. A wall that is always on fixes the empty slide and buries
// the albums slide; one that is never on is the behaviour being replaced.
// Either check alone passes the other's bug.
console.log('\n2. it fills a bare slide and steps back under an art slide');
{
  const page = await openStory('us');
  await settled(page);

  const bare = await gotoKicker(page, 'we hit the daily goal');
  await page.waitForTimeout(900);
  const b = await readWall(page);
  check(bare >= 0, 'the goal slide exists', `#${bare}`);
  check(b.on && !b.dim, 'a kicker-figure-caption slide gets the full wall');
  check(b.opacity >= 0.2, 'and it is really visible', `opacity ${b.opacity}`);

  const art = await gotoKicker(page, 'the albums we played most');
  await page.waitForTimeout(900);
  const a = await readWall(page);
  check(art >= 0, 'the albums slide exists', `#${art}`);
  check(a.dim && !a.on, 'a slide with its own covers gets the faint one, not the full one');
  check(a.opacity > 0 && a.opacity < b.opacity / 2,
        'faint enough to stay behind them', `${a.opacity} vs ${b.opacity}`);
  await page.close();
}

// ── 3. the fan with no captured charts still gets a wall ───────────────────
console.log('\n3. a fan with no captured charts falls back to the campaign sleeves');
{
  const page = await openStory('us', { body: NO_CHARTS });
  await settled(page);
  const w = await readWall(page);
  check(w.cols >= 3, 'the wall is still built', `${w.cols} columns`);
  check(w.urls.length >= 4, 'from the campaign sleeves', `${w.urls.length} distinct`);
  check(!w.urls.some(u => /album\d|face\d/.test(u)),
        'and not from charts this fan does not have');
  await page.close();
}

// ── 4. too little to tile means no wall, not one image forty times ─────────
console.log('\n4. below the floor it draws nothing');
{
  const page = await openStory('us', { body: TOO_FEW });
  await page.waitForTimeout(2500);
  const w = await readWall(page);
  check(w.cols === 0, 'no columns are built', `${w.cols}`);
  check(!w.on && !w.dim, 'and it is not switched on over an empty element');
  await page.close();
}

// ── 5. the poster figure ───────────────────────────────────────────────────
// Only ADDED, and only where it fits: a long figure already reaches both
// edges, so growing it would push it off them.
console.log('\n5. a short figure on a bare slide is set poster size');
{
  const page = await openStory('us');
  await settled(page);
  const read = () => page.evaluate(() => {
    const el = document.getElementById('wr-s-num');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.textContent, poster: el.classList.contains('poster'),
             px: parseFloat(getComputedStyle(el).fontSize),
             // THE REAL TEST OF "it still fits": not the font size, the box.
             overflows: r.left < -1 || r.right > innerWidth + 1 };
  });

  const at = await gotoKicker(page, 'we hit the daily goal');
  await page.waitForTimeout(500);
  const short = await read();
  check(at >= 0 && !!short, 'the goal slide is showing its figure', `#${at}`);
  check(short?.poster, 'the short one gets it', short?.text);
  check(!short?.overflows, 'and still fits the screen', `${short?.px}px`);

  await gotoKicker(page, 'together we streamed');
  await page.waitForTimeout(500);
  const long = await read();
  check(!long?.poster, 'the long one does not', long?.text);
  check(!long?.overflows, 'and is not pushed off the edges', `${long?.px}px`);
  check(short?.px > long?.px, 'so the short figure is the bigger of the two',
        `${short?.px}px vs ${long?.px}px`);
  await page.close();
}

// ── 6. the preview button ────────────────────────────────────────────
// THE ONE THAT MATTERS IS THE STOP. The story advances itself every 5.2s, so
// audio that outlives its slide plays under the next four and then under the
// Recap behind them, with nothing on screen to stop it -- a reader can only
// fix that by leaving the page.
console.log('\n6. the preview plays on a tap and stops when the slide does');
{
  const page = await openStory('us');
  await settled(page);
  // The button is drawn only once the URL has landed, and the fetch is not
  // awaited by the opener.
  await page.waitForFunction(
    () => typeof _wrPv !== 'undefined' && Object.values(_wrPv).some(Boolean),
    null, { timeout: 15000 }).catch(() => {});

  const songAt = await gotoKicker(page, 'most played of all');
  await page.waitForTimeout(600);
  const btn = await page.evaluate(() => {
    const b = document.querySelector('.wr-s-play');
    return b ? { text: b.textContent.trim(), bars: b.querySelectorAll('.wr-eq i').length } : null;
  });
  check(songAt >= 0, 'the top-song slide exists', `#${songAt}`);
  check(!!btn, 'and carries a play button');
  check(/30/.test(btn?.text || ''), 'that says what it does in words, not a bare glyph', btn?.text);
  check(btn?.bars === 4, 'with the equaliser bars', `${btn?.bars}`);

  if (!btn) {
    bad('cannot test the rest without a button -- stopping this section here');
  } else {
  await page.click('.wr-s-play');
  await page.waitForTimeout(400);
  const playing = await page.evaluate(() => ({
    made: window.__audio.length,
    src: window.__audio.at(-1)?.src,
    plays: window.__audio.at(-1)?.plays,
    paused: window.__audio.at(-1)?.paused,
    lit: !!document.querySelector('.wr-s-play.playing'),
  }));
  check(playing.made === 1, 'tapping it starts one audio', `${playing.made}`);
  check(playing.src === 'https://audio.test/jump.m4a', 'from the URL the API gave', playing.src);
  check(playing.plays === 1 && !playing.paused, 'and it is playing');
  check(playing.lit, 'and the button shows it');

  // Move on. This is the check the whole section is for.
  await page.evaluate(() => wrStoryShow(_wrAt + 1));
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({
    paused: window.__audio.at(-1)?.paused,
    pauses: window.__audio.at(-1)?.pauses,
    lit: !!document.querySelector('.wr-s-play.playing'),
    extra: window.__audio.length,
  }));
  check(after.paused && after.pauses >= 1, 'changing slide stops it');
  check(!after.lit, 'and nothing is left showing as playing');
  check(after.extra === 1, 'and no second audio was created', `${after.extra}`);

  // And closing the story, which hides an element the <Audio> was never in.
  // IT HAS TO BE PLAYING WHEN CLOSE IS CALLED. The first version of this went
  // back to the song slide with wrStoryShow first -- which stops the audio by
  // itself -- so removing the stop from wrCloseStory failed NOTHING. Caught by
  // the mutation, not by review: a check that cannot fail looks like a check.
  await page.evaluate(() => { wrStoryShow(_wrAt - 1); });
  await page.waitForTimeout(200);
  await page.click('.wr-s-play');
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => window.__audio.some(a => !a.paused));
  check(before, 'precondition: something is playing when the story is closed');
  await page.evaluate(() => wrCloseStory());
  const closed = await page.evaluate(() => window.__audio.every(a => a.paused));
  check(closed, 'closing the story leaves nothing playing');
  }

  // A song with no preview must draw NO button: one that answers a tap with
  // silence is worse than none, because the reader cannot tell it from broken.
  const page2 = await openStory('you');
  await settled(page2);
  await page2.waitForTimeout(1200);
  const none = await page2.evaluate(() => {
    const i = (typeof _wrSlides !== 'undefined' ? _wrSlides : [])
      .findIndex(s => s.preview && !(typeof _wrPv !== 'undefined' && _wrPv[s.preview]));
    if (i < 0) return 'no such slide';
    wrStoryShow(i);
    return document.querySelector('.wr-s-play') ? 'drew one anyway' : 'none';
  });
  // REQUIRES THE SLIDE TO EXIST. Accepting 'no such slide' is how this
  // passed while testing nothing.
  check(none === 'none', 'a song with no preview draws no button', String(none));
  await page.close(); await page2.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
