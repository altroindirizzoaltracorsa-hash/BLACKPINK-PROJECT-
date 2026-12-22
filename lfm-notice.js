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

  // DISMISSAL IS NOT PERMANENT, AND THAT IS THE POINT.
  //
  // The first version wrote a localStorage flag and never showed the bar
  // again. That is wrong for this message: a fan who taps the x is not
  // telling us their plays are counting, they are telling us they have read
  // the sentence. Silencing it for good leaves them permanently uncounted and
  // permanently uninformed, which is the exact situation the bar exists to
  // end -- and it was reported from the other side too, as "the banner is not
  // there" on a browser that had dismissed it hours earlier.
  //
  // So there are two separate things, and only one of them is forever:
  //   SESSION_KEY  the x. Quiet for this browsing session, back next visit.
  //   COVERED_KEY  set when we have SEEN a scrobbler that still works on this
  //                account. That is the real end condition -- the fan is
  //                counting again, so there is nothing left to tell them.
  //
  // The old permanent key is deliberately NOT read any more. Every flag it
  // holds was written under the old rule, by someone who could not have been
  // agreeing to the new one, and leaving it honoured would keep the bar
  // hidden from exactly the fans who dismissed it before it mentioned the
  // extension at all.
  var SESSION_KEY = 'bu_lfm_hidden_session';
  var COVERED_KEY = 'bu_lfm_covered_v1';

  // Anything here reaches the board without Last.fm, so a fan who has one is
  // counting and does not need telling. Last.fm and Libre.fm are absent on
  // purpose: Last.fm is the thing that is down, and Libre.fm has been
  // unreachable from our servers since Cloudflare started refusing them.
  // CHARTSFY WAS MISSING HERE UNTIL 2026-12-20, AND THE OMISSION WORKED
  // AGAINST THE ONE THING THIS BAR IS FOR. It has counted since 2026-12-16
  // (measured end to end: daily_addicted rose by exactly the 17 plays
  // Chartsfy reported), so a fan who connects it IS counting again — and the
  // bar kept telling them, every visit, for ever, that their plays would not
  // add to the daily goal until they connected a scrobbler. The recruiting
  // surface was calling the newest recruit's choice a failure.
  //
  // It belongs here on exactly the terms the bar states: Chartsfy fills
  // TODAY and THIS WEEK, which is the streak and the daily goal, and those
  // are the two things this sentence promises to fix. It does NOT feed
  // all-time — and it does not need to, because the bar already says the
  // all-time numbers are safe and were never the thing at risk.
  var WORKING_SOURCES = ['statsfm', 'listenbrainz', 'musicat', 'extension', 'chartsfy'];

  // index.html's embed modes (?embed=ltal / vmaboard / votecard) render ONE
  // card inside an iframe and hide every other child of <body>. The bar would
  // be hidden by that rule, but the body padding below would still be applied
  // and would push the embedded card down inside its frame. So: never run.
  if (/\bembed-/.test(document.documentElement.className || '')) return;

  // Storage throws in a private window or with site data blocked, and must
  // never be the reason a page fails to render. Worst case the bar reappears,
  // which is the right way for this to fail.
  function suppressed() {
    try { if (localStorage.getItem(COVERED_KEY) === '1') return true; } catch (e) {}
    try { if (sessionStorage.getItem(SESSION_KEY) === '1') return true; } catch (e) {}
    return false;
  }
  // DEFINED BEFORE THE EARLY RETURN, DELIBERATELY. If this only existed on
  // pages that render the bar, then once COVERED_KEY was set the script would
  // return here, the hook would never be defined, and a fan who unlinked
  // their last working scrobbler could never be told again -- the flag would
  // be one-way for the one person it most needs to reach. Caught by the test
  // below, not by reading this.
  /* THE REAL END CONDITION: a scrobbler that still works.
   *
   * Called by index.html once it has loaded the signed-in fan's linked
   * accounts -- the one place on the site that knows them, and which costs
   * nothing extra because that query already happens. Pass the list of source
   * names; if any of them still reaches the board without Last.fm, the bar
   * goes away and stays away.
   *
   * It also CLEARS the flag when the last working source is removed, so a fan
   * who unlinks Stats.fm starts being told again. A one-way flag would quietly
   * leave them uncounted and unwarned, which is this bar's whole failure mode
   * in miniature.
   */
  window.lfmNoticeCovered = function (sources) {
    var list = [].concat(sources || []).map(function (x) {
      return String((x && x.source) || x || '').toLowerCase();
    });
    var covered = list.some(function (x) { return WORKING_SOURCES.indexOf(x) >= 0; });
    try {
      if (covered) localStorage.setItem(COVERED_KEY, '1');
      else localStorage.removeItem(COVERED_KEY);
    } catch (e) {}
    if (covered && el) {
      setShown(el, false);
      document.body.classList.remove('has-lfm-notice');
      document.documentElement.style.setProperty('--lfm-notice-h', '0px');
    }
    return covered;
  };

  /* DOES THIS FAN STILL NEED TELLING? The bar's own rule, exported.
   *
   * NOTHING CALLS THIS TODAY, AND THAT IS DELIBERATE RATHER THAN ROT. It was
   * written on 2026-12-20 so index.html's auto-opening scrobbler sheet would
   * open for EXACTLY the population this bar is for, instead of re-deriving
   * that and drifting from it. The owner dropped the gate a day later —
   * "show it for everyone, every time they log in until we get everyone on at
   * least one of the two options" — because the sheet is not only "connect
   * something": it is Chartsfy vs the extension and the don't-double-count
   * rule, which a fan with one of the two still needs.
   *
   * So it is kept for the end of that campaign, when the sheet is narrowed
   * again or removed. Restoring the gate is one `if` in
   * maybeAutoOpenScrobblerHelp. If this comment ever stops matching what
   * index.html does, THIS is the half that is wrong — the fault this file
   * keeps recording is an annotation outliving the behaviour it describes.
   *
   * DEFINED HERE, ABOVE THE EARLY RETURN, for the reason lfmNoticeCovered is
   * — once COVERED_KEY is set this script returns before the bar is built, so
   * a hook defined later would not exist for the fans it must answer for.
   */
  window.lfmNoticeNeeded = function () {
    return !suppressed() && !onQuietRoute();
  };

  // NOT ON THE RECAP. Asked for by the owner 2026-12-13.
  //
  // The Recap is a celebration a fan opens to see their own year, and this bar
  // took the whole first screen of it -- about 550px of the first 950 on a
  // phone -- so the first thing they met was a long warning in a red box. The
  // message is right everywhere else and wrong THERE; it is not dropped, it is
  // withheld on one route.
  //
  // A ROUTE, NOT A PAGE LOAD. The Recap is an SPA route reached through
  // showPage(), so a fan can arrive by tapping a link (no load at all) or on a
  // shared URL (a real load). Both have to be covered, and leaving has to put
  // the bar back -- otherwise the first tap into it silences the notice for
  // the rest of the visit, on every other page.
  //
  // THREE PATHS. /wrapped was this page's address until 2026-12-13 and every
  // link and downloaded card already out there carries it, so it still serves
  // the page and still has to be quiet. /soon is the landing takeover, which
  // is the FIRST thing a visitor sees until the Recap opens -- the bar there
  // is 450px of red warning above a celebration, which is the exact
  // complaint that produced this function.
  //
  // The takeover's own call to action is "link a scrobbler", so the bar is
  // not even adding anything there: it is the same ask, at ten times the
  // size, in a colour that reads as an error.
  function onQuietRoute() {
    try { return /^\/(recap|wrapped|soon)(\/|$)/.test(window.location.pathname || ''); }
    catch (e) { return false; }
  }
  // HIDING IT TAKES BOTH, and this is why.
  //
  // The host's layout is set inline with !important (see the `host` map
  // below) because page stylesheets on fifteen hand-written documents were
  // reaching it as a plain `div`. One of those declarations is
  // `display: block !important` -- which OUTRANKS the `display: none` that
  // the `hidden` attribute gets from the UA stylesheet. So `el.hidden = true`
  // set the attribute, satisfied every assertion anyone wrote against it, and
  // did not hide anything.
  //
  // That is how "keep the bar off the Recap" shipped on 2026-12-13 looking
  // correct: el.hidden was true, --lfm-notice-h was 0px, body.has-lfm-notice
  // was gone, and the bar was still painted over the top of the page. It went
  // unreported because anyone who had dismissed the bar once never saw it
  // again anyway.
  //
  // So visibility is set in the same place and the same way as the rest of
  // the host's layout, and the attribute is kept in step for assistive tech.
  function setShown(el, shown) {
    if (!el) return;
    el.hidden = !shown;
    el.style.setProperty('display', shown ? 'block' : 'none', 'important');
  }

  var routeHidden = false;    // hidden because of where we are
  var userDismissed = false;  // hidden because the fan closed it

  if (suppressed()) return;

  // PAGE-LEVEL CSS — the only rules that touch the host document. Everything
  // that draws the bar lives in the shadow root below, out of reach of the
  // page's own stylesheets.
  var PAGE_CSS = [
    ':root { --lfm-notice-h: 0px; --lfm-notice-top: 0px; }',
    /* The bar is absolutely positioned, so it is out of flow and reserves no
       space of its own; this is what keeps the page from starting underneath
       it. Nothing else is moved: the bar starts BELOW whatever is pinned to
       the top of each page rather than shoving it out of the way. */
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
      // THE FIRST THING A FAN READS MUST BE THAT THIS DOES NOT COST THEM
      // ANYTHING. The earlier wording opened with "apps now need a paid Pro
      // subscription", which is true but reads, at a glance, as a bill being
      // handed to the reader. The subscription Last.fm now requires is held
      // by the APPLICATION that reads the data -- us -- and a fan's own
      // scrobbling is completely unaffected by the change.
      '<b>Last.fm changed their API on 1 December.</b> ' +
      '<b>You don’t need Pro — your scrobbling still works normally.</b> ' +
      'The paid subscription is needed on <b>our</b> side, to read your plays and count ' +
      'them here. Your all-time numbers are safe and there is no need to unlink Last.fm, but ' +
      '<b>your streak stays frozen</b> and your plays will not add to the daily goal until you ' +
      'connect another scrobbler. ' +
      // CHARTSFY IS NAMED FIRST AND SOLD ON THE ONE THING NOTHING ELSE
      // OFFERS: it reads the Last.fm account the fan already has. Every
      // other option on this bar asks them to START a scrobbler — a new
      // app, a new import, a new habit — which is a far bigger ask of
      // someone whose plays are already being scrobbled perfectly well and
      // are simply unreadable by us. "Keep the account you have" is the
      // whole pitch, and it was missing from this sentence entirely.
      '<b>Keeping your Last.fm? Connect it to <a href="/account">Chartsfy</a></b> — we read ' +
      'your plays through them, and nothing about how you listen changes. ' +
      'On a computer the <a href="/extension">Blinks Scrobbler extension</a> counts the most; ' +
      '<a href="/badges">Stats.fm, Musicat and ListenBrainz</a> work on both.' +
    '</p>' +
    '<button class="x" type="button" aria-label="Hide this for now" title="Hide for now \u2014 it will be back next visit, until another scrobbler is connected">×</button>' +
    '</div>';

  var el = null;

  // ── WHERE THE BAR SITS, AND WHY IT IS NOT position:fixed ────────────────
  //
  // It was fixed, pinned under the nav. Two things were wrong with that, both
  // reported from the live site rather than found here:
  //
  //   1. A fixed bar covers a strip of the page FOR EVER. Scroll, and the
  //      hero slides underneath it -- "the banner shouldn't hide the actual
  //      page". Padding the body only clears it at scroll position 0; there
  //      is no amount of padding that fixes the other 100% of the scroll.
  //   2. The playlist banner is revealed LATE by the site's own code, after
  //      this script has measured, so it kept its top:80px and ended up
  //      behind the bar. Two bars, one visible.
  //
  // So the bar is in the document flow now. It takes its own space, the page
  // follows it, and it scrolls away like everything else -- it cannot hide
  // content it is not next to. And instead of MOVING other people's fixed
  // elements out of its way (which is what the old version did, and what
  // dragged a hidden 1px player back into view on /10years), it simply
  // starts below them.
  //
  // CLEARANCE IS MEASURED, NOT ASSUMED. Each of these fifteen documents has
  // different furniture pinned to its top: index has a nav and the playlist
  // banner, six pages have a fixed `.back` mark, two of those also an
  // `.accent-bar`, and the standalone pages have no nav at all. The margin is
  // the lowest edge of whatever is actually pinned there.
  function clearanceTop() {
    var low = 0;
    var all = document.body ? document.body.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e === el || (el && el.contains(e))) continue;
      var cs = window.getComputedStyle(e);
      if (cs.position !== 'fixed') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (parseFloat(cs.opacity) === 0) continue;
      var r = e.getBoundingClientRect();
      if (!r.height || !r.width) continue;
      // A backdrop or dialog covers the viewport; it is not furniture to sit
      // under, and treating it as such would push the bar off the screen.
      if (r.height > window.innerHeight * 0.5) continue;
      // Only things actually pinned at the TOP. A chat button at the bottom
      // right is fixed too, and is none of our business.
      if (r.top > 120) continue;
      // Scroll position matters: getBoundingClientRect is viewport-relative,
      // so this is only meaningful while we are at the top of the page.
      var bottom = r.bottom;
      if (bottom > low) low = bottom;
    }
    return Math.max(0, Math.round(low));
  }

  function measure() {
    if (!el || el.hidden) return;
    // Only meaningful at the top of the page, since the clearance is read
    // from viewport-relative boxes. Re-measuring mid-scroll would compute a
    // smaller margin and make the bar jump.
    if ((window.pageYOffset || document.documentElement.scrollTop || 0) > 4) return;
    var top = clearanceTop();
    el.style.setProperty('top', top + 'px', 'important');
    var st = document.documentElement.style;
    st.setProperty('--lfm-notice-top', top + 'px');
    st.setProperty('--lfm-notice-h', el.offsetHeight + 'px');
  }

  function dismiss() {
    if (!el) return;
    userDismissed = true;
    // setShown, not el.hidden: the X had the same bug as the route hide --
    // it set the attribute, cleared the body padding, and left the bar
    // painted over the page. It only LOOKED like it worked because dismiss
    // also writes the session key, so the next page load never mounts it.
    setShown(el, false);
    document.body.classList.remove('has-lfm-notice');
    var s = document.documentElement.style;
    s.setProperty('--lfm-notice-h', '0px');
    try { sessionStorage.setItem(SESSION_KEY, '1'); } catch (e) {}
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
    // ABSOLUTE, NOT FIXED AND NOT IN FLOW -- the only one of the three that
    // satisfies both requirements at once.
    //
    //   fixed    scrolls with nothing, so it covers a strip of the page for
    //            ever. That is the bug being fixed here.
    //   in flow  scrolls away correctly, but becomes a CHILD of whatever
    //            layout the body uses -- and extension-link and vote-link
    //            centre their card with `display:flex`, where the bar was
    //            stretched to the full height of the viewport (900px) and
    //            pushed the page 74px wide. Measured, not predicted.
    //   absolute scrolls away with the document AND is out of flow, so a
    //            flex or grid body does not lay it out at all.
    //
    // Its space is reserved with padding on the body instead, which a flex
    // body honours without trying to lay the bar out.
    var host = {
      position: 'absolute', display: 'block',
      top: '0px', left: '0', right: '0', bottom: 'auto',
      width: 'auto', height: 'auto', margin: '0', padding: '0', border: '0',
      float: 'none', 'max-width': 'none', 'min-width': '0', 'min-height': '0',
      'box-sizing': 'border-box', 'z-index': '160'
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
    // First child, so it reads as a band at the top of the page rather
    // than something that arrives underneath the footer.
    document.body.insertBefore(el, document.body.firstChild);
    (root || el).querySelector('.x').addEventListener('click', dismiss);

    // Decided BEFORE the class goes on, not undone after: mounting it visible
    // and hiding it a tick later is a red band that flashes on the one page
    // it is meant to stay off.
    routeHidden = onQuietRoute();
    if (routeHidden) {
      setShown(el, false);
      document.documentElement.style.setProperty('--lfm-notice-h', '0px');
    } else {
      document.body.classList.add('has-lfm-notice');
    }

    measure();
    window.addEventListener('resize', measure);
    // Web fonts land after first paint and rewrap the text, so the first
    // measurement can be a line short. ResizeObserver catches that; the
    // resize listener is the fallback where it is unavailable.
    if (window.ResizeObserver) {
      try { new window.ResizeObserver(measure).observe(el); } catch (e) {}
    }

    // THE PLAYLIST BANNER ARRIVES LATE, and that is what put it behind the
    // bar: the site reveals it from `display:none` once its fetch returns,
    // long after this script has measured, so the clearance was computed
    // without it. Nothing fires an event we could listen for.
    //
    // So watch the body for the kinds of change that move top furniture --
    // a child added, or a style/class/hidden attribute flipped -- and
    // re-measure. Coalesced into one pass per frame, because toggling a
    // banner touches several attributes in a row and each would otherwise
    // force its own layout read.
    // The same observer carries the route check. An SPA navigation toggles
    // `.page` elements' class and display, which is exactly the mutation this
    // is already watching -- so there is nothing new to hook, and no coupling
    // to index.html's own routing.
    function syncRoute() {
      var hide = onQuietRoute();
      if (hide === routeHidden) return;
      routeHidden = hide;
      // A fan who closed it stays closed. Route hiding is a second, separate
      // reason to be invisible and must not undo the first.
      if (!el || userDismissed) return;
      if (hide) {
        setShown(el, false);
        document.body.classList.remove('has-lfm-notice');
        document.documentElement.style.setProperty('--lfm-notice-h', '0px');
      } else {
        setShown(el, true);
        document.body.classList.add('has-lfm-notice');
      }
    }
    var queued = false;
    function remeasure() {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(function () { queued = false; syncRoute(); measure(); });
    }
    // Back/forward changes the route without touching the DOM first.
    window.addEventListener('popstate', remeasure);
    if (window.MutationObserver) {
      try {
        new window.MutationObserver(remeasure).observe(document.body, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['style', 'class', 'hidden'],
        });
      } catch (e) {}
    }
    // A backstop for anything the observer cannot see -- a stylesheet landing
    // late, a web font changing the nav's height. Three cheap passes over the
    // first few seconds, then it stops; this is not a polling loop.
    [400, 1500, 4000].forEach(function (ms) { window.setTimeout(measure, ms); });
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
