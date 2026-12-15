// The /streams targets: eight of them, in two tiers, built from one list.
//
// Run: node .github/scripts/test_targets.mjs
//
// WHY THIS EXISTS. Until 2026-12-15 the four target cards were hand-written
// markup: each block repeated the same nine element ids with one word changed,
// and the only thing tying a card to the data behind it was that somebody had
// typed the same string nine times. Adding a fifth meant copying a block and
// editing it in nine places, which is the lockstep-editing trap this repo has
// paid for five separate times (see CLAUDE.md on adding a release).
//
// The cards are generated from SPOTIFY_TRACKS now, which removes that failure
// and introduces two new ones, both of which are silent:
//
//   · A TARGET IS NO LONGER NECESSARILY A TRACKED SONG. FLOWER, SOLO, toxic
//     till the end and Rockstar are stream-count targets that earn no badges
//     and move no daily goal. The share-card drawers used to read the badge
//     TRACKS array alone; for these four that returns undefined, which does
//     not throw where it is interpolated -- it prints "undefined" onto the
//     card. And the per-track lists live in three files, so a target can be
//     on the page with no server entry (card reads "Loading…" for ever) or no
//     artwork entry (share card draws a blank sleeve).
//
//   · THE CARDS ARE BUILT AFTER initAnimations() HAS RUN. `.animate-in`
//     starts at opacity 0 and is only ever brought back by that observer, so
//     an element created later is invisible for the life of the page with
//     nothing anywhere reporting it. §4 drives the exact route where that
//     bites, which is NOT the obvious one -- see the note there.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');

let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const page    = readFileSync(ROOT + '/index.html', 'utf8');
const streams = readFileSync(ROOT + '/api/streams.js', 'utf8');
const artwork = readFileSync(ROOT + '/api/artwork.js', 'utf8');

// Figures chosen so a wrong one shows up as a wrong STRING: each target's
// count ends in its own digit run, and the goals differ between tiers.
const COUNTS = {
  jump:     738_214_377, flower:   647_409_739, solo:     811_401_625,
  ttte:     508_487_391, rockstar: 662_321_831, shutdown: 928_796_477,
  ddududu:  906_770_866, go:       116_270_055,
};

const server = createServer(async (req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/api/streams') {
    const out = {};
    for (const [id, total] of Object.entries(COUNTS)) {
      out[id] = {
        total,
        history: Array.from({ length: 8 }, (_, i) => ({ date: `0${i + 6}/12`, streams: 400_000 + i * 1_000 })),
        prev: { total: total - 420_000, date: '14/12' },
      };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(out));
  }
  if (p.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{}');
  }
  const file = (p === '/' || !p.includes('.')) ? '/index.html' : p;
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

const browser = await chromium.launch();

// ── 1. the list itself ────────────────────────────────────────────────────
console.log('\n--- 1. the target list');
const cfg = await (async () => {
  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  // A SCRIPT THAT THREW IS WHY A LATER CHECK SAYS "X is not defined", and
  // without this the harness reports that instead of the actual error, from
  // a line that is not the broken one.
  const pageErrors = [];
  p.on('pageerror', e => pageErrors.push(e.message));
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  // WAITED FOR, NOT SLEPT ON. This was `waitForTimeout(600)` and it raced:
  // the suite died with "SPOTIFY_TRACKS is not defined" from §1, which reads
  // exactly like the page being broken and was the harness being early. It
  // cost a mutation run -- two results were attributed to the change under
  // test and were this.
  await p.waitForFunction(() => typeof SPOTIFY_TRACKS !== 'undefined'
    && typeof TARGET_TIERS !== 'undefined' && typeof TRACKS !== 'undefined', null,
    { timeout: 15000 });
  if (pageErrors.length) console.log(`  (page errors: ${pageErrors.slice(0, 3).join(' | ')})`);
  const out = await p.evaluate(() => ({
    targets: SPOTIFY_TRACKS.map(t => ({
      id: t.id, tier: t.tier, trackId: t.trackId, goal: t.goal,
      title: t.title, artist: t.artist, year: t.year, era: t.era,
    })),
    tiers: TARGET_TIERS.map(t => t.id),
    badgeIds: TRACKS.map(t => t.id),
  }));
  await p.close();
  return out;
})();

check(cfg.targets.length >= 8, 'every target is in one list', `${cfg.targets.length} targets`);
check(cfg.tiers.join(',') === 'primary,secondary', 'in two tiers', cfg.tiers.join(', '));
const byTier = id => cfg.targets.filter(t => t.tier === id).map(t => t.id);
check(byTier('primary').length >= 1 && byTier('secondary').length >= 1,
      'and both tiers have targets in them',
      `primary: ${byTier('primary').join(', ')} | secondary: ${byTier('secondary').join(', ')}`);
// A tier nobody recognises renders NOTHING -- the card is simply absent from
// the page, with no error and no gap, because renderTargetCards walks the
// tiers and asks each for its rows.
const strays = cfg.targets.filter(t => !cfg.tiers.includes(t.tier));
check(strays.length === 0, 'and no target names a tier that does not exist',
      strays.map(t => `${t.id}:${t.tier}`).join(', ') || 'none');
check(new Set(cfg.targets.map(t => t.id)).size === cfg.targets.length,
      'ids are unique', cfg.targets.map(t => t.id).join(','));
// TWO TARGETS ON ONE SPOTIFY ID would make both cards show the same number
// and neither would look wrong.
check(new Set(cfg.targets.map(t => t.trackId)).size === cfg.targets.length,
      'and no two targets point at the same Spotify track');
check(cfg.targets.every(t => /^[A-Za-z0-9]{22}$/.test(t.trackId)),
      'each with a 22-character Spotify id',
      cfg.targets.filter(t => !/^[A-Za-z0-9]{22}$/.test(t.trackId)).map(t => t.id).join(', ') || 'all well-formed');
const missingMeta = cfg.targets.filter(t => !t.title || !t.artist || !t.year || !t.era || !t.goal);
check(missingMeta.length === 0,
      'and the title, artist, year, era and goal the card prints',
      missingMeta.map(t => t.id).join(', ') || 'all complete');

// ── 2. the same target in all three files ─────────────────────────────────
console.log('\n--- 2. the server and the artwork agree with the page');
{
  // Parsed from the files rather than listed here: a hand-written expected
  // list is the same drift one level up.
  const sBlock = streams.slice(streams.indexOf('const TRACKS = {'));
  const sIds = Object.fromEntries([...sBlock.slice(0, sBlock.indexOf('\n};'))
    .matchAll(/^\s{2}([a-z0-9]+):\s*'([A-Za-z0-9]{22})'/gm)].map(m => [m[1], m[2]]));
  const aBlock = artwork.slice(artwork.indexOf('const TRACKS = {'));
  const aIds = Object.fromEntries([...aBlock.slice(0, aBlock.indexOf('\n};'))
    .matchAll(/^\s{2}([a-z0-9]+):\s*\{\s*spotify:\s*'([A-Za-z0-9]{22})'/gm)].map(m => [m[1], m[2]]));

  check(Object.keys(sIds).length >= 8, 'api/streams.js parsed', `${Object.keys(sIds).length} tracks`);
  check(Object.keys(aIds).length >= 20, 'api/artwork.js parsed', `${Object.keys(aIds).length} entries`);

  // NO SERVER ENTRY = a card that says "Loading…" until somebody reloads and
  // sees it still saying "Loading…". The API answers 200 with the id absent.
  const noServer = cfg.targets.filter(t => !sIds[t.id]);
  check(noServer.length === 0, 'every target has a server entry, or its card never fills',
        noServer.map(t => t.id).join(', ') || 'all eight');
  // SAME ID IN BOTH, which the presence check above cannot see: a typo gives
  // the card a real, live, wrong number.
  const mismatched = cfg.targets.filter(t => sIds[t.id] && sIds[t.id] !== t.trackId);
  check(mismatched.length === 0, 'and it is the SAME Spotify track the page links to',
        mismatched.map(t => `${t.id}: page ${t.trackId} vs server ${sIds[t.id]}`).join('; ') || 'all match');
  // NO ARTWORK = a share card with a blank sleeve, which still generates.
  const noArt = cfg.targets.filter(t => !aIds[t.id]);
  check(noArt.length === 0, 'and an artwork entry, or its share card draws an empty sleeve',
        noArt.map(t => t.id).join(', ') || 'all eight');
  const artMismatch = cfg.targets.filter(t => aIds[t.id] && aIds[t.id] !== t.trackId);
  check(artMismatch.length === 0, 'pointing at that same track as well',
        artMismatch.map(t => t.id).join(', ') || 'all match');
}

// ── 3. the cards on the page ──────────────────────────────────────────────
console.log('\n--- 3. the cards');
const dom = await (async () => {
  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });

  await p.waitForTimeout(2200);
  const out = await p.evaluate(() => {
    const host = document.getElementById('targets-host');
    const cards = [...host.querySelectorAll('.song-card')];
    // Every id the fetch loop writes into, per card.
    const PARTS = ['fill', 'count', 'pct', 'increase', 'days', 'stale', 'history', 'ms-history'];
    const paneOf = (c) => c.closest('.tier-pane')?.id.replace('tier-pane-', '') || '';
    return {
      tabs: [...host.querySelectorAll('.tier-tab')].map(b => b.textContent.replace(/\s+/g, ' ').trim()),
      activeTabs: [...host.querySelectorAll('.tier-tab.active')].map(b => b.getAttribute('aria-controls')),
      panes: [...host.querySelectorAll('.tier-pane')].map(x => ({ id: x.id, hidden: x.hidden })),
      grids: host.querySelectorAll('.songs-grid').length,
      n: cards.length,
      paneFor: cards.map(paneOf),
      order: cards.map(c => (c.querySelector('.song-title')?.textContent || '').replace(/\s+/g, ' ').trim()),
      tags: cards.map(c => c.querySelector('.song-tag')?.textContent.trim()),
      numbers: cards.map(c => c.querySelector('.song-number')?.textContent.trim()),
      counts: cards.map(c => c.querySelector('.progress-nums strong')?.textContent.trim()),
      links: cards.map(c => c.querySelector('a.stream-btn')?.getAttribute('href')),
      stat: document.getElementById('stat-active-campaigns')?.textContent.trim(),
      missingIds: SPOTIFY_TRACKS.flatMap(t =>
        PARTS.filter(p => !document.getElementById(`${p}-${t.id}`)).map(p => `${p}-${t.id}`)),
    };
  });
  await p.close();
  return out;
})();

check(dom.n === cfg.targets.length, 'one card per target', `${dom.n} cards`);
check(dom.tabs.length === cfg.tiers.length, 'behind one tab per tier', dom.tabs.join(' | '));
// ONE TIER ON SCREEN. The whole point of the toggle is that eight targets are
// not eight full-height cards of scroll, so exactly one pane may be open.
check(dom.panes.filter(x => !x.hidden).length === 1 && dom.activeTabs.length === 1,
      'with exactly one tier open at a time',
      dom.panes.map(x => `${x.id}${x.hidden ? ' (hidden)' : ' OPEN'}`).join(', '));
check(dom.panes.find(x => !x.hidden)?.id === `tier-pane-${cfg.tiers[0]}`,
      'and the first tier open on arrival', dom.panes.find(x => !x.hidden)?.id);
// EVERY CARD IS BUILT, including the hidden tier's. The fetch loop writes the
// live figures into elements it finds by id, so a card that is not in the DOM
// misses that pass and sits empty until the next one -- a toggle that opens
// onto blanks for minutes. This is why both panes are rendered.
check(dom.grids === cfg.tiers.length, 'both tiers are built, not only the open one',
      `${dom.grids} grids for ${dom.n} cards`);
// ORDER COMES FROM THE LIST. The tiers are rendered in TARGET_TIERS order and
// the cards within one in SPOTIFY_TRACKS order, so reordering the list is how
// the page is reordered -- there is no second ordering to keep in step.
//
// COMPARED WITHOUT WHITESPACE. A card's title carries a <br> where the song
// is wrapped onto two lines, and textContent renders that as nothing at all
// -- "TOXIC TILL<br>THE END" reads back as "TOXIC TILLTHE END". Comparing it
// to the list's "TOXIC TILL THE END" fails on the line break rather than on
// the order, which is this check reporting a fault in itself.
const squash = (x) => (x || '').replace(/\s+/g, '').toUpperCase();
const want = [...byTier('primary'), ...byTier('secondary')]
  .map(id => cfg.targets.find(t => t.id === id).title);
check(JSON.stringify(dom.order.map(squash)) === JSON.stringify(want.map(squash)),
      'in the order the list gives, primary tier first',
      dom.order.join(' · '));
// NUMBERED WITHIN THE TIER, not straight through: with a toggle, numbering
// across both opens the secondary tab at 06, which reads as a page that lost
// its first five cards.
const wantNums = cfg.tiers.flatMap(id => byTier(id).map((_, i) => String(i + 1).padStart(2, '0')));
check(dom.numbers.join(',') === wantNums.join(','),
      'numbered from 01 within each tier', dom.numbers.join(' '));
// AND EACH CARD IS IN ITS OWN TIER'S PANE. Everything above would pass with
// every card piled into one pane.
check(dom.paneFor.join(',') === cfg.targets.map(t => t.tier).join(','),
      'each card sits in its own tier\'s pane', dom.paneFor.join(','));
check(dom.tags.filter(t => /primary/i.test(t)).length === byTier('primary').length &&
      dom.tags.filter(t => /secondary/i.test(t)).length === byTier('secondary').length,
      'each card tagged with its own tier', dom.tags.join(', '));
// THE IDS ARE THE CONTRACT between the markup and the fetch loop. A card
// missing one of these loses that feature silently -- no error, just a figure
// that never appears.
check(dom.missingIds.length === 0,
      'and every element the fetch loop writes into exists',
      dom.missingIds.join(', ') || 'all present for all targets');
check(dom.links.every((h, i) => h === `https://open.spotify.com/track/${cfg.targets[i].trackId}`),
      'each Stream on Spotify button points at its own track',
      dom.links.map(h => (h || '').slice(-22)).join(', '));
// LIVE FIGURES REACH THE GENERATED CARDS. The markup being right says nothing
// about the fetch loop finding it.
check(dom.counts.every(c => /\d{1,3}(,\d{3})+\s*\/\s*\d+/.test(c || '')),
      'and every card shows its live count against its goal',
      dom.counts.join(' | '));
// Counted, not typed. This tile read "3" above four cards for months.
check(dom.stat === String(cfg.targets.length),
      'the Active Campaigns tile counts the list rather than carrying a number',
      `tile says ${dom.stat}, list has ${cfg.targets.length}`);

// ── 4. the cards are actually painted ─────────────────────────────────────
console.log('\n--- 4. the generated cards are visible, not merely present');
{
  // THE ROUTE MATTERS, AND THE OBVIOUS ONE HIDES THIS. showPage('home') calls
  // initAnimations() again, so ANY navigation to the home page observes the
  // cards and they appear -- including arriving via the /soon takeover and
  // pressing "continue". The broken route is a DIRECT load of `/` with the
  // takeover already skipped: routeInitial() leaves the active home page
  // alone, nothing calls showPage, and the parse-time observer ran before
  // these cards existed. Measured first through leaveRecapSoon(), where
  // removing the fix changed nothing at all.
  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await p.goto(base + '/', { waitUntil: 'commit' });
  await p.evaluate(() => { try { sessionStorage.setItem('bu_recap_soon_seen_v1', '1'); } catch (e) {} })
    .catch(() => {});
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  const seen = await p.evaluate(async () => {
    // A reader scrolling past each card, which is what the 0.12 threshold
    // wants: a card taller than the viewport is never 12% visible from one
    // scrollIntoView at the top of the section.
    const open = () => [...document.querySelectorAll('#targets-host .tier-pane:not([hidden]) .song-card')];
    for (const c of open()) {
      c.scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 240));
    }
    await new Promise(r => setTimeout(r, 700));
    const lit = (cards) => cards.filter(c => Number(getComputedStyle(c).opacity) > 0.9).length;
    const first = { n: open().length, painted: lit(open()) };

    // NOW THE OTHER TAB. Its cards were never intersecting -- a hidden pane
    // has no box -- so they are still at opacity 0, and the reader pressing
    // the tab is looking straight at the spot. If showTargetTier does not
    // reveal them outright, the tab opens onto nothing and waits for a scroll
    // that will not come.
    const other = [...document.querySelectorAll('#targets-host .tier-tab')]
      .find(b => !b.classList.contains('active'));
    const otherId = other && other.getAttribute('aria-controls').replace('tier-pane-', '');
    const openId = () => document.querySelector('#targets-host .tier-pane:not([hidden])')?.id
      .replace('tier-pane-', '') || null;
    const before = openId();
    if (otherId) showTargetTier(otherId);
    await new Promise(r => setTimeout(r, 450));
    const second = { id: otherId, n: open().length, painted: lit(open()) };
    return { first, second, before, after: openId(),
             activeTab: document.querySelector('#targets-host .tier-tab.active')
               ?.getAttribute('aria-controls')?.replace('tier-pane-', '') || null,
             openPanes: document.querySelectorAll('#targets-host .tier-pane:not([hidden])').length };
  });
  check(seen.first.n > 0 && seen.first.painted === seen.first.n,
        'every card in the open tier is painted on a direct load, with no showPage to rescue it',
        `${seen.first.painted} of ${seen.first.n} at full opacity`);
  // THE PANE ACTUALLY CHANGED. Everything else here is satisfied by a toggle
  // that does nothing at all: the cards still on screen are the ones that
  // were already painted, so "the open tier is fully painted" stays true and
  // "one pane is open" stays true. Caught by neutering the hidden assignment
  // in showTargetTier and watching the suite pass.
  check(seen.after === seen.second.id && seen.after !== seen.before,
        'pressing the other tab actually opens the other tier',
        `${seen.before} -> ${seen.after} (asked for ${seen.second.id})`);
  check(seen.activeTab === seen.after,
        'and the tab marked active is the one showing', `${seen.activeTab} vs ${seen.after}`);
  check(seen.second.n > 0 && seen.second.painted === seen.second.n,
        'and switching tabs paints the other tier at once, rather than opening onto blanks',
        `${seen.second.id}: ${seen.second.painted} of ${seen.second.n} at full opacity`);
  check(seen.openPanes === 1, 'with still only one tier open after the switch',
        `${seen.openPanes} open`);
  await p.close();
}

// ── 5. a target is not automatically a tracked song ───────────────────────
console.log('\n--- 5. targets and tracked songs stay separate');
{
  // THIS IS THE DECISION, PINNED. The four added on 2026-12-15 are targets
  // only: their streams are counted on /streams and nothing a fan scrobbles
  // of them earns a badge or moves the daily goal. Widening the badge side is
  // six files and a Supabase column, and doing it by accident -- by adding an
  // id to the wrong list -- would quietly change what every fan's daily total
  // means. If this fails because the badge list was widened ON PURPOSE, the
  // Supabase column and the vote-gate sums have to go with it (CLAUDE.md).
  const targetsOnly = cfg.targets.filter(t => !cfg.badgeIds.includes(t.id)).map(t => t.id);
  check(targetsOnly.length > 0,
        'some targets are deliberately not tracked songs', targetsOnly.join(', '));

  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  const meta = await p.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const m = (typeof targetMeta === 'function') ? targetMeta(id) : null;
      out[id] = m ? { title: m.title, era: m.era, year: m.year } : null;
    }
    return out;
  }, targetsOnly);
  // THE SHARE CARD PRINTS THESE. A missing lookup does not throw where the
  // value is interpolated -- it draws the word "undefined" onto the image.
  const broken = targetsOnly.filter(id => !meta[id] || !meta[id].title || !meta[id].era);
  check(broken.length === 0,
        'and the share card can still name them, via the fallback lookup',
        broken.join(', ') || targetsOnly.map(id => `${id}: ${meta[id].title}`).join(' · '));

  // DRAW THE CARD, don't just ask the helper. Reverting renderSongCard to the
  // badge-only lookup failed NOTHING above, because the check called
  // targetMeta() itself -- a test that mirrors the rule cannot detect the
  // caller dropping it. So this captures what actually reaches the canvas.
  const drawn = await p.evaluate(async (id) => {
    const cv = document.getElementById('card-canvas');
    cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    try { renderSongCard(id, null, null); } catch (e) { return { threw: String(e.message) }; }
    return { threw: null, said };
  }, targetsOnly[0]);
  check(!drawn.threw, 'drawing a target-only share card does not throw', drawn.threw || 'drew');
  // "undefined" IS WHAT A MISSING LOOKUP PRINTS. It does not throw where the
  // value is interpolated -- it paints the word onto the image, which is the
  // one failure mode nobody notices until the picture is already posted.
  const undef = (drawn.said || []).filter(t => /undefined/i.test(t));
  check(undef.length === 0, 'and paints no "undefined" where its title or era should be',
        undef.join(' | ') || 'clean');
  const wantTitle = meta[targetsOnly[0]].title;
  check((drawn.said || []).some(t => t.toUpperCase().includes(wantTitle.toUpperCase().split(' ')[0])),
        'and does name the song', (drawn.said || []).slice(0, 6).join(' | '));
  await p.close();

  // AND THE SOURCE, next to the behaviour. The drawers are declared inside
  // the page's one big script and cannot be imported, so without this a file
  // that keeps targetMeta but stops calling it passes every check above.
  for (const fn of ['renderSongCard', 'drawMilestoneCard']) {
    const at = page.indexOf(`function ${fn}(`);
    const body = at < 0 ? '' : page.slice(at, at + 400);
    check(/targetMeta\(/.test(body), `${fn} looks the song up through targetMeta`,
          at < 0 ? 'function not found' : (body.match(/const track\s*=[^;]+/) || [''])[0].trim());
  }
}

// ── 6. the cumulative cards ───────────────────────────────────────────────
console.log('\n--- 6. the combined cards add up');
{
  // A CUMULATIVE FIGURE IS THE ONE THING ON THESE CARDS NOBODY CAN CHECK BY
  // EYE. Summing stream counts is only safe because every target is a
  // distinct recording: Spotify sometimes serves several versions of a song
  // as one merged count, and then every id in that group returns the
  // IDENTICAL figure, so adding them counts the same plays twice. CLAUDE.md
  // records that as `merged_with`, and the Magnetic case where a naive sum
  // reached 1B sixty-four days early.
  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.streamData && typeof targetsCardRows === 'function',
    null, { timeout: 15000 });
  await p.waitForTimeout(400);

  const sums = await p.evaluate(() => {
    const t = (s) => {
      const { rows } = targetsCardRows(s);
      return { n: rows.length, total: rows.reduce((a, r) => a + r.total, 0) };
    };
    return { primary: t('primary'), secondary: t('secondary'), all: t('all') };
  });
  check(sums.all.n === sums.primary.n + sums.secondary.n,
        'the combined card covers every target exactly once',
        `${sums.primary.n} + ${sums.secondary.n} = ${sums.all.n}`);
  // THE INVARIANT. A song counted in both tiers, or dropped from one, shows
  // up here and nowhere else on the page.
  check(sums.all.total === sums.primary.total + sums.secondary.total,
        'and its total is the two tiers added, with nothing double counted',
        `${sums.primary.total} + ${sums.secondary.total} = ${sums.all.total}`);
  check(sums.all.total > 0, 'and the figures reached the card at all', String(sums.all.total));

  // DRAWN, in both formats, for all three scopes.
  const drew = await p.evaluate(() => {
    const out = {};
    for (const scope of ['primary', 'secondary', 'all']) {
      for (const [w, h] of [[1200, 675], [1080, 1080]]) {
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const said = [];
        const ctx = cv.getContext('2d');
        const realFill = ctx.fillText.bind(ctx);
        ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
        // drawTargetsCard reads the live canvas by id for _markCardReady; give
        // it this one instead so the test cannot disturb the open card.
        try { drawTargetsCard(cv, scope); } catch (e) { out[`${scope}-${w}`] = 'THREW: ' + e.message; continue; }
        const d = ctx.getImageData(0, 0, w, h).data;
        let ink = 0;
        for (let i = 0; i < d.length; i += 400) if (d[i] > 45 || d[i+1] > 45 || d[i+2] > 45) ink++;
        out[`${scope}-${w}`] = { ink, said: said.join(' | ') };
      }
    }
    return out;
  });
  const keys = Object.keys(drew);
  check(keys.every(k => typeof drew[k] === 'object'), 'all three draw in both formats',
        keys.filter(k => typeof drew[k] !== 'object').map(k => `${k}: ${drew[k]}`).join('; ') || '6 renders');
  check(keys.every(k => drew[k].ink > 300), 'with a drawn card, not an empty frame',
        keys.map(k => `${k}:${drew[k].ink}`).join(' '));
  // NO "undefined" ON THE CARD. These read title and artist off SPOTIFY_TRACKS,
  // which the target-only songs are the whole reason for.
  const undef = keys.filter(k => /undefined|NaN/i.test(drew[k].said || ''));
  check(undef.length === 0, 'and no "undefined" or NaN painted onto any of them',
        undef.join(', ') || 'clean');
  // THE SCOPE IS NAMED ON THE CARD, or three cards that differ only in their
  // numbers are indistinguishable once they are posted.
  check(/PRIMARY TARGETS/.test(drew['primary-1200'].said) &&
        /SECONDARY TARGETS/.test(drew['secondary-1200'].said) &&
        /ALL TARGETS/.test(drew['all-1200'].said),
        'each card says which tier it is');

  // A MISSING COUNT IS NAMED, NOT ADDED AS ZERO. A target that has not
  // reported would otherwise shorten the total by a whole song, with nothing
  // on the card to say so.
  const gap = await p.evaluate(() => {
    const keep = window.streamData;
    const id = SPOTIFY_TRACKS[1].id;
    window.streamData = { ...keep };
    delete window.streamData[id];
    const { rows, missing } = targetsCardRows('all');
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d'); const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    window.streamData = keep;
    return { missing, dropped: id, counted: rows.filter(r => r.total).length,
             saysSo: said.some(t => /NOT INCLUDED/i.test(t)),
             songLine: said.find(t => /COMBINED SPOTIFY STREAMS/.test(t)) || '',
             goalLine: said.find(t => /% OF /.test(t)) || '' };
  });
  check(gap.missing.length === 1, 'a target with no count is reported as missing',
        gap.missing.join(', '));
  check(gap.saysSo, 'and the card itself says what it left out', String(gap.saysSo));
  // THE DENOMINATOR HAS TO SHRINK WITH IT, which the two checks above do not
  // see: a card that drops a song from the sum but keeps its goal in the
  // target, and still says "8 SONGS", reports a percentage of a total nobody
  // is chasing. Caught by folding the zero rows back into `counted` and
  // watching every other check here pass.
  check(new RegExp(`· ${sums.all.n - 1} SONGS`).test(gap.songLine),
        'and counts only the songs it actually summed',
        gap.songLine || 'no song line drawn');
  const fullGoal = await p.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d'); const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    return said.find(t => /% OF /.test(t)) || '';
  });
  check(gap.goalLine && fullGoal && gap.goalLine !== fullGoal,
        'and measures against the goal of those songs, not of all eight',
        `with all: "${fullGoal}" | with one missing: "${gap.goalLine}"`);

  // TWO TARGETS ON ONE SPOTIFY ID would be the same plays twice. The list
  // test refuses that; this is the runtime half.
  const dup = await p.evaluate(() => {
    const keepId = SPOTIFY_TRACKS[1].trackId;
    SPOTIFY_TRACKS[1].trackId = SPOTIFY_TRACKS[0].trackId;
    const r = targetsCardRows('all');
    SPOTIFY_TRACKS[1].trackId = keepId;
    return r.rows.length;
  });
  check(dup === 0, 'and two targets sharing a track id refuses to sum at all',
        `${dup} rows returned`);
  await p.close();
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
