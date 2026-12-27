// The "Connect Chartsfy" control on /account.
//
// THE ASSERTION THAT MATTERS IS THE ABSENCE: Chartsfy must NOT appear in the
// typed-username dropdown beside Last.fm and Stats.fm. Adding it there is the
// obvious, friendly-looking change — one <option> line — and it produces a
// linked_accounts row with no tokens behind it. The fan sees "Chartsfy ·
// theirname" on their profile and is never counted, for ever, because the
// cron needs an access token that only the OAuth flow can mint. That is the
// 83-dead-handles failure with a better disguise: those at least looked wrong
// when you probed them.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from './_playwright.mjs';

const ROOT = new URL('../../', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const srv = createServer(async (req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const f = (p === '/' || p === '/account') ? '/index.html' : p;
  try {
    const b = await readFile(ROOT + f);
    const e = f.split('.').pop();
    res.writeHead(200, { 'content-type': {
      html: 'text/html', js: 'text/javascript', css: 'text/css',
      json: 'application/json', png: 'image/png', svg: 'image/svg+xml',
    }[e] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end('{}'); }
});
await new Promise(r => srv.listen(0, r));
const base = 'http://127.0.0.1:' + srv.address().port;
const br = await chromium.launch();
// SERVICE WORKERS BLOCKED. index.html registers /sw.js, and from the second
// navigation on it serves the app shell for any route — which in this harness
// meant the document that parsed was the cached root, with no query string on
// it, so the callback capture read nothing. It cost an hour to find because
// the first probe used a server that returned text/html for sw.js: the
// registration failed there, the bug never appeared, and the two harnesses
// disagreed for a reason that had nothing to do with the code under test.
const ctx = await br.newContext({ serviceWorkers: 'block' });

async function open(path = '/account') {
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2200);
  return { page, errs };
}

console.log('\n--- 1. the control exists, and is not in the dropdown');
{
  const { page, errs } = await open();
  const p = await page.evaluate(() => ({
    connect: typeof connectChartsfy,
    result:  typeof showChartsfyResult,
    btn:     !!document.getElementById('chartsfy-connect-btn'),
    label:   (typeof ACCOUNT_SOURCE_LABELS !== 'undefined') && ACCOUNT_SOURCE_LABELS.chartsfy,
    options: [...document.querySelectorAll('#linked-source-select-settings option')].map(o => o.value),
  }));
  check(p.connect === 'function', 'connectChartsfy exists');
  check(p.result === 'function', 'and the callback reader exists');
  check(p.btn, 'the Connect Chartsfy button is on the page');
  check(p.label === 'Chartsfy', 'and a linked row would render with a real name', String(p.label));
  // The tripwire. If this fails, read the header of this file before
  // "fixing" it by deleting the check.
  check(!p.options.includes('chartsfy'),
        'Chartsfy is NOT offered as a typed username — it is OAuth, there is nothing to type',
        p.options.join(','));
  check(errs.length === 0, 'the page has no script errors', errs.slice(0, 2).join(' | '));
  await page.close();
}

console.log('\n--- 2. clicking it signed out says so, rather than failing quietly');
{
  const { page } = await open();
  await page.evaluate(() => connectChartsfy());
  await page.waitForTimeout(400);
  const msg = await page.evaluate(() => document.getElementById('chartsfy-status')?.textContent || '');
  // A dead button is the worst outcome here: the fan clicks, nothing happens,
  // and there is nothing on screen or in a log to say why.
  check(/sign in/i.test(msg), 'it asks the fan to sign in first', msg || '(nothing)');
  await page.close();
}

console.log('\n--- 3. the callback result is reported, and each reason differs');
{
  // Five outcomes with five different things to do about them. Collapsing
  // them into "something went wrong" is what makes a support message
  // unanswerable.
  const cases = [
    ['/account?linked=chartsfy',                    /connected/i,       'a success says so'],
    ['/account?error=chartsfy_expired',             /used|expired/i,    'an expired link says to try again'],
    ['/account?error=chartsfy_not_configured',      /not set up/i,      'a server misconfiguration is not blamed on the fan'],
    ['/account?error=chartsfy_token_invalid_grant', /refused/i,         'a refusal from Chartsfy reads as theirs'],
    // The link is refused outright when Chartsfy will not name the account,
    // because the name is the only thing that tells a fan's Chartsfy links
    // apart. The fan has to be told to retry, not left with a silent nothing.
    ['/account?error=chartsfy_no_profile',          /which account/i,   'a nameless link says to try again, and why'],
  ];
  const seen = [];
  for (const [path, re, label] of cases) {
    const { page } = await open(path);
    const msg = await page.evaluate(() => document.getElementById('chartsfy-status')?.textContent || '');
    check(re.test(msg), label, msg || '(nothing)');
    seen.push(msg);
    // And the query string is cleared, so a refresh does not re-announce a
    // link that happened ten minutes ago.
    const url = await page.evaluate(() => location.search);
    check(!/linked=|error=/.test(url), '  …and the query string is cleared', url || '(empty)');
    await page.close();
  }
  check(new Set(seen).size === cases.length, 'all five messages are distinct',
        `${new Set(seen).size} of ${cases.length}`);
  // A SUCCESS MUST NOT PROMISE COUNTING AT THE NEXT REFRESH. Counting is live
  // since 2026-12-27, so this is no longer about the gate -- it is about the
  // LAG. Chartsfy re-checks Last.fm on its own hourly cycle (measured ~33 min
  // behind) and our cron is hourly on top, so a play can be ~2h from the
  // speaker to the board. "Your plays will start counting at the next refresh"
  // -- which is what this used to say -- is a claim the server still is not
  // keeping, and a fan who believes it reads the lag as a broken link and
  // unlinks, which costs them their `since` anchor.
  check(!/counting|will count|start counting/i.test(seen[0]),
        'and the success does not promise plays are being counted yet', seen[0]);
}

console.log('\n--- 4. the page says a second Chartsfy account is ADDED');
{
  // One Chartsfy account carries one Last.fm (or Apple) account, so a fan with
  // two handles links two. Nothing on screen distinguishes "linked again" from
  // "swapped over", and a fan who read it as a swap would stop expecting plays
  // we are still counting -- so the copy has to say it.
  const { page } = await open('/account');
  const txt = await page.evaluate(() => {
    const b = document.getElementById('chartsfy-connect-btn');
    return b ? (b.closest('div')?.textContent || '') : '';
  });
  check(/more than one|multiple/i.test(txt), 'it says you can connect more than one',
        (txt.match(/[^.]*more than one[^.]*\./i) || ['(nothing)'])[0].trim().slice(0, 80));
  check(/alongside|never in place|not in place/i.test(txt),
        'and that a new one is added rather than replacing the last',
        /alongside/i.test(txt) ? 'alongside' : '(nothing)');
  await page.close();
}

await br.close(); srv.close();
console.log(fails ? `\nFAILURES: ${fails}` : '\nAll correct.');
process.exit(fails ? 1 : 0);
