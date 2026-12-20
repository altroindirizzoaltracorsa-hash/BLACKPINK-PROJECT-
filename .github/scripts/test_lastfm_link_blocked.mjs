// A new Last.fm link is refused, in a real browser, through the real handlers.
//
// Run: node .github/scripts/test_lastfm_link_blocked.mjs
//
// WHY THIS EXISTS. Last.fm's API went Pro-only on 2026-12-01 (error 33 — a
// fact about OUR KEY, not about any account), so a handle linked today can
// never be read: the cron gets 33, and `api/lastfm.js`, the per-visitor
// browser proxy, uses the same key, so the client path is refused too. Linking
// one therefore produces a row that looks connected and counts nothing, for
// ever, with nothing anywhere reporting it — the fan concludes the site is
// broken. Worse, `lastfm` used to be the FIRST option in both dropdowns, i.e.
// the default: a fan who never opened the select linked the one source that
// cannot work.
//
// IT IS DRIVEN, NOT READ. A source-shape check ("is there an `if` naming
// lastfm?") passes on a guard placed after the insert, on a guard in one of
// the two forms, and on a guard whose message is empty. So this opens the page
// and calls `addLinkedAccount` / `addLinkedAccountSettings` with `lastfm`
// selected, and asks what the fan would see.
//
// THE MESSAGE IS PART OF THE BEHAVIOUR. A refusal that does not name Chartsfy
// is a dead end: Chartsfy reads the fan's own Last.fm for us, so the account
// they were about to type is exactly what we want them to bring. "No" without
// "here is the way round it" sends away the fan holding what we need.
//
// LIBRE.FM MUST STAY LINKABLE, and that is the check most at risk of being
// "tidied" into symmetry. Last.fm is refused on every path. Libre.fm is
// refused only from datacenter IPs (Cloudflare blocks Vercel and every machine
// a session runs on) while the fan's own browser reads it through
// `librefmFetch` — so those plays do still reach the board. Partly working is
// not dead, and blocking it would delete a working path.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = p === '/' ? '/index.html' : p;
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
const page = await browser.newPage({ viewport: { width: 430, height: 950 } });
// NO page.route() HERE, deliberately. Blocking third parties looks like a free
// speed-up and silently aborted the main document too, leaving a 67-byte body
// on which every check below "passed" except the precondition. The other
// browser tests in this directory let the externals fail on their own.
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });

// WAIT ON THE CONDITION, NOT THE CLOCK. A fixed sleep was tried first and
// failed here at 2.5s: the page's third-party scripts are unreachable from a
// sandboxed session and each one has to TIME OUT through the proxy before the
// inline scripts below them run, so the right number depends on the machine.
// A sleep that is long enough today is the classic test that goes red in CI
// for no reason — or, worse, green while asserting nothing.
const loaded = await page.waitForFunction(
  () => typeof window.addLinkedAccount === 'function'
     && typeof window.addLinkedAccountSettings === 'function'
     && typeof window.scrobblerSourceBlocked === 'function',
  null, { timeout: 60000 }).then(() => true, () => false);

// THE PRECONDITION. Without it every check below passes on a page that never
// loaded its script — the "a run that asserts nothing looks like a run that
// passes" trap this repo keeps hitting.
check(loaded, 'the page loaded and both link handlers plus the gate exist');

if (loaded) {
  const FORMS = [
    { name: 'badges form',   sel: 'linked-source-select',          inp: 'linked-username-input',          st: 'linked-accounts-status', fn: 'addLinkedAccount' },
    { name: 'settings form', sel: 'linked-source-select-settings', inp: 'linked-username-input-settings', st: 'settings-linked-status', fn: 'addLinkedAccountSettings' },
  ];

  for (const f of FORMS) {
    const r = await page.evaluate(async (f) => {
      const sel = document.getElementById(f.sel), st = document.getElementById(f.st);
      if (!sel || !st) return { missing: true };
      const dflt = sel.value;
      const options = [...sel.options].map(o => o.value);
      sel.value = 'lastfm';
      document.getElementById(f.inp).value = 'someblink';
      st.textContent = ''; st.style.display = 'none';
      // No auth session in a harness, so the handler would return silently at
      // the session check — which is AFTER the gate. That is the point: if the
      // refusal is reached, it is reached before anything else can stop it.
      try { await window[f.fn](); } catch {}
      return { dflt, options, shown: st.style.display !== 'none', text: st.textContent || '' };
    }, f);

    check(!r.missing, `${f.name}: the select and its status element exist`);
    if (r.missing) continue;

    check(r.shown && /last\.?fm/i.test(r.text),
          `${f.name}: linking Last.fm is refused with a message naming Last.fm`,
          r.shown ? r.text.slice(0, 60) : 'nothing was shown');
    // The refusal must offer the route that works, or it is a dead end.
    check(/chartsfy/i.test(r.text), `${f.name}: the refusal points the fan at Chartsfy`);
    check(/extension/i.test(r.text), `${f.name}: the refusal also names the extension`);
    // Linking one today is refused; the ones already linked still count, and
    // the outage banner tells fans not to unlink. Saying so here stops the
    // message reading as "your Last.fm is gone".
    check(/already linked|still count/i.test(r.text),
          `${f.name}: the refusal says existing Last.fm links are unaffected`);

    check(r.dflt !== 'lastfm',
          `${f.name}: Last.fm is not the default option`, `default = ${r.dflt}`);
    check(r.options.includes('lastfm'),
          `${f.name}: Last.fm is still IN the list, so picking it explains itself`,
          r.options.join(','));
    check(r.options.includes('librefm') && r.options.includes('statsfm'),
          `${f.name}: the working sources are still offered`);
  }

  // THE GATE ITSELF: exactly one source refused, and it is not Libre.fm.
  const gate = await page.evaluate(() =>
    ['lastfm', 'librefm', 'statsfm', 'listenbrainz', 'musicat'].map(s => [s, !!window.scrobblerSourceBlocked(s)]));
  const blocked = gate.filter(([, b]) => b).map(([s]) => s);
  check(blocked.length === 1 && blocked[0] === 'lastfm',
        'exactly one source is refused, and it is Last.fm',
        blocked.length ? blocked.join(',') : 'nothing is refused');
  check(gate.find(([s]) => s === 'librefm')[1] === false,
        'Libre.fm is still linkable — the fan\'s own browser can read it');

  // LEGIBILITY, because this repo has already shipped an unreadable message
  // once: the settings status element used to carry `.settings-hint`, which is
  // 0.56rem at 20% opacity. A refusal nobody can read is a button that looks
  // broken.
  const look = await page.evaluate(() => {
    const st = document.getElementById('settings-linked-status');
    const cs = getComputedStyle(st);
    const m = cs.color.match(/[\d.]+/g) || [];
    return { cls: st.className, size: parseFloat(cs.fontSize), alpha: m.length > 3 ? parseFloat(m[3]) : 1 };
  });
  check(look.cls !== 'settings-hint' && look.size >= 9 && look.alpha >= 0.7,
        'the settings refusal is rendered legibly, not as a settings hint',
        `${look.cls} ${look.size}px alpha ${look.alpha}`);
}

await browser.close();
server.close();
console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
