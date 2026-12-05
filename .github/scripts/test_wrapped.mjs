// THE WRAPPED MUST NOT LIE ABOUT ITS OWN WINDOW.
//
// Run: node .github/scripts/test_wrapped.mjs
//
// A year-in-review is the one page on this site whose whole content is a claim
// about time, and this repo's history is mostly claims about time going wrong:
// eight copies of a day boundary that read a local hour, a goal history that
// sums four tracks while the live bar sums twenty, `*_all` sums that stopped at
// `lwm`, a per-track Last.fm list that had to be edited in lockstep on every
// release. Every one of those was invisible from the page. A Wrapped inherits
// all of them at once and adds its own: it is read by fans, once, as a statement
// about what they did, and nobody cross-checks a number that flatters.
//
// So the four things pinned here are the four that cannot be seen by looking:
//   1. the song list is DERIVED, not written out, so a new release joins by
//      itself and cannot be silently omitted;
//   2. a song's anchor is the first day it had a PLAY, not the first row that
//      mentions it - a column added in December carries a defaulted 0 back to
//      August, and min(day_key) would date every song to the table's birth;
//   3. ranking is available BOTH ways, because a flat total hands the crown to
//      JUMP for everyone for ever;
//   4. the window and the all-time figures are different measurements and are
//      never added.
//
// Built against the real module with only its npm imports stubbed, the same
// harness shape as test_source_overlap and test_dead_account_isolation.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = '.github/../api/wrapped.js';
const src = readFileSync(SRC, 'utf8');

let fails = 0;
const check = (cond, label, detail = '') => {
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
];
let built = src;
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     The import lines in api/wrapped.js have changed; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}

const prelude = `
const Redis = { fromEnv: () => ({
  get: async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set: async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
}) };
// A Supabase stub that answers a small, real page of rows. Needed so a request
// that gets PAST the gate runs all the way to the response that sets the cache
// header — with the stub throwing, the owner's call ended at a 503 and the
// header assertion was reading one that had never been set. That is how the
// "a gated response gets a public s-maxage" mutation passed against broken
// code on its first run.
const createClient = () => ({
  from: () => {
    const q = {
      select: () => q, gte: () => q, lte: () => q, eq: () => q, order: () => q,
      range: (from) => Promise.resolve({
        data: from > 0 ? [] : [{
          app_user_id: 'u1', day_key: '2026-12-01', updated_at: null,
          by_source: null, jump: 5, ccety: 0,
        }],
        error: null,
      }),
    };
    return q;
  },
});
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-wrapped-'));
const modPath = join(dir, 'wrapped.mjs');
writeFileSync(modPath, prelude + built);
globalThis.__store = new Map();

const m = await import('file://' + modPath);
check(typeof m.aggregate === 'function' && typeof m.default === 'function',
      'harness built the real module');

const row = (day, user, counts) => ({
  app_user_id: user, day_key: day, updated_at: '2026-12-05T00:00:00Z',
  by_source: null, jump: 0, shutdown: 0, ccety: 0, ...counts,
});

// ── 1. the song list is derived from the row ─────────────────────────────
console.log('\n--- 1. the song list is derived from the data, not written out here');
{
  const ids = m.trackIdsOf(row('2026-12-01', 'a', { jump: 3 }));
  check(ids.includes('jump') && ids.includes('ccety'), 'real columns are songs');
  check(!ids.includes('app_user_id') && !ids.includes('day_key')
        && !ids.includes('updated_at') && !ids.includes('by_source'),
        'bookkeeping columns are not songs', ids.filter(i => i.includes('_')).join(',') || 'none');

  // THE POINT OF DERIVING IT. A release six months from now gets a migration and
  // a column; nothing in api/wrapped.js is edited, and the song still appears.
  // If this ever fails, somebody has replaced the derivation with a list and the
  // next single will be missing from the Wrapped with nothing in any log.
  const future = m.trackIdsOf(row('2027-06-01', 'a', { someFutureSingle: 12 }));
  check(future.includes('someFutureSingle'),
        'a column that did not exist when this file was written is counted anyway');

  const agg = m.aggregate([row('2027-06-01', 'a', { someFutureSingle: 12 })], '2027-06-01');
  check(agg.totalPlays === 12, 'and its plays reach the total', `got ${agg.totalPlays}`);
}

// ── 2. a song's anchor is its first PLAY, not its first row ──────────────
console.log('\n--- 2. a song is dated from its first play, not from the table\'s birth');
{
  // ccety's column exists on every row back to August, defaulted to 0. Its real
  // first play is in December. min(day_key) would say August and the per-day rate
  // would be divided by 115 days instead of 2 - understating the newest release
  // by ~60x, in the direction that makes a new single look like a flop.
  const rows = [
    row('2026-08-13', 'a', { jump: 5 }),
    row('2026-10-01', 'a', { jump: 5 }),
    row('2026-12-04', 'a', { jump: 5, ccety: 40 }),
    row('2026-12-05', 'a', { jump: 5, ccety: 40 }),
  ];
  const agg = m.aggregate(rows, '2026-12-05');
  check(agg.firstDays.ccety === '2026-12-04',
        'ccety is anchored to its first play', `got ${agg.firstDays.ccety}`);
  check(agg.firstDays.jump === '2026-08-13',
        'jump is anchored to ITS first play', `got ${agg.firstDays.jump}`);
  const c = agg.songs.find(s => s.id === 'ccety');
  check(c.daysAvailable === 2, 'so ccety is credited 2 days, not 115', `got ${c.daysAvailable}`);
}

// ── 3. both rankings, because the flat one is a trap ─────────────────────
console.log('\n--- 3. a two-day-old song can out-rank JUMP, by the measure that says so');
{
  const rows = [];
  for (let i = 0; i < 100; i++) {
    const d = new Date(Date.UTC(2026, 7, 13) + i * 86400000).toISOString().slice(0, 10);
    rows.push(row(d, 'a', { jump: 10 }));
  }
  rows.push(row('2026-12-04', 'a', { ccety: 300 }));
  rows.push(row('2026-12-05', 'a', { ccety: 300 }));
  const agg = m.aggregate(rows, '2026-12-05');

  const byPlays = agg.songs.filter(s => s.plays > 0);
  check(byPlays[0].id === 'jump',
        'by total plays JUMP leads, as it always will', `${byPlays[0].id} ${byPlays[0].plays}`);

  const byRate = [...byPlays].sort((a, b) => b.perDay - a.perDay);
  check(byRate[0].id === 'ccety',
        'by plays-per-day-available the new single leads',
        `${byRate[0].id} ${byRate[0].perDay}/day vs jump ${byPlays[0].perDay}/day`);
  // Assert the VALUE, not that the key exists: a perDay that silently came back
  // null or equal to plays would satisfy "has a perDay" and reorder nothing.
  //
  // THE DENOMINATOR IS DAYS AVAILABLE, NOT DAYS PLAYED, and getting that wrong
  // is what the first version of this assertion did - it expected 1000/100 and
  // read 1000/115. JUMP's 100 rows span 115 calendar days from 13 Aug to 5 Dec,
  // so 8.7 is correct and 10 was the mistake.
  //
  // Dividing by days PLAYED would measure how hard a fan goes when they play a
  // song at all, and would rank a song played once at 300 plays level with one
  // played 300 times a day for a year. Days available measures what the page
  // actually claims: most played since it came out.
  check(byRate[0].perDay === 300 && byPlays[0].perDay === 8.7,
        'and both rates divide by days AVAILABLE',
        `ccety ${byRate[0].perDay}, jump ${byPlays[0].perDay} (1000 plays / 115 days available)`);
}

// ── 4. streaks are calendar adjacency ────────────────────────────────────
console.log('\n--- 4. a streak is consecutive DAYS, not consecutive rows');
{
  // A fan with a gap simply has no row for the missing day, so neighbouring
  // entries in the list can be a month apart. Counting list neighbours would
  // report this as a 5-day streak.
  const gappy = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-12-01', '2026-12-02'];
  check(m.longestStreak(gappy) === 3, 'a gap breaks the run', `got ${m.longestStreak(gappy)}`);
  check(m.longestStreak(['2026-11-01']) === 1, 'one day is a streak of 1');
  check(m.longestStreak([]) === 0, 'no days is 0');
  // Duplicates must not inflate it: two rows for one day is one day.
  check(m.longestStreak(['2026-11-01', '2026-11-01', '2026-11-02']) === 2,
        'the same day twice is still one day', `got ${m.longestStreak(['2026-11-01','2026-11-01','2026-11-02'])}`);
  // Across a month end, where naive date arithmetic breaks.
  check(m.longestStreak(['2026-11-29', '2026-11-30', '2026-12-01']) === 3,
        'a run crossing a month end is unbroken');
}

// ── 5. pagination ───────────────────────────────────────────────────────
console.log('\n--- 5. a full page is not mistaken for the whole table');
{
  // The client caps a select at 1000 and returns exactly that many without
  // complaint - a limit that looks like an answer. The table holds ~15.5k rows,
  // so a single unpaginated read would report a community total 15x short and
  // nothing anywhere would say so.
  let calls = 0;
  const fake = {
    from: () => {
      const q = {
        select: () => q, gte: () => q, order: () => q, eq: () => q,
        range: (from, to) => {
          calls++;
          const n = Math.max(0, Math.min(2500, to + 1) - from);
          return Promise.resolve({
            data: Array.from({ length: n }, (_, i) => row('2026-12-01', 'u' + (from + i), { jump: 1 })),
            error: null,
          });
        },
      };
      return q;
    },
  };
  const rows = await m.allRows(fake);
  check(rows.length === 2500, 'all 2500 rows are read', `got ${rows.length} in ${calls} pages`);
  check(calls === 3, 'in three pages', `got ${calls}`);
}

// ── 6. the day boundary ─────────────────────────────────────────────────
console.log('\n--- 6. the window end is a UTC day, in every month');
{
  // An eighth copy of the 2-AM-Rome boundary was found live in api/leaderboard.js
  // on the day this file was written, so this is not hypothetical. A Wrapped
  // buckets by day more than anything else on the site.
  const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check(!/timeZone:\s*['"`]/.test(code), 'no named timezone is read');
  check(!/\b(7200000|7200)\b[^\n;]{0,60}\b(3600000|3600)\b|\b(3600000|3600)\b[^\n;]{0,60}\b(7200000|7200)\b/.test(code),
        'no 1h/2h offset pair');
  check(!/getUTCHours\(\s*\)/.test(code), 'no hour-of-day is consulted to pick a date');
  // And the real function, at the instants that caught the eighth copy.
  for (const iso of ['2026-12-05T00:30:00Z', '2026-10-25T00:30:00Z', '2026-06-15T00:30:00Z']) {
    const real = Date;
    globalThis.Date = new Proxy(real, {
      construct: (t, a) => a.length ? new real(...a) : new real(Date.parse(iso)),
      get: (t, p) => p === 'now' ? () => Date.parse(iso) : real[p],
      apply: (t, s, a) => a.length ? real(...a) : new real(Date.parse(iso)).toString(),
    });
    let got;
    try { got = m.wrappedDayKey(0); } finally { globalThis.Date = real; }
    check(got === iso.slice(0, 10), `${iso} is day ${iso.slice(0, 10)}`, `got ${got}`);
  }
}

// ── 7. the two depths are never added ───────────────────────────────────
console.log('\n--- 7. the window and the all-time totals stay separate measurements');
{
  const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // An all-time figure is one integer from Last.fm/Stats.fm with NO DATES INSIDE
  // IT, covering a fan's whole listening life - years before this project for
  // many of them. The window figure is ours and starts 2026-06-30. Adding them
  // produces a number that describes nothing, and it would be larger, which is
  // the direction nobody reports.
  check(/allTime:/.test(code) && /you:\s*\{/.test(code),
        'the response carries them under separate keys');
  check(!/allTime[\s\S]{0,80}\+[\s\S]{0,20}(mine\.totalPlays|you\.plays)/.test(code)
        && !/(mine\.totalPlays|you\.plays)[\s\S]{0,40}\+[\s\S]{0,40}allTime/.test(code),
        'and nothing adds one to the other');
  check(/no dates inside/i.test(src),
        'and the payload says so in words a page can print');
}

// ── 8. what is missing is reported, not hidden ──────────────────────────
console.log('\n--- 8. the songs with no daily history are named in the payload');
{
  // The five PRESS PLAY EP tracks have no user_daily_counts column at all:
  // api/cron-scrobbles.js kept the EP out of the durable columns, and unlike the
  // Fallen Angel EP they never got the follow-up migration. Their all-time
  // totals are real and on the board; only the day-by-day is absent.
  //
  // A page that ranked songs from the daily table without saying this would show
  // a fan an EP they played as if they had not touched it.
  check(Array.isArray(m.NO_DAILY_HISTORY) && m.NO_DAILY_HISTORY.length === 5,
        'five tracks are declared', m.NO_DAILY_HISTORY.join(','));
  for (const id of ['v12', 'cobra', 'tarantino', 'cutuoff', 'sweat']) {
    check(m.NO_DAILY_HISTORY.includes(id), `${id} is declared as having no daily history`);
  }
  // Pin it against the schema rather than against my memory: if a migration adds
  // these columns later, this fails and the list must shrink - otherwise the
  // Wrapped keeps apologising for data it now has.
  const schema = readFileSync('.github/../supabase/user_daily_counts.sql', 'utf8')
    + Object.values({}).join('');
  let migrated = [];
  try {
    const { readdirSync } = await import('node:fs');
    for (const f of readdirSync('.github/../supabase/migrations')) {
      const t = readFileSync('.github/../supabase/migrations/' + f, 'utf8');
      if (!/user_daily_counts/.test(t)) continue;
      for (const id of m.NO_DAILY_HISTORY) {
        if (new RegExp(`add column if not exists\\s+${id}\\b`, 'i').test(t)) migrated.push(id);
      }
    }
  } catch {}
  const inBase = m.NO_DAILY_HISTORY.filter(id => new RegExp(`^\\s+${id}\\s`, 'm').test(schema));
  check(migrated.length === 0 && inBase.length === 0,
        'and none of them actually has a column yet',
        [...migrated, ...inBase].join(',') || 'none');
}

// ── 9. the window start ─────────────────────────────────────────────────
console.log('\n--- 9. the window starts where the project did');
{
  check(m.WINDOW_FROM === '2026-06-30',
        'at the earliest linked account, not 1 January', m.WINDOW_FROM);
  // Calling it "2026" would promise six months that do not exist. The owner
  // chose this date; the test is here so a later tidy-up cannot quietly widen
  // the claim.
  check(/earliest linked account/i.test(src),
        'and the file says why, so the next reader does not "fix" it to January');
}

// ── 10. the preview gate ────────────────────────────────────────────────
console.log('\n--- 10. while in preview, only the owner can read it');
{
  // THE GATE IS ON THE DATA, and this is the test that says so. A hidden nav
  // link and a locked-looking page stop nobody who types the URL or opens the
  // network tab, so what matters is that /api/wrapped itself refuses.
  const mkRes = () => {
    const h = {};
    const r = {
      statusCode: null, body: null, headers: h,
      setHeader: (k, v) => { h[k.toLowerCase()] = v; },
      status(c) { r.statusCode = c; return r; },
      json(b) { r.body = b; return r; },
      end() { return r; },
    };
    return r;
  };
  const call = async (query = {}, headers = {}) => {
    const res = mkRes();
    await m.default({ method: 'GET', query, headers }, res);
    return res;
  };

  const SECRET = 'test-secret-value';
  const env0 = { ...process.env };
  process.env.ADMIN_SECRET = SECRET;
  delete process.env.WRAPPED_PUBLIC;
  // Supabase IS configured here, pointing at the stub in the prelude, so a
  // request that passes the gate runs to a real 200 and sets the headers it
  // would set in production. With it unconfigured the owner's call ended at a
  // 503 before the cache header was ever assigned, and the mutation that puts
  // a public s-maxage on a gated response passed against broken code.
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';

  const anon = await call();
  check(anon.statusCode === 403, 'a stranger is refused', `HTTP ${anon.statusCode}`);
  check(anon.body?.error === 'preview', 'and told it is a preview, not an error', JSON.stringify(anon.body).slice(0, 60));

  // THE CACHE HEADER IS THE REAL RISK HERE. A gated response that goes out
  // with a public s-maxage is held by Vercel's edge and then served to
  // everyone, gate or no gate — CLAUDE.md already records that exact trap on
  // the visitor counter. So no gated response may carry one, refusal included.
  check(/no-store/.test(anon.headers['cache-control'] || ''),
        'a refusal is never edge-cacheable', anon.headers['cache-control'] || '(unset)');
  check(!/public|s-maxage/.test(anon.headers['cache-control'] || ''),
        'and carries no public s-maxage');

  const wrong = await call({}, { 'x-admin-secret': 'not-the-key' });
  check(wrong.statusCode === 403, 'a wrong key is refused', `HTTP ${wrong.statusCode}`);

  const owner = await call({}, { 'x-admin-secret': SECRET });
  check(owner.statusCode === 200, 'the owner gets the real thing', `HTTP ${owner.statusCode}`);
  check(owner.body?.scope === 'community', 'and it is the community payload', owner.body?.scope);
  check(!/public|s-maxage/.test(owner.headers['cache-control'] || ''),
        'and the OWNER\'S copy is not left in a shared edge cache either',
        owner.headers['cache-control'] || '(unset)');

  // The query fallback exists because the rest of the site accepts it, but the
  // page must not use it — a key in a URL lands in referrers and logs.
  const viaQuery = await call({ key: SECRET });
  check(viaQuery.statusCode === 200, 'the query fallback works, as elsewhere on the site',
        `HTTP ${viaQuery.statusCode}`);
  const src = readFileSync(SRC, 'utf8');
  check(!/wrapped\?[^'"`]*key=/.test(readFileSync('.github/../index.html', 'utf8')),
        'but the page never puts the key in the URL');

  // ── the private link ───────────────────────────────────────────────
  // A second door that unlocks nothing but this page, so that the owner can
  // open a link on any device with nothing to type.
  process.env.WRAPPED_PREVIEW_TOKEN = 'preview-token-value';
  const badTok = await call({ preview: 'nope' });
  check(badTok.statusCode === 403, 'a wrong preview token is refused', `HTTP ${badTok.statusCode}`);
  const viaLink = await call({ preview: 'preview-token-value' });
  check(viaLink.statusCode === 200, 'the private link opens it', `HTTP ${viaLink.statusCode}`);
  const viaHdr = await call({}, { 'x-wrapped-preview': 'preview-token-value' });
  check(viaHdr.statusCode === 200, 'and so does the header the page sends afterwards',
        `HTTP ${viaHdr.statusCode}`);
  check(!/public|s-maxage/.test(viaLink.headers['cache-control'] || ''),
        'a link-opened copy is not edge-cached either', viaLink.headers['cache-control'] || '(unset)');

  // THE TWO SECRETS MUST NOT BE THE SAME ONE. The preview token is allowed in
  // a URL precisely because it is worthless; ADMIN_SECRET can delete
  // leaderboard entries. If a later edit ever let ?preview= accept the admin
  // key, the admin key would start travelling in URLs.
  const adminAsPreview = await call({ preview: SECRET });
  check(adminAsPreview.statusCode === 403,
        'the admin secret is NOT accepted as a preview token', `HTTP ${adminAsPreview.statusCode}`);
  delete process.env.WRAPPED_PREVIEW_TOKEN;
  const noTok = await call({ preview: 'preview-token-value' });
  check(noTok.statusCode === 403, 'an unset preview token refuses the link too', `HTTP ${noTok.statusCode}`);

  // With no ADMIN_SECRET set at all, nobody is the owner — a missing secret
  // must fail closed, not open.
  delete process.env.ADMIN_SECRET;
  const noSecret = await call({}, { 'x-admin-secret': SECRET });
  check(noSecret.statusCode === 403, 'an unset ADMIN_SECRET refuses everyone', `HTTP ${noSecret.statusCode}`);

  // And the launch switch opens it.
  process.env.ADMIN_SECRET = SECRET;
  process.env.WRAPPED_PUBLIC = '1';
  const launched = await call();
  check(launched.statusCode === 200, 'WRAPPED_PUBLIC=1 opens it to everyone', `HTTP ${launched.statusCode}`);
  // And once public the edge may hold it, which is the point of launching.
  check(/s-maxage/.test(launched.headers['cache-control'] || ''),
        'and a public response IS edge-cacheable', launched.headers['cache-control'] || '(unset)');

  process.env = env0;
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
