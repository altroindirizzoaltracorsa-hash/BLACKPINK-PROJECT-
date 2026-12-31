/*
 * TEST: backfill_lastfm_raw.mjs -- the raw Last.fm play store.
 *
 *   node .github/scripts/test_lastfm_raw_backfill.mjs
 *
 * WHAT IS WORTH TESTING HERE is everything that fails SILENTLY, because this
 * runs once, against a key that is being given up, and nothing downstream will
 * contradict it: a dropped play looks exactly like a play nobody made, and a
 * collapsed same-second pair looks exactly like one play.
 *
 * NOT TESTED, deliberately: that the whole window really comes back. That is a
 * property of Last.fm's pagination over a 6-month range, and the only honest
 * check is the live run's own `plays in window` against `deepest handle`.
 */
process.env.LFM_RAW_NO_MAIN = '1';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-only-not-a-key';
process.env.UPSTASH_REDIS_REST_URL = process.env.UPSTASH_REDIS_REST_URL || 'https://example.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || 'test-only-not-a-key';
// THE WINDOW ENDS IN THE FUTURE ON PURPOSE. A now-playing track fabricated at
// "now" only falls OUTSIDE a window that has already closed, so a window ending
// in the past would let the window filter pass for the now-playing check and the
// mutation that stores now-playing tracks would fail nothing. The daily
// backfill's test learned this the same way.
process.env.FROM = '2026-06-30';
process.env.TO   = '2099-01-01';
process.env.LASTFM_RATE_PER_SEC = '100000';   // the pacing protects a shared key; there is no key here
process.env.LASTFM_KEY = 'test-only-not-a-key';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC  = join(HERE, 'backfill_lastfm_raw.mjs');
const src  = readFileSync(SRC, 'utf8');

let fails = 0, checks = 0;
function check(cond, label, detail) {
  checks++;
  if (cond) { console.log(`ok   ${label}${detail ? ` (${detail})` : ''}`); }
  else { fails++; console.log(`FAIL ${label}${detail ? ` (${detail})` : ''}`); }
}
// A HARNESS THAT CANNOT LOAD PRINTS NO `FAIL` LINE, and anything counting
// failures scores that as a pass. CLAUDE.md records five harnesses doing exactly
// that for a month, so a throw is a failed check.
function run(label, fn) {
  try { return fn(); }
  catch (e) { checks++; fails++; console.log(`FAIL ${label} threw: ${e.message}`); }
}

let mod;
try {
  mod = await import(SRC);
} catch (e) {
  console.log(`FAIL could not import backfill_lastfm_raw.mjs: ${e.message}`);
  console.log('\nFAILURES: 1');
  process.exit(1);
}
const { rawPlaysFor, storeRows } = mod;
check(typeof rawPlaysFor === 'function' && typeof storeRows === 'function',
      'the module exports rawPlaysFor and storeRows');

const UID = '00000000-0000-4000-8000-000000000001';
const uts = (iso) => String(Math.floor(Date.parse(iso) / 1000));

// ── a Last.fm stand-in ─────────────────────────────────────────────────────
// Pages are served from a fixture and @attr.totalPages is honoured, so a reader
// that stops after page one is visible rather than merely smaller.
function fakeLastfm(pages) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    calls.push(u.searchParams.get('page'));
    const p = Number(u.searchParams.get('page') || 1);
    const body = {
      recenttracks: {
        track: pages[p - 1] || [],
        '@attr': { totalPages: String(pages.length) },
      },
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  return calls;
}

const play = (o) => ({
  name: o.track,
  artist: { '#text': o.artist, mbid: o.artistMbid ?? '' },
  album: { '#text': o.album ?? '' },
  mbid: o.mbid ?? '',
  date: o.uts ? { uts: o.uts } : undefined,
  ...(o.nowplaying ? { '@attr': { nowplaying: 'true' } } : {}),
});

// ── §1 same song, same second, twice ───────────────────────────────────────
await run('§1', async () => {
  fakeLastfm([[
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-12-30T10:00:00Z') }),
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-12-30T10:00:00Z') }),
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-12-30T10:00:01Z') }),
  ]]);
  const { rows } = await rawPlaysFor(UID, 'alice');
  check(rows.length === 3, 'both plays of one song at one second survive', `${rows.length} rows`);
  const same = rows.filter(r => r.played_at === new Date(Date.parse('2026-12-30T10:00:00Z')).toISOString());
  const occs = same.map(r => r.occurrence).sort();
  check(occs.join(',') === '0,1',
        'and they are told apart by occurrence, not collapsed', `occurrence ${occs.join(',')}`);
  // The second RESETS per instant: numbering that ran across the whole handle
  // would make every later play of a song conflict-free by accident, which hides
  // a genuine collision rather than recording it.
  const next = rows.find(r => r.played_at.endsWith('10:00:01.000Z'));
  check(next && next.occurrence === 0,
        'and the next second starts again at 0', `occurrence ${next?.occurrence}`);
});

// ── §2 a now-playing track has no date and is not a play ───────────────────
await run('§2', async () => {
  fakeLastfm([[
    play({ artist: 'BLACKPINK', track: 'Shut Down', nowplaying: true }),
    // ONE OF THEM CARRIES A DATE, which real Last.fm does not send. Without it
    // the undated guard does all the work and the now-playing branch is a no-op
    // -- removing it fails nothing, measured. The branch is what keeps the rule
    // off an undocumented habit of the API, so it is driven directly.
    play({ artist: 'BLACKPINK', track: 'Pink Venom', nowplaying: true,
           uts: uts('2026-11-01T00:00:00Z') }),
    play({ artist: 'BLACKPINK', track: 'GO', uts: uts('2026-11-01T00:00:00Z') }),
  ]]);
  const r = await rawPlaysFor(UID, 'alice');
  check(r.rows.length === 1 && r.rows[0].track === 'GO',
        'a now-playing track is not stored', `${r.rows.length} row(s)`);
  check(r.nowPlaying === 2,
        'and it is counted as now-playing, not as a play we could not read',
        `nowPlaying ${r.nowPlaying}, undated ${r.undated}`);
  check(!r.rows.some(x => x.track === 'Shut Down' || x.track === 'Pink Venom'),
        'so no play is filed at whichever instant the backfill ran');
});

// ── §3 the window is a filter, not a hint ─────────────────────────────────
await run('§3', async () => {
  fakeLastfm([[
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-06-29T23:59:59Z') }),
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-06-30T00:00:00Z') }),
  ]]);
  const { rows } = await rawPlaysFor(UID, 'alice');
  check(rows.length === 1 && rows[0].played_at.startsWith('2026-06-30'),
        'a play before FROM is dropped even when Last.fm returns it', `${rows.length} row(s)`);
});

// ── §4 every non-campaign play is KEPT -- the point of the table ──────────
await run('§4', async () => {
  fakeLastfm([[
    play({ artist: 'BLACKPINK', track: 'Pink Venom', uts: uts('2026-09-01T12:00:00Z') }),
    play({ artist: 'Tame Impala', track: 'Borderline', uts: uts('2026-09-01T12:04:00Z') }),
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-09-01T12:08:00Z') }),
  ]]);
  const { rows, tracked } = await rawPlaysFor(UID, 'alice');
  check(rows.length === 3, 'a play outside the 25 campaign songs is stored, not binned',
        `${rows.length} rows`);
  const pv = rows.find(r => r.track === 'Pink Venom');
  check(pv && pv.track_id === null,
        'with track_id NULL meaning "not a campaign track", never meaning dropped',
        `track_id ${JSON.stringify(pv?.track_id)}`);
  const jump = rows.find(r => r.track === 'JUMP');
  check(jump && jump.track_id, 'while a campaign play still carries its cached id',
        `track_id ${jump?.track_id}`);
  check(tracked === 1, 'and the two are counted apart', `tracked ${tracked}`);
});

// ── §5 '' is not an album ─────────────────────────────────────────────────
await run('§5', async () => {
  fakeLastfm([[
    play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-10-01T00:00:00Z'),
           album: 'DEADLINE', mbid: 'mb-track', artistMbid: 'mb-artist' }),
    play({ artist: 'BLACKPINK', track: 'GO', uts: uts('2026-10-01T00:04:00Z') }),
  ]]);
  const { rows } = await rawPlaysFor(UID, 'alice');
  const withAlbum = rows.find(r => r.track === 'JUMP');
  const without   = rows.find(r => r.track === 'GO');
  check(withAlbum.album === 'DEADLINE', 'the album is stored when the scrobbler sends one',
        withAlbum.album);
  check(without.album === null,
        'and an empty one is NULL, so "no album" is not an album named ""',
        JSON.stringify(without.album));
  check(withAlbum.track_mbid === 'mb-track' && withAlbum.artist_mbid === 'mb-artist',
        'both mbids are kept -- the only field that separates LISA from LiSA');
  check(without.track_mbid === null && without.artist_mbid === null,
        'and an empty mbid is NULL too');
});

// ── §6 every page, and a refusal rather than a short read ─────────────────
await run('§6', async () => {
  const calls = fakeLastfm([
    [play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-08-01T00:00:00Z') })],
    [play({ artist: 'BLACKPINK', track: 'GO',   uts: uts('2026-08-02T00:00:00Z') })],
    [play({ artist: 'BLACKPINK', track: 'FLOWER', uts: uts('2026-08-03T00:00:00Z') })],
  ]);
  const r = await rawPlaysFor(UID, 'alice');
  check(r.rows.length === 3 && calls.length === 3,
        'totalPages is honoured, so the read does not stop at page one',
        `${calls.length} call(s), ${r.rows.length} rows`);

  process.env.MAX_PAGES = '2';
  const again = await import(`${SRC}?cap=${Date.now()}`);
  fakeLastfm([
    [play({ artist: 'BLACKPINK', track: 'JUMP', uts: uts('2026-08-01T00:00:00Z') })],
    [play({ artist: 'BLACKPINK', track: 'GO',   uts: uts('2026-08-02T00:00:00Z') })],
    [play({ artist: 'BLACKPINK', track: 'FLOWER', uts: uts('2026-08-03T00:00:00Z') })],
  ]);
  let threw = null;
  try { await again.rawPlaysFor(UID, 'alice'); } catch (e) { threw = e.message; }
  delete process.env.MAX_PAGES;
  check(threw && /refusing/.test(threw),
        'and past the page cap it REFUSES rather than returning a partial window',
        threw ? threw.slice(0, 60) : 'did not throw');
});

// ── §7 the insert is additive and `inserted` is measured ─────────────────
await run('§7', async () => {
  const sent = [];
  let opts = null;
  const fake = {
    from(table) {
      return {
        table,
        upsert(rows, o) { sent.push({ table, n: rows.length }); opts = o; return this; },
        // ON CONFLICT DO NOTHING returns ONLY the rows it inserted, so a
        // stand-in that echoes everything back cannot tell a first run from a
        // re-run -- the fault CLAUDE.md records as a fake more forgiving than
        // the service it stands in for. Here two of three are already stored.
        select() { return Promise.resolve({ data: [{ id: 'a' }, { id: 'b' }], error: null }); },
      };
    },
  };
  const rows = Array.from({ length: 3 }, (_, i) => ({ track: `t${i}` }));
  const inserted = await storeRows(fake, rows);
  check(sent.length === 1 && sent[0].table === 'lastfm_scrobbles',
        'rows go to lastfm_scrobbles', `${sent.length} write(s) to ${sent[0]?.table}`);
  check(opts && opts.ignoreDuplicates === true,
        'as ON CONFLICT DO NOTHING, so a re-run is a no-op and never overwrites');
  check(opts && opts.onConflict === 'app_user_id,handle,played_at,artist,track,occurrence',
        'on the whole unique key, handle and occurrence included', opts?.onConflict);
  check(inserted === 2,
        'and `inserted` comes from the RESULT, not from what was sent',
        `${inserted} of ${rows.length} sent`);
});

// ── §8 an insert error is not swallowed ──────────────────────────────────
await run('§8', async () => {
  const fake = { from: () => ({
    upsert() { return this; },
    select() { return Promise.resolve({ data: null, error: { message: 'relation does not exist' } }); },
  }) };
  let threw = null;
  try { await storeRows(fake, [{ track: 'x' }]); } catch (e) { threw = e.message; }
  check(threw && /relation does not exist/.test(threw),
        'a refused insert throws with its reason rather than reporting success',
        threw ? threw.slice(0, 50) : 'did not throw');
});

// ── §9 source shape: the two things a behavioural check cannot see ───────
run('§9', () => {
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  // SKIP_HANDLES is an INDEX into the handle list, and PostgREST re-sorts on
  // every request: without an explicit order there are no stable positions to
  // resume from. Same fault api/wrapped.js was fixed for on 2026-12-31, where
  // tied rows came back in two pages and were double counted.
  const ord = bare.match(/\.order\('app_user_id'/g) || [];
  check(ord.length === 1, 'the handle list is ordered, so SKIP_HANDLES indexes something stable',
        `${ord.length} .order('app_user_id')`);
  check(/\.order\('source_username'/.test(bare),
        'and tied app_user_ids are broken by the handle, so the order is total');

  // THE SAFETY PROPERTY OF THE WHOLE SCRIPT: it writes one table. A write to
  // user_daily_counts would put it back in the path of a published high-water
  // mark, where a bad run cannot be undone.
  const tables = [...bare.matchAll(/\.from\('([^']+)'\)/g)].map(m => m[1]);
  check(!tables.includes('user_daily_counts'),
        'it never writes user_daily_counts, so no published figure can move',
        `touches: ${[...new Set(tables)].join(', ')}`);
  check(new Set(tables).size === 2 && tables.includes('lastfm_scrobbles')
        && tables.includes('linked_accounts'),
        'and reads only linked_accounts besides its own table',
        `${new Set(tables).size} table(s)`);
});

// ── §10 the migration and the writer agree about the key ────────────────
run('§10', () => {
  const sql = readFileSync(join(HERE, '..', '..', 'supabase', 'lastfm_scrobbles.sql'), 'utf8');
  const m = sql.match(/unique \(([^)]+)\)/);
  const inSql = m ? m[1].split(',').map(s => s.trim()).join(',') : null;
  const inJs  = (src.match(/const CONFLICT = '([^']+)'/) || [])[1];
  // A CONFLICT TARGET THAT DOES NOT MATCH A CONSTRAINT IS REJECTED BY POSTGRES
  // (42P10), and the column list reads perfectly plausible either way -- the
  // fault that made every Chartsfy link store its tokens and no linked_accounts
  // row, invisibly, because nothing read the result.
  check(inSql && inJs && inSql === inJs,
        'the writer\'s onConflict names exactly the table\'s unique constraint',
        `sql: ${inSql}\n     js:  ${inJs}`);
  check(/grant select, insert, update, delete on table lastfm_scrobbles to service_role/.test(sql),
        'and service_role is granted, which RLS does not imply');
  check(/album\s+text\b/.test(sql) && !/album\s+text not null/.test(sql),
        'album is stored and nullable (coverage is the scrobbler\'s, not the API\'s)');
});

// ── §11 chunking: a gap loses a year and nobody notices ──────────────────
await run('§11', async () => {
  // Driven through a fresh import so FROM/TO are the span under test. A chunker
  // whose pieces leave a gap, overlap, or run oldest-first all produce a
  // plausible-looking list; only the arithmetic over the whole span tells them
  // apart, and the ORDER is what decides what a cut-off run keeps.
  process.env.FROM = '2016-01-01';
  process.env.TO   = '2026-07-01';
  process.env.CHUNK_MONTHS = '12';
  const m = await import(`${SRC}?chunks=${Date.now()}`);
  const cs = m.windowChunks();
  process.env.CHUNK_MONTHS = '0';
  process.env.FROM = '2026-06-30';
  process.env.TO   = '2099-01-01';

  const span = Date.parse('2026-07-01T00:00:00Z') / 1000 - Date.parse('2016-01-01T00:00:00Z') / 1000;
  const covered = cs.reduce((a, c) => a + (c.to - c.from), 0);
  // IT MUST ACTUALLY CHUNK, and this is the check that was missing: coverage,
  // ordering and the floor clamp are ALL satisfied by one window spanning the
  // lot, so ignoring CHUNK_MONTHS entirely passed every other assertion here
  // (measured -- mutation M14 scored 0). Bounding each request is the whole
  // point: a 10-year request can trip MAX_PAGES and lose a deep handle for the
  // entire span, where a one-year request loses one year of one fan.
  const longest = Math.max(...cs.map(c => (c.to - c.from) / 86400));
  check(cs.length === 11 && longest <= 366,
        'the span is really split, and no piece is longer than CHUNK_MONTHS',
        `${cs.length} chunks, longest ${longest.toFixed(0)} days`);
  check(covered === span, 'the chunks cover the whole span with no gap and no overlap',
        `${cs.length} chunks, ${covered}s of ${span}s`);
  check(cs.every((c, i) => i === 0 || c.to === cs[i - 1].from),
        'and they meet exactly end-to-start');
  // NEWEST FIRST, because a cut-off run loses the tail: the loss must be the
  // oldest and thinnest history, never the current year's.
  check(cs[0].to === Date.parse('2026-07-01T00:00:00Z') / 1000,
        'the newest chunk is first, so a cut-off run keeps the recent years',
        cs[0].label);
  check(cs[cs.length - 1].from === Date.parse('2016-01-01T00:00:00Z') / 1000,
        'and the oldest is clamped to FROM rather than running past it',
        cs[cs.length - 1].label);

  const one = (await import(`${SRC}?one=${Date.now()}`)).windowChunks();
  check(one.length === 1,
        'CHUNK_MONTHS=0 is one window, so every earlier run behaves as before',
        `${one.length} chunk(s)`);
});

console.log(`\nchecks: ${checks}`);
console.log(`FAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
