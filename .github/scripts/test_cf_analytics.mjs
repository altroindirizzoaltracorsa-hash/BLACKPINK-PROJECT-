// THE CLOUDFLARE READ ANSWERS IN THE SAME SHAPE THE REDIS COUNTER DID.
//
// Run: node .github/scripts/test_cf_analytics.mjs
//
// The whole design rests on one claim — that `/api/cf-analytics` and
// `/api/proxy-image?visit=stats` return the same shape, so the admin tile is
// a URL swap rather than a second renderer. If that drifts, the tile renders
// a blank chart against a successful response: `ok: true`, no error, nothing
// on screen. There is no louder symptom to wait for, which is why it is
// pinned here instead.
//
// What this canNOT check: whether Cloudflare's GraphQL dataset really has
// dimensions called `requestPath`, `refererHost` and `countryName`. That
// needs a live token, and the handler is built to answer the question
// instead of hiding it (`?fields=1`, and GraphQL errors passed through
// verbatim). Asserting those names here would only pin my own guess.

import { readFileSync } from 'node:fs';
import { buildQuery, buildSiteTagQuery, mapResponse, DATASET } from '../../api/cf-analytics.js';

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const html = readFileSync('index.html', 'utf8');
const api  = readFileSync('api/cf-analytics.js', 'utf8');

const today = new Date().toISOString().slice(0, 10);
const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// A response with a hole in it on purpose: Cloudflare returns only the days
// it saw, and the day between must come back as a zero rather than vanish.
const sample = {
  data: { viewer: { accounts: [{
    daily: [
      { dimensions: { date: dayAgo(2) }, count: 40, sum: { visits: 10 } },
      { dimensions: { date: today },     count: 9,  sum: { visits: 3  } },
    ],
    pages:     [{ dimensions: { requestPath: '/streams' }, count: 6 },
                { dimensions: { requestPath: '/' },        count: 3 }],
    referrers: [{ dimensions: { refererHost: '' },         count: 7 },
                { dimensions: { refererHost: 'x.com' },    count: 2 }],
    countries: [{ dimensions: { countryName: 'Mexico' },   count: 9 }],
  }] } },
};

console.log('--- the shape the renderer reads');
const m = mapResponse(sample, { days: 3 });
check(!!m, 'a well-formed response maps');
for (const k of ['days', 'total', 'pages', 'referrers', 'countries']) {
  check(m && k in m, `carries .${k}`, 'the tile reads this key');
}
check(Array.isArray(m.days) && m.days.every(r => 'day' in r && 'visitors' in r),
      'every row is {day, visitors}', 'same as ?visit=stats');
check(m.pages.every(p => 'name' in p && 'count' in p),
      'breakdowns are {name, count}', 'same as ?visit=stats');

console.log('--- the window is complete, newest first');
check(m.days.length === 3, 'one row per day asked for', `${m.days.length} rows`);
check(m.days[0].day === today, 'newest first', m.days[0].day);
// The middle day is the one Cloudflare never mentioned.
check(m.days[1].visitors === 0, 'a day with no data reads 0, it is not missing');
check(m.days[0].visitors === 3 && m.days[2].visitors === 10, 'real days keep their figures');
check(m.total === 13, 'total sums visits, not page views', String(m.total));
check(m.pageViews === 49, 'page views are carried separately', String(m.pageViews));
check('sampleInterval' in m, 'the sample interval reaches the caller');

console.log('--- a blank referrer is named, not rendered as an empty row');
const direct = m.referrers.find(r => r.count === 7);
check(direct && direct.name === '(direct)', 'empty refererHost becomes (direct)', direct?.name);
check(m.referrers.every(r => r.name), 'no nameless rows survive');

console.log('--- the query asks for what the mapper reads');
const q = buildQuery({ siteTag: 'abc123', start: '2026-12-01T00:00:00.000Z', end: '2026-12-03T12:00:00.000Z' });
check(q.includes(DATASET), 'queries the RUM dataset', DATASET);
for (const dim of ['requestPath', 'refererHost', 'countryName', 'date']) {
  check(q.includes(dim), `asks for ${dim}`, 'the mapper reads this dimension');
}
check(q.includes('sum { visits }'), 'asks for visits', 'the headline figure');
// Adaptive dataset: counts come back already scaled by the sample interval,
// so at 10 a country with one real visitor reads 0 or 10 and never 1. Without
// this the panel cannot tell 'nobody came' from 'not sampled'.
check(q.includes('avg { sampleInterval }'), 'asks how heavily sampled the data is');
// One request, four aggregations. Four round trips would be four times the
// latency for nothing.
// Counting the bare dataset name also catches the Filter_InputObject type,
// which is not an aggregation. Count the call sites.
check((q.match(new RegExp(DATASET + '\\(', 'g')) || []).length === 4,
      'all four aggregations are in one request',
      `${(q.match(new RegExp(DATASET + '\\(', 'g')) || []).length} call sites`);

console.log('--- the query names no GraphQL type');
// A `$filter: <name>!` declaration has to name the input type exactly, and
// the name is not the dataset's: the types carry an `Account` prefix
// (`AccountRumPageloadEventsAdaptiveGroupsDimensions`, read off the schema).
// The first version declared the unprefixed name and Cloudflare would have
// rejected the whole query. An inline filter names no type, so this fails if
// anyone reintroduces a typed variable.
check(!/Filter_InputObject/.test(q), 'no input-object type name to get wrong');
check(!/\$filter/.test(q), 'the filter is inlined, not a typed variable');
check(q.includes('siteTag: "abc123"'), 'the site tag reaches the filter');
// Preview deployments and localhost carry the same beacon and report under
// the same site tag — a live read found 127.0.0.1 and nine
// blackpink-project-*.vercel.app hosts inside one day's figures. Without
// this filter our own development traffic is counted as audience.
check(/requestHost: "[a-z0-9.-]+"/.test(q), 'the query is pinned to one host');
let threwHost = false;
try { buildQuery({ siteTag: 'abc', host: 'a" }', start: 'x', end: 'y' }); } catch { threwHost = true; }
check(threwHost, 'a host that is not a hostname is refused');
check(q.includes('datetime_geq: "2026-12-01T00:00:00.000Z"'), 'the window reaches the filter');
// Inlining means the value is pasted into the query text, so it is validated.
let threw = false;
try { buildQuery({ siteTag: 'abc"} evil', start: 'x', end: 'y' }); } catch { threw = true; }
check(threw, 'a site tag that is not a plain token is refused');

console.log('--- the site tag is found without the REST site listing');
// That listing answered 403 under a token carrying Account Analytics: Read,
// and Cloudflare's docs disagree about which permission it needs. siteTag is
// a dimension of the dataset itself, so the analytics permission we already
// have can answer it.
const sq = buildSiteTagQuery({ start: 'A', end: 'B' });
check(sq.includes('siteTag') && sq.includes('requestHost'), 'it groups by site tag and host');
check(!api.includes('rum/site_info'), 'the REST site listing is gone');

console.log('--- no named timezone anywhere in the handler');
// Every instance of the day-boundary bug on this site reached a local hour by
// a different route, so the rule is that server code never names a zone at
// all. Cloudflare's `date` is already a UTC date; there is nothing to convert.
// Anchored on the IANA area names, not on "word/word" — the loose version
// flags 'application/json' and a test that cries wolf gets switched off.
const zone = api.match(
  /['"](Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|US|Etc)\/[A-Za-z_]+['"]/g) || [];
check(zone.length === 0, 'no IANA timezone string', zone.join(', ') || 'none');

console.log('--- the client falls back for ONE reason only');
// A fallback on any error would quietly revert to the counter we are in the
// middle of removing — an expired token would read as business as usual and
// nobody would find out until the Redis counter was gone too.
const fb = html.match(/usedFallback = true/);
check(!!fb, 'the fallback exists');
const guard = html.match(/d\.reason === 'not configured'[\s\S]{0,120}?usedFallback = true/);
check(!!guard, "it is guarded on reason === 'not configured'", 'never on a generic failure');
check(/cf-analytics\?days=/.test(html), 'Cloudflare is tried first');

console.log('--- the panel always says which source it is showing');
// The two sources count different things: Cloudflare's visits are arrivals,
// ours were unique browsers. An unlabelled figure gets compared with last
// week's and read as a change in traffic.
check(/Cloudflare · visits \(arrivals\)/.test(html), 'the Cloudflare label names the unit');
check(/unique browsers per UTC day/.test(html), 'our label names the unit');
check(/d\.source === 'cloudflare'/.test(html), 'the label is driven by the response, not assumed');

console.log('--- the default window is one that comes back unsampled');
// Measured 2026-12-03 on the same day's data: 7 days reports sampleInterval 1
// and 86 visits; 30 days reports 50, every figure a multiple of ten. A wide
// default turns exact counts into estimates and drops small countries
// entirely, which is how a real visitor went missing from the panel.
const sel = html.match(/id="admin-visitors-range"[\s\S]{0,1400}?<\/select>/);
check(!!sel, 'the range selector is there');
check(/<option value="7" selected>/.test(sel?.[0] || ''), 'it defaults to 7 days');
check(/value \|\| 7\)/.test(html), 'and the fallback when the select is absent agrees');
check(/SAMPLED 1-in-/.test(html), 'sampling is flagged on the headline, not only in the note');

console.log('--- a failure says what to do about it');
check(api.includes('fields=1'), 'the handler can list the dataset dimensions');
check(/errors: j\?\.errors/.test(api), 'GraphQL errors are passed through verbatim');
check(/d\.hint/.test(html), 'the hint reaches the screen');

console.log('');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('All correct.');
