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

// SERVICE WORKERS OFF, AND THIS IS NOT TIDINESS. index.html reloads the page
// on the service worker's `controllerchange` -- deliberately, so a fan gets the
// fresh build instead of stale cached JS. In a test that is a navigation
// landing at an unpredictable moment: the context is destroyed under whatever
// evaluate is in flight and the run dies with "Execution context was
// destroyed", having asserted nothing. It hit roughly one run in four, and a
// crashed run prints no FAILURES line at all -- so to anything counting
// failures it reads exactly like a clean pass.
const PAGE_OPTS = { viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' };

const artServed = [];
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
  if (p === '/api/proxy-image' && /spotify_art=/.test(req.url)) {
    artServed.push((req.url.match(/spotify_art=([A-Za-z0-9]+)/) || [])[1]);
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60">' +
                   '<rect width="60" height="60" fill="#c8a0ff"/></svg>');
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
  const p = await browser.newPage(PAGE_OPTS);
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
    tierLabels: Object.fromEntries(TARGET_TIERS.map(t => [t.id, t.label])),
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
  const p = await browser.newPage(PAGE_OPTS);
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
      // compareDocumentPosition works on a hidden pane too, where boxes do not.
      paneOrder: [...host.querySelectorAll('.tier-pane')].map(pane => {
        const sh = pane.querySelector('.tier-share'), gr = pane.querySelector('.songs-grid');
        return { id: pane.id,
                 kids: [...pane.children].map(e => (typeof e.className === 'string' && e.className) || e.tagName),
                 shareFirst: (sh && gr)
                   ? !!(sh.compareDocumentPosition(gr) & Node.DOCUMENT_POSITION_FOLLOWING) : null };
      }),
      n: cards.length,
      paneFor: cards.map(paneOf),
      order: cards.map(c => (c.querySelector('.song-title')?.textContent || '').replace(/\s+/g, ' ').trim()),
      tags: cards.map(c => c.querySelector('.song-tag')?.textContent.trim()),
      numbers: cards.map(c => c.querySelector('.song-number')?.textContent.trim()),
      counts: cards.map(c => c.querySelector('.progress-nums strong')?.textContent.trim()),
      links: cards.map(c => c.querySelector('a.stream-btn')?.getAttribute('href')),
      arts: cards.map(c => c.querySelector('img.song-art')?.getAttribute('src') || null),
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

// THE DOM RENDERS TIER BY TIER AND THE LIST NO LONGER DOES, so every check
// that walks the cards in DOM order has to compare against the TIER-GROUPED
// sequence rather than against the raw array. SPOTIFY_TRACKS became a display
// order on 2026-12-19, when DDU-DU DDU-DU was moved up beside the other
// BLACKPINK songs for the share card while staying a Secondary Target: it is
// now THIRD in the list and SECOND in the secondary pane. Three checks below
// indexed `cfg.targets[i]` by DOM position and failed on correct code --
// pane, sleeve and Spotify link. The order they all mean is this one.
const domTargets = cfg.tiers
  .flatMap(id => byTier(id))
  .map(id => cfg.targets.find(t => t.id === id));
const want = domTargets.map(t => t.title);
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
check(dom.paneFor.join(',') === domTargets.map(t => t.tier).join(','),
      'each card sits in its own tier\'s pane', dom.paneFor.join(','));
// TAGGED WITH ITS OWN TIER, read from the tier's label rather than spelled
// here. The chip used to be a ternary on the id, so renaming the tier left the
// cards chipped "Primary" under a tab reading "1 Billion Project" -- and this
// check, matching /primary/i, passed right through that disagreement.
check(cfg.tiers.every(id => {
        const label = cfg.tierLabels[id];
        return dom.tags.filter(t => t === label).length === byTier(id).length;
      }),
      'each card tagged with its own tier\'s name, as the tab spells it',
      dom.tags.join(', '));
// THE SHARE ROW SITS ABOVE THE CARDS, under the tabs. At eight targets a pane
// is several screens tall, so a share row after the last card is reached only
// by a reader who has already scrolled past everything it would share. This
// checks the ORDER inside the pane, not merely that the buttons exist -- they
// existed at the foot too, which is the arrangement being moved away from.
check(dom.paneOrder.length === cfg.tiers.length &&
      dom.paneOrder.every(o => o.shareFirst === true),
      'the share buttons sit above the cards in every tier, not after them',
      dom.paneOrder.map(o => `${o.id}: ${o.kids.join(' > ')}`).join(' | '));

// THE IDS ARE THE CONTRACT between the markup and the fetch loop. A card
// missing one of these loses that feature silently -- no error, just a figure
// that never appears.
check(dom.missingIds.length === 0,
      'and every element the fetch loop writes into exists',
      dom.missingIds.join(', ') || 'all present for all targets');
// THE COVER IS PER CARD AND CARRIES THAT CARD'S OWN ID. Eight cards each
// showing the same sleeve is worse than none: it reads as a rendering bug on a
// page whose whole job is to tell eight songs apart. Checked against the id,
// not merely that an <img> is present.
check(dom.arts.every(src => src && /spotify_art=/.test(src)),
      'every card carries a cover image',
      dom.arts.filter(a => !a).length ? `${dom.arts.filter(a => !a).length} without one` : 'all eight');
check(dom.arts.every((src, i) => src && src.includes(domTargets[i].trackId)),
      'and it is that song\'s own sleeve, not another target\'s',
      dom.arts.map((a, i) => (a && a.includes(domTargets[i].trackId)) ? null : domTargets[i].id)
              .filter(Boolean).join(', ') || 'all match');
// SAME-ORIGIN, which is the thing that keeps the share card exportable: a
// cross-origin image taints the canvas and toBlob() throws.
check(dom.arts.every(src => src && src.startsWith('/api/')),
      'and is served same-origin, so the canvas stays untainted',
      dom.arts.find(a => a && !a.startsWith('/api/')) || 'all local');

check(dom.links.every((h, i) => h === `https://open.spotify.com/track/${domTargets[i].trackId}`),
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
  const p = await browser.newPage(PAGE_OPTS);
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

// ── 5. a target is wired on the badge side, or on none of it ──────────────
console.log('\n--- 5. every target is wired consistently');
{
  // THIS CHECK USED TO ASSERT THE OPPOSITE, and the change is the point.
  //
  // From 2026-12-15 the four new targets were deliberately targets ONLY --
  // counted on /streams, earning no badge and moving no goal -- and this
  // section pinned that, as a tripwire against widening the badge side by
  // accident. On 2026-12-16 the owner asked for them to count, so the
  // widening happened ON PURPOSE: six files, a Supabase column, and both
  // hand-written sums in the vote-eligibility gate.
  //
  // So the invariant moves to the failure that is actually dangerous, and
  // which bit four separate times during that change: a target wired into
  // SOME of the badge lists and not others. That is silent -- the song shows
  // on the page, a scrobble of it counts in one place and vanishes in
  // another, and no error is raised anywhere. "All or none", per target.
  const wired = cfg.targets.filter(t => cfg.badgeIds.includes(t.id)).map(t => t.id);
  const unwired = cfg.targets.filter(t => !cfg.badgeIds.includes(t.id)).map(t => t.id);
  check(wired.length + unwired.length === cfg.targets.length,
        'every target is either on the badge list or off it',
        `${wired.length} wired, ${unwired.length} target-only`);
  // targetMeta() must resolve EVERY target either way: for a wired one from
  // the badge TRACKS list, for a target-only one from SPOTIFY_TRACKS. The
  // fallback stays even with nothing using it today, because the next target
  // added is target-only on the day it ships.
  const targetsOnly = cfg.targets.map(t => t.id);

  const p = await browser.newPage(PAGE_OPTS);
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
// THE SINGLE SONG'S SHARE CARD NEEDS A SLEEVE TOO, and it resolves one by a
// different route than the page and the combined card do: loadArtwork(), off
// TRACK_ARTWORK and KNOWN_SPOTIFY_IDS. Those hold three hand-added covers and
// one id between them, so the four target-only songs resolved to null and
// their cards drew a blank sleeve. The card still generates, so nothing
// failed -- it was reported by eye, which is the second time this exact gap
// has been found that way.
{
  const art = await (async () => {
    const pg = await browser.newPage(PAGE_OPTS);
    await pg.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await pg.waitForFunction(
      () => window.streamData && typeof loadArtwork === 'function' && typeof SPOTIFY_TRACKS !== 'undefined',
      null, { timeout: 15000 });
    const out = await pg.evaluate(async () => {
      const r = {};
      for (const t of SPOTIFY_TRACKS) r[t.id] = !!(await loadArtwork(t.id));
      return r;
    });
    await pg.close();
    return out;
  })();
  const blank = Object.entries(art).filter(([, ok]) => !ok).map(([id]) => id);
  check(blank.length === 0,
        'loadArtwork resolves a sleeve for every target, share card included',
        blank.join(', ') || `all ${Object.keys(art).length}`);
  // NAMED, because these four are the ones with no entry in either map and so
  // the only ones the fallback is carrying.
  const only = cfg.targets.filter(t => !cfg.badgeIds.includes(t.id)).map(t => t.id);
  const onlyBlank = only.filter(id => art[id] === false);
  check(onlyBlank.length === 0,
        'including the targets that are not tracked songs, which have no map entry',
        onlyBlank.join(', ') || (only.join(', ') || 'none to check'));
}

console.log('\n--- 6. the combined cards add up');
{
  // A CUMULATIVE FIGURE IS THE ONE THING ON THESE CARDS NOBODY CAN CHECK BY
  // EYE. Summing stream counts is only safe because every target is a
  // distinct recording: Spotify sometimes serves several versions of a song
  // as one merged count, and then every id in that group returns the
  // IDENTICAL figure, so adding them counts the same plays twice. CLAUDE.md
  // records that as `merged_with`, and the Magnetic case where a naive sum
  // reached 1B sixty-four days early.
  const p = await browser.newPage(PAGE_OPTS);
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.streamData && typeof targetsCardRows === 'function',
    null, { timeout: 15000 });
  await p.waitForTimeout(400);

  const sums = await p.evaluate(() => {
    const t = (s) => {
      const { rows } = targetsCardRows(s);
      return { ids: rows.map(r => r.id), total: rows.reduce((a, r) => a + r.total, 0) };
    };
    return { primary: t('primary'), secondary: t('secondary'), all: t('all'),
             scopeKeys: Object.keys(TARGET_SCOPES),
             list: SPOTIFY_TRACKS.map(x => ({ id: x.id, tier: x.tier,
                                              pass: x.cardScopes || [] })) };
  });

  // THIS CHECK USED TO READ `all.n === primary.n + secondary.n`, AND THAT
  // STOPPED BEING TRUE ON PURPOSE. A card scope is no longer the same thing
  // as a tier: DDU-DU DDU-DU carries a `cardScopes` pass onto the primary
  // card while staying a Secondary Target on the page, so the two narrow
  // cards now overlap by one song and the old arithmetic fails on correct
  // code. Deleting it would have thrown away a real guard, so it is split
  // into the three things that ARE still true.
  const repeats = (xs) => xs.filter((x, i) => xs.indexOf(x) !== i);

  // 1. THE PAGE'S TIERS STILL PARTITION THE LIST EXACTLY. This is where the
  //    original invariant lives now -- "a song counted in both tiers, or
  //    dropped from one" is a fact about `tier`, and `tier` is what /streams
  //    renders. The guest pass cannot reach it.
  const tiered = sums.list.filter(x => x.tier === 'primary' || x.tier === 'secondary');
  check(tiered.length === sums.list.length,
        'every target sits in exactly one tier',
        sums.list.map(x => `${x.id}:${x.tier}`).join(' '));

  // 2. THE COMBINED CARD COVERS EVERY TARGET EXACTLY ONCE. `all` takes no
  //    passes (its tier is null, so the first clause already admits
  //    everything), which is what keeps one card trustworthy as the whole
  //    picture however many guest passes are handed out.
  check(sums.all.ids.length === sums.list.length && repeats(sums.all.ids).length === 0,
        'and the combined card lists every target exactly once',
        `${sums.all.ids.length} of ${sums.list.length}` +
        (repeats(sums.all.ids).length ? ` — repeated: ${repeats(sums.all.ids).join(', ')}` : ''));

  // 3. EVERY OVERLAP IS DECLARED. Without this a stray `cardScopes` -- or a
  //    filter that quietly stopped honouring `tier` -- would put songs on
  //    cards nobody chose, and the check above could not see it because `all`
  //    would still be correct. So each narrow card is compared against its
  //    tier PLUS exactly the passes written down for it.
  for (const scope of ['primary', 'secondary']) {
    const want = sums.list.filter(x => x.tier === scope || x.pass.includes(scope))
                          .map(x => x.id);
    check(JSON.stringify(sums[scope].ids) === JSON.stringify(want),
          `the ${scope} card is its tier plus exactly the declared passes`,
          `${sums[scope].ids.join(', ')}  [want ${want.join(', ')}]`);
  }

  // A PASS NAMING A SCOPE THAT DOES NOT EXIST DOES NOTHING, SILENTLY -- the
  // filter just never matches, the song keeps its tier, and the card looks
  // exactly as it did before anyone edited anything. A typo in a free-text
  // key failing invisibly is a fault this repo has paid for more than once.
  const badPass = sums.list.flatMap(x => x.pass.filter(s => !sums.scopeKeys.includes(s))
                                              .map(s => `${x.id}→${s}`));
  check(badPass.length === 0,
        'and no cardScopes pass names a scope that does not exist',
        badPass.length ? badPass.join(', ') : sums.scopeKeys.join(', '));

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
  // numbers are indistinguishable once they are posted. Read from the page's
  // own TARGET_SCOPES rather than spelled here: the names are editable copy
  // ("Primary Targets" became "1 Billion Project" on 2026-12-15), and a test
  // that hardcodes them fails on a rename instead of on a defect.
  const scopeNames = await p.evaluate(() =>
    Object.fromEntries(Object.entries(TARGET_SCOPES).map(([k, v]) => [k, v.label.toUpperCase()])));
  const unnamed = ['primary', 'secondary', 'all']
    .filter(k => !drew[`${k}-1200`].said?.includes(scopeNames[k]));
  check(unnamed.length === 0, 'each card says which tier it is',
        unnamed.length ? unnamed.map(k => `${k} missing "${scopeNames[k]}"`).join(', ')
                       : Object.values(scopeNames).join(' | '));
  // AND THE THREE NAMES ARE DISTINCT, which is the property that actually
  // matters: two scopes sharing a heading is the failure this guards against.
  check(new Set(Object.values(scopeNames)).size === Object.keys(scopeNames).length,
        'and no two scopes share a name', Object.values(scopeNames).join(' | '));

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
             songLine: said.find(t => /COMBINED (SPOTIFY )?STREAMS/.test(t)) || '',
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
  // THE CAPTION IS NOW CONDITIONAL, so the guarantee is stated as a rule
  // rather than as a fixed string: the card may only claim a song count when
  // that count DIFFERS from the rows it drew, and the claim has to be right.
  // The subtitle was removed on 2026-12-16 ("remove the combined streams,
  // make all font bigger") and a card that says nothing cannot say anything
  // false -- what still has to hold is that the missing song is disclosed,
  // which the NOT INCLUDED check above carries.
  check(gap.songLine === '' || new RegExp(`· ${sums.all.n - 1} SONGS? OF`).test(gap.songLine),
        'and never claims to have summed more songs than it did',
        gap.songLine || 'no song line drawn');
  // THE GOAL LINE AND ITS PERCENTAGE ARE GONE TOO (2026-12-16, "obviously %
  // must be gone too"). This used to check that the percentage's DENOMINATOR
  // shrank when a song dropped out of the sum -- a real hazard while a
  // combined figure existed, and moot once none does. Inverted rather than
  // deleted, because the hazard comes back the moment anyone reinstates a
  // percentage: a combined total and a share of a combined goal ARE the
  // combined streams, however they are worded.
  check(!gap.goalLine,
        'and no percentage of a combined goal is drawn when a song is missing',
        gap.goalLine || 'none drawn');

  // ── there is no combined-day headline any more ───────────────────────────
  // THIS SECTION USED TO PIN THE OPPOSITE and is rewritten rather than deleted,
  // because the invariants underneath it are still the ones worth having. The
  // team asked twice for "the combined streams" to go (2026-12-16) and the
  // owner confirmed; what replaced it is the per-song day column.
  //
  // The risk the old checks guarded against has INVERTED: it used to be a card
  // summing the wrong subset of rows into one big number, and it is now a card
  // quietly bringing that number back -- a combined figure on a card whose
  // columns are per song reads as a seventh song.
  const day = await p.evaluate(() => {
    const read = (scope) => {
      const { rows } = targetsCardRows(scope);
      const withDay = rows.filter(r => r.total > 0 && r.daily != null);
      const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
      const ctx = cv.getContext('2d'); const said = [];
      const realFill = ctx.fillText.bind(ctx);
      ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
      drawTargetsCard(cv, scope);
      return {
        rows: rows.length,
        withDay: withDay.length,
        daily: withDay.reduce((a, r) => a + r.daily, 0),
        withDayFigures: withDay.map(r => r.daily.toLocaleString('en-US')),
        gain: withDay.reduce((a, r) => a + (r.gain || 0), 0),
        total: rows.reduce((a, r) => a + r.total, 0),
        // DAY TOTALS SPLIT BY THE TRACK'S OWN TIER, not by which card it was
        // drawn on. Those were the same thing until a `cardScopes` pass let
        // one song onto a card that is not its tier, and the invariant below
        // needs the half that did not change.
        byTier: withDay.reduce((a, r) => {
          const tier = SPOTIFY_TRACKS.find(x => x.id === r.id)?.tier;
          a[tier] = (a[tier] || 0) + r.daily; return a;
        }, {}),
        said,
      };
    };
    return { primary: read('primary'), secondary: read('secondary'), all: read('all'),
             fmt: formatFull(0).length };
  });
  const fmt = (n) => n.toLocaleString('en-US');

  check(day.all.withDay > 0, 'the mock gives every target a day, so these mean something',
        `${day.all.withDay} of ${day.all.rows}`);
  // THE HEADLINE. Painted as its own string, so a card showing the cumulative
  // total in that slot fails here rather than looking merely large.
  // THE COMBINED DAY IS NOT DRAWN. Asserted against the exact string the sum
  // would format to, so a card that reinstates it fails here even if it is
  // styled as something other than a headline. The mock's songs have distinct
  // day figures, so this cannot collide with a per-song one by accident --
  // checked rather than assumed, next line.
  check(!day.all.withDayFigures.includes(fmt(day.all.daily)),
        'no per-song figure happens to equal the combined day, so the next check means something',
        `combined ${fmt(day.all.daily)} vs rows ${day.all.withDayFigures.slice(0, 3).join(' ')}`);
  check(!day.all.said.includes(fmt(day.all.daily)),
        'the combined day figure is NOT on the card -- the team asked for it to go',
        `found ${fmt(day.all.daily)} at index ${day.all.said.indexOf(fmt(day.all.daily))}`);
  // THE SAME INVARIANT AS THE TOTAL, one axis over, and REWRITTEN FOR THE
  // SAME REASON. It used to read `all.daily === primary.daily +
  // secondary.daily`, which held only while a card and a tier were the same
  // set. DDU-DU DDU-DU's `cardScopes` pass puts it on the primary card while
  // its tier stays secondary, so the two cards now overlap by one song and
  // adding them double counts that song's day -- on correct code.
  //
  // Asked of the TIERS instead, on the one card that takes no passes, it is
  // the original property again: every target's day lands in exactly one
  // tier, so a song counted twice or dropped still shows up here.
  check(day.all.daily === (day.all.byTier.primary || 0) + (day.all.byTier.secondary || 0),
        "and the day adds up across the tiers, same as the total does",
        `${day.all.byTier.primary || 0} + ${day.all.byTier.secondary || 0} = ${day.all.daily}`);
  // AND EACH NARROW CARD'S DAY IS ITS OWN ROWS. The check above lives
  // entirely on the `all` card, so without this one a primary card that drew
  // the wrong subset would pass everything: `all` would still be right.
  for (const scope of ['primary', 'secondary']) {
    check(day[scope].daily > 0 && day[scope].daily <= day.all.daily,
          `the ${scope} card's day is a real subset of the combined day`,
          `${day[scope].daily} of ${day.all.daily} over ${day[scope].rows} row(s)`);
  }
  // NOTHING ON THE CARD SUMS THE ROWS ANY MORE -- not the day, not the
  // cumulative total, not a percentage of a combined goal. Three separate
  // strings to catch, because the combined figure has now come back twice in
  // a different costume: first as a headline, then as "N  ·  72.74% OF 6B".
  check(!day.all.said.includes(fmt(day.all.total)),
        'and the cumulative total is not drawn either',
        `found ${fmt(day.all.total)} at index ${day.all.said.indexOf(fmt(day.all.total))}`);
  check(!day.all.said.some(t => /% OF /.test(t)),
        'and no percentage of a combined goal is drawn',
        day.all.said.find(t => /% OF /.test(t)) || 'none drawn');
  // THE MOVEMENT, per song and combined. A gain of zero is legitimate, so the
  // mock is asserted to actually move first -- otherwise this passes on a card
  // that draws no gains at all.
  check(day.all.gain !== 0, 'the mock moves day on day, so a gain can be seen',
        String(day.all.gain));
  check(day.all.said.some(t => /^[+−]\d/.test(t)),
        "and each song's movement is drawn beside its day",
        day.all.said.filter(t => /^[+−]\d/.test(t)).slice(0, 3).join(' ') || 'none drawn');
  // ...AND THE COMBINED MOVEMENT WENT WITH THE COMBINED FIGURE. A card drawing
  // "vs the day before" with no headline above it is a caption pointing at
  // nothing, which is the failure mode CLAUDE.md records as a dangling "which".
  check(!day.all.said.some(t => /vs the day before/.test(t)),
        'and the combined movement went with it rather than being left dangling',
        day.all.said.find(t => /vs the day before/.test(t)) || 'none drawn');

  // A SONG WITH A TOTAL BUT NO CONFIRMED DAY IS NOT IN THE DAY'S SUM, and the
  // headline's song count has to shrink with it. Every song in the mock has a
  // day, so without this fixture a card that summed the day over ALL counted
  // songs would pass every check above -- a null contributes 0 to the sum, so
  // only the COUNT gives it away, and only when a song is missing one.
  const noDay = await p.evaluate(() => {
    const keep = window.streamData;
    const id = SPOTIFY_TRACKS[2].id;
    window.streamData = { ...keep, [id]: { ...keep[id], daily: null, dailyChange: null } };
    const { rows } = targetsCardRows('all');
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d'); const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    window.streamData = keep;
    const r = rows.find(x => x.id === id);
    return { id, stillCounted: r && r.total > 0, said,
             label: said.find(t => /DAY FIGURES FOR /.test(t)) || '' };
  });
  check(noDay.stillCounted, 'the song with no day still has an all-time total',
        `${noDay.id}: ${noDay.stillCounted}`);
  // THIS ONE IS NOT OPTIONAL AND THE DISCLOSURE MUST REAPPEAR -- it is the one
  // thing the removed headline did that nothing else does. With no combined
  // figure there is no total for an absent day to understate, but the per-day
  // COLUMN is still short a song, and a reader adding that column up comes out
  // low with nothing saying why. It now has its own line under the goal bar.
  check(new RegExp(`DAY FIGURES FOR ${day.all.withDay - 1} OF `).test(noDay.label),
        'and the card says so when the day column is short a song',
        noDay.label || 'no disclosure drawn');
  // AND IT IS DRAWN ONLY WHEN TRUE. A line that is always there says nothing;
  // this is what stops the fix being "print the caveat unconditionally".
  check(!day.all.said.some(t => /DAY FIGURES FOR /.test(t)),
        'and does not say it when every song reported a day',
        day.all.said.find(t => /DAY FIGURES FOR /.test(t)) || 'not drawn');
  check(noDay.said.some(t => /no day yet/.test(t)),
        'and its row says so rather than printing a zero',
        noDay.said.filter(t => /no day/.test(t)).join(' ') || 'nothing drawn');

  // ── the two projection columns say what they are ────────────────────────
  // "NEXT 50M" was shipped and the owner could not read it: "next to 50m what
  // the hell does it mean". The header says neither DAYS nor WHICH 50 million,
  // and a column whose meaning has to be guessed is worse than one more line
  // of small type. These pin the replacement rather than the old string, so
  // the wording can change and the GUARANTEE cannot: both columns are labelled
  // in a way that pairs them, and the card states the unit and the pace.
  const legend = await p.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d'); const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    return said;
  });
  check(legend.some(t => /^TO 1B$/.test(t)) && legend.some(t => /^TO \+\d+[MB]$/.test(t)),
        'the two projection columns are headed so they read as the same kind of figure',
        legend.filter(t => /^TO /.test(t)).join(' | ') || 'no TO headers');
  check(!legend.some(t => /^NEXT \d+[MB]$/.test(t)),
        'and the unreadable "NEXT 50M" header is gone',
        legend.find(t => /^NEXT /.test(t)) || 'gone');
  // THE UNIT. Both columns print bare numbers with a letter stuck on ("26d",
  // "3.8y"); nothing on the card said they were days until this line.
  check(legend.some(t => /\bDAYS\b/i.test(t) && /PACE/i.test(t)),
        'and the card says they are days, and at what pace',
        legend.find(t => /\bDAYS\b/i.test(t)) || 'no legend drawn');
  // THE PACE IS SEVEN DAYS AND THE LEGEND MUST NOT CLAIM OTHERWISE. The whole
  // reason this column is trustworthy is that it does not come from yesterday.
  check(legend.some(t => /7 DAYS/.test(t)),
        'and names the seven-day window rather than leaving "pace" to mean anything',
        legend.find(t => /PACE/i.test(t)) || 'no pace line');
  // AND THE LEGEND EXPLAINS THE MILESTONE, which is the half the header cannot
  // carry: +50M is the next 50-million mark for THAT song, not a shared target.
  check(legend.some(t => /\+\d+[MB] = THE NEXT/i.test(t)),
        'and says what the milestone is',
        legend.find(t => /= THE NEXT/i.test(t)) || 'not explained');

  // ── the sleeves ──────────────────────────────────────────────────────────
  // THE COVERS ARE FETCHED BY SPOTIFY ID, not by the badge-track id. Four of
  // the eight targets are not tracked songs, so TRACK_ARTWORK and
  // KNOWN_SPOTIFY_IDS hold nothing for them and loadArtwork() returns null for
  // exactly the songs this list was widened to carry -- a card that quietly
  // shows five covers and three placeholders.
  const art = await p.evaluate(async () => {
    _targetsArt = {};
    await loadTargetsArt('all');
    const { rows } = targetsCardRows('all');
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const drew = [];
    const realDraw = ctx.drawImage.bind(ctx);
    ctx.drawImage = (...a) => { if (a.length >= 5) drew.push(Math.round(a[3])); return realDraw(...a); };
    drawTargetsCard(cv, 'all');
    return { loaded: rows.filter(r => _targetsArt[r.id]).map(r => r.id),
             want: rows.map(r => r.id), tiles: drew,
             spotify: Object.fromEntries(SPOTIFY_TRACKS.map(t => [t.id, t.trackId])) };
  });
  check(art.loaded.length === art.want.length,
        'every target gets a cover, the four that are not tracked songs included',
        `${art.loaded.length} of ${art.want.length}: missing ` +
        (art.want.filter(i => !art.loaded.includes(i)).join(', ') || 'none'));
  check(artServed.length >= art.want.length &&
        art.want.every(id => artServed.includes(art.spotify[id])),
        'and each is asked for by its own Spotify id',
        artServed.slice(0, 3).join(' ') + ` (${artServed.length} requests)`);
  // DRAWN, not merely fetched. A loaded image that never reaches the canvas is
  // the same card as before with a slower open.
  check(art.tiles.length >= art.want.length,
        'and every cover is drawn onto the card',
        `${art.tiles.length} sleeves for ${art.want.length} rows`);
  check(art.tiles.every(w => w >= 16),
        'at a size that still reads as a cover rather than as grit',
        `widths ${[...new Set(art.tiles)].join(', ')}`);

  // THE TITLE HAS TO CLEAR THE SLEEVE. Reserving the column and then drawing
  // the text at the old x puts the title on top of the cover -- which draws
  // without error, and which every check above passes.
  const clears = await p.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const tiles = [], texts = [];
    const realDraw = ctx.drawImage.bind(ctx);
    const realFill = ctx.fillText.bind(ctx);
    ctx.drawImage = (...a) => { if (a.length >= 5) tiles.push({ x: a[1], y: a[2], w: a[3] }); return realDraw(...a); };
    ctx.fillText = (t, x, y) => { texts.push({ t: String(t), x, y, align: ctx.textAlign }); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    const titles = targetsCardRows('all').rows.map(r => r.title.toUpperCase());
    const rowText = texts.filter(e => titles.some(ti => e.t === ti || ti.startsWith(e.t.replace(/…$/, ''))));
    return { tiles, worst: rowText.length
      ? Math.min(...rowText.map(e => e.x - Math.max(...tiles.filter(s => Math.abs(s.y + s.w / 2 - e.y) < 30)
                                                         .map(s => s.x + s.w), 0)))
      : null, n: rowText.length };
  });
  check(clears.n > 0, 'the row titles were found to measure', `${clears.n} titles`);
  check(clears.worst !== null && clears.worst > 0,
        'and each title starts clear of its cover rather than on top of it',
        `closest title sits ${clears.worst}px past its sleeve`);

  // THROUGH THE REAL OPENER, not only through the drawer. The covers are
  // fetched in openTargetsCard and read from a cache by drawTargetsCard, so a
  // test that primes the cache itself would still pass with the fetch dropped
  // -- and a fan would open the card and see eight placeholders.
  const opened = await p.evaluate(async () => {
    _targetsArt = {};
    await openTargetsCard('all');
    const { rows } = targetsCardRows('all');
    document.getElementById('card-overlay').style.display = 'none';
    return rows.filter(r => _targetsArt[r.id]).length + '/' + rows.length;
  });
  check(opened === `${art.want.length}/${art.want.length}`,
        'and opening the card is what fetches them, not the test',
        opened);

  // THE LOGO IS DRAWN, NOT SPELLED. This card used to write "BLINKS UNITED" in
  // Anton and never touch _cardLogo, so a card posted on its own carried no
  // mark. Identified by the image it draws, since the sleeves are drawn too.
  const logo = await p.evaluate(async () => {
    await openTargetsCard('all');
    document.getElementById('card-overlay').style.display = 'none';
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const imgs = []; const said = [];
    const realDraw = ctx.drawImage.bind(ctx);
    const realFill = ctx.fillText.bind(ctx);
    ctx.drawImage = (...a) => { imgs.push(a[0]); return realDraw(...a); };
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    return { haveLogo: !!_cardLogo,
             drewLogo: !!_cardLogo && imgs.some(i => i === _cardLogo),
             wordmark: said.some(t => /BLINKS UNITED/.test(t)),
             site: said.some(t => /blinksunited\.com/i.test(t)) };
  });
  check(logo.haveLogo, 'opening the card loads the Blinks United logo', String(logo.haveLogo));
  check(logo.drewLogo, 'and the card draws it, rather than only spelling the name',
        String(logo.drewLogo));
  check(logo.wordmark && logo.site, 'with the wordmark and the site beside it',
        `wordmark=${logo.wordmark} site=${logo.site}`);

  // THE CREDIT IS NEITHER A WATERMARK NOR LARGER THAN THE SONG. Asked for
  // bigger twice -- it was 12px at 42% alpha, which reads as a watermark next
  // to a 19px title -- so the floor is the point of this check.
  //
  // THE CEILING ARRIVED WITH THE FIFTH COLUMN. This used to demand the credit
  // be at least as LARGE as the title, and at the roomy row size that cost the
  // title column 36px and drew "TOXIC TILL THE E..." -- the exact truncation a
  // fan reported. Nine monospace characters are simply wider than a condensed
  // title face, so the credit now stops growing before the title does.
  // Pinned as a relation rather than a number so the row can be resized without
  // this becoming a stale literal.
  const sizes = await p.evaluate(() => {
    const { rows } = targetsCardRows('all');
    const titles = new Set(rows.map(r => r.title.toUpperCase()));
    const artists = new Set(rows.map(r => r.artist.toUpperCase()));
    const seen = [];
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { seen.push({ t: String(t), font: ctx.font }); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    const px = (f) => { const m = /(\d+(?:\.\d+)?)px/.exec(f || ''); return m ? parseFloat(m[1]) : null; };
    const pick = (set) => seen.filter(e => set.has(e.t)).map(e => px(e.font)).filter(Boolean);
    return { title: pick(titles), artist: pick(artists) };
  });
  check(sizes.title.length > 0 && sizes.artist.length > 0,
        'the title and artist draws were found to measure',
        `${sizes.title.length} titles, ${sizes.artist.length} artists`);
  const artDesc = `artist ${[...new Set(sizes.artist)].join('/')}px vs title ${[...new Set(sizes.title)].join('/')}px`;
  check(Math.min(...sizes.artist) >= Math.max(...sizes.title) * 0.8,
        'the artist is drawn at nearly the size of the song title, not as a watermark',
        artDesc);
  check(Math.max(...sizes.artist) <= Math.max(...sizes.title),
        'and never larger than the song it credits, which is what eats the title column',
        artDesc);

  // AND THE CARD IS STILL A CARD WITH NO COVERS AT ALL. They arrive over the
  // network; the rows are the thing the card is for.
  const bare = await p.evaluate(() => {
    const keep = _targetsArt; _targetsArt = {};
    const { rows } = targetsCardRows('all');
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d'); const said = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    _targetsArt = keep;
    const blob = said.join(' | ');
    return rows.map(r => r.title.toUpperCase()).filter(t => !blob.includes(t.slice(0, 9)));
  });
  check(bare.length === 0, 'and with no covers loaded the list is drawn all the same',
        bare.join(', ') || 'all rows drawn');

  // EVERY ROW IS ON THE CARD. The rows carry a movement now, and at eight
  // targets a comfortable row height overflows 1200x675 -- the first version
  // of this card summed eight songs and listed six, with nothing to say so.
  // A card that quietly stops short is the failure this is here to catch, so
  // it is checked in BOTH formats and for all three scopes.
  const everyRow = await p.evaluate(() => {
    const out = {};
    for (const scope of ['primary', 'secondary', 'all']) {
      for (const [w, h] of [[1200, 675], [1080, 1080]]) {
        const { rows } = targetsCardRows(scope);
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d'); const said = [];
        const realFill = ctx.fillText.bind(ctx);
        ctx.fillText = (t, x, y) => { said.push(String(t)); return realFill(t, x, y); };
        drawTargetsCard(cv, scope);
        const blob = said.join(' | ');
        out[`${scope}-${w}`] = {
          absent: rows.map(r => r.title.toUpperCase())
                      .filter(t => !blob.includes(t.slice(0, 9))),
          truncated: /\d+ more, counted in the total/.test(blob),
        };
      }
    }
    return out;
  });
  const short = Object.entries(everyRow).filter(([, v]) => v.absent.length || v.truncated);
  check(short.length === 0, 'every song the card sums is also listed on it',
        short.map(([k, v]) => `${k}: ${v.absent.join(', ') || 'truncated'}`).join(' | ') ||
        'all rows drawn in both formats');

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

// ── the card draws in the font it measured in ─────────────────────────────
//
// "TOXIC TILL THE END" came back clipped twice, and the second time the column
// was provably wide enough: with Anton loaded the title measures 183px into
// 219px of room. What differed was the FACE. Measured off the reported card,
// every string drawn in Anton came out ~1.4x wider than the same strings
// render here, while the DM Mono columns sat at identical positions -- and
// `wrapNone` measures whatever is active, so it cut the title to fit.
//
// THE MECHANISM IS THAT A CANVAS DOES NOT PULL A WEBFONT IN. A face is fetched
// when something USES it; assigning `ctx.font` is not a use. Anton appears in
// no CSS rule on this page, so nothing ever requests it and
// `document.fonts.ready` resolves having waited for nothing.
console.log('\n--- 9. the card draws in the font it measured in');
{
  const p = await browser.newPage(PAGE_OPTS);
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof openTargetsCard === 'function', null, { timeout: 20000 });

  // THE FIRST HALF IS THE BUG, ASSERTED DIRECTLY. If this ever reads true the
  // page has started using Anton in CSS somewhere, and the preload below stops
  // being load-bearing -- which is worth knowing, not worth silently passing.
  const before = await p.evaluate(async () => {
    await document.fonts.ready;
    return { anton: document.fonts.check('24px "Anton"'),
             bebas: document.fonts.check('400 28px "Bebas Neue"'),
             mono:  document.fonts.check('500 14px "DM Mono"') };
  });
  check(before.anton === false,
        'fonts.ready alone leaves Anton unloaded — the card cannot rely on it',
        `anton=${before.anton}`);
  check(before.mono === true,
        'while DM Mono is there, because the PAGE uses it and a canvas does not',
        `dm mono=${before.mono}`);
  // BEBAS IS THE OTHER WAY ROUND, AND THE DIFFERENCE IS WORTH PINNING. It is
  // this site's --display face, so ~220 elements pull it in and it is loaded
  // long before the card opens. The preload for it is therefore a GUARANTEE,
  // not today's fix -- removing it breaks nothing right now, which is exactly
  // why it needs saying out loud. If this ever reads false, the CSS stopped
  // using Bebas and the preload became the only thing holding the figures at
  // the size they were measured for.
  check(before.bebas === true,
        'Bebas is already loaded, because the page uses it as --display',
        `bebas=${before.bebas}`);

  // THE SECOND HALF IS THE FIX. Opening the card must leave Anton loaded
  // BEFORE anything is drawn, which is what the explicit fonts.load() does.
  const after = await p.evaluate(async () => {
    await openTargetsCard('all');
    document.getElementById('card-overlay').style.display = 'none';
    const probe = document.createElement('canvas').getContext('2d');
    const S = 'TOXIC TILL THE END';
    probe.font = '24px "Anton", sans-serif'; const wAnton = probe.measureText(S).width;
    probe.font = '24px sans-serif';          const wPlain = probe.measureText(S).width;
    // The figures' face, corroborated the same way and on the string that
    // governs the column width.
    const N = '2,318,046,991';
    probe.font = '400 28px "Bebas Neue", sans-serif'; const wBebas = probe.measureText(N).width;
    probe.font = '400 28px sans-serif';     const wPlainNum = probe.measureText(N).width;
    return { check: document.fonts.check('24px "Anton"'), wAnton, wPlain, wBebas, wPlainNum };
  });
  check(after.check === true, 'and opening the card loads it before drawing',
        `anton after open=${after.check}`);
  // Corroborated by width, because check() answers "is there anything left to
  // load" and would say yes to a family that does not exist at all.
  check(after.wAnton < after.wPlain * 0.9,
        'and it is really Anton doing the drawing, not a fallback that satisfies check()',
        `"Anton" ${after.wAnton.toFixed(1)}px vs plain sans-serif ${after.wPlain.toFixed(1)}px`);
  check(after.wBebas < after.wPlainNum * 0.95,
        'and the figures are really being drawn in Bebas, not in a fallback',
        `"Bebas" ${after.wBebas.toFixed(1)}px vs plain sans-serif ${after.wPlainNum.toFixed(1)}px`);
  // THE SOURCE HALF, which the behavioural half above cannot supply. Bebas is
  // loaded by the page's own CSS today, so every check in this section still
  // passes with the preload deleted -- the same shape as a mirrored test that
  // cannot detect the removal of the branch it mirrors. The preload is what
  // makes the card independent of whether some unrelated element still uses
  // --display, so its presence is asserted directly.
  check(/document\.fonts\.load\('400 \d+px "Bebas Neue"'\)/.test(page),
        'and openTargetsCard preloads it rather than relying on the rest of the page',
        'fonts.load("Bebas Neue") present in openTargetsCard');
  await p.close();
}

// A DEVICE THAT CANNOT GET THE FONT AT ALL STILL GETS THE WHOLE TITLE, which
// is the belt to the preload's braces: the fan who reported this had no Anton,
// and no amount of preloading helps if the request is refused. Reproduced by
// aborting the font requests -- the card that comes out matches the reported
// one, headline width included.
console.log('\n--- 10. with the font refused, the title shrinks rather than clips');
{
  // ITS OWN BROWSER, NOT ANOTHER PAGE IN THE SHARED ONE. The first attempt
  // routed the font hosts on a page of `browser` and the stylesheet came back
  // from the HTTP cache without touching the network, so the route saw one
  // request, Anton was present, and the two checks below "passed" against a
  // render that had the font -- i.e. they would have passed with the whole fix
  // reverted. The precondition check is what caught it; keep it first.
  const fontless = await chromium.launch();
  const p = await fontless.newPage(PAGE_OPTS);
  let blocked = 0;
  await p.route(u => /fonts\.(googleapis|gstatic)\.com/.test(u.href),
                r => { blocked++; return r.abort(); });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof openTargetsCard === 'function', null, { timeout: 20000 });
  const said = await p.evaluate(async () => {
    await openTargetsCard('all');
    document.getElementById('card-overlay').style.display = 'none';
    const titles = targetsCardRows('all').rows.map(r => r.title.toUpperCase());
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const out = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { out.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    // THE PRECONDITION IS MEASURED, NOT ASKED. `document.fonts.check()` is
    // useless here and says the opposite of what it looks like: with the
    // stylesheet blocked there is no @font-face for Anton at all, so there is
    // nothing to load and check() returns TRUE. It reported "anton=true" for a
    // render that plainly had no Anton in it. Comparing the same string in
    // `"Anton", sans-serif` against plain `sans-serif` needs no @font-face and
    // no magic number: identical widths mean the first fell back to the second.
    const probe = document.createElement('canvas').getContext('2d');
    const S = 'TOXIC TILL THE END';
    probe.font = '24px "Anton", sans-serif'; const wAnton = probe.measureText(S).width;
    probe.font = '24px sans-serif';          const wPlain = probe.measureText(S).width;
    return { wAnton, wPlain, out, titles };
  });
  check(Math.abs(said.wAnton - said.wPlain) < 0.5,
        'the font really was refused for this render',
        `blocked ${blocked} request(s); "Anton" measures ${said.wAnton.toFixed(1)}px ` +
        `vs plain sans-serif ${said.wPlain.toFixed(1)}px — equal means it fell back`);
  // Only the titles. The numbers are right-aligned and never pass through
  // wrapNone, and a clipped credit would be a different bug with its own fix.
  const clipped = said.out.filter(t => t.endsWith('…'));
  check(clipped.length === 0,
        'and no title is cut off, in landscape, with no webfont at all',
        clipped.length ? `clipped: ${clipped.join(', ')}` : `${said.titles.length} titles drawn whole`);
  // EVERY TITLE IS THERE, not merely un-ellipsised: a title dropped entirely
  // would also pass the check above.
  const missing = said.titles.filter(t => !said.out.includes(t));
  check(missing.length === 0, 'and every one of them was drawn',
        missing.length ? `missing: ${missing.join(', ')}` : 'all present');

  // A TITLE THAT GENUINELY DOES NOT FIT, so the shrink is exercised rather
  // than merely present. The two checks above pass on today's titles even with
  // the shrink reverted, because the column was widened in the same change --
  // true, and it makes them a guard on the column rather than on the shrink.
  // This one is too long for the column at full size in any face, so a drawer
  // that only clips must clip it.
  const long = await p.evaluate(() => {
    const keep = SPOTIFY_TRACKS[0].title;
    SPOTIFY_TRACKS[0].title = 'Toxic Till The Very End';
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const out = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { out.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    SPOTIFY_TRACKS[0].title = keep;
    // THE PREFIX HAS TO CLEAR THE REAL ROW AND STILL CATCH A CUT. Matching the
    // whole phrase would miss a cut landing inside it and then report "not
    // drawn at all", a detail this test would be asserting without having
    // checked it; matching bare /^TOXIC/ picks up ROSÉ's own TOXIC TILL THE
    // END, which is a different row. "THE V" is the first character that
    // separates them.
    return out.filter(t => /^TOXIC TILL THE V/.test(t));
  });
  check(long.length === 1 && long[0] === 'TOXIC TILL THE VERY END',
        'and an over-long title is shrunk to fit, not cut',
        long.length ? `drawn as: ${long.join(' | ')}`
                    : 'nothing starting "TOXIC TILL THE V" was drawn — cut shorter than that, or not drawn');
  await p.close();
  await fontless.close();
}

// THE SOURCE HALF, because both checks above pass on a page that happens to
// have the font and a drawer that happens to fit: a behavioural check cannot
// see a branch it never reaches. These name the two things that must stay.
{
  const open = page.match(/async function openTargetsCard\(scope\)[\s\S]*?\n\}/);
  check(!!open && /document\.fonts\.load\(\s*'24px "Anton"'\s*\)/.test(open[0]),
        'openTargetsCard explicitly loads Anton',
        'a canvas never requests a webfont on its own');
  check(!!open && /document\.fonts\.load\([^)]*"DM Mono"/.test(open[0]),
        'and DM Mono, whose advance width sizes the number columns');
  if (open) {
    const iLoad = open[0].indexOf('document.fonts.load');
    const iDraw = open[0].indexOf('drawTargetsCard(');
    check(iLoad > 0 && iDraw > iLoad,
          'and it loads them BEFORE it draws',
          `load@${iLoad} draw@${iDraw}`);
  }
  const row = page.match(/const titleUp = r\.title\.toUpperCase\(\);[\s\S]{0,700}?ctx\.fillText\(wrapNone/);
  check(!!row && /ctx\.measureText\(titleUp\)\.width/.test(row ? row[0] : ''),
        'the title size is derived from what the ACTIVE font measures',
        'a fixed size assumes a face that may not be there');
  check(!!row && /Math\.max\(Math\.round\(rowSize \* 0\.72\)/.test(row ? row[0] : ''),
        'and it shrinks to a floor before the ellipsis is reached',
        'without a floor a long title shrinks to unreadable');
}

// ── nothing on this card is drawn through anything else ───────────────────
//
// FIVE RIGHT-ALIGNED NUMERIC COLUMNS AT 1080 WIDE IS THIS CARD'S BINDING
// CONSTRAINT, and every collision it has had was invisible in the diff and
// obvious in the PNG: the credit printed through the day figure, "ALL TIME TO
// 1BNEXT 50M" run together, a thirteen-character billion figure drawn through
// the change column. The latest was the 2026-12-17 switch from "1.5y" to days
// — "1,663d" is six monospace characters against a 70px column, and in
// portrait it printed hard up against "647,409,739" on four of eight rows.
//
// So this does what reading the code never does: it intercepts every fillText,
// measures the box each string really occupies in the font and alignment
// active at the time, and refuses any two that overlap on the same baseline.
// It is general — it costs nothing per future column and catches the whole
// class rather than the instance that prompted it.
console.log('\n--- 11. no two drawn strings overlap');
{
  const p = await browser.newPage(PAGE_OPTS);
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof openTargetsCard === 'function', null, { timeout: 20000 });
  for (const [scope, w, h] of [['primary', 1200, 675], ['all', 1200, 675],
                               ['primary', 1080, 1080], ['all', 1080, 1080]]) {
    const hits = await p.evaluate(async ([sc, W, H]) => {
      // ONE ROW GETS THE BIGGEST FIGURE THIS CARD CAN HOLD, not every row.
      // DDU-DU DDU-DU is past a billion in production and its thirteen
      // characters are two wider than any other row's, and rendering only what
      // the fixture happens to carry is how that collision shipped.
      //
      // ONLY ONE, AND THE FIRST VERSION GOT THIS WRONG: setting every total
      // past the goal made every projection read "DONE", so the four-digit day
      // figures this section exists to check were not on the card at all. It
      // passed with the real collision reinstated. A fixture that removes the
      // case is worse than no fixture.
      const keep = window.streamData?.ddududu?.total;
      if (window.streamData?.ddududu) window.streamData.ddududu.total = 2_318_046_991;
      // AND ONE ROW GETS A SEVEN-DIGIT DAY, for the same reason one row at a
      // time. The layout reserves nine characters for the day column because a
      // release-day figure reaches seven digits, but the fixture's dailies are
      // six — so this section measured strings ~40px narrower than the widest
      // the column can hold and reported the gutter as clear. The gap that
      // matters is between the CREDIT and the day figure, which is exactly the
      // pair that has collided on this card twice.
      const keepD = window.streamData?.jump?.daily;
      if (window.streamData?.jump) window.streamData.jump.daily = 1_234_567;
      await openTargetsCard(sc);
      document.getElementById('card-overlay').style.display = 'none';
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      const boxes = [];
      const realFill = ctx.fillText.bind(ctx);
      ctx.fillText = (t, x, y) => {
        const s = String(t);
        if (s.trim()) {
          const m = ctx.measureText(s);
          const wd = m.width;
          const left = ctx.textAlign === 'right' ? x - wd
                     : ctx.textAlign === 'center' ? x - wd / 2 : x;
          // The FACE is recorded because it is what decides whether two
          // neighbours read as one string (see the gutter rule below).
          const face = (ctx.font.match(/"([^"]+)"/) || [, ctx.font])[1];
          // THE VERTICAL EXTENT TOO. Without it this section can only compare
          // strings sharing a baseline, which is how a header row ended up
          // 2.0px above the glyph tops of the row beneath it with every check
          // in this file green.
          boxes.push({ s, y, left, right: left + wd, face,
                       top: y - m.actualBoundingBoxAscent,
                       bot: y + m.actualBoundingBoxDescent });
        }
        return realFill(t, x, y);
      };
      drawTargetsCard(cv, sc);
      if (window.streamData?.ddududu && keep != null) window.streamData.ddududu.total = keep;
      if (window.streamData?.jump && keepD != null) window.streamData.jump.daily = keepD;
      // Same baseline means same visual row. The credit is drawn at y-1 and
      // the numbers at y, so a tolerance of a few pixels is what groups a row
      // rather than splitting it into two that can never collide.
      const out = [], tight = [], stacked = [];
      // ROWS ABOVE AND BELOW EACH OTHER, which the same-baseline loop below
      // cannot see by construction — it skips every pair more than 4px apart
      // in y, i.e. exactly the pairs that stack. The header row against the
      // first data row is the instance that shipped: a baseline distance of 24
      // was set when a row held an 18px figure, and at 28px the ascenders came
      // up to 2.0px under the header while every check here stayed green.
      //
      // Horizontal overlap is the precondition: two strings in different
      // columns can share vertical space all day.
      //
      // SCOPED TO THE TABLE, FROM THE HEADER ROW DOWN, and the first version
      // was not — it flagged the kicker 7px above the headline, which is a
      // kicker-and-headline relationship on purpose. **That is a different
      // kind of adjacency**: a label bound to the thing it introduces, versus
      // two rows that must read as two rows. Loosening the threshold to 7 to
      // make it pass would have been fitting the rule to the counter-example
      // and would have left the real fault (2.0px) only 5px from passing.
      const hdrY = Math.min(...boxes.filter(b2 => b2.s === 'ALL TIME').map(b2 => b2.y));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          if (!(a.y >= hdrY && b.y >= hdrY)) continue;
          if (Math.abs(a.y - b.y) <= 4) continue;
          if (a.right <= b.left + 0.5 || b.right <= a.left + 0.5) continue;
          const vgap = a.y < b.y ? b.top - a.bot : a.top - b.bot;
          // 8px, not 0: touching is already too close to read as two rows, and
          // the fault being guarded is a gap that shrinks as the type grows.
          if (vgap < 8) {
            stacked.push(`"${a.s}"/"${b.s}" ${vgap.toFixed(1)}px apart vertically`);
          }
        }
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          if (Math.abs(a.y - b.y) > 4) continue;
          if (a.right > b.left + 0.5 && b.right > a.left + 0.5) {
            out.push(`"${a.s}" × "${b.s}" @y${Math.round(a.y)}`);
            continue;
          }
          // NOT OVERLAPPING IS NOT THE SAME AS READABLE, and the difference is
          // what the days change actually produced: "647,409,739" and "1,663d"
          // cleared each other by NINE pixels in portrait and read as one
          // figure.
          //
          // ONE FLOOR FOR EVERY PAIR, AND BOTH NARROWER RULES WERE WRONG IN
          // TURN. First this held only FIGURES, reasoning that a title and its
          // credit are different kinds of thing the eye separates by itself —
          // and "BLACKPINK 397,544" rendered as one run at 15px because the
          // credit is set in the figures' own face. So it became "same face
          // only", which was right for exactly as long as that stayed true:
          // moving the figures to Bebas Neue made the credit a DIFFERENT face
          // and silently exempted the one pair this rule exists for. A test
          // whose scope is defined by a property of today's design stops
          // covering the thing it was written for the moment that property
          // moves, and says nothing when it does.
          //
          // So: every string on a baseline clears every other by 20px, with no
          // exemption to be wrong about. The one pair that ships closest is the
          // Anton title against the DM Mono credit, and `nameW` reserves 20
          // rather than 18 so that this rule needs no special case for it.
          const gap = a.left < b.left ? b.left - a.right : a.left - b.right;
          if (gap < 20) {
            tight.push(`"${a.s}"(${a.face})|"${b.s}"(${b.face}) ` +
                       `${gap.toFixed(0)}px @y${Math.round(a.y)}`);
          }
        }
      }
      return { out, tight, stacked };
    }, [scope, w, h]);
    check(hits.out.length === 0,
          `${scope} ${w}×${h}: every string clears its neighbours`,
          hits.out.slice(0, 4).join(' | ') || 'no overlaps');
    check(hits.tight.length === 0,
          `${scope} ${w}×${h}: and every neighbour keeps a readable gutter`,
          hits.tight.slice(0, 4).join(' | ') || "all ≥20px apart");
    check(hits.stacked.length === 0,
          `${scope} ${w}×${h}: and rows stacked above each other clear vertically`,
          hits.stacked.slice(0, 4).join(' | ') || 'all ≥8px apart');
  }
  await p.close();
}

// ── the projections are days, never years ─────────────────────────────────
//
// Asked for 2026-12-17: "the estimate time, put it in days instead of 1.5y".
// The two projection columns sit side by side, so mixing units made the reader
// convert one before they could be compared at all.
console.log('\n--- 12. the projections are days');
{
  const p = await browser.newPage(PAGE_OPTS);
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof openTargetsCard === 'function', null, { timeout: 20000 });
  const said = await p.evaluate(async () => {
    await openTargetsCard('all');
    document.getElementById('card-overlay').style.display = 'none';
    const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
    const ctx = cv.getContext('2d');
    const out = [];
    const realFill = ctx.fillText.bind(ctx);
    ctx.fillText = (t, x, y) => { out.push(String(t)); return realFill(t, x, y); };
    drawTargetsCard(cv, 'all');
    return out;
  });
  const years = said.filter(t => /^\d+(\.\d+)?y$/.test(t));
  check(years.length === 0, 'no projection is rendered in years',
        years.length ? `found: ${years.join(', ')}` : 'none');
  // AND THE DAYS ARE REALLY THERE. "no years" alone passes on a card that
  // dropped both columns, which is the shape of a check that passes on
  // nothing.
  // THE FILTER HAS TO ADMIT THE SHAPE IT IS LOOKING FOR. This matched
  // /^\d+d$/, which a separated "1,663d" fails -- so restoring the separator
  // emptied the very set the next check inspects and the check passed on a
  // card that had it back. Same family as a mutation "passing" because its
  // anchor never matched.
  const days = said.filter(t => /^[\d,]+d$/.test(t));
  check(days.length >= 2, 'and the day figures are drawn',
        days.length ? `${days.length}: ${days.slice(0, 5).join(', ')}` : 'none drawn');
  // Four digits is normal on a 1B projection, so the unit must stay attached
  // or a bare 1663 reads on the same scale as a bare 24.
  check(days.every(t => /d$/.test(t)), 'each carrying its unit');
  check(!days.some(t => /,/.test(t)),
        'and no thousands separator — it costs a whole character in the 70px portrait column',
        days.filter(t => /,/.test(t)).join(', ') || 'none');
}

// THE HEADERS ARE READABLE, asked for in the same message ("the columns names
// ... could you please make it more visible?"). Pinned as a floor rather than
// an exact value, so the design can move and the promise cannot: they were
// 0.32 alpha at 11px, the dimmest and smallest type on a card whose whole job
// is those five figures.
{
  // ANCHORED ON THE ROW IT LABELS, not on the first header-shaped pair in the
  // file. Unanchored, this matched a DIFFERENT canvas header earlier in
  // index.html and reported "alpha 0.45, 12px/15px" for a block that reads
  // 0.68/13/15 — a check that was measuring something else entirely while
  // looking exactly like a real failure. `ctx.fillText('CHANGE', gainX, y)` is
  // this card's and nothing else's.
  // The size now lives on `headRowFont`, a single declaration that both the
  // drawing AND the column sizing read — so this is two anchors, each asserted
  // present: the alpha at the row it labels, the size at that declaration.
  const hdr = page.match(
    /ctx\.fillStyle = 'rgba\(245,240,240,([\d.]+)\)';[\s\S]{0,1600}?ctx\.font = headRowFont;[\s\S]{0,400}?ctx\.fillText\('CHANGE', gainX, y\);/);
  const hsz = page.match(
    /const headRowFont = `500 \$\{landscape \? (\d+) : (\d+)\}px "DM Mono", monospace`;/);
  check(!!hdr, 'the header style was located',
        hdr ? `alpha ${hdr[1]}` : 'no block ending at the CHANGE header');
  check(!!hsz, 'and the header size was located',
        hsz ? `${hsz[1]}px / ${hsz[2]}px` : 'no headRowFont declaration');
  if (hdr) {
    // RAISED FROM 0.55 TO 0.75, because 0.68 was reported as "less visible"
    // while being the exact value this check had passed as legible. The floor
    // was measured against 14px figures; the figures are 28px now and the
    // headers lost the comparison without changing at all.
    check(Number(hdr[1]) >= 0.75, 'the column headers are legible against the card',
          `alpha ${hdr[1]} (was 0.32, then 0.68)`);
  }
  if (hsz) {
    check(Number(hsz[1]) >= 15 && Number(hsz[2]) >= 16,
          'and large enough to read at a glance',
          `landscape ${hsz[1]}px / portrait ${hsz[2]}px (were 11 / 13)`);
  }
}

// THE FIGURES THEMSELVES, which §11 cannot speak for: a card whose numbers
// shrink back to 14px and dim to 0.72 has no overlaps at all. "Make all this
// data more visible" (2026-12-17) was about the values, and nothing had been
// holding them — shrinking numSize and dimming the all-time fill both passed
// every other check in this file.
//
// EACH ANCHOR IS ASSERTED UNIQUE. The header check two blocks up matched a
// different canvas header entirely and reported its sizes as this card's, so
// a lone `.match()` is not enough to know what was measured.
// Renders both orientations through the real openTargetsCard (so the fonts are
// preloaded exactly as they are for a sharer) and reports the font each
// ALL-TIME figure was actually drawn in. The all-time column is the one picked
// because it is the widest, i.e. the column that governs the size.
async function page_fontsLoadedFigureSizes() {
  const p = await browser.newPage(PAGE_OPTS);
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof openTargetsCard === 'function', null, { timeout: 20000 });
  const got = await p.evaluate(async () => {
    await openTargetsCard('all');
    document.getElementById('card-overlay').style.display = 'none';
    const res = {};
    for (const [w, h, label] of [[1200, 675, 'landscape'], [1080, 1080, 'portrait']]) {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d');
      let hit = null;
      const realFill = ctx.fillText.bind(ctx);
      ctx.fillText = (t, x, y) => {
        // An all-time figure: nine digits or more with separators. The day and
        // change columns never reach that length, so this cannot pick one up.
        if (!hit && /^\d{1,3}(,\d{3}){2,}$/.test(String(t))) {
          hit = { font: ctx.font, size: Number((ctx.font.match(/(\d+)px/) || [, 0])[1]) };
        }
        return realFill(t, x, y);
      };
      drawTargetsCard(cv, 'all');
      res[label] = hit;
    }
    return res;
  });
  await p.close();
  return got;
}

{
  const once = (re, what) => {
    const all = page.match(new RegExp(re.source, re.flags + 'g')) || [];
    check(all.length === 1, `the ${what} anchor matches exactly once`,
          `${all.length} match(es)`);
    return all.length === 1 ? page.match(re) : null;
  };
  // THE SIZE IS READ OFF THE RENDER, NOT OFF A CONSTANT. It stopped being one:
  // the figures are sized against the row and then shrunk until the block
  // clears the credit, so the shipped number is a RESULT. A source anchor
  // would have had to be re-guessed on every change to the face, the headers
  // or the row rhythm — and `once()` would have reported "0 matches", which
  // reads as a broken test rather than as the answer having moved.
  //
  // Measured on the fonts-LOADED path, which is what ships. The webfont can be
  // missing, and §10 covers that case: there the columns measure a wider
  // fallback and the same shrink spends the room on fewer points of type, so a
  // floor asserted here would fail for the one reason it must not.
  {
    const got = await page_fontsLoadedFigureSizes();
    for (const [label, got1] of Object.entries(got)) {
      check(!!got1 && /Bebas Neue/.test(got1.font),
            `${label}: the figures are set in the measured narrow face`,
            got1 ? got1.font : 'no all-time figure drawn');
      // The floors are a long way under what it renders today (28 / 25) on
      // purpose: this pins the PROMISE — the figures are no smaller than the
      // song title beside them — not the arithmetic that produced it.
      check(!!got1 && got1.size >= (label === 'landscape' ? 24 : 22),
            `${label}: and big enough to be the subject of the card`,
            got1 ? `${got1.size}px (was ${label === 'landscape' ? 14 : 17})` : '—');
    }
  }
  // Full strength, not "nearly". On a near-black ground 0.9 is a visible step
  // down from the titles beside it, which is what the report was about.
  // Anchored on the line it precedes, because the TITLE is also drawn
  // `r.total ? … : …` and the first version matched both — caught by the
  // uniqueness guard rather than by reading the file, which is the point of
  // having one.
  const tot = once(
    /ctx\.fillStyle = r\.total \? '([^']+)'[\s\S]{0,120}?ctx\.fillText\(r\.total \? formatFull/,
    'all-time fill');
  if (tot) check(tot[1] === '#F5F0F0', 'the all-time figure is drawn at full strength', tot[1]);
  const day = once(/if \(r\.daily != null\) \{\s*\n\s*ctx\.fillStyle = '([^']+)';/, 'day fill');
  if (day) check(day[1] === '#F5F0F0', 'and so is the day figure', day[1]);
  // The projections were the dimmest figures on the card at 0.75.
  const proj = page.match(/ctx\.fillStyle = (?:dtg <= 365|dnm <= 60) \? '#5BE37D' : 'rgba\(245,240,240,([\d.]+)\)'/g) || [];
  check(proj.length === 2, 'both projection columns were located', `${proj.length}`);
  const alphas = proj.map(m => Number(m.match(/,([\d.]+)\)/)[1]));
  check(alphas.every(a => a >= 0.9), 'and both are drawn near full strength',
        alphas.join(' / ') + ' (were 0.75)');
}

await browser.close();
server.close();
console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
