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
// The staged copy lives in /tmp, so './artist_credit.js' would resolve to
// /tmp/artist_credit.js. Repointed at the real module rather than stubbed:
// it is the project's one artist-credit rule and a stub would make this
// harness assert against a copy of it.
{
  const __ac = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
  if (!built.includes(__ac)) {
    console.log('FAIL harness: api/cron-scrobbles.js no longer imports artist_credit.js that way.');
    console.log('     Fix this staging rather than letting the file test a module it never built.');
    process.exit(1);
  }
  built = built.replace(__ac, __ac.replace("'./artist_credit.js'", "\"/home/user/BLACKPINK-PROJECT-/api/artist_credit.js\""));
}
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
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
export { refreshUser, sfmDedupEnabled, lfmDedupEnabled, SFM_DEDUP_TOL_MS, LFM_DEDUP_TOL_MS, lfmDedupLog, sfmLfmOverlap, sfmLfmScan };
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
// The two fields ?sfmlfm=1 reads and the counting path does not. `playTimesEnd`
// is the RAW end times, returned only for playsEnd=1, and `playTimesMeans` is
// the payload declaring which instant playTimes holds -- a deployment predating
// the conversion returns END times under the same field name, so the probe
// refuses rather than reading perfectly reasonable figures that mean the
// opposite. Default to the healthy values; sections override to test refusals.
let sfmPlayTimesEnd = null;
let sfmPlayTimesMeans = 'play-start';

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
      // Only when playsEnd=1 was asked for, exactly as the endpoint behaves:
      // returning the raw ends unconditionally would let the probe's
      // "playsEnd=1 not honoured" refusal pass on a deployment that ignores the
      // flag, which is the refusal most likely to matter after a deploy.
      ...(asked.get('playsEnd') ? { playTimesEnd: sfmPlayTimesEnd } : {}),
      playTimesMeans: sfmPlayTimesMeans,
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

console.log('\n--- 13. ?sfmlfm=1 measures THIS pair, and refuses rather than inventing');
{
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  // THE MEASUREMENT THE GATE IS WAITING ON. The other two probes each compare
  // one source against the EXTENSION, because that was the only start-stamped
  // table reachable while the key was Pro-refused -- neither is this pair. This
  // one asks the two sources `lfmDropSfmTwins` actually compares, which only
  // became possible when Pro landed.
  //
  // DRIVEN, NOT GREPPED. Every fault below leaves the code looking right: a
  // candidate object instead of a Map, seconds handed to a millisecond reader,
  // an unclipped Stats.fm read. Each produces "this fan has no twins", which is
  // also what a genuinely separate pair of accounts produces, so only running
  // it tells them apart.
  check(typeof mod.sfmLfmOverlap === 'function', 'the probe is reachable from the module');

  // NO DAY BUCKETING ANYWHERE IN THIS SECTION, so unlike its neighbours it is
  // immune to the clock: the probe pairs on timestamps alone and never asks
  // which UTC day a play fell in. The fixtures sit ~3h back because the probe
  // refuses a window ending at `now`, not because of any day boundary.
  const HOST = 'example.test';
  const SONG_MS = 192_000;                 // a plausible track length
  const SKEW_MS = 4_000;                   // what a converted start should leave
  const endingHoursAgo = 2, hours = 6;
  const toMs   = Date.now() - endingHoursAgo * 3600_000;
  // ON A WHOLE SECOND, because Last.fm's `date.uts` IS whole seconds and the
  // fixture below floors to them. Off a boundary the Last.fm stamp lands up to
  // 999ms before the instant the Stats.fm play was derived from, so the offsets
  // come back as SKEW_MS plus that remainder -- measured as 4136 against an
  // expected 4000, which looks like a conversion bug and is the fixture's own
  // rounding. The granularity is real and worth keeping; the arbitrary
  // remainder is not.
  const baseMs = Math.floor((toMs - 3600_000) / 1000) * 1000;
  const lfmAtMs = [baseMs, baseMs - 600_000, baseMs - 1_200_000];

  const setFixture = ({ endsInsteadOfStarts = false, extraLateCandidate = false } = {}) => {
    feed = lfmAtMs.map(ms => ({
      name: jump.track, artistName: jump.artist, uts: Math.floor(ms / 1000),
    }));
    // The converted start sits SKEW_MS after the Last.fm stamp; the raw end sits
    // a whole song later. That is the shape the live calibration measured, so
    // the raw column must look clearly worse than the converted one.
    const starts = lfmAtMs.map(ms => ms + SKEW_MS);
    const ends   = starts.map(ms => ms + SONG_MS);
    // A candidate PAST the window's end, with no Last.fm play beside it.
    // /api/statsfm is asked `after=<ours>&before=Date.now()`, so the real read
    // always runs to NOW however far back the window is -- unclipped, these
    // trailing plays inflate the denominator and depress both columns while
    // looking like a finding about the conversion.
    const late = extraLateCandidate ? [toMs + 1_800_000] : [];
    sfmPlayTimes    = { [JUMP_ID]: [...(endsInsteadOfStarts ? ends : starts), ...late] };
    sfmPlayTimesEnd = { [JUMP_ID]: [...ends, ...late] };
    sfmPlayTimesMeans = 'play-start';
    sfmHttpFails = false;
  };

  // A THROW IS RECORDED AS A FAILURE, NOT LEFT TO KILL THE HARNESS. An
  // uncaught throw prints no FAIL line, so anything counting failures scores it
  // zero -- this repo's own rule, and the trap a mutation here walks straight
  // into: swapping the candidate Map for a plain object makes the candidate
  // count call `.values()` on it and blow up, which is loud in CI and illegible
  // in a mutation sweep. Converted here so the sweep reports what happened.
  const callProbe = async (opts) => {
    try {
      return await mod.sfmLfmOverlap({
        host: HOST, lastfmHandle: 'lfmfan', statsfmHandle: 'sfmfan', ...opts,
      });
    } catch (e) {
      bad('the probe returned a verdict rather than throwing', String(e?.message || e).slice(0, 90));
      return { verdict: 'THREW', refusedBecause: [] };
    }
  };
  const run = () => callProbe({ endingHoursAgo, hours });

  // ── the healthy case ──
  setFixture();
  let r = await run();
  check(r.verdict === 'SETTLED',
        'a readable pair on a settled window reaches a verdict',
        `${r.verdict} ${JSON.stringify(r.refusedBecause)}`);
  check(r.lastfmTrackedPlays === 3, 'all three Last.fm plays are tracked', String(r.lastfmTrackedPlays));

  const cv15 = (r.sweepConverted || []).find(x => x.toleranceS === 15);
  const rw15 = (r.sweepRawEnd    || []).find(x => x.toleranceS === 15);
  check(!!cv15 && !!rw15, 'BOTH columns are swept, so the comparison is available at all');
  // THE PROOF THAT THE MAP IS A REAL `Map` AND THE ACCESSOR CONVERTS SECONDS.
  // dropExtensionTwins returns the list untouched for a non-Map, and Last.fm
  // states `date.uts` in SECONDS -- a millisecond reader would ask about 1970.
  // Either fault gives `matched: 0`, which is exactly what two genuinely
  // separate accounts give, so this single number is what distinguishes a
  // working probe from a silently disabled one.
  check(cv15 && cv15.matched === 3,
        'the converted column pairs every play, so the map is a Map and uts is read as seconds',
        cv15 ? `matched=${cv15.matched}/${cv15.ofLastfmTracked}` : 'no sweep');
  check(cv15 && cv15.medianOffsetMs === SKEW_MS,
        'and reports the real distance rather than a rounded one',
        cv15 ? `median=${cv15.medianOffsetMs}` : '');
  // SIGNED, read beside the absolute median. Near-equal means every pair leans
  // the same way -- a constant to subtract -- and that is a different finding
  // from spread, which only a wider tolerance can absorb.
  check(cv15 && cv15.medianSignedOffsetMs === SKEW_MS,
        'the signed median carries the direction, so a skew is distinguishable from spread',
        cv15 ? `signed=${cv15.medianSignedOffsetMs}` : '');
  check(rw15 && rw15.matched === 0,
        'the raw end times pair nothing at 15s, which is the whole reason the conversion exists',
        rw15 ? `matched=${rw15.matched}` : '');
  check(/CONVERSION HELPS/.test(r.stampVerdict || ''),
        'so the verdict compares the two columns instead of reporting one',
        r.stampVerdict || 'none');
  // The raw column must be matchable SOMEWHERE, or "0 at 15s" could just as
  // well mean the raw map was never built. A sweep that only ever shows zeros
  // proves nothing about where the tail is.
  // The raw end is the Last.fm stamp plus the skew plus the whole song, since
  // the converted start already sits SKEW_MS after the scrobble.
  const rw300 = (r.sweepRawEnd || []).find(x => x.toleranceS === 300);
  check(rw300 && rw300.matched === 3 && rw300.medianOffsetMs === SONG_MS + SKEW_MS,
        'and the raw column does pair once the tolerance exceeds a song length',
        rw300 ? `matched=${rw300.matched} median=${rw300.medianOffsetMs}` : 'no 300s row');

  // ── the clip ──
  setFixture({ extraLateCandidate: true });
  r = await run();
  const cvLate = (r.sweepConverted || []).find(x => x.toleranceS === 15);
  check(cvLate && cvLate.statsfmCandidates === 3,
        'a Stats.fm play past the window end is clipped, not counted as a candidate',
        cvLate ? `candidates=${cvLate.statsfmCandidates}` : 'no sweep');

  // ── the refusals ──
  // A window ending at `now`: Stats.fm is an import pipeline, so the newest
  // minutes hold scrobbles whose twin has not arrived and every one reads as
  // "not a duplicate". The Chartsfy probe measured 58% in that zone against
  // 100% one window back.
  setFixture();
  r = await callProbe({ endingHoursAgo: 0, hours });
  check(r.verdict === 'NO VERDICT' && r.refusedBecause.some(x => /ends too recently/.test(x)),
        'a window ending at now refuses', JSON.stringify(r.refusedBecause));

  // Stats.fm unread. ABSENT IS NOT EMPTY: null means never read, {} means read
  // and this fan played none of the tracked songs. Folding the first into the
  // second is how a throttled call reads as a clean "no overlap" -- the reading
  // that would wrongly justify leaving the gate shut.
  setFixture();
  sfmHttpFails = true;
  r = await run();
  check(r.verdict === 'NO VERDICT' && r.statsfmRead === false,
        'an unreadable Stats.fm refuses and says so rather than reporting no overlap',
        JSON.stringify(r.refusedBecause));
  check(r.refusedBecause.some(x => /says nothing about the fan/.test(x)),
        'and names it as a fact about the read, not about the fan');

  // ABSENT IS NOT EMPTY, and this is a DIFFERENT case from the 502 above --
  // which is the gap a no-op mutation exposed. Here the endpoint answers
  // perfectly well and simply carries no per-play window: `playTimes: null`
  // means never read, `{}` means read and this fan played none of the tracked
  // songs. Folding the first into the second is how a throttled call reads as a
  // clean "no overlap" -- the reading that would wrongly justify leaving the
  // gate shut. The HTTP failure trips a different refusal entirely, so testing
  // only that one left this branch uncovered while looking covered.
  setFixture();
  sfmPlayTimes = null;
  r = await run();
  check(r.statsfmRead === true && r.verdict === 'NO VERDICT'
        && r.refusedBecause.some(x => /unread, not empty/.test(x)),
        'a readable payload carrying no per-play window refuses as UNREAD, not as empty',
        `read=${r.statsfmRead} ${JSON.stringify(r.refusedBecause)}`);
  check(!r.sweepConverted,
        'and sweeps nothing, so no match rate is reported from a window never read');

  // The payload must DECLARE which instant playTimes holds. A deployment
  // predating the conversion returns END times under the same field name, and
  // the figures would look entirely reasonable and mean the opposite.
  setFixture();
  sfmPlayTimesMeans = 'play-end';
  r = await run();
  check(r.verdict === 'NO VERDICT'
        && r.refusedBecause.some(x => /does not declare itself as play-start/.test(x)),
        'playTimes that does not declare itself as play-start refuses',
        JSON.stringify(r.refusedBecause));

  // The Pro gate, which is the one refusal that says nothing about the fan at
  // all: error 33 fires BEFORE the user lookup, so even a username that cannot
  // exist answers it. If this ever comes back true in production again, Pro has
  // lapsed and the whole measurement is void.
  setFixture();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname !== '/api/statsfm') {
      return { ok: false, status: 403, json: async () => ({
        error: 33, message: 'Pro Required - The owner of this API key must have an active Pro subscription to call this method',
      }) };
    }
    return realFetch(url);
  };
  r = await run();
  globalThis.fetch = realFetch;
  check(r.lastfmProGated === true,
        'a Pro-gated key is classified as such',
        `proGated=${r.lastfmProGated} err=${r.lastfmError || ''}`);
  check(r.refusedBecause.some(x => /says nothing about the fan/.test(x)),
        'and refused as a fact about the KEY, never folded into "this fan has no plays"',
        JSON.stringify(r.refusedBecause));

  // ── what the body has to carry ──
  setFixture();
  r = await run();
  // IN THE BODY, NOT IN A COMMENT. This repo records a measurement that became
  // a quoted fact the moment it was summarised, because its hedge lived where
  // the reader never saw it.
  check(/low match rate/i.test(r.caveat || '') && /no twins/i.test(r.caveat || ''),
        'the caveat warns in the body that a low rate is not evidence of a tight tolerance',
        (r.caveat || '').slice(0, 60));
  check(r.atLiveTolerance && r.atLiveTolerance.toleranceS === mod.SFM_DEDUP_TOL_MS / 1000,
        'and the row for the LIVE tolerance is picked out, not left to be found',
        r.atLiveTolerance ? `at ${r.atLiveTolerance.toleranceS}s` : 'absent');

  // ── source shape: the things a run cannot show ──
  // The live tolerance must be unioned into the swept set INSIDE the probe, not
  // at the dispatch: a direct caller would otherwise sweep a set that does not
  // contain the tolerance in force. The behavioural check above is what proves
  // it works -- this harness runs at 30s, which is not in the default sweep, so
  // `atLiveTolerance` exists only because of this union -- and the source check
  // is what stops it migrating back to the dispatch, where every behavioural
  // check still passes for the single caller that goes through it.
  check(/new Set\(\[\.\.\.\(tolSweepS \|\| \[15, 45, 90, 300\]\), SFM_DEDUP_TOL_S\]\)/.test(bare),
        'the probe itself unions the live tolerance into the swept set');
  // A REAL `Map`, asserted in source as well as behaviourally. dropExtensionTwins
  // tests `instanceof Map` and returns the list UNCHANGED for anything else, so
  // the fault is a silent no-op in production. In THIS probe it happens to
  // throw instead (the candidate count calls `.values()`), so the mutation is
  // caught as a crash rather than as a failing check -- loud enough in a
  // diagnostic, but a crash is not a result, so the shape is pinned here too.
  check(/const fresh = new Map\(Object\.entries\(byTrackTimes\)/.test(bare),
        'the candidate map is constructed as a real Map, which the pairing rule requires');
  // ONE verdict helper, shared with the calibration. Two copies are two chances
  // to say different things about the same two columns.
  check((bare.match(/stampVerdictFrom\(/g) || []).length === 3,
        'one shared stamp verdict, defined once and used by both probes',
        `occurrences=${(bare.match(/stampVerdictFrom\(/g) || []).length}`);
  // And it decides on MATCH COUNT, not on medians alone. The median-only
  // version called its own predicted result "UNTESTED": a raw column that pairs
  // NOTHING has no median, and raw pairing nothing while converted pairs plenty
  // is the strongest form of the prediction, not an absence of evidence. The
  // live calibration reported exactly that on 2026-12-29 and was read as
  // "we could not tell".
  check(/if \(!cm && !rm\)/.test(bare),
        'UNTESTED is reserved for NEITHER column pairing anything');
  // THE KEY IS RE-PROBED PER CALL. `lfmKeyRefused` is module-level and reset
  // only at the top of a refresh run, which a probe returns before reaching --
  // so on a warm lambda a probe inherits an earlier request's refusal and
  // reports Pro as lapsed when it is working. Caught by driving this probe
  // twice in one process, which is what the Pro-gate section above now does.
  check((bare.match(/^ *lfmKeyRefused = false;/gm) || []).length === 3,
        'both Last.fm probes re-probe the key, alongside the refresh run',
        `resets=${(bare.match(/^ *lfmKeyRefused = false;/gm) || []).length}`);
  // Outside the refresh lock, or a diagnostic answers "another refresh is
  // already running" to a question about data. Asserted as "never touches the
  // lock" rather than by source order: a probe taking the lock inside its own
  // `if` condition keeps its position and inverts its meaning.
  const probeAt = bare.indexOf("req.query?.sfmlfm === '1'");
  const lockAt  = bare.indexOf('let haveLock = false;');
  check(probeAt > 0 && lockAt > probeAt, 'the probe block sits above the refresh lock');
  const probeBlock = probeAt > 0 && lockAt > probeAt ? bare.slice(probeAt, lockAt) : '';
  check(probeBlock && !probeBlock.includes('CRON_LOCK_KEY'),
        'and never acquires it, so it can neither block a refresh nor be refused by one');
  // Which side is missing decides whether the fan can be in the exposed
  // population at all, so "no second source" would be a label asserting a cause
  // nobody checked.
  check(/that row has no Last\.fm\/Libre\.fm handle/.test(bare)
        && /that row has no Stats\.fm account/.test(bare),
        'a row missing one source is told from a row missing the other');
  // A capped sweep that looks complete is how a partial reading gets quoted as
  // a whole one.
  check(/pairsSkipped/.test(bare), 'a capped pair sweep reports what it skipped');
}

console.log('\n--- 14. the pooled scan names nobody, and pools observations not summaries');
{
  check(typeof mod.sfmLfmScan === 'function', 'the scan is reachable from the module');

  // Handles chosen to be UNMISTAKABLE in a JSON dump: if any of these strings
  // reaches the output, something leaked.
  const H = {
    lfmA: 'zzqqLastfmAlpha', lfmB: 'zzqqLastfmBeta',
    lfmA2: 'zzqqLastfmAlphaTwo',
    sfmA: 'zzqqStatsfmAlpha', sfmB: 'zzqqStatsfmBeta',
    rowA: 'zzqqRowAlpha',     rowB: 'zzqqRowBeta',
    rowC: 'zzqqRowGamma',
  };
  const boardRows = [
    // TWO Last.fm handles on row A, the SILENT-PAIRING one FIRST. That order
    // is load-bearing: the loop stops at the first handle that pairs, so with
    // the pairing handle first the second is never measured and a per-handle
    // bug cannot show. This is the owner's own row reproduced -- one handle
    // carrying the listening, a sibling carrying a fraction of it.
    { username: H.rowA, appUserId: 'u1', linkedAccounts: [
      { type: 'lastfm', username: H.lfmA2 },
      { type: 'lastfm', username: H.lfmA }, { type: 'statsfm', username: H.sfmA } ] },
    // A SECOND Stats.fm account, which production would ADD and this probe
    // reads past (`la.find`), so the row's simulated removal is a floor. It is
    // deliberately NOT first, so the handle actually read is unchanged and only
    // the understates tally moves -- otherwise this fixture would also be
    // re-measuring the pooling checks above.
    { username: H.rowB, appUserId: 'u2', linkedAccounts: [
      { type: 'lastfm', username: H.lfmB }, { type: 'statsfm', username: H.sfmB },
      { type: 'statsfm', username: 'zzqqStatsfmBetaTwo' } ] },
    // BOTH sources linked and the Stats.fm side SILENT in the window. Without
    // this row the guard that keeps silent rows out of the distribution is
    // never exercised, and the mutation that scores them 0 passes -- which is
    // exactly what happened. A silent side and disjoint listening are
    // different facts, and a 0 that means "nobody played" would be read as
    // "these accounts are unrelated", which is the inference this whole probe
    // exists to stop being made.
    { username: 'zzqqRowDelta', appUserId: 'u4', linkedAccounts: [
      { type: 'lastfm', username: 'zzqqLastfmDelta' },
      { type: 'statsfm', username: 'zzqqStatsfmDelta' } ] },
    // Carries only ONE source, so it must not be scanned at all.
    { username: H.rowC, appUserId: 'u3', linkedAccounts: [
      { type: 'lastfm', username: 'zzqqLonelyLastfm' } ] },
  ];

  const endingHoursAgo = 2, hours = 6;
  const toMs   = Date.now() - endingHoursAgo * 3600_000;
  const baseMs = Math.floor((toMs - 3600_000) / 1000) * 1000;

  // TWO ROWS WITH DIFFERENT PAIR COUNTS AND DIFFERENT OFFSETS, which is what
  // makes the pooling check mean anything: with equal counts, pooling the raw
  // observations and averaging the two medians give the same answer and the
  // mutation cannot be caught.
  //   row A: 1 pair at 1s
  //   row B: 5 pairs at 9s
  // WHAT DISCRIMINATES IS THE PAIR COUNT (6 against 2), not the percentile --
  // measured, not assumed. Pooling the per-row medians gives [1s, 9s], whose
  // median is also 9s, so the p50 check below agrees with the broken version
  // and cannot catch it. Said plainly because the obvious claim here ("the
  // pooled median would be wrong") is false for this fixture, and a comment
  // asserting it would send the next person looking at the wrong check.
  const rowPlays = {
    [H.lfmA]: [{ at: baseMs, skew: 1_000 }],
    [H.lfmB]: [0, 1, 2, 3, 4].map(i => ({ at: baseMs - i * 300_000, skew: 9_000 })),
    // Far enough from row A's single Stats.fm play that nothing pairs, so this
    // handle contributes a COUNT overlap and no timestamp pair -- which is the
    // live situation, and the only way the ordering above does its job.
    [H.lfmA2]: [1, 2, 3].map(i => ({ at: baseMs - i * 1_800_000, skew: 0 })),
    // Row delta's Last.fm side plays; its Stats.fm handle resolves to nothing
    // in the stub, so that side comes back empty -- a silent side, not a
    // disjoint one.
    ['zzqqlastfmdelta']: [1, 2].map(i => ({ at: baseMs - i * 600_000, skew: 0 })),
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/statsfm') {
      const who = u.searchParams.get('user');
      const lfm = who === H.sfmA ? H.lfmA : who === H.sfmB ? H.lfmB : null;
      const ps = (rowPlays[lfm] || []).map(p => p.at + p.skew);
      return { ok: true, json: async () => ({
        customId: 'cid', displayName: who, tracks: {}, today: {}, week: null, since: null,
        playTimes: { [JUMP_ID]: ps },
        ...(u.searchParams.get('playsEnd') ? { playTimesEnd: { [JUMP_ID]: ps.map(x => x + 190_000) } } : {}),
        playTimesMeans: 'play-start',
        playsRead: ps.length, playsResolved: ps.length,
      }) };
    }
    const q = u.searchParams;
    if (q.get('method') === 'user.getRecentTracks') {
      const plays = rowPlays[q.get('user')] || [];
      const from = parseInt(q.get('from') || '0', 10), to = parseInt(q.get('to') || '9e9', 10);
      const track = plays
        .map(p => Math.floor(p.at / 1000))
        .filter(s => s >= from && s <= to)
        .sort((a, b) => b - a)
        .map(s => ({ name: jump.track, artist: { '#text': jump.artist }, date: { uts: String(s) } }));
      return { ok: true, json: async () => ({ recenttracks: { track, '@attr': { page: '1', totalPages: '1' } } }) };
    }
    return realFetch(url);
  };
  let scan;
  try {
    scan = await mod.sfmLfmScan({
      host: 'example.test', rows: boardRows, endingHoursAgo, hours, limit: 8,
    });
  } catch (e) {
    bad('the scan returned a result rather than throwing', String(e?.message || e).slice(0, 90));
    scan = {};
  } finally { globalThis.fetch = realFetch; }

  check(scan.rowsCarryingBothSources === 3,
        'only rows carrying BOTH sources are scanned',
        `carrying=${scan.rowsCarryingBothSources} ofBoard=${scan.rowsOnBoard}`);
  check(scan.tally && scan.tally.rowsWithBothActive === 2,
        'and both active rows are recognised as able to answer at all',
        JSON.stringify(scan.tally));

  // THE PRIVACY PROPERTY, and it is the reason this section exists. A scan
  // walks rows belonging to people other than whoever ran it, and this
  // repository is public, so its Actions logs are. The single-row probe may
  // echo a handle because the caller typed it; a scan has no such excuse.
  const dump = JSON.stringify(scan);
  const leaked = Object.entries(H).filter(([, v]) => dump.includes(v)).map(([k]) => k);
  check(leaked.length === 0,
        'no handle or row key appears anywhere in the scan output',
        leaked.length ? `leaked: ${leaked.join(', ')}` : '');
  // THE COUNT SIMULATION, POOLED PER ROW AND NOT PER HANDLE. A row's handles
  // are alternative routes to one person, so adding each handle's overlap
  // counts the same listening twice -- the exact fault being measured. Row A
  // holds two Last.fm handles that each overlap Stats.fm by 1; row B overlaps
  // by 5. Per row that is 1 + 5 = 6; per handle it would read 7, and only an
  // exact figure tells those apart.
  check(scan.countDedupPooled?.wouldRemove === 6,
        'the simulation pools per ROW (6), never per handle (7)',
        JSON.stringify(scan.countDedupPooled));
  check(scan.countDedupPooled?.rowsAffected === 2,
        'and it reports how many PEOPLE it would touch, not how many plays',
        String(scan.countDedupPooled?.rowsAffected));
  // A pooled total hides whether this is a wide shallow trim or one heavy
  // listener, which is the mistake the hour-concentration figure made here.
  check(scan.countDedupPooled?.worstRowRemoved === 5,
        'the largest single row travels beside the total',
        String(scan.countDedupPooled?.worstRowRemoved));
  check(scan.countDedupPooled?.appliedAnywhere === false,
        'the pooled payload also states that nothing is applied');

  // AND IT MUST SAY WHERE IT IS A FLOOR. Row B carries two Stats.fm accounts;
  // production adds both and the probe read one, so that row's removal
  // understates. Reported as its own count rather than folded into the total,
  // because a floor quoted as a figure is how a measurement gets read past
  // what it measured -- the fault this file records more than once.
  check(scan.tally?.rowsWhereSimUnderstates === 1,
        'it names the row where production adds a Stats.fm account it did not read',
        String(scan.tally?.rowsWhereSimUnderstates));
  check(scan.countDedupPooled?.wouldRemove === 6,
        'and the second account does not change what was measured (still 6)',
        String(scan.countDedupPooled?.wouldRemove));

  // ── THE AGREEMENT DISTRIBUTION, which is what a gate threshold is read off ──
  // Row A agrees 100% (identical sides); row B's Stats.fm side holds 5 of 5
  // against a 5-play Last.fm side, so it also agrees. The fixture's job here
  // is the SHAPE and the refusals, not a particular percentage.
  check(scan.agreementDistribution?.rows === 2,
        'only rows with BOTH sides active enter the distribution',
        `rows=${scan.agreementDistribution?.rows} of ${scan.rowsCarryingBothSources}`);
  const srt = scan.agreementDistribution?.sorted || [];
  check(srt.length === 2 && srt[0].agreementPct >= srt[1].agreementPct,
        'it is sorted descending, so a gap can be read straight off it',
        JSON.stringify(srt.map(r => r.agreementPct)));
  // A DENOMINATOR TRAVELS WITH EVERY RATIO. A row reads low when one side
  // barely played, which is not the same fact as disjoint listening, and the
  // percentage alone cannot tell the two apart.
  check(srt.every(r => typeof r.thinnerSide === 'number'
                    && r.lastfmTracked > 0 && r.statsfmTracked > 0),
        'each row carries both sides volume, not just the percentage',
        JSON.stringify(srt));
  check(srt.every(r => typeof r.wouldRemove === 'number'),
        'and what a threshold above it would cost, per row');
  // IT MUST NAME NO THRESHOLD. A number computed here is one fitted to today's
  // rows, which is exactly the "quoted past what it measured" fault.
  const agreeKeys = Object.keys(scan.agreementDistribution || {});
  check(!agreeKeys.some(k => /threshold|cutoff|gate|recommend/i.test(k)),
        'it reports the distribution and names no threshold of its own',
        agreeKeys.join(','));
  // ── THE CEILING, which is what the live run showed the metric really is ──
  // `shared` is a sum of per-song minima, so agreement <= thinner/thicker by
  // arithmetic, whatever the plays are. Row B's fixture is deliberately
  // LOPSIDED (3 Last.fm plays against 1 Stats.fm) so the ceiling bites: 33.3%
  // is not "these accounts disagree", it is "one side holds a third as much".
  const lop = srt.find(r => r.lastfmTracked !== r.statsfmTracked);
  check(lop && lop.ceilingPct === 33.3,
        'a lopsided row reports its arithmetic ceiling, not just its reading',
        JSON.stringify(lop));
  check(lop && lop.atCeiling === true && lop.headroomPts === 0,
        'and at the ceiling it says so -- the thin side is fully matched, '
        + 'which is the OPPOSITE of disjoint and reads identically without this',
        `headroom=${lop?.headroomPts} atCeiling=${lop?.atCeiling}`);
  check(scan.agreementDistribution?.rowsAtCeiling === 2,
        'it counts how many rows are pinned, so a volume-asymmetry distribution '
        + 'cannot be read as an agreement one',
        String(scan.agreementDistribution?.rowsAtCeiling));

  check(/necessary and not sufficient/.test(scan.agreementDistribution?.caveat || ''),
        'the body states that high agreement is necessary and not sufficient',
        scan.agreementDistribution?.caveat || '(none)');

  check(!/zzqq/.test(dump),
        'and nothing from the fixture leaks under any other key either');

  // POOLED FROM THE RAW OFFSETS. A median of medians is not a median, and with
  // most rows contributing a handful of pairs it would weight a 1-pair row
  // equally with a 200-pair one -- the same pooling fault this repo already
  // paid for once, where a percentage hid one listener's bedtime.
  const live = (scan.pooledConverted || []).find(x => x.toleranceS === mod.SFM_DEDUP_TOL_MS / 1000);
  check(!!live, 'the live tolerance has a pooled row',
        JSON.stringify((scan.pooledConverted || []).map(x => x.toleranceS)));
  check(live && live.pairsMatched === 6,
        'every pair from every row is pooled, not one summary per row',
        live ? `pairs=${live.pairsMatched}` : '');
  // A CONSISTENCY CHECK, NOT THE DISCRIMINATOR -- see the fixture note above.
  check(live && live.p50Ms === 9_000,
        'the pooled percentile is computed over the observations',
        live ? `p50=${live.p50Ms}` : '');
  check(live && live.p99Ms !== null && live.maxMs === 9_000,
        'the tail is reported too, because a tolerance is a decision about the tail',
        live ? `p90=${live.p90Ms} p99=${live.p99Ms} max=${live.maxMs}` : '');
  check(live && live.signedP50Ms === 9_000,
        'signed alongside absolute, so a constant offset is distinguishable from spread',
        live ? `signed=${live.signedP50Ms}` : '');
  check(/Zero pairs does NOT establish/.test(scan.caveat || ''),
        'the caveat says in the body that zero pairs is not a clean bill of health');
}


// ===== 15. DO THE TWO SIDES DESCRIBE THE SAME LISTENING? =====
// The owner named a Spotify account feeding BOTH services, where nearly every
// play should pair -- and 3-4% did. A match rate cannot say which of three
// things caused that, and they have opposite fixes: different plays (nothing to
// dedup), the same plays over different spans (import lag, so the rate is
// measured against the wrong denominator), or the same plays with stamps
// further apart than anything swept (the only one that is ours).
//
// THE WHOLE POINT IS THAT THIS METRIC IS INDEPENDENT OF THE PAIRING. Derived
// from the matches it would agree with them by construction and could never
// contradict a tolerance -- which is the one job it has. The third case below
// is therefore the load-bearing one: identical per-song counts with ZERO pairs
// must read 100%, because that is the shape of "the stamps are the problem".
{
  const HOST = 'example.test';
  const endingHoursAgo = 2, hours = 6;
  const toMs = Date.now() - endingHoursAgo * 3600_000;
  const baseMs = Math.floor((toMs - 3600_000) / 1000) * 1000;
  // SPACED 30 MINUTES APART, which the "nothing pairs" case below forces. Any
  // shift can only ever be half the spacing away from the nearest neighbour, so
  // at 600s spacing the furthest a play can sit from some other play of the same
  // song is 300s -- exactly the widest tolerance swept, which makes "nothing
  // pairs" unreachable at that spacing however the shift is chosen.
  const at = [baseMs, baseMs - 1_800_000, baseMs - 3_600_000, baseMs - 5_400_000];

  const probe = async () => mod.sfmLfmOverlap({
    host: HOST, lastfmHandle: 'lfmfan', statsfmHandle: 'sfmfan', endingHoursAgo, hours,
  });
  const setSides = (lfmAt, sfmStarts) => {
    feed = lfmAt.map(ms => ({ name: jump.track, artistName: jump.artist, uts: Math.floor(ms / 1000) }));
    sfmPlayTimes      = { [JUMP_ID]: [...sfmStarts] };
    sfmPlayTimesEnd   = { [JUMP_ID]: sfmStarts.map(ms => ms + 192_000) };
    sfmPlayTimesMeans = 'play-start';
    sfmHttpFails = false;
  };

  // ── the same four plays, a few seconds apart on each side ──
  setSides(at, at.map(ms => ms + 4_000));
  let r = await probe();
  check(r.perTrackAgreementPct === 100,
        'four plays on each side read as 100% agreement -- one account, both services',
        String(r.perTrackAgreementPct));
  check(r.perTrack?.[JUMP_ID]?.lastfm === 4 && r.perTrack?.[JUMP_ID]?.statsfm === 4,
        'the per-song counts are reported side by side',
        JSON.stringify(r.perTrack));

  // ── the same account, but Stats.fm holds only one of the four ──
  setSides(at, [at[0] + 4_000]);
  r = await probe();
  check(r.perTrackAgreementPct === 25,
        'one Stats.fm play against four on Last.fm reads 25%, the shortfall not the pairing',
        String(r.perTrackAgreementPct));

  // ── THE ONE THAT MATTERS: identical counts, nothing pairs ──
  // Shifted far enough that every tolerance swept (300s at the widest) finds
  // nothing while the counts match exactly. Agreement must still read 100%: a
  // metric that fell with the match rate here would be a second opinion on the
  // tolerance rather than evidence about the accounts, and the probe would have
  // nothing to say in the case it was built for.
  //
  // THE SHIFT IS HALF THE SPACING, which is the furthest from every neighbour a
  // play can be put. Two earlier fixtures failed here and both failures were
  // the probe telling the truth: shifting 600s-spaced plays by exactly 1800s
  // landed each one on ANOTHER play of the same song (5 pairs), and shifting
  // them by 400s still left 200s to the nearest (3 pairs at 300s). That is the
  // coincidental-pairing effect this probe exists to detect, reproduced by
  // accident in a fixture -- and it is why the spacing above had to grow rather
  // than the shift be re-picked.
  setSides(at, at.map(ms => ms + 900_000).filter(ms => ms <= toMs));
  r = await probe();
  const paired = (r.sweepConverted || []).reduce((n, s) => n + s.matched, 0);
  check(paired === 0, 'a half-hour shift pairs nothing at any swept tolerance', String(paired));
  check(r.perTrackAgreementPct === 100,
        'and agreement STILL reads 100% -- so it measures the accounts, not the matching',
        String(r.perTrackAgreementPct));

  // ── the spans, which is how import lag shows ──
  setSides(at, [at[3] + 4_000]);
  r = await probe();
  check(r.lastfmSpan?.count === 4 && r.statsfmSpan?.count === 1,
        'each side reports its own play count in its span', JSON.stringify([r.lastfmSpan, r.statsfmSpan]));
  check(r.statsfmSpan && r.lastfmSpan
        && r.statsfmSpan.newestHoursBeforeEnd > r.lastfmSpan.newestHoursBeforeEnd,
        'a Stats.fm side ending earlier reads as a larger newest-hours figure, which is the lag signature',
        JSON.stringify([r.lastfmSpan?.newestHoursBeforeEnd, r.statsfmSpan?.newestHoursBeforeEnd]));
  // RELATIVE HOURS, NEVER AN INSTANT. This probe names one fan and runs in a
  // public log; the question is the shape of the overlap, and an absolute
  // timestamp would put that fan's listening on the record for no gain.
  // ONE ASSERTION, NOT AN `||`. The first version of this check was
  // `containsNoDateLikeText || !looksLikeAnEpoch`, which passes whenever either
  // half holds -- and the mutation that reports raw epoch milliseconds produces
  // a digit string with no "20" in it, so the first half was true and the check
  // passed against exactly the leak it was written to catch. A check that can
  // pass on nothing is worse than no check.
  const spanHourFields = [r.lastfmSpan, r.statsfmSpan].filter(Boolean)
    .flatMap(sp => Object.entries(sp).filter(([k]) => k !== 'count').map(([, v]) => v));
  check(spanHourFields.length > 0 && spanHourFields.every(v => Number.isFinite(v) && v >= 0 && v < 10_000),
        'spans are hours before the window end -- small numbers, never epoch instants',
        JSON.stringify(spanHourFields));

  // ── WHAT THE COUNT-BASED DEDUP WOULD REMOVE, which is the figure the owner
  // decides on, so its arithmetic has to be exact rather than plausible ──
  // now = lastfm + statsfm (today's behaviour), proposed = max per song,
  // removed = the difference. Asserted against hand-computed numbers so a
  // sign slip or a sum/max swap cannot pass as "about right".
  setSides(at, at.map(ms => ms + 4_000));             // 4 and 4, one song
  r = await probe();
  check(r.countDedup?.now === 8 && r.countDedup?.proposed === 4
        && r.countDedup?.wouldRemove === 4,
        'four plays each way: 8 now, 4 proposed, 4 removed -- the whole overlap',
        JSON.stringify(r.countDedup));
  check(r.countDedup?.wouldRemovePct === 50,
        'and that reads as 50% of what the two sides currently contribute',
        String(r.countDedup?.wouldRemovePct));

  setSides(at, [at[0] + 4_000]);                      // 4 and 1, one song
  r = await probe();
  check(r.countDedup?.now === 5 && r.countDedup?.proposed === 4
        && r.countDedup?.wouldRemove === 1,
        'four against one: it removes ONE, the smaller side, never the larger',
        JSON.stringify(r.countDedup));

  // THE FIGURE IS NOT A SECOND OPINION ON THE TOLERANCE, which is the whole
  // reason it exists: the shifted fixture pairs nothing at any tolerance and
  // the count figure must be unchanged, because it never looks at an instant.
  setSides(at, at.map(ms => ms + 900_000).filter(ms => ms <= toMs));
  r = await probe();
  const pairedNow = (r.sweepConverted || []).reduce((n, sw) => n + sw.matched, 0);
  check(pairedNow === 0 && r.countDedup?.wouldRemove > 0,
        'with ZERO timestamp pairs it still finds the overlap -- that is the point',
        `pairs=${pairedNow} removed=${r.countDedup?.wouldRemove}`);

  // IT MUST SAY IT CHANGES NOTHING. A simulated figure read as a live one is
  // how a reversible measurement gets quoted as a shipped behaviour, and a
  // daily count is a high-water mark, so a day composed wrongly stays wrong.
  check(r.countDedup?.appliedAnywhere === false,
        'the payload states in its own body that nothing is applied',
        String(r.countDedup?.appliedAnywhere));

  // ── a side with nothing is absent, never a zero span ──
  setSides(at, []);
  r = await probe();
  check(r.statsfmSpan === null || r.statsfmSpan === undefined,
        'an empty Stats.fm side reports no span at all rather than a span of zero plays',
        JSON.stringify(r.statsfmSpan));
}

console.log(fails ? `\n${fails} FAILED` : '\nAll correct.');
process.exit(fails ? 1 : 0);
