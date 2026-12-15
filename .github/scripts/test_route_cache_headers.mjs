// EVERY APP ROUTE MUST BE REVALIDATED, OR IT FREEZES IN A BROWSER FOR GOOD.
//
// vercel.json rewrites each app route to a static document. A rewritten static
// asset gets NO Cache-Control header of its own, and a response with no
// Cache-Control is cached HEURISTICALLY: the browser invents a lifetime from
// Last-Modified and re-serves it without ever asking the network. That is why
// the headers block exists and sets `max-age=0, must-revalidate` on the app
// routes.
//
// The block lists the routes BY NAME, so adding a rewrite without touching it
// leaves that one route frozen -- and the failure is invisible to everyone
// whose browser has not cached it yet. Reported 2026-12-15 as "/soon no longer
// has the recap teaser": /soon had been added to the rewrites when the
// takeover shipped and never to this list, so a phone that had opened /soon
// once kept re-serving the pre-teaser copy of index.html, with the home page
// rendering under a URL the old build did not know. A fresh browser, and every
// probe run from CI, got the new build and showed nothing wrong.
//
// /recap had the same hole, which would have hit the Recap launch itself.
//
// This compares the two lists directly, so the next route that is rewritten
// and not revalidated fails here instead of in somebody's browser weeks later.
import { readFileSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url).pathname;
const cfg = JSON.parse(readFileSync(ROOT + 'vercel.json', 'utf8'));

let fails = 0;
const check = (cond, name, detail = '') => {
  if (cond) console.log(`  ok   ${name}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${name}${detail ? ` (${detail})` : ''}`); }
};

// A header source is either a literal path, a one-segment alternation
// `/(a|b|c)`, or a sub-path pattern like `/countdowns/:slug*`. Expand the
// alternation so the comparison is route by route rather than string by
// string -- the whole bug was a name missing from inside one of these.
function expand(source) {
  const m = /^\/\(([^)]*)\)$/.exec(source);
  return m ? m[1].split('|').map(n => '/' + n) : [source];
}

const revalidated = new Set();
for (const h of cfg.headers || []) {
  const cc = (h.headers || []).find(k => k.key.toLowerCase() === 'cache-control');
  if (!cc) continue;
  // `must-revalidate` alone is not enough: with a non-zero max-age the browser
  // still serves the stale copy for that long without asking.
  if (!/max-age=0/.test(cc.value) || !/must-revalidate|no-cache|no-store/.test(cc.value)) continue;
  for (const s of expand(h.source)) revalidated.add(s);
}

console.log('\n--- 1. every rewritten app route is revalidated');
// /api/* routes are serverless functions and set their own caching; they are
// not documents a browser can freeze a build into.
const appRoutes = (cfg.rewrites || [])
  .map(r => r.source)
  .filter(s => !s.startsWith('/api/'));

check(appRoutes.length > 10, 'the rewrite list was read', `${appRoutes.length} app routes`);
check(revalidated.size > 10, 'the header list was read', `${revalidated.size} revalidated paths`);

const missing = appRoutes.filter(r => !revalidated.has(r));
check(missing.length === 0,
      'no rewritten route is left without max-age=0, must-revalidate',
      missing.join(', ') || 'all covered');

// THE ROUTES THE SPA ITSELF CLAIMS, from the other direction. A route can
// exist in index.html's PAGE_PATHS and be missing from the rewrites entirely,
// which is a 404 on a hard load rather than a stale page -- different failure,
// same cause (two lists that have to be edited together).
console.log('\n--- 2. every page path the app routes to is rewritten');
const html = readFileSync(ROOT + 'index.html', 'utf8');
const pp = /const PAGE_PATHS\s*=\s*\{([^}]*)\}/.exec(html);
check(!!pp, 'PAGE_PATHS was found in index.html');
if (pp) {
  const paths = [...pp[1].matchAll(/'(\/[^']*)'/g)].map(m => m[1]).filter(p => p !== '/');
  const rewritten = new Set(appRoutes);
  const unrouted = paths.filter(p => !rewritten.has(p));
  check(paths.length > 5, 'the page paths were parsed', `${paths.length} paths`);
  check(unrouted.length === 0,
        'every PAGE_PATHS entry has a rewrite, so a hard load does not 404',
        unrouted.join(', ') || 'all routed');
  // And those same paths must be revalidated -- this is the check that would
  // have caught /soon and /recap on the day each shipped.
  const frozen = paths.filter(p => !revalidated.has(p));
  check(frozen.length === 0,
        'and is revalidated, so a build cannot freeze into a visitor\'s browser',
        frozen.join(', ') || 'all revalidated');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
