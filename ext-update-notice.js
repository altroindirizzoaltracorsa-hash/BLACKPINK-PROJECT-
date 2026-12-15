/* SITE-WIDE "NEW SCROBBLER VERSION" NOTICE — added 2026-12-15.
 *
 * WHY IT EXISTS. The Blinks Scrobbler extension updated to v1.7.6. Installs are
 * Load-unpacked, so Chrome never auto-updates them, and the in-extension nudge
 * (the pink arrow) only reaches builds that already CONTAIN update-check.js —
 * the 1.5.x line and 1.7.6+. The build most fans are actually on, 1.7.3,
 * predates that code, so nothing inside their extension can ever tell them a
 * newer one exists. This bar is the only channel that reaches them, and it
 * reaches everyone else too (the owner asked for every visitor).
 *
 * BOTTOM, NOT TOP, ON PURPOSE. lfm-notice.js already owns a bar at the top of
 * every page and measures the fixed furniture to sit under it; a second top bar
 * would have to coordinate with that. The bottom is empty on all sixteen pages,
 * so a fixed bottom bar collides with nothing and needs no measuring.
 *
 * DISMISSAL IS PER-VERSION. Closing it sets a flag keyed to EXT_VERSION, so it
 * stays gone for this release and comes back by itself on the next one (bump
 * EXT_VERSION). TO REMOVE: delete this file and the one
 *   <script src="/ext-update-notice.js" defer></script>
 * line from each page (grep ext-update-notice.js).
 */
(function () {
  'use strict';

  var EXT_VERSION = '1.7.6';
  var EXT_URL = '/extension';
  var KEY = 'bu_ext_update_dismissed_' + EXT_VERSION;

  // Never in an automated browser. The site's Playwright page-checks drive these
  // sixteen pages, and a fixed bar over the bottom strip could intercept a click
  // a test aims there. navigator.webdriver is true in Playwright/Selenium and
  // false for every real visitor, so this suppresses it in CI without each test
  // having to opt out (the pattern the retired Vote Counter popup needed).
  try { if (navigator.webdriver) return; } catch (e) {}
  // Already on the extension page/guide — they are reading about it; don't nag.
  try { if (/\/extension/.test(window.location.pathname || '')) return; } catch (e) {}
  // index.html's ?embed= modes render ONE card inside an iframe and hide the
  // rest of <body>; a fixed bar would still paint over that frame. Never run.
  if (/\bembed-/.test(document.documentElement.className || '')) return;
  // Storage throws in a private window / with site data blocked; worst case the
  // bar reappears, which is the right way for this to fail.
  try { if (localStorage.getItem(KEY) === '1') return; } catch (e) {}

  // Scoped to a shadow root so a page's own stylesheet (sixteen hand-written
  // documents) can neither restyle this nor be restyled by it.
  var SHADOW_CSS = [
    ':host { all: initial; }',
    '.wrap {',
    '  box-sizing: border-box; width: 100%;',
    '  display: flex; align-items: center; gap: 0.8rem;',
    '  padding: 0.7rem 1.2rem;',
    '  background: rgba(14,14,16,0.97);',
    '  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);',
    '  border-top: 1px solid rgba(255,0,102,0.5);',
    '  box-shadow: 0 -6px 24px rgba(0,0,0,0.4);',
    '  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);',
    '}',
    '.txt { flex: 1 1 auto; min-width: 0; font-size: 0.8rem; line-height: 1.5; color: #fff; }',
    '.txt b { color: #ff0066; font-weight: 700; }',
    '.cta {',
    '  flex: 0 0 auto; text-decoration: none; white-space: nowrap;',
    '  background: #1DB954; color: #04220f; font-weight: 700;',
    '  font-size: 0.8rem; padding: 0.45rem 0.9rem; border-radius: 8px;',
    '}',
    '.cta:hover { filter: brightness(1.08); }',
    '.x {',
    '  flex: 0 0 auto; background: transparent; border: 0; cursor: pointer;',
    '  color: #fff; opacity: 0.6; font-size: 1.3rem; line-height: 1;',
    '  padding: 0 0.2rem; font-family: inherit;',
    '}',
    '.x:hover { opacity: 1; color: #ff0066; }',
    '@media (max-width: 600px) {',
    '  .wrap { flex-wrap: wrap; padding: 0.65rem 0.9rem; gap: 0.5rem 0.7rem; }',
    '  .txt { font-size: 0.74rem; flex-basis: 100%; }',
    '}'
  ].join('\n');

  var HTML = '<div class="wrap">' +
    '<span class="txt">' +
      '<b>Blinks Scrobbler v' + EXT_VERSION + ' is out.</b> ' +
      'Faster, more reliable scrobbling, a live “blinks streaming now” count, ' +
      'and it tells you when the next update lands. If you use the extension, ' +
      '<b>update it</b> — older builds keep working but miss all of this.' +
    '</span>' +
    '<a class="cta" href="' + EXT_URL + '">Get v' + EXT_VERSION + ' →</a>' +
    '<button class="x" type="button" aria-label="Dismiss">×</button>' +
    '</div>';

  function start() {
    if (document.getElementById('ext-update-notice')) return;   // never twice

    var el = document.createElement('div');
    el.id = 'ext-update-notice';
    el.setAttribute('role', 'status');
    // The host's own box is set inline and !important, the one thing a page
    // stylesheet (matching it as a plain div) cannot outrank. Fixed to the
    // bottom, out of flow, so no page layout lays it out.
    var host = {
      position: 'fixed', display: 'block',
      left: '0', right: '0', bottom: '0', top: 'auto',
      width: 'auto', height: 'auto', margin: '0', padding: '0', border: '0',
      'max-width': 'none', 'min-width': '0', 'box-sizing': 'border-box',
      'z-index': '2147483000'
    };
    for (var k in host) { if (Object.prototype.hasOwnProperty.call(host, k)) el.style.setProperty(k, host[k], 'important'); }

    var root = el.attachShadow ? el.attachShadow({ mode: 'open' }) : null;
    if (root) root.innerHTML = '<style>' + SHADOW_CSS + '</style>' + HTML;
    else el.innerHTML = '<style>' + SHADOW_CSS + '</style>' + HTML;

    document.body.appendChild(el);

    function dismiss() {
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    (root || el).querySelector('.x').addEventListener('click', dismiss);
    // The CTA navigates to /extension; also mark it read so it does not greet
    // them again on the way back.
    (root || el).querySelector('.cta').addEventListener('click', function () {
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
