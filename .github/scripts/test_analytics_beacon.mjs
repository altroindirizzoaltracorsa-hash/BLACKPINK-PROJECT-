// EVERY PAGE CARRIES THE ANALYTICS BEACON, EXACTLY ONCE.
//
// Run: node .github/scripts/test_analytics_beacon.mjs
//
// Cloudflare Web Analytics counts per hostname, so a page without the snippet
// is simply invisible — its visitors are not undercounted, they are absent,
// and nothing anywhere reports that. The failure is silent at both ends: the
// page works perfectly and the dashboard looks plausible.
//
// This is a drift guard, not a cleverness. The site has eighteen HTML pages at
// the root and new ones get added; the one that ships without the snippet will
// be the one nobody thinks of.
//
// WHY THE SNIPPET IS IN THE MARKUP AT ALL, since Cloudflare offers to inject it
// for you: the automatic option injects into responses CLOUDFLARE serves, and
// this site is served by Vercel with the proxy off (verified: `server: Vercel`,
// no `cf-ray`). Selecting "automatic" there produces a dashboard that reports
// nothing, for ever, with no error — which is exactly what it did before this.
// If anyone ever switches the hosting to sit behind Cloudflare's proxy, the
// snippet here is still correct; it is the automatic setting that is
// conditional, not this.

import { readdirSync, readFileSync } from 'node:fs';

const TOKEN = 'c94b597554df4999a59e325a51c90831';   // the www site, not the apex
const SRC   = 'static.cloudflareinsights.com/beacon.min.js';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const pages = readdirSync('.').filter(f => f.endsWith('.html')).sort();
check(pages.length >= 18, 'found the site\'s HTML pages', `${pages.length} pages`);

console.log('--- every page has the beacon, exactly once');
let missing = [], duped = [], wrongToken = [];
for (const f of pages) {
  const s = readFileSync(f, 'utf8');
  const hits = (s.match(/static\.cloudflareinsights\.com\/beacon\.min\.js/g) || []).length;
  if (hits === 0) missing.push(f);
  // Twice is not harmless: the beacon would report each page view twice and
  // the figures would quietly double for that page only.
  else if (hits > 1) duped.push(`${f} x${hits}`);
  if (hits && !s.includes(TOKEN)) wrongToken.push(f);
}
check(missing.length === 0, 'no page is missing it', missing.join(', ') || 'none');
check(duped.length === 0, 'no page carries it twice', duped.join(', ') || 'none');
check(wrongToken.length === 0, 'every page uses the site\'s own token', wrongToken.join(', ') || 'none');

// The token identifies the site in Cloudflare's dashboard. A typo in one page
// sends that page's traffic nowhere, and the page still works.
console.log('--- the token is the one Cloudflare issued for this site');
const tokens = new Set();
for (const f of pages) {
  const m = readFileSync(f, 'utf8').match(/data-cf-beacon='\{"token":\s*"([0-9a-f]{32})"\}'/);
  if (m) tokens.add(m[1]);
}
check(tokens.size === 1, 'all pages agree on one token', [...tokens].join(', ') || 'none found');
check(tokens.has(TOKEN), 'and it is the expected one', [...tokens][0] || 'none');

// A CSP would block an external script silently from the browser's point of
// view — the page renders, the beacon never loads, the dashboard stays empty.
// There is none today; this fails if one appears without the host allowed.
console.log('--- nothing blocks the script');
let csp = [];
for (const f of [...pages, 'vercel.json']) {
  let s = '';
  try { s = readFileSync(f, 'utf8'); } catch { continue; }
  if (/content-security-policy/i.test(s) && !/cloudflareinsights/i.test(s.slice(
        Math.max(0, s.toLowerCase().indexOf('content-security-policy')),
        s.toLowerCase().indexOf('content-security-policy') + 600))) csp.push(f);
}
check(csp.length === 0,
      'no Content-Security-Policy that omits the beacon host',
      csp.join(', ') || 'no CSP anywhere');

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
