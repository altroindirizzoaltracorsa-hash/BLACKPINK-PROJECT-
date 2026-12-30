// The Recap story's two ORDERING GAMES, in a real browser.
//
// Run: node .github/scripts/test_wrapped_guess.mjs
//
// Rank the five artists most-played-first; pick which six albums made the top
// six. Both are answered over several taps, which is what makes them fail in
// ways a single-pick quiz never could:
//
//   1. THE OPTIONS ARE THE ANSWER. A seeded shuffle can come back in the order
//      it went in -- 1 in 120 for five -- and because the seed is fixed, when
//      it happens it happens for EVERY reader on every open, for as long as
//      that payload stands. The game then hands over the ranking left to
//      right and nothing anywhere reports it.
//   2. THE ANSWER VANISHES ON A RE-RENDER. wrStoryShow rebuilds the slide from
//      scratch every time it is shown, so stepping back to check something and
//      forward again must restore the badges from state. If the badges are
//      only ever written by the tap handler, the board comes back blank and
//      the reader's work is gone.
//   3. A NAME BREAKS ITS OWN BUTTON. escapeHtml writes an apostrophe as
//      &#39;, the HTML parser turns that back into ' BEFORE the JS in the
//      attribute is parsed, and a handler called with a name would be cut in
//      half. Hence indices -- and hence an apostrophe in the fixture's answer
//      set, so the case is really exercised rather than reasoned about.
//   4. THE SLIDE TIMES OUT MID-ANSWER. A question that auto-advances answers
//      itself on the slowest reader's behalf, every time.
//   5. AN ABANDONED ANSWER IS SCORED. Someone who placed two faces and tapped
//      past did not answer; "you placed 1 of 5 right" marks them on three they
//      never gave.
//
// The API is mocked: this is about the page.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const day = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);
const DAILY = [];
for (let i = 0; i < 20; i++) DAILY.push({ day: day(i), plays: 1000 + i });

const SONGS = [
  { id: 'jump', plays: 900000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 7826.09 },
  { id: 'go', plays: 30000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 260.87 },
  { id: 'shutdown', plays: 21000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 182.6 },
  { id: 'ddududu', plays: 9000, firstDay: '2026-08-13', daysAvailable: 115, perDay: 78.2 },
];

const ART = (n) => `https://img.test/${n}.jpg`;

// FIVE, IN A KNOWN ORDER. This array IS the answer: the reveal slide shows
// members.slice(0,5) and the verdict compares position for position.
const MEMBER_NAMES = ['BLACKPINK', 'ROSÉ', 'JISOO', 'LISA', 'JENNIE'];
const MEMBERS = MEMBER_NAMES.map((name, i) => ({ name, streams: 8000 - i * 900, art: ART('face' + i) }));

// ELEVEN, which is what the live community chart holds after singles are
// dropped -- so the gate (nine) and the ceiling (twelve) are both exercised
// by a realistic number rather than a convenient one.
//
// `Girls' Night` is in the TOP SIX on purpose: the apostrophe has to be on a
// button the test taps and in the answer the verdict compares against, or
// check 3 above passes without meeting its case.
const ALBUM_NAMES = ['BORN PINK', 'DEADLINE', 'THE ALBUM', "Girls' Night", 'rosie',
                     'Alter Ego', 'ME', 'PRESS PLAY', 'SQUARE UP',
                     'Ruby (The Complete Collection)', 'AMORTAGE'];
const ALBUMS = ALBUM_NAMES.map((album, i) => ({ album, streams: 9000 - i * 500, art: ART('album' + i) }));
const TOP6 = ALBUM_NAMES.slice(0, 6);

const MOCK_COMMUNITY = {
  albums: ALBUMS,
  artists: { members: MEMBERS, totals: { all: { complete: 1 } } },
  scope: 'community',
  window: { from: '2026-06-30', to: day(19), daysWithPlays: 20 },
  totalPlays: 1234567,
  fans: 213,
  daily: DAILY,
  busiestDay: { day: day(5), plays: 90000 },
  songs: SONGS,
  goal: { daysReached: 2, days: [day(3), day(5)], bar: 15000, note: '' },
  specialBadges: { list: [] },
  stamps: { list: [] },
};

// TOO FEW ALBUMS FOR A GAME. Eight: one under the floor. The reveal still
// has to be built (it needs three) and must NOT claim a verdict, which is the
// half that would otherwise announce a score for a question nobody was asked.
const FEW_ALBUMS = { ...MOCK_COMMUNITY, albums: ALBUMS.slice(0, 8) };
// TOO FEW MEMBERS TO RANK. Two is a coin flip, so no game -- but two rows is
// still a ranking, so the reveal stays.
const FEW_MEMBERS = {
  ...MOCK_COMMUNITY,
  artists: { members: MEMBERS.slice(0, 2), totals: { all: { complete: 1 } } },
};

const vercel = JSON.parse(await readFile(ROOT + '/vercel.json', 'utf8'));
const spaPaths = new Set(vercel.rewrites.map(r => r.source).filter(s => !s.includes(':')));

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/api/artwork') {
    const q = new URL('http://x' + req.url).searchParams;
    if (q.get('preview')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ preview: {}, missing: [] }));
    }
    const ids = (q.get('ids') || '').split(',').filter(Boolean);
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
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(MOCK_COMMUNITY));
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

// serviceWorkers BLOCKED: index.html reloads itself on controllerchange a
// second or two after load, which destroys the evaluation context mid-check.
// The harness then dies with a Node stack and NO 'FAIL' line, and anything
// counting failures reads the crash as a pass.
const browser = await chromium.launch();

async function openStory({ body = null } = {}) {
  const page = await browser.newPage({
    viewport: { width: 430, height: 950 },
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('bu_tutorial_seen', '1');
      localStorage.setItem('bu_sb_help_seen_pages_v1', JSON.stringify(['home', 'leaderboard', 'badges']));
    } catch {}
  });
  // SCOPED TO THE ONE ENDPOINT. A broad page.route('**') aborts the main
  // document too and leaves a near-empty body on which every check but the
  // precondition passes.
  if (body) {
    await page.route('**/api/wrapped*', (r) => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(body),
    }));
  }
  await page.goto(base + '/recap', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.wrOpenStory === 'function', null, { timeout: 30000 });
  // READ AS A BARE IDENTIFIER, NOT OFF `window`: these are top-level `let`s in
  // a classic script, so they live in the global LEXICAL scope and are not
  // properties of window.
  await page.waitForFunction(() => typeof _wrData !== 'undefined' && !!_wrData, null, { timeout: 30000 });
  await page.evaluate(() => wrOpenStory('community'));
  // LET THE PAGE'S OWN AUTO-OPEN FIRE FIRST. The Recap opens the story by
  // itself a beat after the data lands, and that re-entry restarts at slide 0,
  // so a section that drives straight to a slide is reset underneath itself.
  await page.waitForTimeout(2600);
  return page;
}

// Drive to a slide by its key. `hold` clears the auto-advance so a reveal
// slide cannot move on mid-check -- and is deliberately OPTIONAL, because the
// one thing section 4 measures is whether a question slide sets a timer at
// all, and a helper that always cleared it would destroy its own evidence.
const goto = (page, key, hold = true) => page.evaluate(([k, h]) => {
  const n = _wrSlides.findIndex(s => s.key === k);
  if (n < 0) return -1;
  wrStoryShow(n);
  if (h) clearTimeout(_wrTimer);
  return n;
}, [key, hold]);

const board = (page, cls) => page.evaluate((c) => {
  const opts = [...document.querySelectorAll('#wr-story-stage .' + c)];
  const lock = document.querySelector('#wr-story-stage .wr-s-lock');
  return {
    names: opts.map(b => b.querySelector('b')?.textContent || ''),
    badges: opts.map(b => b.querySelector('i')?.textContent || ''),
    on: opts.map(b => b.classList.contains('on')),
    lockText: lock ? lock.textContent : null,
    lockDisabled: lock ? lock.disabled : null,
  };
}, cls);

const verdict = (page) => page.evaluate(() => {
  const v = document.querySelector('#wr-story-stage .wr-s-verdict');
  return v ? v.textContent.trim() : null;
});

// A SCORE IS NOT A FAILURE. `wrong` paints in --muted, which is the song
// quiz's treatment for "you said JUMP" -- fine for recording an answer, and
// wrong for a result, where it makes 4 out of 6 read as an error message in
// dead grey underneath a brighter caption. Asserted because it is a class
// name: nothing about the rendered text changes if it comes back.
const verdictLit = (page) => page.evaluate(() => {
  const v = document.querySelector('#wr-story-stage .wr-s-verdict');
  if (!v) return null;
  const a = getComputedStyle(v).opacity, c = getComputedStyle(v).color;
  return { wrong: v.classList.contains('wrong'), color: c, opacity: a };
});

// Tap an option by the NAME shown on it, so the test never depends on the
// shuffled order -- which is the thing under test two sections down.
const tap = async (page, cls, name) => {
  const i = (await board(page, cls)).names.indexOf(name);
  if (i < 0) throw new Error(`no ${cls} option named ${name}`);
  await page.locator('#wr-story-stage .' + cls).nth(i).click();
};

console.log('\n1. Both games are built, and neither hands over its answer');
{
  const page = await openStory();
  const keys = await page.evaluate(() => _wrSlides.map(s => s.key || ''));
  const iRank = keys.indexOf('rankartists'), iArt = keys.indexOf('artists');
  const iPick = keys.indexOf('pickalbums'), iAlb = keys.indexOf('albums');
  check(iRank >= 0, 'the ranking question exists', `#${iRank}`);
  check(iPick >= 0, 'the pick question exists', `#${iPick}`);
  // A question AFTER its own answer is not a question.
  check(iRank >= 0 && iArt > iRank, 'the ranking is asked before the artist reveal', `${iRank} < ${iArt}`);
  check(iPick >= 0 && iAlb > iPick, 'the pick is asked before the album reveal', `${iPick} < ${iAlb}`);

  const shown = await page.evaluate(() => ({
    rank: _wrSlides.find(s => s.key === 'rankartists').rank.map(o => o.name),
    pick: _wrSlides.find(s => s.key === 'pickalbums').pick.map(o => o.name),
  }));
  check(shown.rank.length === 5, 'all five faces are offered', shown.rank.length);
  check(shown.rank.join('|') !== MEMBER_NAMES.join('|'),
        'the faces are NOT offered in the answer order', shown.rank.join(' '));
  check(shown.rank.slice().sort().join('|') === MEMBER_NAMES.slice().sort().join('|'),
        'and they are the same five, not a different set');
  check(shown.pick.length === 11, 'every album is offered, up to twelve', shown.pick.length);
  const firstSix = shown.pick.slice(0, 6);
  check(!firstSix.every(n => TOP6.includes(n)),
        'the top six are NOT all in the first six cells', firstSix.join(' '));
  await page.close();
}

console.log('\n2. Ranking: tap in order, take one back, lock in, be scored');
{
  const page = await openStory();
  await goto(page, 'rankartists');
  let b = await board(page, 'wr-s-rankopt');
  check(b.lockDisabled === true && /5 to place/.test(b.lockText || ''),
        'the lock says what is missing and is disabled', b.lockText);
  check(b.badges.every(x => x === ''), 'no badge before anything is tapped');

  // A DELIBERATELY IMPERFECT ANSWER: the first three right, the last two
  // swapped. A fixture that answers perfectly cannot tell "counts positions"
  // from "counts how many names you used".
  for (const n of ['BLACKPINK', 'ROSÉ', 'JISOO', 'JENNIE', 'LISA']) await tap(page, 'wr-s-rankopt', n);
  b = await board(page, 'wr-s-rankopt');
  const pos = Object.fromEntries(b.names.map((n, i) => [n, b.badges[i]]));
  check(pos['BLACKPINK'] === '1' && pos['ROSÉ'] === '2' && pos['JISOO'] === '3'
        && pos['JENNIE'] === '4' && pos['LISA'] === '5',
        'each face carries the number it was tapped at', JSON.stringify(pos));
  check(b.on.every(Boolean), 'and every face reads as placed');
  check(b.lockDisabled === false && /lock it in/i.test(b.lockText || ''),
        'the lock opens once all five are placed', b.lockText);

  // Take one back: it must renumber, not leave a hole.
  await tap(page, 'wr-s-rankopt', 'ROSÉ');
  b = await board(page, 'wr-s-rankopt');
  const pos2 = Object.fromEntries(b.names.map((n, i) => [n, b.badges[i]]));
  check(pos2['ROSÉ'] === '' && pos2['BLACKPINK'] === '1' && pos2['JISOO'] === '2',
        'tapping a placed face takes it back and the rest renumber', JSON.stringify(pos2));
  check(b.lockDisabled === true && /1 to place/.test(b.lockText || ''),
        'and the lock closes again', b.lockText);
  // ROSÉ goes back on the END, not into the gap she left -- so the locked
  // answer is BLACKPINK · JISOO · JENNIE · LISA · ROSÉ, which is NOT the
  // order that was tapped first. Working the score out from the tap sequence
  // instead of from this final order is how the expected value below was
  // wrong on the first run.
  await tap(page, 'wr-s-rankopt', 'ROSÉ');

  await page.locator('#wr-story-stage .wr-s-lock').click();
  await page.evaluate(() => clearTimeout(_wrTimer));
  const key = await page.evaluate(() => _wrSlides[_wrAt].key);
  check(key === 'artists', 'locking in moves to the reveal', key);
  // Against BLACKPINK · ROSÉ · JISOO · LISA · JENNIE, positions 1 and 4 match
  // and three do not. Two is also the number that discriminates: all five
  // NAMES were used, so a verdict counting names would say five, and a
  // verdict counting nothing would say zero.
  check(await verdict(page) === 'You placed 2 of 5 right',
        'and the verdict counts POSITIONS, not names used', await verdict(page));
  check((await verdictLit(page))?.wrong === false,
        'and a partial score is not painted as a failure', (await verdictLit(page))?.color);
  await page.close();
}

console.log('\n3. Picking six, including one whose name carries an apostrophe');
{
  const page = await openStory();
  await goto(page, 'pickalbums');
  let b = await board(page, 'wr-s-pickopt');
  check(b.lockDisabled === true && /6 more to pick/.test(b.lockText || ''),
        'the lock says how many are left', b.lockText);
  check(b.names.includes("Girls' Night"), 'the apostrophe album is on the board');

  // Four right (one of them the apostrophe) and two wrong.
  const picks = ['BORN PINK', 'DEADLINE', "Girls' Night", 'rosie', 'ME', 'SQUARE UP'];
  for (const n of picks) await tap(page, 'wr-s-pickopt', n);
  b = await board(page, 'wr-s-pickopt');
  const chosen = b.names.filter((_, i) => b.on[i]);
  check(chosen.length === 6 && picks.every(n => chosen.includes(n)),
        'all six taps registered, apostrophe included', chosen.join(' · '));
  check(b.lockDisabled === false, 'and the lock opens at exactly six');

  // A SEVENTH TAP MUST DO NOTHING. Silently replacing one of their six would
  // change an answer they had already made.
  const seventh = b.names.find(n => !chosen.includes(n));
  await tap(page, 'wr-s-pickopt', seventh);
  const after = await board(page, 'wr-s-pickopt');
  check(after.on.filter(Boolean).length === 6, 'a seventh tap is refused',
        after.on.filter(Boolean).length);
  check(after.names.filter((_, i) => after.on[i]).join('|') === chosen.join('|'),
        'and it does not displace one of the six');

  // GUARDED. With the six-cap removed the lock is disabled at seven picks and
  // the click times out -- which kills the harness with a Node stack and NO
  // 'FAILURES:' line, so the mutation that broke the cap read as a pass to
  // anything counting failures.
  if (await page.evaluate(() => !document.querySelector('#wr-story-stage .wr-s-lock')?.disabled)) {
    await page.locator('#wr-story-stage .wr-s-lock').click();
  } else {
    bad('the lock is open after six picks', 'still disabled');
    await page.evaluate(() => wrStoryStep(1));
  }
  await page.evaluate(() => clearTimeout(_wrTimer));
  check(await page.evaluate(() => _wrSlides[_wrAt].key) === 'albums', 'locking in moves to the reveal');
  check(await verdict(page) === 'You picked 4 of these 6',
        'and the verdict counts how many were really in the six', await verdict(page));
  check((await verdictLit(page))?.wrong === false,
        'and four out of six is a result, not an error message', (await verdictLit(page))?.color);
  await page.close();
}

console.log('\n4. A question waits: no auto-advance, and the bar holds');
{
  const page = await openStory();
  // hold=false: the timer is left exactly as the page set it, because whether
  // one was set at all is the whole measurement.
  await goto(page, 'rankartists', false);
  const barHold = await page.evaluate(() =>
    [...document.querySelectorAll('.wr-story-bar')][_wrAt]?.classList.contains('hold'));
  check(barHold === true, 'the progress bar holds on the ranking');
  check(/tap them in order/.test(await page.evaluate(() =>
    document.getElementById('wr-story-hint').textContent)), 'and the hint says how to answer');
  await page.waitForTimeout(6200);          // WR_SLIDE_MS is 5200
  check(await page.evaluate(() => _wrSlides[_wrAt].key) === 'rankartists',
        'the ranking is still on screen a second past the slide length');

  await goto(page, 'pickalbums', false);
  check(/pick 6/.test(await page.evaluate(() =>
    document.getElementById('wr-story-hint').textContent)), 'the pick slide says how many');
  await page.waitForTimeout(6200);
  check(await page.evaluate(() => _wrSlides[_wrAt].key) === 'pickalbums',
        'and it does not answer itself either');
  await page.close();
}

console.log('\n5. The answer survives stepping away and back');
{
  const page = await openStory();
  await goto(page, 'rankartists');
  for (const n of ['LISA', 'JENNIE', 'BLACKPINK']) await tap(page, 'wr-s-rankopt', n);
  await page.evaluate(() => { wrStoryStep(-1); clearTimeout(_wrTimer); });
  await page.evaluate(() => { wrStoryStep(1); clearTimeout(_wrTimer); });
  const b = await board(page, 'wr-s-rankopt');
  const pos = Object.fromEntries(b.names.map((n, i) => [n, b.badges[i]]));
  check(pos['LISA'] === '1' && pos['JENNIE'] === '2' && pos['BLACKPINK'] === '3',
        'three placed faces come back numbered after a step away', JSON.stringify(pos));
  check(/2 to place/.test(b.lockText || ''), 'and the lock remembers what is left', b.lockText);

  await goto(page, 'pickalbums');
  for (const n of ['BORN PINK', 'AMORTAGE']) await tap(page, 'wr-s-pickopt', n);
  await page.evaluate(() => { wrStoryStep(-1); clearTimeout(_wrTimer); });
  await page.evaluate(() => { wrStoryStep(1); clearTimeout(_wrTimer); });
  const p = await board(page, 'wr-s-pickopt');
  check(p.names.filter((_, i) => p.on[i]).sort().join('|') === ['AMORTAGE', 'BORN PINK'].join('|'),
        'and two picked sleeves come back chosen', p.names.filter((_, i) => p.on[i]).join(' '));
  await page.close();
}

console.log('\n6. An unanswered or abandoned question is never scored');
{
  const page = await openStory();
  // Walked straight past both.
  await goto(page, 'artists');
  check(await verdict(page) === null, 'skipping the ranking draws no verdict', await verdict(page));
  await goto(page, 'albums');
  check(await verdict(page) === null, 'skipping the pick draws no verdict', await verdict(page));

  // Started and abandoned: two of five, six of... two.
  await goto(page, 'rankartists');
  for (const n of ['LISA', 'JENNIE']) await tap(page, 'wr-s-rankopt', n);
  await goto(page, 'artists');
  check(await verdict(page) === null,
        'a half-placed ranking is a skip, not a score of 0 of 5', await verdict(page));
  await goto(page, 'pickalbums');
  for (const n of ['BORN PINK', 'DEADLINE']) await tap(page, 'wr-s-pickopt', n);
  await goto(page, 'albums');
  check(await verdict(page) === null, 'and so are two picks out of six', await verdict(page));
  await page.close();
}

console.log('\n7. A perfect answer reads as perfect');
{
  const page = await openStory();
  await goto(page, 'rankartists');
  for (const n of MEMBER_NAMES) await tap(page, 'wr-s-rankopt', n);
  await goto(page, 'artists');
  check(await verdict(page) === 'You had them in exactly the right order',
        'all five in place says so', await verdict(page));

  await goto(page, 'pickalbums');
  for (const n of TOP6) await tap(page, 'wr-s-pickopt', n);
  await goto(page, 'albums');
  check(await verdict(page) === 'You called all 6', 'and so does all six', await verdict(page));
  await page.close();
}

console.log('\n8. Below the floor there is no game — and no verdict either');
{
  // EIGHT ALBUMS: the answer is six, so there are two to leave out and
  // nothing to get wrong. The reveal must still be built and must not claim
  // a score for a question that was never put.
  const page = await openStory({ body: FEW_ALBUMS });
  const keys = await page.evaluate(() => _wrSlides.map(s => s.key || ''));
  check(!keys.includes('pickalbums'), 'eight albums is under the floor, so no pick game');
  check(keys.includes('albums'), 'but the album reveal is still there');
  check(await page.evaluate(() => !!_wrSlides.find(s => s.key === 'albums')?.pickVerdict) === false,
        'and it carries no verdict flag to announce a score with');
  await page.close();

  const p2 = await openStory({ body: FEW_MEMBERS });
  const k2 = await p2.evaluate(() => _wrSlides.map(s => s.key || ''));
  check(!k2.includes('rankartists'), 'two members is a coin flip, so no ranking game');
  check(k2.includes('artists'), 'but two rows is still a ranking to show');
  check(await p2.evaluate(() => !!_wrSlides.find(s => s.key === 'artists')?.rankVerdict) === false,
        'and it claims no verdict');
  // THE TOP-STREAMERS SLIDE IS A NAMES SLIDE TOO and was never asked about.
  // Deriving the verdict from the shape rather than from a flag would have it
  // announce a score for a question nobody saw.
  const streamers = await p2.evaluate(() =>
    _wrSlides.filter(s => s.names && !s.rankVerdict).length);
  check(streamers >= 1, 'and other names slides carry no verdict flag', streamers);
  await p2.close();
}

console.log('\n9. The giveaway guards, and what can honestly be claimed for them');
{
  // THE BEHAVIOURAL CHECK HERE CANNOT FAIL TODAY, AND SAYING SO IS THE POINT.
  // Removing either guard failed nothing on the first mutation run, and the
  // reason turned out not to be a weak fixture: wrShuffleSeeded's LCG reaches
  // only 50 of the 120 permutations of five items and the identity is not
  // among them, and 0 of 2,000,000 uniform seeds leave a top six in the first
  // six cells. Both guards are unreachable with the shuffle as it stands.
  //
  // So this section does two different things and keeps them apart:
  //   - it RE-MEASURES that reachability rather than quoting it, so the day
  //     the shuffle is improved (50 of 120 is a fair reason to) this section
  //     reports it instead of going on asserting a fact that has expired;
  //   - it asserts the guards are PRESENT IN SOURCE, which is the only thing
  //     that can catch their removal while they are unreachable. A mirrored
  //     behavioural check cannot detect the loss of a branch it mirrors.
  const page = await openStory();
  const reach = await page.evaluate(() => {
    const perm = (n, seedN) => {
      const a = Array.from({ length: n }, (_, i) => 'x' + i);
      return wrShuffleSeeded(a, 'seed' + seedN).join('|');
    };
    const ident5 = Array.from({ length: 5 }, (_, i) => 'x' + i).join('|');
    const seen = new Set();
    let identityHits = 0;
    for (let t = 0; t < 60000; t++) {
      const p5 = perm(5, t);
      seen.add(p5);
      if (p5 === ident5) identityHits++;
    }
    return { distinct: seen.size, identityHits };
  });
  console.log(`     (measured: ${reach.distinct} of 120 permutations reachable, identity ${reach.identityHits} times)`);
  check(reach.identityHits === 0,
        'the shuffle never returns five items in their own order',
        `${reach.distinct}/120 reachable`);

  // THE SOURCE ASSERTIONS. These are what a mutation can trip.
  const src = (await readFile(ROOT + '/index.html', 'utf8')).replace(/^\s*\/\/.*$/gm, '');
  const rankGuard = /if \(order\.every\(\(o, i\) => o === rankOpts\[i\]\)\) order\.push\(order\.shift\(\)\);/g;
  const pickGuard = /opts\.slice\(0, WR_PICK_N\)\.every\(a => answer\.includes\(a\.album\)\)/g;
  check((src.match(rankGuard) || []).length === 1,
        'the ranking keeps its identity guard, unreachable or not',
        (src.match(rankGuard) || []).length);
  check((src.match(pickGuard) || []).length === 1,
        'and the pick keeps its first-six guard',
        (src.match(pickGuard) || []).length);

  // And the builder really does what the guards are there to ensure, on the
  // live payload -- which passes on the PRNG alone, and is here so that a
  // future shuffle plus a removed guard fails something behavioural too.
  const live = await page.evaluate(() => ({
    rank: _wrSlides.find(s => s.key === 'rankartists').rank.map(o => o.name),
    pick: _wrSlides.find(s => s.key === 'pickalbums').pick.map(o => o.name),
  }));
  check(live.rank.join('|') !== MEMBER_NAMES.join('|'), 'the live ranking is not offered in order');
  check(!live.pick.slice(0, 6).every(n => TOP6.includes(n)), 'and the live top six are not the first six');
  await page.close();
}

console.log('\n10. A names slide nobody was asked about is never scored');
{
  // THE TOP-STREAMERS SLIDE IS A NAMES SLIDE TOO. With exactly five streamers
  // its row count matches the ranking's, so a verdict derived from the SHAPE
  // -- "this slide has names and the reader placed that many" -- would
  // announce a score on it for a question that was never put. Five is the
  // number that makes the shapes collide; the default fixture has none, which
  // is why the flag could be removed without failing anything.
  const page = await openStory({ body: { ...MOCK_COMMUNITY,
    topStreamers: ['ari', 'bo', 'cy', 'dee', 'el'].map((name, i) => ({ name, streams: 500 - i * 10 })) } });
  const keys = await page.evaluate(() => _wrSlides.map(s => s.key || ''));
  check(keys.includes('streamers'), 'the top-streamers slide is in this story');

  await goto(page, 'rankartists');
  for (const n of MEMBER_NAMES) await tap(page, 'wr-s-rankopt', n);
  await goto(page, 'streamers');
  check(await verdict(page) === null,
        'five placed faces score nothing on the streamers slide', await verdict(page));
  // THE OTHER HALF, or the check above passes on a build where no verdict is
  // ever drawn at all.
  await goto(page, 'artists');
  check(await verdict(page) === 'You had them in exactly the right order',
        'while the slide that DID ask still shows the score', await verdict(page));
  await page.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
