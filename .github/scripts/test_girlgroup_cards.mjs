// The Girl Group Race share cards draw, and draw the right shape.
//
// Run: node .github/scripts/test_girlgroup_cards.mjs
//
// Three sections of girlgroups.html can be posted as a picture. They are
// REDRAWN rather than screenshotted, because the page is a dense table whose
// bars and right-hand numbers run off a phone's width — a crop loses exactly
// the part that makes it a race.
//
// What this pins, each of which was wrong at some point while building it:
//
//   · the page is ADMIN-GATED. It reads bu_admin_key from localStorage and
//     only fetches when one is there. Without it nothing loads, every card
//     returns early, and a test that only asked "did the function throw"
//     would call that a pass.
//   · a card must actually PAINT. An overlay that opens over a blank canvas
//     looks like a working feature and posts an empty rectangle.
//   · the height ADAPTS. Three tracks and seven groups are different amounts
//     of content; a fixed height left half the board empty, which reads as
//     missing data rather than as a short list.
//   · the catch-up card has THREE verdicts and only one is a date. A card
//     that only knew how to say "overtakes on DATE" would have to invent one
//     for the two cases that have no date, so all three are driven here.
//   · a post is a picture AND a caption. The caption is COPIED and the sheet
//     gets the FILE ONLY, because Instagram, X and TikTok silently drop the
//     share `text` when a file rides along. Passing both looks right and
//     posts an image with an empty caption box.
//   · the race card's button lives OUTSIDE the block it belongs to (#list),
//     so nothing hid it when the view switched: "Share standings" sat above
//     the Road to 1B board and drew the race card there. A share control in
//     the wrong section is worse than none — it answers a question nobody
//     asked and looks like the section's own summary.
//   · the 1B card SHARES THE BOARD THE READER SELECTED. Group and sort ORDER
//     were honoured all along while the headline number was hardcoded to
//     days-left, so a board put in "Total days" order posted as a days-left
//     ranking that was not in days-left order — the right tracks in the right
//     sequence under the wrong figure, which is why it survived every check
//     that only asked whether the card drew.
//   · the 1B card carries the BOARD's streaming day. The group race comes
//     from kworb and the per-track board does not come from kworb at all, so
//     the two days differ; the card was stamped with the other section's.
//
// The value column is read back by intercepting fillText and keeping only the
// right-aligned 38px strings — the card is a canvas, so there is no other way
// to ask what it says, and a caption-only check passes while the picture is
// wrong (the two are built from the same figures by different code).
//
// Nothing asserts a pixel colour or an exact height: those are design, and a
// test that pins them turns every visual change into a failure. What is
// pinned is that something was drawn, and that the card grew with its rows.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const T = { html:'text/html', js:'text/javascript', css:'text/css', json:'application/json',
            svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', webp:'image/webp' };
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  try {
    const b = await readFile(ROOT + (p === '/' ? '/index.html' : p));
    res.writeHead(200, { 'content-type': T[p.split('.').pop()] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };

const RACE = { asOf: '2026-11-07', groups: [
  { name:'TWICE',       ytd:3280000000, total:13051924359, gain:11200000, spanDays:1, exact:true },
  { name:'BLACKPINK',   ytd:3010000000, total:42310000000, gain:10400000, spanDays:1, exact:true,  gapToAbove:270000000 },
  { name:'ILLIT',       ytd:1420000000, total: 4120000000, daily:4900000,             exact:false, gapToAbove:1590000000 },
  { name:'NewJeans',    ytd:1180000000, total: 9880000000, gain:7600000, spanDays:2,  exact:true,  gapToAbove:240000000 },
  { name:'LE SSERAFIM', ytd: 980000000, total: 6210000000, daily:3300000,             exact:true,  gapToAbove:200000000 },
  { name:'aespa',       ytd: 910000000, total: 7440000000, daily:3100000,             exact:true,  gapToAbove: 70000000 },
  { name:'BABYMONSTER', ytd: 540000000, total: 1980000000, daily:2200000,             exact:true,  gapToAbove:370000000 }]};
const BOARD = { floor:500000000, done:[], tracks: [
  { trackId:'a', name:'Magnetic',  group:'ILLIT',       streams:889906032, toGo:110093968, daysLeft:190, elapsed:580, totalDays:770,  rate:580462, mergedWith:0, stale:false },
  { trackId:'b', name:'Super Shy', group:'NewJeans',    streams:940120000, toGo: 59880000, daysLeft: 96, elapsed:860, totalDays:956,  rate:622000, mergedWith:0, stale:false },
  { trackId:'c', name:'Smart',     group:'LE SSERAFIM', streams:812400000, toGo:187600000, daysLeft:410, elapsed:700, totalDays:1110, rate:457000, mergedWith:4, stale:true }]};

const browser = await chromium.launch();
const pg = await browser.newPage({ viewport:{ width:430, height:950 }, serviceWorkers:'block' });
const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.addInitScript(() => {
  try { localStorage.setItem('bu_admin_key', 'test-key'); } catch {}
  // Stand in for the two APIs the share path uses, and RECORD what they were
  // given. Headless Chromium has neither, so without these the share branch
  // under test is never the one that runs.
  window.__copied = null; window.__shared = null;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: t => { window.__copied = t; return Promise.resolve(); } },
  });
  navigator.canShare = () => true;
  navigator.share = p => {
    window.__shared = { keys: Object.keys(p), files: (p.files || []).map(f => f.name),
                        text: p.text == null ? null : String(p.text) };
    return Promise.resolve();
  };
});
await pg.route('**/api/girlgroups**', r => r.fulfill({ status:200, contentType:'application/json',
  body: JSON.stringify(/view=1b/.test(r.request().url()) ? BOARD : RACE) }));

await pg.goto(base + '/girlgroups.html', { waitUntil:'load' });
await pg.waitForTimeout(2000);

console.log('--- the page loaded behind the gate');
const rows = await pg.evaluate(() => document.querySelectorAll('#list .row').length);
rows === RACE.groups.length
  ? ok('the race list rendered', `${rows} rows`)
  : bad('the race list rendered', `${rows} rows — without data every card returns early and proves nothing`);

// Did anything reach the canvas? Sampled rather than exhaustive: a blank card
// is uniformly the background, a drawn one is not.
const painted = () => pg.evaluate(() => {
  const c = document.getElementById('gc-canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const seen = new Set();
  for (let i = 0; i < d.length; i += 4 * 977) seen.add(`${d[i]},${d[i+1]},${d[i+2]}`);
  return { colours: seen.size, h: c.height, w: c.width };
});
const openCard = async (fn) => {
  const r = await pg.evaluate((f) => {
    try { window[f](); } catch (e) { return 'ERR: ' + e.message; }
    return document.getElementById('gc-ov').classList.contains('on');
  }, fn);
  if (r !== true) return { open:false, why:r };
  const p = await painted();
  // The caption, read through the copy path rather than off an internal — what
  // matters is that the clipboard is what actually receives it.
  const text = await pg.evaluate(() => {
    window.__copied = null;
    try { window.gcCopyText(); } catch (e) { return 'ERR: ' + e.message; }
    return window.__copied;
  });
  await pg.evaluate(() => gcClose());
  return { open:true, text, ...p };
};

console.log('\n--- each card opens, paints, and carries its own caption');
const sizes = {}, texts = {};
// Something only THIS card's numbers could produce. A caption that is merely
// non-empty passes while every card copies the first one built.
const MUST = {
  'Group race':  ['TWICE', 'BLACKPINK', '3.28B'],
  'Road to 1B':  ['Magnetic', 'Super Shy', 'days left'],
  'Catch-up':    ['chasing', '/day'],
};
for (const [fn, label, tab] of [
  ['shareRaceCard',    'Group race',  'race'],
  ['share1BCard',      'Road to 1B',  '1b'],
  ['shareCatchupCard', 'Catch-up',    'race'],
]) {
  await pg.evaluate((v) => { const b = document.querySelector(`.mode[data-view="${v}"]`); if (b) b.click(); }, tab);
  await pg.waitForTimeout(1200);
  const r = await openCard(fn);
  if (!r.open) { bad(`${label} opens`, typeof r.why === 'string' ? r.why : 'overlay never shown'); continue; }
  ok(`${label} opens`);
  r.colours > 6
    ? ok(`  and paints`, `${r.colours} distinct sampled colours, ${r.w}x${r.h}`)
    : bad(`  and paints`, `only ${r.colours} colours — the overlay opened over a blank canvas`);
  sizes[label] = r.h;

  const t = typeof r.text === 'string' && !r.text.startsWith('ERR:') ? r.text : '';
  t ? ok('  and copies a caption', `${t.split('\n').length} lines`)
    : bad('  and copies a caption', typeof r.text === 'string' ? r.text : 'nothing reached the clipboard');
  if (t) {
    texts[label] = t;
    const missing = MUST[label].filter(s => !t.includes(s));
    missing.length === 0
      ? ok('    with this card\'s own numbers in it')
      : bad('    with this card\'s own numbers in it', `missing ${missing.join(', ')}`);
    t.includes('blinksunited.com/girlgroups.html')
      ? ok('    and the link back')
      : bad('    and the link back', 'a screenshot with no source is unattributable');
  }
}

const seen = Object.values(texts);
new Set(seen).size === seen.length
  ? ok('each caption is distinct', `${seen.length} cards`)
  : bad('each caption is distinct', 'two cards copied the same text — _gcText is not being rebuilt');

console.log('\n--- the card grows with its content');
sizes['Group race'] && sizes['Road to 1B'] && sizes['Group race'] > sizes['Road to 1B']
  ? ok('7 groups make a taller card than 3 tracks',
       `${sizes['Group race']}px vs ${sizes['Road to 1B']}px`)
  : bad('7 groups make a taller card than 3 tracks',
        `${sizes['Group race']}px vs ${sizes['Road to 1B']}px — a fixed height leaves the short card half empty`);

console.log('\n--- all three catch-up verdicts, not just the one with a date');
await pg.evaluate(() => { const b = document.querySelector('.mode[data-view="race"]'); if (b) b.click(); });
await pg.waitForTimeout(800);
for (const [ci, ti, label] of [[1, 0, 'overtakes on a date'], [1, 6, 'already ahead'], [6, 1, 'never closes']]) {
  const r = await pg.evaluate(([ci, ti]) => {
    const c = document.getElementById('cu-chaser'), t = document.getElementById('cu-target');
    if (!c.options[ci] || !t.options[ti]) return 'no such option';
    c.value = String(ci); t.value = String(ti);
    c.dispatchEvent(new Event('change')); t.dispatchEvent(new Event('change'));
    try { window.shareCatchupCard(); } catch (e) { return 'ERR: ' + e.message; }
    return document.getElementById('gc-ov').classList.contains('on');
  }, [ci, ti]);
  if (r !== true) { bad(`  ${label}`, typeof r === 'string' ? r : 'overlay never shown'); continue; }
  const p = await painted();
  await pg.evaluate(() => gcClose());
  p.colours > 6 ? ok(`  ${label}`, `${p.w}x${p.h}`)
                : bad(`  ${label}`, 'blank canvas');
}

console.log('\n--- the share sheet gets the file, and only the file');
const sh = await pg.evaluate(async () => {
  const b = document.querySelector('.mode[data-view="race"]'); if (b) b.click();
  window.__copied = null; window.__shared = null;
  try { window.shareRaceCard(); } catch (e) { return 'ERR: ' + e.message; }
  try { await window.gcShare(); } catch (e) { return 'ERR: ' + e.message; }
  try { gcClose(); } catch {}
  return { shared: window.__shared, copied: window.__copied };
});
if (typeof sh === 'string' || !sh.shared) {
  bad('navigator.share was called', typeof sh === 'string' ? sh : 'the share branch never ran');
} else {
  ok('navigator.share was called', sh.shared.files.join(', ') || 'no files');
  sh.shared.files.length === 1
    ? ok('  with the card as a file')
    : bad('  with the card as a file', `${sh.shared.files.length} files`);
  // The whole point. `text` alongside `files` is dropped by Instagram, X and
  // TikTok without a word, so the caption must not be sent that way.
  sh.shared.text === null && !sh.shared.keys.includes('text')
    ? ok('  and NO text riding along with it')
    : bad('  and NO text riding along with it',
          'Instagram, X and TikTok drop share text when a file is present — the caption would vanish');
  sh.copied
    ? ok('  while the caption went to the clipboard instead', `${sh.copied.split('\n').length} lines`)
    : bad('  while the caption went to the clipboard instead',
          'nothing was copied, so the sharer has the picture and no words');
}

console.log('\n--- the share button belongs to the section showing');
// ON SCREEN, not el.hidden. The first version of this check read the property
// back and passed while the button was still painted: `hidden` carries
// display:none from the BROWSER's stylesheet, which any author rule outranks,
// and .gc-share{display:block} outranked it. The attribute was set, the
// property read true, and the button sat there anyway. A visibility test that
// asks the DOM what it was told rather than what it shows cannot see that.
const onScreen = () => pg.evaluate(() => {
  const shown = (id) => {
    const e = document.getElementById(id);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0;
  };
  return { race: shown('gc-race'), b1: shown('gc-1b') };
});
const vis = async (v) => {
  await pg.evaluate((v) => { const b = document.querySelector(`.mode[data-view="${v}"]`); if (b) b.click(); }, v);
  return onScreen();
};
const vRace = await vis('race');
await pg.waitForTimeout(1200);
const v1b = await vis('1b');
await pg.waitForTimeout(1200);
const v1bSettled = await onScreen();
vRace.race === true
  ? ok('Share standings shows on the group race')
  : bad('Share standings shows on the group race', 'the race has rows and no way to post them');
v1bSettled.race === false
  ? ok('  and is gone on Road to 1B')
  : bad('  and is gone on Road to 1B',
        'the race button sits above the 1B board and draws the race card — the wrong section\'s share');
v1b.race === false
  ? ok('  immediately, not after the 1B fetch resolves')
  : bad('  immediately, not after the 1B fetch resolves',
        'it lingers through the load, which is exactly when it gets tapped');
v1bSettled.b1 === true
  ? ok('  and Share board took its place')
  : bad('  and Share board took its place', 'the 1B board has rows and no way to post them');

// Where it took its place matters: under the long "how this is worked out"
// note it is a screen and a half below the tabs, so switching views appears to
// lose the button rather than swap it.
const pos = await pg.evaluate(() => {
  const t = (id) => { const e = document.getElementById(id); return e ? e.getBoundingClientRect().top + scrollY : null; };
  return { btn: t('gc-1b'), body: t('b-body'), note: t('b-note') };
});
pos.btn != null && pos.body != null && pos.btn < pos.body
  ? ok('  directly below the tabs, not under the board')
  : bad('  directly below the tabs, not under the board',
        `button at ${pos.btn}px, board at ${pos.body}px — the race tab puts its button above the content`);

// The invariant the whole bug came down to. Page-wide, because the next
// element given both a display rule and a hidden attribute repeats it.
console.log('\n--- everything marked hidden is actually hidden');
for (const v of ['race', '1b']) {
  await pg.evaluate((v) => { const b = document.querySelector(`.mode[data-view="${v}"]`); if (b) b.click(); }, v);
  await pg.waitForTimeout(1200);
  const leaks = await pg.evaluate(() => [...document.querySelectorAll('[hidden]')]
    .filter(e => getComputedStyle(e).display !== 'none')
    .map(e => e.id || e.className || e.tagName));
  leaks.length === 0
    ? ok(`  ${v} view`)
    : bad(`  ${v} view`, `still painted: ${leaks.join(', ')} — an author display rule outranks the browser's [hidden]`);
}

// ───────────────────────────────────────────────────────────────────────────
// The card is the board the reader selected — not a fixed view of it.
//
// A ten-track board whose leader is a DIFFERENT track under each sort. With
// one leader for all three, a card that ignores the sort entirely still draws
// the expected name and passes.
console.log('\n--- the 1B card shares the board that is selected');
const BOARD2 = { asOf: '2026-11-05', floor: 500000000, done: [], tracks: [
  // name       streams      daysLeft totalDays   rate       leads under
  ['Alpha',     940000000,         90,     1200,  300000],  // soon
  ['Bravo',     910000000,        500,      400,  200000],  // total
  ['Charlie',   870000000,        300,     2000,  900000],  // daily
  ['Delta',     800000000,        620,     2600,  180000],
  ['Echo',      790000000,        700,     2700,  170000],
  ['Foxtrot',   780000000,        800,     2800,  160000],
  ['Golf',      770000000,        900,     2900,  150000],
  ['Hotel',     760000000,       1000,     3000,  140000],
  ['India',     750000000,       1100,     3100,  130000],
  ['Juliet',    740000000,       1200,     3200,  120000],
].map(([name, streams, daysLeft, totalDays, rate], i) => ({
  trackId: 'x' + i, name, group: 'BLACKPINK', streams, toGo: 1e9 - streams,
  daysLeft, elapsed: totalDays - daysLeft, totalDays, rate, mergedWith: 0, stale: false })) };

await pg.unroute('**/api/girlgroups**');
await pg.route('**/api/girlgroups**', r => r.fulfill({ status: 200, contentType: 'application/json',
  body: JSON.stringify(/view=1b/.test(r.request().url()) ? BOARD2 : RACE) }));
// The sort is a per-viewer convenience kept in localStorage, so the reload has
// to start from a known one or this section inherits whatever ran before it.
await pg.evaluate(() => { try { localStorage.removeItem('bu_gg_1b_sort'); localStorage.removeItem('bu_gg_1b_group'); } catch {} });
await pg.reload({ waitUntil: 'load' });
await pg.waitForFunction(() => document.querySelectorAll('#list .row').length > 0, null, { timeout: 60000 });
await pg.evaluate(() => { const b = document.querySelector('.mode[data-view="1b"]'); if (b) b.click(); });
await pg.waitForFunction(() => document.querySelectorAll('#b-body .row').length > 0, null, { timeout: 60000 });

// Read the card back off the canvas. Kept by role rather than by position:
// the value column is the right-aligned 38px bold run, the note the 21px one
// under it, the subtitle the centred 24px lines. Indexing into the draw order
// would break on any change to the frame and say nothing about what moved.
const cardText = (sort) => pg.evaluate((s) => {
  const btn = document.querySelector(`.b-sort[data-sort="${s}"]`);
  if (!btn) return 'no sort button: ' + s;
  btn.click();
  const proto = CanvasRenderingContext2D.prototype, orig = proto.fillText, seen = [];
  proto.fillText = function (t, ...rest) {
    seen.push({ t: String(t), align: this.textAlign, font: this.font });
    return orig.call(this, t, ...rest);
  };
  try { window.share1BCard(); } catch (e) { proto.fillText = orig; return 'ERR: ' + e.message; }
  proto.fillText = orig;
  const pick = (align, font) => seen.filter(x => x.align === align && x.font.includes(font)).map(x => x.t);
  window.__copied = null;
  try { window.gcCopyText(); } catch {}
  try { gcClose(); } catch {}
  // Match on size alone: the canvas re-serialises `font`, so the `400` and
  // `700` written into it read back as `normal` (dropped) and `bold`. A filter
  // spelled the way the source spells it silently matches nothing, and an
  // empty selection fails every check under it for the wrong reason.
  return { values: pick('right', '38px'), notes: pick('right', '21px'),
           subs: pick('center', '24px'), caption: window.__copied };
}, sort);

// The caption is written from the same figures by different code, so its
// expected text is spelled out here rather than derived from the card's —
// deriving one from the other is how two halves drift together.
for (const [sort, leader, value, note, capLead] of [
  ['soon',  'Alpha',   '90d left',      '1,200d total', '90 days left'],
  ['total', 'Bravo',   '400d total',    '500d left',    '400 days total'],
  ['daily', 'Charlie', 'avg +900K/day', '2,000d total', 'avg +900,000/day'],
]) {
  const r = await cardText(sort);
  if (typeof r === 'string') { bad(`${sort}: card drew`, r); continue; }
  // The ranking and the headline have to agree. Checking the figure alone
  // passes on a card that prints the right kind of number against the wrong
  // track; checking the name alone passes on the bug this is here for.
  r.values[0] === value
    ? ok(`${sort}: leads with the figure the board is sorted by`, `${leader} — ${value}`)
    : bad(`${sort}: leads with the figure the board is sorted by`,
          `top row reads "${r.values[0]}", expected "${value}" — a list ranked by one number and headed by another`);
  r.notes[0] === note
    ? ok(`  and carries the board's second figure under it`, note)
    : bad(`  and carries the board's second figure under it`, `reads "${r.notes[0]}", expected "${note}"`);
  const cap = String(r.caption || '');
  const row1 = cap.split('\n').find(l => l.startsWith('1. ')) || '';
  row1.startsWith('1. ' + leader) && row1.includes(' · ' + capLead + ' · ')
    ? ok(`  and the caption leads on the same figure`)
    : bad(`  and the caption leads on the same figure`,
          `the picture and the quotable half of the post disagree — caption row 1: "${row1}"`);
  const sub = r.subs.join(' | ');
  sub.includes('top 8 of 10')
    ? ok(`  and says it is a top 8 of 10`)
    : bad(`  and says it is a top 8 of 10`, `subtitle "${sub}" — eight rows headed ROAD TO 1B read as the whole board`);
  // The board's own day. RACE.asOf is 2026-11-07 and the board's is 11-05;
  // if the card can show either, it must not be showing kworb's.
  sub.includes('as of ' + BOARD2.asOf) && !sub.includes(RACE.asOf)
    ? ok(`  and carries the board's streaming day`, BOARD2.asOf)
    : bad(`  and carries the board's streaming day`,
          `subtitle "${sub}" — the race's day is kworb's and the per-track board does not come from kworb`);
}

if (errs.length) { console.log('\n  page errors: ' + errs.slice(0, 3).join(' | ')); fails += errs.length; }
await browser.close(); server.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll three cards draw.');
process.exit(fails ? 1 : 0);
