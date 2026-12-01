/* SITE-WIDE LAST.FM OUTAGE NOTICE — temporary, added 2026-12-01.
 *
 * WHY IT EXISTS. Last.fm made their API Pro-only on 1 Dec 2026. Our key is
 * answered with error 33 ("Pro Required") on every method, so no Last.fm
 * account can be read and 176 of the board's 212 entries sit at a daily 0
 * until access is restored. The numbers are honest — cron-scrobbles.js throws
 * rather than writing a zero, so rows keep their last-known values — but a fan
 * cannot tell that from the outside, and reads it as their own account having
 * broken. This bar is the answer to those DMs.
 *
 * TO REMOVE when access is back: delete this file and the one
 *   <script src="/lfm-notice.js" defer></script>
 * line from each page (grep lfm-notice.js). Nothing else references it.
 *
 * WHY A SHARED FILE RATHER THAN MARKUP PER PAGE. It has to appear on fifteen
 * documents, and the alternative is fifteen copies of the same CSS, markup and
 * dismissal logic — fifteen places to edit the wording, and fifteen to delete
 * when this is over. It is also the only way the positioning can be right on
 * all of them: index.html has a fixed <nav>, and NONE of the standalone pages
 * (vs, collabs, breaktudo, achievements, projects, girlgroups, awards,
 * 10years, vmas, the guides, the link pages) has one at all, so a hardcoded
 * `top` would be wrong on fourteen of fifteen. The offset is measured instead.
 */
(function () {
  'use strict';

  // Bump the suffix to re-show the bar to everyone who dismissed an older
  // wording. Without that, an edited message reaches only new visitors.
  var KEY = 'bu_lfm_notice_dismissed_v1';

  // index.html's embed modes (?embed=ltal / vmaboard / votecard) render ONE
  // card inside an iframe and hide every other child of <body>. The bar would
  // be hidden by that rule, but the body padding below would still be applied
  // and would push the embedded card down inside its frame. So: never run.
  if (/\bembed-/.test(document.documentElement.className || '')) return;

  // Storage throws in a private window or with site data blocked, and must
  // never be the reason a page fails to render. Worst case the bar reappears.
  try { if (localStorage.getItem(KEY) === '1') return; } catch (e) {}

  // PAGE-LEVEL CSS — the only rules that touch the host document. Everything
  // that draws the bar lives in the shadow root below, out of reach of the
  // page's own stylesheets.
  var PAGE_CSS = [
    ':root { --lfm-notice-h: 0px; --lfm-notice-top: 0px; }',
    /* The bar is fixed, so the page has to be pushed down by its height or it
       starts underneath it. Fixed siblings ignore body padding, which is why
       .playlist-banner (index.html only) needs its own line. */
    'body.has-lfm-notice { padding-top: var(--lfm-notice-h); }'
  ].join('\n');

  // SHADOW CSS. Scoped to the shadow root, so a page rule for `p`, `div` or
  // `button` cannot reach it and its rules cannot leak out. This is not
  // belt-and-braces: on extension-link.html and vote-link.html the page's own
  // stylesheet collapsed the paragraph to ZERO width in the light DOM, which
  // wrapped the sentence one character per line and made the bar 1398px tall.
  // Fifteen hand-written documents is too many to audit for that; isolation
  // makes the bar render identically on all of them by construction.
  var SHADOW_CSS = [
    ':host { all: initial; }',
    '.bar {',
    '  display: flex; align-items: flex-start; gap: 0.7rem;',
    '  padding: 0.75rem 1.5rem;',
    '  background: rgba(42,13,22,0.97);',
    '  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);',
    '  border-bottom: 1px solid rgba(255,0,102,0.45);',
    '  box-shadow: inset 3px 0 0 var(--pink, #ff0066);',
    '  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);',
    '  box-sizing: border-box; width: 100%;',
    '}',
    '.icon { font-size: 1rem; line-height: 1.4; flex: 0 0 auto; }',
    '.text {',
    '  margin: 0; flex: 1 1 auto; min-width: 0;',
    '  font-size: 0.78rem; line-height: 1.55; color: var(--white, #fff);',
    '}',
    '.text b { color: var(--pink, #ff0066); font-weight: 700; }',
    '.text a { color: var(--white, #fff); text-decoration: underline; }',
    '.text a:hover { color: var(--pink, #ff0066); }',
    '.x {',
    '  flex: 0 0 auto; background: transparent; border: 0; cursor: pointer;',
    '  color: var(--white, #fff); opacity: 0.6; font-size: 1.3rem; line-height: 1;',
    '  padding: 0 0.2rem; font-family: inherit;',
    '}',
    '.x:hover { opacity: 1; color: var(--pink, #ff0066); }',
    '@media (max-width: 600px) {',
    '  .bar { padding: 0.7rem 1rem; gap: 0.5rem; }',
    '  .text { font-size: 0.72rem; line-height: 1.5; }',
    '}'
  ].join('\n');

  // The Badges link only means something on index.html, which is the only
  // document that defines goToMyBadges(). Everywhere else it is a plain
  // navigation to /badges, which lands on the same place.
  var HTML = '<div class="bar">' +
    '<span class="icon" aria-hidden="true">⚠️</span>' +
    '<p class="text">' +
      '<b>Last.fm changed their API on 1 December</b> — apps now need a paid Pro ' +
      'subscription to read listening data, so Last.fm plays aren’t counting right now. ' +
      '<b>Nothing is wrong with your account</b>, and nothing is lost: your all-time totals ' +
      'will catch up once access is restored. To keep counting in the meantime, get the ' +
      '<a href="/extension">Blinks Scrobbler extension</a>, which sends plays straight to us and ' +
      'does not use Last.fm — or link ListenBrainz, Stats.fm or Musicat in ' +
      '<a href="/badges">My Badges</a>.' +
    '</p>' +
    '<button class="x" type="button" aria-label="Dismiss this notice">×</button>' +
    '</div>';

  var el = null;

  // WHERE THE TOP OF THE BAR IS. index.html pins a <nav> to the top; the
  // standalone pages have no nav at all, so there the answer is 0. Measuring
  // beats a per-page constant: it is also right when the nav changes height
  // between breakpoints, which it does (about 75px wide, 58px on a phone).
  function topOffset() {
    var best = 0, cands = document.querySelectorAll('nav, header, .nav, #nav');
    for (var i = 0; i < cands.length; i++) {
      var e = cands[i], s = window.getComputedStyle(e);
      if (s.position !== 'fixed' && s.position !== 'sticky') continue;
      if (s.display === 'none' || s.visibility === 'hidden') continue;
      var r = e.getBoundingClientRect();
      if (r.top <= 2 && r.height > best) best = r.height;
    }
    return Math.round(best);
  }

  // The height is measured, never assumed: the text rewraps from two lines on
  // a desktop to five on a phone, and a hardcoded number is wrong on the first
  // device that disagrees — silently, as an overlap.
  // ── MOVE WHAT THE BAR WOULD OTHERWISE COVER ──────────────────────────────
  //
  // body padding shifts the PAGE, but a position:fixed element ignores it and
  // simply ends up underneath the bar. On /awards that hid the "back to
  // blinks united" link -- the only way back to the site from a page that IS
  // the front door -- and the same `.back` mark is on /10years, /achievements,
  // /breaktudo, /collabs and /vmas, with a fixed `.accent-bar` on two of them
  // and the playlist banner on index.
  //
  // MEASURED, NOT LISTED BY SELECTOR. Fifteen hand-written stylesheets is too
  // many to audit, the rules are formatted differently in each (a grep for
  // them finds a different subset depending on how it is written), and the
  // next page added would be missed silently. So: find what is actually
  // sitting in the band the bar occupies, and move it down by the bar's
  // height.
  //
  // THE BAND IS THE WHOLE POINT, not "anything near the top". On index the
  // bar sits BELOW the fixed nav, and shifting that nav would push it off its
  // own position for no reason -- so only elements starting at or after the
  // bar's own top qualify. A full-viewport overlay is excluded by height: it
  // is a backdrop, not something the bar covers.
  var shifted = [];
  function shiftCoveredFixed(top, h) {
    for (var i = 0; i < shifted.length; i++) {
      shifted[i].el.style.setProperty('top', shifted[i].orig, 'important');
    }
    shifted = [];
    if (!h) return;
    var vh = window.innerHeight || 0;
    var all = document.body ? document.body.querySelectorAll('*') : [];
    for (var j = 0; j < all.length; j++) {
      var e = all[j];
      if (e === el) continue;
      var cs = window.getComputedStyle(e);
      if (cs.position !== 'fixed') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = e.getBoundingClientRect();
      if (!r.height || !r.width) continue;
      if (r.height > vh * 0.5) continue;          // a backdrop, not a bar
      if (r.top < top - 2) continue;              // above the bar (e.g. the nav)
      if (r.top > top + h + 8) continue;          // below it already
      var cur = parseFloat(cs.top);
      if (!isFinite(cur)) continue;               // positioned by bottom/auto
      // A NEGATIVE top means "parked out of view on purpose", not "sitting
      // under the bar". 10years.html hides a 1px #yt-holder at top:-2px for
      // its background player; shifting that by the bar's height dragged it
      // back into the layout, which is the opposite of what it asked for.
      if (cur < 0) continue;
      shifted.push({ el: e, orig: e.style.top || '' });
      e.style.setProperty('top', (cur + h) + 'px', 'important');
    }
  }

  function measure() {
    if (!el) return;
    var s = document.documentElement.style;
    var top = topOffset();
    var h = el.offsetHeight;
    s.setProperty('--lfm-notice-top', top + 'px');
    s.setProperty('--lfm-notice-h', h + 'px');
    shiftCoveredFixed(top, h);
  }

  function dismiss() {
    if (!el) return;
    el.hidden = true;
    document.body.classList.remove('has-lfm-notice');
    var s = document.documentElement.style;
    s.setProperty('--lfm-notice-h', '0px');
    shiftCoveredFixed(0, 0);   // put back whatever the bar had displaced
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
  }

  function start() {
    if (document.getElementById('lfm-notice')) return;   // never twice

    var style = document.createElement('style');
    style.id = 'lfm-notice-style';
    style.textContent = PAGE_CSS;
    document.head.appendChild(style);

    el = document.createElement('div');
    el.id = 'lfm-notice';
    el.setAttribute('role', 'status');
    // THE HOST'S OWN LAYOUT IS SET INLINE AND !important. `all: initial` in
    // the shadow root cannot protect the host element itself — page CSS can
    // still match it as a `div`, and on two of these pages that is exactly
    // what went wrong. Inline !important is the one declaration a page
    // stylesheet cannot outrank.
    var host = {
      position: 'fixed', top: 'var(--lfm-notice-top, 0px)', left: '0', right: '0',
      width: 'auto', height: 'auto', margin: '0', padding: '0', border: '0',
      'max-width': 'none', 'min-width': '0', 'min-height': '0', display: 'block',
      'z-index': '160'   /* over .playlist-banner (150), under nav (200) */
    };
    for (var k in host) { if (Object.prototype.hasOwnProperty.call(host, k)) el.style.setProperty(k, host[k], 'important'); }

    var root = el.attachShadow ? el.attachShadow({ mode: 'open' }) : null;
    if (root) {
      root.innerHTML = '<style>' + SHADOW_CSS + '</style>' + HTML;
    } else {
      // No shadow DOM (very old browser): fall back to light DOM with the
      // shadow stylesheet inlined. It may be restyled by the page, but the
      // message still reaches the reader, which is the point.
      el.innerHTML = '<style>' + SHADOW_CSS + '</style>' + HTML;
    }
    document.body.appendChild(el);
    (root || el).querySelector('.x').addEventListener('click', dismiss);
    document.body.classList.add('has-lfm-notice');

    measure();
    window.addEventListener('resize', measure);
    // Web fonts land after first paint and rewrap the text, so the first
    // measurement can be a line short. ResizeObserver catches that; the
    // resize listener is the fallback where it is unavailable.
    if (window.ResizeObserver) {
      try { new window.ResizeObserver(measure).observe(el); } catch (e) {}
    }
  }

  // `defer` normally means the body is already there, but the file is also
  // safe to include without it.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  // Exposed so index.html's own code (or a console) can close it.
  window.dismissLfmNotice = dismiss;
})();
