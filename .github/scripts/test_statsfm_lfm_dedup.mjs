// The Stats.fm <-> Last.fm dedup, against the real module.
//
// WHY THIS PAIR. Measured 2026-12-28, not guessed: 16 fans carry both Stats.fm
// and Last.fm, against 11 carrying the extension and Last.fm -- so this is the
// BIGGEST overlap on the board and the extension pair, built first, was the
// second biggest. The reasoning that picked that order was also wrong ("Last.fm
// reaches 86% of the board, so any intersection is mostly that source's own
// size"): only 16 of 48 Stats.fm fans have Last.fm at all.
//
// Both sources read the fan's Spotify, so a fan running both reports one listen
// twice and nothing subtracted it.
//
// IT SHIPS GATED OFF, and the gate is the subject of a section rather than
// something to stub around: the offsets between a Stats.fm play and its Last.fm
// scrobble have never been measured and cannot be while the key is Pro-refused,
// because half of every pair is a Last.fm play we cannot read. Over-dedup
// deletes a real play, which afterwards cannot be told from a play never made.
//
// WHAT THIS CANNOT COVER, pinned in the last section rather than left implicit:
// per-pair rules do not compose. 3 fans carry all three routes, and one play
// down three routes still counts twice after both pair dedups have run.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../../', import.meta.url).pathname;
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };
const check = (c, m, d = '') => c ? ok(m, d) : bad(m, d);

const src = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');

const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
  `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`,
];
let built = src;
let stripped = 0;
for (const line of IMPORTS) {
  if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
}
// A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING and prints no FAIL line
// while doing it -- five harnesses in this repo sat in that state for a month.
// Count what a harness asserted, not what it failed.
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     api/cron-scrobbles.js changed its imports; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}

const STORE = new Map();
const prelude = `
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => false;
const Redis = { fromEnv: () => ({
  get:  async k => (globalThis.__store.has(k) ? JSON.parse(JSON.stringify(globalThis.__store.get(k))) : null),
  set:  async (k, v) => { globalThis.__store.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del:  async k => { globalThis.__store.delete(k); return 1; },
}) };
const createClient = () => { throw new Error('supabase must not be constructed in this test'); };
`;
built = prelude + built + `
// lfmDedupLog is declared with let, so this is a LIVE binding -- the report
// sections read what the run actually recorded rather than inferring it.
export { refreshUser, TRACKS, sfmDedupEnabled, lfmDedupEnabled,
         SFM_DEDUP_TOL_MS, LFM_DEDUP_TOL_MS, lfmDedupLog };
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-sfmdedup-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

delete process.env.CRON_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
// The module paces Last.fm at LASTFM_RATE_PER_SEC (default 4), read once at
// load. A full refreshUser is ~28 calls, so ten sections against a fake that
// answers instantly still took ~70 seconds of pure sleeping -- long enough that
// a 25s or 40s timeout looks exactly like a hang, which cost a real
// investigation. The pacing protects a shared API key; there is no key here.
process.env.LASTFM_RATE_PER_SEC = '100000';
// DELIBERATELY DIFFERENT TOLERANCES, set before the import because both are
// read once at module load. With both at their shared default of 15s, pointing
// the Stats.fm wrapper at the EXTENSION's constant changes no behaviour and
// every check still passes -- a mutation that scored zero until these differed.
// The two pairs have different upstreams and must be tunable apart.
process.env.SFM_DEDUP_TOL_S = '30';
process.env.LFM_DEDUP_TOL_S = '5';
globalThis.__store = STORE;

const mod = await import('file://' + modPath);
check(typeof mod.refreshUser === 'function', 'harness built the real module');
check(typeof mod.sfmDedupEnabled === 'function', 'and exported the Stats.fm gate');
check(typeof mod.dropExtensionTwins === 'function', 'and the shared pairing rule');
check(typeof mod.lfmTrackIdFor === 'function', 'and the shared track resolver');

const JUMP_ID = 'jump';
const jump = mod.TRACKS.find(t => t.id === JUMP_ID);
check(!!jump, 'JUMP is still a tracked song', jump ? jump.track : 'MISSING');

// ── windows ─────────────────────────────────────────────────────────────────
const nowS   = Math.floor(Date.now() / 1000);
const todayS = nowS - 300;
const iso    = (s) => new Date(s * 1000).toISOString();

// EVERY FIXTURE BELOW SITS IN THE PAST, SO IT NEEDS SOME PAST TO SIT IN.
//
// The sections build scrobbles at todayS minus a few multiples of a minute and
// then assert what landed in TODAY's bucket. Run close enough to 00:00 UTC and
// the oldest of them is yesterday, so it is correctly not counted and the
// section reports a shortfall -- as a failure of the dedup, which is a cause
// nobody checked. Seen for real: on 2026-12-29 at 01:14 UTC, section 4 spaced
// its three plays an HOUR apart, put the third at 23:09 the previous day, and
// read `daily=1` against correct code. That one is 60s now, like its
// neighbours, but the class of problem is the clock and not the spacing, so it
// is named here rather than tuned away section by section.
const FIXTURE_SPAN_S = 11 * 60;           // oldest fixture play, plus headroom
const intoDayS = nowS - Math.floor(Date.UTC(
  new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) / 1000);
check(intoDayS >= FIXTURE_SPAN_S,
  'the run is far enough into the UTC day to place a fixture in it',
  `${Math.floor(intoDayS / 60)}m in, needs ${FIXTURE_SPAN_S / 60}m -- ` +
  'if this is the only failure, nothing is wrong with the code: re-run later');

// ── the fakes ───────────────────────────────────────────────────────────────
let feed = [];                 // Last.fm scrobbles: { name, artistName, uts }
let playcount = 1000;
let sfmPlayTimes = null;       // what /api/statsfm returns as playTimes
let sfmTodayCounts = {};       // its per-track `today`
let sfmCalls = [];             // every /api/statsfm query string this run
let sfmHttpFails = false;

// Every `from` the recent-tracks reader asked for. This is what tells the DELTA
// path from the FULL-WEEK path from outside: the full read asks from the start
// of the week, the delta asks from the watermark. Without it a section cannot
// know which of the two it just exercised -- and they are not
// interchangeable, because the delta's counts are added onto the cache and can
// never be revisited, while the full read re-derives and self-heals.
let lfmFroms = [];
const lfmBody = (q) => {
  const from = parseInt(q.get('from') || '0', 10);
  lfmFroms.push(from);
  const to   = parseInt(q.get('to')   || '9999999999', 10);
  const rows = feed.filter(s => s.uts >= from && s.uts <= to)
    .sort((a, b) => b.uts - a.uts)
    .map(s => ({ name: s.name, artist: { '#text': s.artistName }, date: { uts: String(s.uts) } }));
  return { recenttracks: { track: rows, '@attr': { page: '1', totalPages: '1' } } };
};

globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.pathname === '/api/statsfm') {
    sfmCalls.push(u.search);
    if (sfmHttpFails) return { ok: false, status: 502, json: async () => ({}) };
    // `since` MUST come back when ?since= was asked for. fetchStatsfmDay
    // returns null for the WHOLE payload otherwise -- playTimes included -- so
    // a throttled since-window silently stands the dedup down as well. That is
    // the safe direction (nothing is dropped), but it is also why this fixture
    // has to answer it: a fan on their second run of the day DOES get a since
    // anchor, and without this the delta section measured a stood-down dedup
    // and read as a dedup bug.
    const asked = u.searchParams;
    return { ok: true, json: async () => ({
      customId: 'cid', displayName: 'sfmfan',
      // `tracks` must be present or fetchStatsfmDay discards the payload.
      tracks: {}, today: sfmTodayCounts, week: null,
      since: asked.get('since') ? {} : null,
      playTimes: sfmPlayTimes,
      playsRead: sfmPlayTimes === null ? null : Object.values(sfmPlayTimes).flat().length,
    }) };
  }
  const q = u.searchParams;
  const method = q.get('method');
  const body =
    method === 'user.getInfo'         ? { user: { playcount: String(playcount) } } :
    method === 'artist.getInfo'       ? { artist: { stats: { userplaycount: '500' } } } :
    method === 'track.getInfo'        ? { track: { userplaycount: '7' } } :
    method === 'user.getRecentTracks' ? lfmBody(q) :
    {};
  return { ok: true, json: async () => body };
};

// Only `extension_scrobbles` is served; any other table THROWS rather than
// answering empty, because a stub that answers every query is how a test passes
// against a reader that lost its filter.
let extRows = [];
let extFails = false;
let extQueries = [];
const sbStub = {
  from(table) {
    if (table !== 'extension_scrobbles') {
      throw new Error(`unexpected table in this test: ${table}`);
    }
    const q = { filters: {} };
    const api = {
      select(cols) { q.cols = cols; return api; },
      eq(c, v)     { q.filters[`eq:${c}`]  = v; return api; },
      gte(c, v)    { q.filters[`gte:${c}`] = v; return api; },
      lt(c, v)     { q.filters[`lt:${c}`]  = v; return api; },
      order()      { return api; },
      async range(a, b) {
        extQueries.push(q);
        if (extFails) return { data: null, error: { message: 'boom' } };
        const from = Date.parse(q.filters['gte:listened_at']);
        const to   = Date.parse(q.filters['lt:listened_at']);
        const rows = extRows
          .filter(r => { const ms = Date.parse(r.listened_at); return ms >= from && ms < to; })
          .slice(a, b + 1);
        return { data: rows, error: null };
      },
    };
    return api;
  },
};

// A fan carrying BOTH, which is the whole population this exists for. With one
// Stats.fm account and no Last.fm the dedup has nothing to filter; with Last.fm
// and no Stats.fm it has nothing to filter against.
const fan = (accounts) => {
  extQueries = []; sfmCalls = []; lfmFroms = [];
  for (const k of [...STORE.keys()]) STORE.delete(k);
  mod.lfmDedupLog.length = 0;
  return {
    username: 'sfmfan', displayName: 'sfmfan', appUserId: 'uid-1',
    linkedAccounts: accounts || [
      { type: 'lastfm',  username: 'sfmfan' },
      { type: 'statsfm', username: 'sfmfan' },
    ],
    scores: {},
  };
};

const withEnv = async (vars, fn) => {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === null) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); }
  finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
};
// A THROW IS A FINDING, NOT A CRASH. refreshUser rejecting mid-run would fail
// the fan in production, and left uncaught here it kills the process -- which
// prints no FAIL line, so anything counting failures reads a crash as a clean
// pass. That is the "a harness that asserts nothing looks like one that
// passed" fault this repo records, and two mutations of this very file scored
// zero because of it before this wrapper existed.
// `lfmCache` is refreshUser's FIFTH argument and it is mutated in place, so a
// fresh {} per call means no cache ever survives to the next run -- which is
// why the delta path went unexercised until §11 asked which `from` was sent.
const run = async (e, cache = {}) => {
  try {
    return await mod.refreshUser(e, sbStub, null, null, cache, 'example.test');
  } catch (err) {
    bad('refreshUser threw instead of returning', String(err?.message || err).slice(0, 120));
    return null;
  }
};
const sfmLog = () => mod.lfmDedupLog.filter(x => x.pair === 'statsfm');

console.log('\n--- 1. the gate is an allowlist, defaults OFF, and is its OWN dial');
{
  check(mod.sfmDedupEnabled({}) === false,
        'unset means OFF -- the state production is in');
  check(mod.sfmDedupEnabled({ SFM_DEDUP: '1' }) === true, "'1' turns it on");
  check(mod.sfmDedupEnabled({ SFM_DEDUP: 'on' }) === true, "'on' turns it on");
  check(mod.sfmDedupEnabled({ SFM_DEDUP: 'false' }) === false,
        "'false' is OFF -- a truthiness test would read that non-empty string as ON");
  check(mod.sfmDedupEnabled({ SFM_DEDUP: 'enabled' }) === false,
        'and an unrecognised word fails to OFF, not to ON');
  // INDEPENDENT OF THE EXTENSION PAIR. Sharing one switch would mean turning
  // on a measured pair silently turns on an unmeasured one.
  check(mod.sfmDedupEnabled({ LFM_DEDUP: '1' }) === false,
        'LFM_DEDUP does NOT turn this pair on');
  // Stated from the other side since 2026-12-28, because the extension pair now
  // defaults ON: `{ SFM_DEDUP: '1' }` alone leaves it on by DEFAULT, which would
  // pass whatever the gate read. Turning it off and checking SFM_DEDUP cannot
  // force it back on is the same independence claim with teeth.
  check(mod.lfmDedupEnabled({ SFM_DEDUP: '1', LFM_DEDUP: '0' }) === false,
        'and SFM_DEDUP does not reach the extension pair\'s gate');
  check(mod.SFM_DEDUP_TOL_MS === 30000 && mod.LFM_DEDUP_TOL_MS === 5000,
        'and each tolerance reads its OWN env var',
        `sfm=${mod.SFM_DEDUP_TOL_MS} lfm=${mod.LFM_DEDUP_TOL_MS}`);
}

console.log('\n--- 1b. each pair pairs at ITS OWN tolerance, not the other\'s');
{
  // 30s for Stats.fm, 5s for the extension, set at the top of this file. A
  // scrobble 20s from its twin is inside one window and outside the other, so
  // this is the only shape that can tell the two constants apart -- with both
  // at the shared 15s default, pointing one wrapper at the other's constant
  // changes nothing and passes every check.
  const e = fan();
  const play = { name: jump.track, artistName: jump.artist, uts: todayS };
  feed = [play];
  sfmPlayTimes = { [JUMP_ID]: [play.uts * 1000 + 20000] };
  extRows = []; sfmTodayCounts = {}; sfmHttpFails = false; extFails = false;
  const a = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(a?.scores?.[`daily_${JUMP_ID}`] === 0,
        'a 20s gap IS a twin at the Stats.fm tolerance of 30s',
        `daily=${a?.scores?.[`daily_${JUMP_ID}`]}`);

  const e2 = fan();
  feed = [play];
  sfmPlayTimes = {};
  extRows = [{ listened_at: iso(play.uts + 20), track_id: JUMP_ID }];
  const b = await withEnv({ SFM_DEDUP: null, LFM_DEDUP: '1' }, () => run(e2));
  check(b?.scores?.[`daily_${JUMP_ID}`] === 1,
        'and the same 20s gap is NOT a twin at the extension tolerance of 5s',
        `daily=${b?.scores?.[`daily_${JUMP_ID}`]}`);
}

console.log('\n--- 2. gated OFF: the double count is intact and ?plays= is not asked for');
{
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  sfmPlayTimes = { [JUMP_ID]: feed.map(s => s.uts * 1000) };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: null, LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 3,
        'all three Last.fm plays still count even though Stats.fm reports them',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  // ?plays= IS PART OF THE ENDPOINT'S CACHE KEY, so asking for it when nothing
  // will read it costs every Stats.fm fan a second cache entry and a second
  // upstream fetch. Gated off, it must not be asked for at all.
  check(sfmCalls.length > 0 && sfmCalls.every(q => !q.includes('plays=')),
        'and the per-play window is never requested while the gate is shut',
        sfmCalls.join(' | ') || 'no calls');
  check(sfmLog().length === 0, 'nothing is reported for this pair when it is off');
}

console.log('\n--- 3. gated ON: the twins are dropped, and ?plays= is asked for');
{
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  // Each Stats.fm play a few seconds off its scrobble, as two independent
  // reports of one listen really land.
  sfmPlayTimes = { [JUMP_ID]: feed.map(s => s.uts * 1000 + 4000) };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0,
        'the Last.fm side contributes nothing once its plays are known twins',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  check(sfmCalls.some(q => q.includes('plays=')),
        'the per-play window WAS requested', sfmCalls.join(' | '));
  // SECONDS, like weekFrom beside it. A millisecond value here would be a
  // window far in the future, return nothing, and look exactly like "no twins".
  const m = (sfmCalls.find(q => q.includes('plays=')) || '').match(/plays=(\d+)/);
  const playsSec = m ? parseInt(m[1], 10) : NaN;
  check(Number.isFinite(playsSec) && playsSec > 1500000000 && playsSec < nowS + 86400,
        'and it was sent in SECONDS, not milliseconds', String(playsSec));
}

console.log('\n--- 4. ONE Stats.fm play cancels exactly ONE scrobble');
{
  // The one-to-one rule. Without it a single Stats.fm play would cancel every
  // scrobble of that song in the window and a repeat listener would read zero.
  const e = fan();
  // ALL THREE MUST BE INSIDE THE TOLERANCE, or this section asserts nothing.
  // It was written with the plays an HOUR apart and a 30s tolerance, so the
  // other two were never candidates and the one-to-one rule was never
  // exercised -- the check passed on a mutation that removes the rule
  // entirely. 10s apart against a 30s tolerance makes all three match the one
  // Stats.fm report, so only the claim bookkeeping can keep two of them.
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 10 }));
  sfmPlayTimes = { [JUMP_ID]: [feed[1].uts * 1000 + 2000] };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 2,
        'three plays against one Stats.fm report leaves two',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
}

console.log('\n--- 5. an UNREAD Stats.fm side never drops, and SAYS so');
{
  // playTimes === null is "not read" -- throttled, or not asked for. Reading it
  // as "this fan played nothing" would find no twins and count every shared
  // play twice; reading it as "everything is a twin" would delete them. The
  // behavioural half (nothing dropped) is only half the guarantee: the other
  // half is that the stand-down is REPORTED, because "stood down" and "no
  // twins" are indistinguishable from outside.
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  sfmPlayTimes = null;
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 3,
        'every play survives an unread Stats.fm side',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  const L = sfmLog();
  check(L.length === 1, 'the stand-down is reported', `entries=${L.length}`);
  check(L[0]?.ran === false && L[0]?.statsfmUnread >= 1 && L[0]?.statsfmRead === 0,
        'and it says the read failed rather than that there were no twins',
        JSON.stringify(L[0] || {}));
}

console.log('\n--- 6. a READ-BUT-EMPTY Stats.fm side is NOT a stand-down');
{
  // {} means read, and the fan played none of the tracked songs. There is
  // genuinely nothing to say, so nothing is said -- the "317 identical lines"
  // rule. This is the pair of §5: if BOTH produced a line, the report could not
  // be used to find the fans who were double counted.
  const e = fan();
  feed = [{ name: jump.track, artistName: jump.artist, uts: todayS }];
  sfmPlayTimes = {};
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 1, 'the play counts', `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  check(sfmLog().length === 0, 'and nothing is reported, because nothing happened');
}

console.log('\n--- 7. an HTTP failure on /api/statsfm is an unread side, not an empty one');
{
  const e = fan();
  feed = [0, 1].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  sfmPlayTimes = { [JUMP_ID]: feed.map(s => s.uts * 1000) };
  sfmTodayCounts = {}; sfmHttpFails = true; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 2,
        'a 502 from our own endpoint drops nothing',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  check(sfmLog()[0]?.statsfmUnread >= 1, 'and is reported as unread',
        JSON.stringify(sfmLog()[0] || {}));
  sfmHttpFails = false;
}

console.log('\n--- 8. the watermark advances over what was READ, not what was counted');
{
  // A dropped play is still a play the fan made. Leaving the watermark behind
  // it makes the next delta re-read it -- and if THAT run's Stats.fm read
  // fails, the dedup passes it through and it is counted after all. A dedup
  // that leaks on a later run's luck is worse than none, because the leak is
  // invisible. The same list also decides `lastScrobbleAt`, which gates
  // whether the next run reads anything at all, so reading it off the deduped
  // list makes an actively streaming fan look idle.
  const e = fan();
  feed = [0, 1].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  sfmPlayTimes = { [JUMP_ID]: feed.map(s => s.uts * 1000) };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0, 'both plays are twins', `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  const stamp = Date.parse(r?.lastScrobbleAt || '');
  check(Number.isFinite(stamp) && Math.abs(stamp - feed[0].uts * 1000) < 120000,
        'and the fan still reads as having just scrobbled, not as idle',
        r?.lastScrobbleAt || 'absent');
}

console.log('\n--- 9. one upstream /api/statsfm call per account, not one per reader');
{
  // The loop and the dedup's candidate-map loader both want this payload, and
  // whichever reaches the account first must pay for it alone. Without the memo
  // a Stats.fm fan costs two upstream fetches per run -- and because ?plays= is
  // in the endpoint's cache key, two DIFFERENT cache entries, so the second is
  // not even served from cache.
  const e = fan();
  feed = [{ name: jump.track, artistName: jump.artist, uts: todayS }];
  sfmPlayTimes = { [JUMP_ID]: [todayS * 1000] };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e));
  check(sfmCalls.length === 1,
        'one Stats.fm account, one call', `calls=${sfmCalls.length}: ${sfmCalls.join(' | ')}`);
}

console.log('\n--- 10. BOTH pairs on: the three-way residual is real and is pinned');
{
  // A play carried by Last.fm AND the extension AND Stats.fm loses only its
  // single Last.fm copy, so it is still counted twice. No pair-by-pair rule can
  // close that; it needs an extension<->Stats.fm rule, which has no Last.fm in
  // it and is double counting TODAY. 3 fans, counted (2026-12-28), not assumed.
  //
  // THIS ASSERTION IS A RECORD OF A LIMIT, NOT A REQUIREMENT. When that third
  // rule lands this section should FAIL, and the right response is to change
  // the expectation -- not to decide the third rule broke something.
  const e = fan();
  feed = [{ name: jump.track, artistName: jump.artist, uts: todayS }];
  sfmPlayTimes = { [JUMP_ID]: [todayS * 1000 + 3000] };
  extRows = [{ listened_at: iso(todayS), track_id: JUMP_ID }];
  sfmTodayCounts = {}; sfmHttpFails = false; extFails = false;
  const r = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '1' }, () => run(e));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0,
        'the single Last.fm copy is dropped once, by one of the two rules',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  // Exactly one rule got to claim it: the composition must not let both drop
  // the same play and report two.
  const dropped = mod.lfmDedupLog.reduce((n, x) => n + (x.deduped || 0), 0);
  check(dropped === 1,
        'and only ONE of the two pairs reports having dropped it',
        `total deduped reported=${dropped}`);
}

console.log('\n--- 11. THE DELTA PATH dedups too, and it is the one that cannot be undone');
{
  // EVERY OTHER SECTION EXERCISES THE FULL-WEEK READ. Found by mutation:
  // removing the dedup from the week site failed seven checks while removing it
  // from the delta site failed none, because a fan with no cache always takes
  // the full path. The delta path is the one that matters most -- it ADDS onto
  // the cached counts, so a play counted twice there can never be revisited,
  // while the full read re-derives both figures and heals itself.
  const e = fan();
  const first = { name: jump.track, artistName: jump.artist, uts: todayS - 600 };
  feed = [first];
  sfmPlayTimes = { [JUMP_ID]: [first.uts * 1000] };
  sfmTodayCounts = {}; sfmHttpFails = false; extRows = []; extFails = false;
  // Run one: a full read, which writes the cache and the watermark.
  const cache = {};
  const r1 = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e, cache));
  check(r1?.scores?.[`daily_${JUMP_ID}`] === 0, 'run 1: the only play is a twin',
        `daily=${r1?.scores?.[`daily_${JUMP_ID}`]}`);

  // Run two: one NEW play past the watermark, with its own Stats.fm twin, and a
  // moved playcount so the idle gate does not short-circuit the read.
  const fromsBefore = lfmFroms.length;
  const second = { name: jump.track, artistName: jump.artist, uts: todayS - 60 };
  feed = [first, second];
  sfmPlayTimes = { [JUMP_ID]: [first.uts * 1000, second.uts * 1000 + 3000] };
  playcount += 1;
  const e2 = { ...e, scores: r1?.scores || {} };
  const r2 = await withEnv({ SFM_DEDUP: '1', LFM_DEDUP: '0' }, () => run(e2, cache));

  // Which path did run 2 take? The delta asks from the WATERMARK, the full read
  // asks from the start of the week. Asserted, because a section that silently
  // took the full path again would prove nothing about the delta.
  const newFroms = lfmFroms.slice(fromsBefore);
  const tookDelta = newFroms.some(f => f >= first.uts - 1);
  check(tookDelta, 'run 2 really took the DELTA path, not another full read',
        `froms=${newFroms.join(',')} watermark~${first.uts}`);
  if (tookDelta) {
    check(r2?.scores?.[`daily_${JUMP_ID}`] === 0,
          'and the new play is deduped before it is added onto the cached count',
          `daily=${r2?.scores?.[`daily_${JUMP_ID}`]}`);
  } else {
    // Not a pass. If the fixture cannot reach the delta path the section is
    // measuring the full read twice, and saying so is better than a green tick.
    bad('the delta path was not exercised, so this section asserts nothing',
        'fix the fixture rather than trusting the check above');
  }
}

console.log('\n--- 12. source shape: the rules that behaviour cannot see');
{
  // Every anchor asserts it matched EXACTLY ONCE. A pattern that matches
  // nothing passes a bare `.test()` while proving nothing, and a pattern that
  // matches twice is measuring something other than what it names -- both are
  // faults this repo has shipped. Comments are stripped first, because
  // explanatory prose quotes the very code these look for.
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  const count = (re) => (bare.match(re) || []).length;
  const once = (re, m, d) => {
    const n = count(re);
    check(n === 1, m, `${d ? d + ' — ' : ''}matched ${n}x`);
    return n === 1;
  };

  once(/SFM_DEDUP_TOL_MS\s*=\s*Math\.max\(0,\s*SFM_DEDUP_TOL_S\)\s*\*\s*1000/,
       'the Stats.fm tolerance is its own constant, clamped at zero');
  once(/env\.SFM_DEDUP\s*\?\?/,
       'the gate reads SFM_DEDUP and nothing else');
  // The accessor. Passing Last.fm seconds to the default millisecond reader
  // asks about 1970 and silently under-dedups; §3 proves the unit on the wire,
  // this proves the unit inside the pairing call.
  once(/sfmDedupRan\s*=\s*true/, 'the run flag is set in exactly one place');
  check(/lfmDropSfmTwins\s*=\s*async[\s\S]*?parseInt\(s\?\.date\?\.uts[\s\S]*?\*\s*1000/.test(bare),
        'the Stats.fm wrapper converts Last.fm seconds to milliseconds');
  // Both call sites compose both rules. One site deduping against only one
  // source would make the week stop being the sum of its days.
  check(count(/lfmDropSfmTwins\(await lfmDropExtTwins\(/g) === 2,
        'both counting sites run BOTH dedups, in the same order',
        `sites=${count(/lfmDropSfmTwins\(await lfmDropExtTwins\(/g)}`);
  // The candidate map must be a Map: dropExtensionTwins requires
  // `instanceof Map` and returns the list UNCHANGED for anything else, so a
  // plain object would disable this silently.
  check(/const merged = new Map\(\)/.test(bare),
        'the candidate map is a real Map, which the pairing rule requires');
  // The memo is probed with .has(), not `??`. With `??` a cached FAILURE
  // (null) re-fetches on every look-up.
  once(/if \(sfmPayloads\.has\(key\)\) return sfmPayloads\.get\(key\)/,
       'the payload memo distinguishes a cached failure from a cache miss');
  // ?plays= only when the gate is on.
  once(/sfmDedupEnabled\(\)\s*\?\s*weekFrom\s*:\s*null/,
       'the per-play window is requested only while the gate is open');
  // The report names its pair. Without it the two lines are told apart by
  // which field happens to be present, which is a shape to infer from.
  check(count(/pair: 'statsfm'/) === 1 && count(/pair: 'extension'/) === 1,
        'each report line names which pair it is');
}

console.log(fails ? `\n${fails} FAILED` : '\nAll correct.');
process.exit(fails ? 1 : 0);
