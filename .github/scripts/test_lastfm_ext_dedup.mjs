// The Last.fm <-> extension dedup, against the real module.
//
// WHY THIS PAIR NEEDS ITS OWN HARNESS. The extension sends every qualifying
// Spotify play straight to us; its only gate is `profile.enabled === false`.
// So a fan whose Spotify ALSO scrobbles to Last.fm -- Spotify's own connection,
// Pano, Web Scrobbler -- has one listen arriving twice, and until this nothing
// subtracted that pair. It is invisible today only because the Pro gate (error
// 33) means Last.fm contributes nothing, so NO existing test could see it: a
// path that returns nothing agrees with every other path perfectly.
//
// Measured 2026-12-28: 11 of the 12 extension fans also have Last.fm linked,
// and one of them runs 56 Spotify accounts.
//
// THE DEDUP SHIPS GATED OFF, and the gate is the subject of §2 rather than an
// inconvenience to stub around. The Chartsfy dedup was switched on only after
// `?overlap=1` sized it (40 of 40 twins, median 1s); no such measurement can be
// taken for this pair while the key is refused, because the offsets come from
// Last.fm plays we cannot read. So the checks below drive BOTH states, and the
// off state is the one production is in.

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
// A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING, and prints no FAIL
// line while doing it -- five harnesses in this repo sat in that state for a
// month. Count what a harness asserted, not what it failed.
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     api/cron-scrobbles.js changed its imports; fix IMPORTS above rather');
  console.log('     than letting this file test a module it never built.');
  process.exit(1);
}

const STORE = new Map();
const prelude = `
// No Chartsfy account in any fixture here, so this branch is never entered.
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
// dropExtensionTwins and lfmTrackIdFor are already \`export function\` in the
// module, so re-exporting them here is a duplicate-export SyntaxError.
// lfmDedupLog is declared with let, so this is a LIVE binding -- §5 reads what
// the run recorded rather than inferring it from a count.
// NOT RE-EXPORTED HERE: api/cron-scrobbles.js exports TRACKS itself, and listing
// a name in both places is a DUPLICATE EXPORT -- a SyntaxError, so this harness
// asserts nothing and prints NO FAIL LINE while doing it. Count what a harness
// asserted, not what it failed.
export { refreshUser, lfmDedupEnabled, LFM_DEDUP_TOL_MS, lfmDedupLog };
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-lfmdedup-'));
const modPath = join(dir, 'cron-scrobbles.mjs');
writeFileSync(modPath, built);

delete process.env.CRON_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
// The module paces Last.fm at LASTFM_RATE_PER_SEC (default 4), read once at
// load, so this file spent ~70 SECONDS against a fake that answers instantly --
// `user 0.14s` of it, i.e. essentially all sleep. That is long enough to read
// as a hang (it has, twice) and it makes every mutation run of this file cost
// over a minute, which is the thing that stops mutations being run at all. The
// pacing exists to protect a shared API key; there is no key in a test.
// Set BEFORE the import, because the module reads it once at load.
process.env.LASTFM_RATE_PER_SEC = '100000';
globalThis.__store = STORE;

const mod = await import('file://' + modPath);
check(typeof mod.refreshUser === 'function', 'harness built the real module');
check(typeof mod.dropExtensionTwins === 'function', 'and exported the pairing rule');
check(typeof mod.lfmTrackIdFor === 'function', 'and the shared track resolver');

const JUMP_ID = 'jump';
const jump = mod.TRACKS.find(t => t.id === JUMP_ID);
check(!!jump, 'JUMP is still a tracked song', jump ? jump.track : 'MISSING');

// ── the fake Last.fm ────────────────────────────────────────────────────────
let feed = [];                    // { name, artistName, uts }
let playcount = 1000;
const lfmBody = (q) => {
  const from = parseInt(q.get('from') || '0', 10);
  const to   = parseInt(q.get('to')   || '9999999999', 10);
  const rows = feed.filter(s => s.uts >= from && s.uts <= to)
    .sort((a, b) => b.uts - a.uts)
    .map(s => ({ name: s.name, artist: { '#text': s.artistName }, date: { uts: String(s.uts) } }));
  return { recenttracks: { track: rows, '@attr': { page: '1', totalPages: '1' } } };
};
globalThis.fetch = async (url) => {
  const q = new URL(url).searchParams;
  const method = q.get('method');
  const body =
    method === 'user.getInfo'         ? { user: { playcount: String(playcount) } } :
    method === 'artist.getInfo'       ? { artist: { stats: { userplaycount: '500' } } } :
    method === 'track.getInfo'        ? { track: { userplaycount: '7' } } :
    method === 'user.getRecentTracks' ? lfmBody(q) :
    {};
  return { ok: true, json: async () => body };
};

// ── the fake extension table ────────────────────────────────────────────────
// Only `extension_scrobbles` is served. Any other table THROWS rather than
// returning an empty result: a stub that silently answers every query is how a
// test passes against a reader that lost its filter.
let extRows = [];                 // { listened_at (ISO), track_id }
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

// ── windows ─────────────────────────────────────────────────────────────────
// A play a few minutes ago is inside today's window whatever hour this runs at.
const nowS   = Math.floor(Date.now() / 1000);
const todayS = nowS - 300;
const iso    = (s) => new Date(s * 1000).toISOString();

const fan = () => {
  extQueries = [];
  for (const k of [...STORE.keys()]) STORE.delete(k);
  return { username: 'dedupfan', displayName: 'dedupfan', appUserId: 'uid-1',
           linkedAccounts: [{ type: 'lastfm', username: 'dedupfan' }], scores: {} };
};

const withGate = async (on, fn) => {
  const prev = process.env.LFM_DEDUP;
  // Both states are set EXPLICITLY. The gate defaults ON since 2026-12-28, so
  // deleting the var (what this did while it defaulted off) now means ON and
  // would make every "gate shut" section silently measure the deduped path.
  process.env.LFM_DEDUP = on ? '1' : '0';
  try { return await fn(); }
  finally { if (prev === undefined) delete process.env.LFM_DEDUP; else process.env.LFM_DEDUP = prev; }
};

console.log('\n--- 1. the pairing rule reads Last.fm SECONDS, not ISO');
{
  // The helper's default accessor is Chartsfy's `playedAt`. Last.fm states a
  // time as `date.uts`, Unix SECONDS as a string -- 1000x out if passed
  // straight through, which pairs nothing and silently under-dedups.
  const msOf = (s) => parseInt(s?.date?.uts || '0', 10) * 1000;
  const sc = (uts) => ({ name: jump.track, artist: { '#text': jump.artist }, date: { uts: String(uts) } });
  const extBy = new Map([[JUMP_ID, [todayS * 1000 + 5000]]]);

  const near = mod.dropExtensionTwins([sc(todayS)], extBy, mod.lfmTrackIdFor, mod.LFM_DEDUP_TOL_MS, msOf);
  check(near.dropped === 1, 'a scrobble 5s from an extension play is a twin',
        `dropped=${near.dropped} offset=${near.maxOffsetMs}ms`);

  const far = mod.dropExtensionTwins([sc(todayS - 60)], extBy, mod.lfmTrackIdFor, mod.LFM_DEDUP_TOL_MS, msOf);
  check(far.dropped === 0, 'and one 65s away is not', `dropped=${far.dropped}`);

  // WITHOUT the accessor the same scrobble must NOT pair -- this is the proof
  // that the seconds/ms distinction is real and not cosmetic.
  const noAccessor = mod.dropExtensionTwins([sc(todayS)], extBy, mod.lfmTrackIdFor, mod.LFM_DEDUP_TOL_MS);
  check(noAccessor.dropped === 0,
        'and the DEFAULT accessor pairs nothing on a Last.fm shape (so the units matter)',
        `dropped=${noAccessor.dropped}`);

  // The generalisation must not have changed Chartsfy's behaviour.
  const cfy = mod.dropExtensionTwins(
    [{ track: jump.track, artist: jump.artist, playedAt: iso(todayS) }],
    extBy, (p) => (p.track === jump.track ? JUMP_ID : null), mod.LFM_DEDUP_TOL_MS);
  check(cfy.dropped === 1, 'while the default still pairs a Chartsfy-shaped play',
        `dropped=${cfy.dropped}`);
}

console.log('\n--- 2. the gate is an OFF-allowlist and defaults ON');
{
  // INVERTED 2026-12-28, deliberately, not deleted. It asserted `unset means
  // OFF` and that was right for the code it was written against: the pair
  // shipped gated off because its tolerance was thought unmeasurable while the
  // Last.fm key is Pro-refused. It is not -- Chartsfy relays Last.fm's own
  // `date.uts`, so the 40-of-40 Chartsfy run (1s median, 6s widest, vs 15s) is
  // this clock pair's measurement. Do not "fix" this back.
  check(mod.lfmDedupEnabled({}) === true,
        'unset means ON -- the same default as CFY_DEDUP now');
  check(mod.lfmDedupEnabled({ LFM_DEDUP: '0' }) === false, "'0' turns it off");
  check(mod.lfmDedupEnabled({ LFM_DEDUP: 'off' }) === false, "'off' turns it off");
  check(mod.lfmDedupEnabled({ LFM_DEDUP: 'false' }) === false,
        "'false' is OFF -- a truthiness test would read that non-empty string as ON");
  check(mod.lfmDedupEnabled({ LFM_DEDUP: 'disabled' }) === true,
        'and an unrecognised word fails to the decided state (ON), not to OFF');
  check(mod.lfmDedupEnabled({ LFM_DEDUP: '1' }) === true, "'1' is still ON");
}

console.log('\n--- 3. gated OFF, the double count is intact (the kill switch works)');
{
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  extRows = feed.map(s => ({ listened_at: iso(s.uts), track_id: JUMP_ID }));
  extFails = false;
  const r = await withGate(false, () => mod.refreshUser(e, sbStub, null, null, {}, 'example.test'));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 3,
        'all three Last.fm plays still count even though the extension has them',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  check(extQueries.length === 0,
        'and the extension table is not even read when the gate is shut',
        `queries=${extQueries.length}`);
}

console.log('\n--- 4. gated ON, the twins are dropped');
{
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  extRows = feed.map(s => ({ listened_at: iso(s.uts), track_id: JUMP_ID }));
  extFails = false;
  const r = await withGate(true, () => mod.refreshUser(e, sbStub, null, null, {}, 'example.test'));
  // The surviving copy is the EXTENSION's, supplied in production by
  // extensionCountsForUsers (which needs a linkedMap and is not exercised
  // here). So 0 from the Last.fm side is the whole of what this asserts.
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0,
        'the Last.fm side contributes nothing once its plays are known twins',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  check(extQueries.length >= 1, 'and the extension table was read', `queries=${extQueries.length}`);

  // SECONDS TO MILLISECONDS, read off the query the reader actually sent. The
  // bug this catches asks about 1970, finds nothing, and looks exactly like
  // "this fan has no twins".
  const gte = Date.parse(extQueries[0].filters['gte:listened_at']);
  check(Number.isFinite(gte) && gte > Date.parse('2020-01-01'),
        'the window was asked for in MILLISECONDS, not raw Unix seconds',
        extQueries[0].filters['gte:listened_at']);
}

console.log('\n--- 5. a FAILED extension read never drops a play');
{
  const e = fan();
  feed = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));
  extRows = [];
  extFails = true;
  const before = mod.lfmDedupLog.length;
  const r = await withGate(true, () => mod.refreshUser(e, sbStub, null, null, {}, 'example.test'));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 3,
        'an unread extension side stands the dedup down rather than deleting plays',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);

  // AND IT SAYS SO. The counting half of this is enforced TWICE -- the wrapper
  // returns early on a null read, and dropExtensionTwins guards `!extByTrack`
  // itself -- so removing the wrapper's guard is a NO-OP mutation and the check
  // above cannot detect it. What the wrapper's guard uniquely decides is
  // whether the run REPORTS the stand-down, which is the difference between
  // "this fan had no twins" and "we never managed to ask". Found by mutating,
  // not by reading: the no-op mutation reported zero failures.
  const rec = mod.lfmDedupLog[mod.lfmDedupLog.length - 1];
  check(mod.lfmDedupLog.length === before + 1,
        'a stood-down fan is reported at all, not passed over in silence',
        `entries=${mod.lfmDedupLog.length - before}`);
  check(rec && rec.extensionRead === false && rec.ran === false,
        'and is reported as UNREAD rather than as a clean zero',
        rec ? `extensionRead=${rec.extensionRead} ran=${rec.ran} deduped=${rec.deduped}` : 'no entry');
  extFails = false;
}

console.log('\n--- 6. ONE extension row cancels exactly ONE scrobble');
{
  // THE ONE-TO-ONE RULE, which is what stops a repeat listener reading as a
  // perfect mirror: a fan who played a song three times and has one extension
  // row for it must keep two plays, not lose all three.
  //
  // This section first asserted something else -- that a single pass over the
  // week prevents an extension row being claimed twice, once by a week pass and
  // once by a day pass. Worked through, that changes no count (today is a
  // SUBSET of the week and the buckets are counted independently), so the claim
  // was false and the source comment asserting it has been corrected. One pass
  // is still right, for plainer reasons; it is pinned in §9, not here.
  const three = [0, 1, 2].map(i => ({ name: jump.track, artistName: jump.artist, uts: todayS - i * 60 }));

  const e1 = fan();
  feed = three;
  extRows = [{ listened_at: iso(todayS), track_id: JUMP_ID }];          // ONE row
  const r1 = await withGate(true, () => mod.refreshUser(e1, sbStub, null, null, {}, 'example.test'));
  check(r1?.scores?.[`daily_${JUMP_ID}`] === 2,
        'three plays and one extension row leaves two',
        `daily=${r1?.scores?.[`daily_${JUMP_ID}`]}`);

  const e2 = fan();
  feed = three;
  extRows = three.map(s => ({ listened_at: iso(s.uts), track_id: JUMP_ID })); // THREE rows
  const r2 = await withGate(true, () => mod.refreshUser(e2, sbStub, null, null, {}, 'example.test'));
  check(r2?.scores?.[`daily_${JUMP_ID}`] === 0,
        'and three rows leave none -- so it really is one-for-one, not all-or-nothing',
        `daily=${r2?.scores?.[`daily_${JUMP_ID}`]}`);

  // The day and the week must agree about who survived.
  check(r1?.scores?.[`weekly_${JUMP_ID}`] >= r1?.scores?.[`daily_${JUMP_ID}`],
        'and the week is never short of the day it contains',
        `weekly=${r1?.scores?.[`weekly_${JUMP_ID}`]} daily=${r1?.scores?.[`daily_${JUMP_ID}`]}`);
}

console.log('\n--- 7. a dropped play still moves the watermark and "last scrobbled at"');
{
  // Both are facts about what the fan PLAYED, not about what we counted. A
  // watermark left behind a dropped newest play makes the next delta re-read
  // it -- and if that run's extension read fails, the dedup passes it through
  // and it is counted after all. A dedup that leaks on a later run's luck is
  // worse than none, because the leak is invisible.
  const e = fan();
  feed = [{ name: jump.track, artistName: jump.artist, uts: todayS }];
  extRows = [{ listened_at: iso(todayS), track_id: JUMP_ID }];
  const r = await withGate(true, () => mod.refreshUser(e, sbStub, null, null, {}, 'example.test'));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0, 'precondition: the only play was dropped as a twin',
        `daily=${r?.scores?.[`daily_${JUMP_ID}`]}`);
  const stamp = r?.lastScrobbleAt || r?.scores?.lastScrobbleAt || r?.lastScrobble;
  check(!!stamp, 'the fan is still recorded as having scrobbled just now',
        `lastScrobbleAt=${stamp}`);
}

console.log('\n--- 8. the run reports it, including when it stood down');
{
  const e = fan();
  feed = [{ name: jump.track, artistName: jump.artist, uts: todayS }];
  extRows = [{ listened_at: iso(todayS), track_id: JUMP_ID }];
  const r = await withGate(true, () => mod.refreshUser(e, sbStub, null, null, {}, 'example.test'));
  check(r?.scores?.[`daily_${JUMP_ID}`] === 0, 'precondition: a twin was dropped');

  // A reader seeing nothing cannot tell "no twins" from "never asked", which is
  // why `ran`/`extensionRead` travel with the count rather than the count alone.
  // COMMENTS STRIPPED FIRST, and the window is anchored on the EXTENSION entry
  // rather than on "the first push". A second pair (Stats.fm) now writes into
  // the same list, and explanatory prose inside the entry pushed the later
  // fields past a fixed 400-character window -- which failed four checks
  // against correct code. The repo's own rule, applied one file late.
  const shapeRaw = readFileSync(root + 'api/cron-scrobbles.js', 'utf8');
  const shape = shapeRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  const extPush = shape.indexOf("pair: 'extension'");
  check(extPush > 0, 'the extension report entry is findable by its own pair label');
  for (const field of ['ran:', 'extensionRead:', 'deduped:', 'maxOffsetMs:', 'tolMs:']) {
    const near = extPush > 0 && shape.slice(extPush, extPush + 400).includes(field);
    check(near, `the per-fan report carries ${field.replace(':', '')}`);
  }
  check(/lfmDedup: lfmDedupLog\.length \? lfmDedupLog : null,/.test(shape),
        'and the response surfaces it -- a value returned only from refreshUser never reaches the run log');
}

console.log('\n--- 9. source shape: the parts no behavioural check can see');
{
  // Comments are stripped first. This repo has twice had an anchor match the
  // PROSE explaining a removed line rather than the line itself.
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
                  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  check(bare.length === src.length, 'precondition: the comment strip preserved offsets');
  check(!/\/\/ *SECONDS TO MILLISECONDS/.test(bare), 'precondition: comments really were stripped');

  const one = (re, what) => {
    const n = (bare.match(re) || []).length;
    check(n === 1, `precondition: ${what} appears exactly once in source`, `matches=${n}`);
    return n === 1;
  };

  // The conversion, pinned in source as well as behaviourally: §4 reads the
  // query, but a future refactor could satisfy that check from a cache while
  // the live path regressed.
  one(/weekFrom \* 1000 - LFM_DEDUP_TOL_MS/g, 'the seconds-to-ms conversion');

  // THE WATERMARK. §7 covers the full path; the delta path advances from its
  // own raw list and is not reachable without a seeded cache, so it is pinned
  // here instead of left to a check that cannot fail.
  one(/for \(const s of freshRaw\) \{/g, 'the delta watermark reading the RAW list');
  check(!/for \(const s of fresh\) \{/.test(bare),
        'and nothing advances the watermark from the DEDUPED list');

  // ONE PASS. §6 covers it behaviourally; this is what stops the two being
  // split again by a refactor that keeps §6 passing through a shared cache.
  // Updated when the Stats.fm pair landed: the week pass now composes BOTH
  // dedups. The property being pinned is unchanged and is the reason this
  // check exists -- ONE week-wide pass, with today taken out of its survivors,
  // rather than a second pass over the day.
  one(/const weekKept = await lfmDropSfmTwins\(await lfmDropExtTwins\(weekSc\)\);/g,
      'the single week-wide dedup');
  one(/const todaySc = weekKept\.filter/g, "today taken OUT of the deduped week");

  // ONE RULE for which song a scrobble is. If the dedup and the counting ever
  // disagree, a play is dropped as a twin of one song and counted toward
  // another -- a figure short by a few, with nothing anywhere to say so.
  one(/const id = lfmTrackIdFor\(s\);/g, 'countByTrack using the shared resolver');
  one(/scrobbles, extByTrack, lfmTrackIdFor, LFM_DEDUP_TOL_MS,/g,
      'and the dedup using the SAME resolver');

  // Its own dial. Sharing CFY_DEDUP_TOL_S would mean tuning this unmeasured
  // pair silently retunes the measured one.
  check(/LFM_DEDUP_TOL_S/.test(bare) && /CFY_DEDUP_TOL_S/.test(bare),
        'the two pairs keep separate tolerance dials');
  check(!/LFM_DEDUP_TOL_MS *= *CFY_DEDUP_TOL_MS/.test(bare),
        'and one is not defined as the other');
}

console.log('\n--- 10. the offset probe refuses a verdict rather than inventing one');
{
  // THIS IS THE MEASUREMENT LFM_DEDUP IS GATED ON, so the thing that matters is
  // not what it reports when it works -- it is what it reports when it cannot.
  // Every refusal below exists because the alternative READS AS AN ANSWER, and
  // every one was learned the expensive way on the Chartsfy side.
  const msOf = (s) => parseInt(s?.date?.uts || '0', 10) * 1000;
  const sc = (uts) => ({ name: jump.track, artist: { '#text': jump.artist }, date: { uts: String(uts) } });

  // The sweep must come out of the REAL rule. `offsets` is what makes that
  // possible: a probe with its own pairing cannot detect a change to the
  // pairing it is measuring.
  const extBy = new Map([[JUMP_ID, [todayS * 1000 + 3000, (todayS - 600) * 1000 + 40000]]]);
  const r = mod.dropExtensionTwins([sc(todayS), sc(todayS - 600)], extBy,
                                   mod.lfmTrackIdFor, 90 * 1000, msOf);
  check(Array.isArray(r.offsets) && r.offsets.length === r.dropped,
        'the pairing rule reports one offset per play it dropped',
        `offsets=${JSON.stringify(r.offsets)} dropped=${r.dropped}`);
  check(r.offsets.includes(3000) && r.offsets.includes(40000),
        'and they are the real distances, so a sweep can show where the tail ends',
        JSON.stringify(r.offsets));
  // A tight tolerance must see fewer. This is the whole point of sweeping: one
  // run says "90% matched", the sweep says whether the rest sit at 16s or at
  // ten minutes -- a tolerance to widen versus a population that is not twins.
  const tight = mod.dropExtensionTwins([sc(todayS), sc(todayS - 600)],
    new Map([...extBy].map(([k, v]) => [k, [...v]])), mod.lfmTrackIdFor, 15 * 1000, msOf);
  check(tight.dropped === 1 && r.dropped === 2,
        'a tighter tolerance matches strictly fewer',
        `15s=${tight.dropped} 90s=${r.dropped}`);

  // A FRESH MAP PER TOLERANCE. Claims are one-to-one, so a shared map would let
  // an earlier pass shrink what a later one can match and each tolerance would
  // be measured against a different candidate set.
  check(/const fresh = new Map\(\[\.\.\.extByTrack\]/.test(src),
        'the sweep rebuilds the candidate map for every tolerance');

  // Source shape for the refusals -- each is one line, and each silently turns
  // the probe into a rubber stamp if dropped.
  // COUNTED, NOT MERELY PRESENT. `lastfmProGated` is read two lines below where
  // it is written, so a mutation that deleted the ASSIGNMENT left the name in
  // the file and a bare `.test()` passed -- found by mutating, which is the
  // whole reason this file's other sections count their anchors.
  // PAIRED, NOT COUNTED TO A LITERAL. This read `=== 1`, which quietly encoded
  // "there is exactly one probe that reads Last.fm" -- true when it was written
  // and false the day ?sfmlfm=1 landed, so it failed on correct code. The real
  // invariant is that EVERY probe recording a Last.fm error also classifies
  // whether it was the Pro gate: a bare `>= 1` would weaken it back to the
  // version that passed against the deleted assignment.
  //
  // AND IT MATCHES THE CLASSIFICATION, NOT THE NAME. Counting bare
  // `out.lastfmProGated = ` passed against `out.lastfmProGated = false;` --
  // proved by mutation -- which keeps the pairing intact while the probe can
  // never report the gate at all. The name being present was never the
  // property worth having; testing the error for 33 is.
  const errAt = (src.match(/out\.lastfmError = msg;/g) || []).length;
  const proAt = (src.match(/out\.lastfmProGated = /g) || []).length;
  const classifiedAt =
    (src.match(/out\.lastfmProGated = [^;]*error 33[^;]*test\(msg\)/g) || []).length;
  check(errAt > 0 && proAt === errAt,
        'every probe that records a Last.fm error also names the Pro gate, never folding it into "no plays"',
        `lastfmError=${errAt} lastfmProGated=${proAt}`);
  check(classifiedAt === errAt,
        'and every one of them really classifies the error, rather than assigning a constant',
        `classifying assignments=${classifiedAt} of ${errAt}`);
  for (const [re, what] of [
    [/no tracked Last\.fm plays in this window/, 'an empty Last.fm side refuses'],
    [/no extension plays in this window/,      'an empty extension side refuses'],
    [/Last\.fm read hit the 12-page cap/,      'a truncated Last.fm read refuses'],
    [/extension read failed/,                 'a failed extension read refuses'],
    [/Spotify accounts pooled on the extension side/, 'pooled accounts refuse'],
    [/window ends too recently/,              'a window ending at now refuses'],
  ]) check(re.test(src), what);

  // The hedge travels IN the response. This file records a measurement that
  // "became a quoted fact the moment it was summarised" because its caveat
  // lived in a comment the reader never saw.
  check(/out\.caveat = 'One fan, one window\./.test(src),
        'and the one-fan-one-window caveat is in the body, not in a comment');

  // Outside the refresh lock, or the diagnostic answers "another refresh is
  // already running" to a question about data.
  // NOT A SOURCE-ORDER CHECK. The first version compared the two offsets and
  // passed against a probe that took the lock in its own `if` condition --
  // position unchanged, semantics inverted. What matters is that the probe
  // block never TOUCHES the lock, so that is what is asserted.
  const probeAt = src.indexOf("req.query?.overlap === '1'");
  const lockAt  = src.indexOf('let haveLock = false;');
  check(probeAt > 0 && lockAt > 0 && probeAt < lockAt,
        'the probe block sits above the refresh lock');
  const probeBlock = probeAt > 0 && lockAt > probeAt ? src.slice(probeAt, lockAt) : '';
  check(probeBlock && !probeBlock.includes('CRON_LOCK_KEY'),
        'and never acquires it, so it can neither block a refresh nor be refused by one',
        probeBlock.includes('CRON_LOCK_KEY') ? 'the probe references CRON_LOCK_KEY' : '');

  // ext_account must really scope the read, not merely silence the warning.
  check(/if \(spotifyAccount\) sel = sel\.eq\('spotify_account', spotifyAccount\);/.test(src),
        'ext_account actually filters the extension query');
  check(/extAccount \|\| null\);/.test(src),
        'and the probe passes it through rather than only reporting it');
}

console.log(`\nFAILURES: ${fails}`);
if (fails) process.exit(1);
console.log('All correct.');
