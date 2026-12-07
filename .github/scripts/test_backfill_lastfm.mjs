/**
 * The Last.fm backfill, driven end to end against a scripted Last.fm and a
 * scripted PostgREST.
 *
 * WHY END TO END AND NOT UNIT TESTS. The script's job is almost entirely the
 * joins between other people's behaviour — Last.fm's paging shape, PostgREST's
 * empty 201 body, the cron's matcher, the max-merge against rows somebody else
 * wrote. Every bug this guards against lives in one of those seams, and none
 * of them is reachable by calling a function in isolation. So the real script
 * is spawned as a child process with globalThis.fetch replaced before it
 * loads, and the assertions are made on what it printed and on the rows it
 * tried to write.
 *
 * THE RISK BEING MANAGED IS NOT A CRASH. A crash is loud and happens once.
 * This thing writes six months of history that nobody will re-derive, so the
 * failure that matters is quiet and wrong: a day bucketed in the wrong
 * timezone, a value lowered because another source's number was ignored, a
 * second page never fetched so the heaviest fans are short. Each has its own
 * section below.
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = new URL('../..', import.meta.url).pathname;
const SCRIPT = join(root, '.github/scripts/backfill_lastfm.mjs');
let fails = 0;
const check = (ok, label, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
  if (!ok) fails++;
};

// ── The stub, injected with --import so it is installed before the script ──
const STUB = `
import { writeFileSync, readFileSync } from 'node:fs';
const F = JSON.parse(readFileSync(process.env.BU_FIXTURE, 'utf8'));
const writes = [];
const lfmCalls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const json = (body, status = 200) => ({
    ok: status >= 200 && status < 300, status,
    json: async () => body,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  });

  if (u.startsWith('https://ws.audioscrobbler.com/')) {
    const q = new URL(u).searchParams;
    lfmCalls.push({ method: q.get('method'), user: q.get('user'), page: q.get('page'),
                    from: q.get('from'), to: q.get('to') });
    if (F.lastfmError) return json({ error: F.lastfmError, message: 'scripted' }, 403);
    if ((F.http404 || []).includes(q.get('user'))) return json({ error: 6, message: 'User not found' }, 404);
    const pages = F.scrobbles[q.get('user')] || [[]];
    const p = Math.max(1, parseInt(q.get('page') || '1', 10));
    const page = pages[p - 1] || [];
    return json({ recenttracks: { track: page, '@attr': { totalPages: String(pages.length) } } });
  }

  if (u.includes('/rest/v1/')) {
    const path = u.split('/rest/v1')[1];
    if ((opts.method || 'GET') === 'POST') {
      writes.push(...JSON.parse(opts.body));
      return json(null, 201);                     // PostgREST: 201, EMPTY body
    }
    if (path.startsWith('/user_daily_counts?select=*')) return json([F.columnsRow]);
    if (path.startsWith('/linked_accounts'))            return json(F.linked);
    if (path.startsWith('/user_daily_counts?select=')) {
      const uid = decodeURIComponent((path.match(/app_user_id=eq\\.([^&]+)/) || [])[1] || '');
      const days = ((path.match(/day_key=in\\.\\(([^)]*)\\)/) || [])[1] || '').split(',').filter(Boolean);
      return json((F.existing || []).filter(r => r.app_user_id === uid && days.includes(r.day_key)));
    }
    return json([]);
  }
  throw new Error('unexpected fetch: ' + u);
};
process.on('exit', () => {
  writeFileSync(process.env.BU_OUT, JSON.stringify({ writes, lfmCalls }));
});
`;

const dir = mkdtempSync(join(tmpdir(), 'bu-bf-test-'));
const stubPath = join(dir, 'stub.mjs');
writeFileSync(stubPath, STUB);

function run(fixture, env = {}) {
  const fx = join(dir, `fx-${Math.random().toString(36).slice(2)}.json`);
  const out = join(dir, `out-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fx, JSON.stringify(fixture));
  const r = spawnSync(process.execPath, ['--import', stubPath, SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      BU_FIXTURE: fx, BU_OUT: out,
      SUPABASE_URL: 'https://stub.invalid', SUPABASE_SERVICE_KEY: 'stub',
      LASTFM_RATE_PER_SEC: '1000',          // the pacing is the cron's, not ours to re-test
      ...env,
    },
  });
  const rec = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { writes: [], lfmCalls: [] };
  return { ...r, ...rec, out: (r.stdout || '') + (r.stderr || '') };
}

// A scrobble as Last.fm sends one.
const play = (name, artist, iso) => ({
  name, artist: { '#text': artist }, date: { uts: String(Math.floor(Date.parse(iso) / 1000)) },
});

// `v12` is deliberately absent: a tracked song with no per-day column, which
// the script must report and never write.
const columnsRow = { app_user_id: 'x', day_key: '2026-08-13', jump: 0, shutdown: 0, go: 0, ddududu: 0 };

const BASE = {
  columnsRow,
  linked: [{ app_user_id: 'u1', source_username: 'fanone' }],
  existing: [],
  scrobbles: {},
};

// ── 1. the window, in UTC and nobody else's clock ──────────────────────────
console.log('\n--- 1. days are UTC days');
{
  // 23:50 and 00:10 are ten hours apart in nothing and twenty minutes apart in
  // UTC, so they belong to DIFFERENT days. In Rome — the timezone six separate
  // copies of this project once used — both fall on the 2nd. If this ever
  // reports one day with two plays, the boundary has slipped to a local hour
  // again, which CLAUDE.md records as the single most repeated bug here.
  const r = run({
    ...BASE,
    scrobbles: { fanone: [[
      play('JUMP', 'BLACKPINK', '2026-07-01T23:50:00Z'),
      play('JUMP', 'BLACKPINK', '2026-07-02T00:10:00Z'),
    ]] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  const days = r.writes.map(w => w.day_key).sort();
  check(days.length === 2, 'a play either side of midnight UTC makes two days', days.join(' '));
  check(days[0] === '2026-07-01' && days[1] === '2026-07-02', 'and they are the right two', days.join(' '));
  check(r.writes.every(w => w.jump === 1), 'one play each, not two on one day',
        r.writes.map(w => w.jump).join('/'));
}

// ── 2. the range covers the whole of TO, and none of the day after ─────────
console.log('\n--- 2. TO is inclusive of its own whole day');
{
  const r = run({ ...BASE, scrobbles: { fanone: [[]] } },
                { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  const call = r.lfmCalls[0];
  const from = Number(call.from), to = Number(call.to);
  check(from === Date.parse('2026-07-01T00:00:00Z') / 1000, 'from is 00:00 UTC on FROM', String(from));
  // The subtle one: `to` must be 00:00 on the 6th, not on the 5th, or the
  // whole of the last day is silently missing — which on a 31 December ship
  // date is the most recent day and the one anyone would check first.
  check(to === Date.parse('2026-07-06T00:00:00Z') / 1000,
        'to is 00:00 UTC on the day AFTER TO, so TO itself is whole', String(to));
}

// ── 3. max() never lowers what another source wrote ────────────────────────
console.log('\n--- 3. a stored value is never lowered');
{
  // 2026-07-01 already holds jump=9, from the extension or the live submit —
  // sources this script cannot see. Last.fm knows of 1 play. Writing 1 would
  // delete 8 real plays. 07-02 is the opposite: stored 1, found 5, raised.
  const r = run({
    ...BASE,
    existing: [
      { app_user_id: 'u1', day_key: '2026-07-01', jump: 9, shutdown: 0, go: 0, ddududu: 0 },
      { app_user_id: 'u1', day_key: '2026-07-02', jump: 1, shutdown: 0, go: 0, ddududu: 0 },
    ],
    scrobbles: { fanone: [[
      play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z'),
      ...Array.from({ length: 5 }, (_, i) => play('JUMP', 'BLACKPINK', `2026-07-02T0${i}:00:00Z`)),
    ]] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  const byDay = Object.fromEntries(r.writes.map(w => [w.day_key, w]));
  check(!byDay['2026-07-01'], 'a day that would only go DOWN is not written at all',
        JSON.stringify(byDay['2026-07-01'] || null));
  check(byDay['2026-07-02']?.jump === 5, 'and a day that goes up is raised to the new figure',
        String(byDay['2026-07-02']?.jump));
  // The guard against the obvious "fix": summing would give 1+9 and 5+1.
  check(!r.writes.some(w => w.jump === 10 || w.jump === 6),
        'nothing is SUMMED into the stored value, which would double count');
}

// ── 4. paging ──────────────────────────────────────────────────────────────
console.log('\n--- 4. every page is read');
{
  const r = run({
    ...BASE,
    scrobbles: { fanone: [
      [play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z')],
      [play('GO', 'BLACKPINK', '2026-07-01T11:00:00Z')],
      [play('Shut Down', 'BLACKPINK', '2026-07-01T12:00:00Z')],
    ] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.lfmCalls.length === 3, 'a three-page history costs three calls', `${r.lfmCalls.length} calls`);
  const w = r.writes.find(x => x.day_key === '2026-07-01') || {};
  check(w.jump === 1 && w.go === 1 && w.shutdown === 1,
        'and plays from every page are counted', `jump ${w.jump} go ${w.go} shutdown ${w.shutdown}`);
}

// ── 5. what is not a completed play ────────────────────────────────────────
console.log('\n--- 5. now-playing and undated scrobbles are not counted');
{
  const r = run({
    ...BASE,
    scrobbles: { fanone: [[
      play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z'),
      { name: 'JUMP', artist: { '#text': 'BLACKPINK' }, '@attr': { nowplaying: 'true' } },
      { name: 'JUMP', artist: { '#text': 'BLACKPINK' } },        // no date at all
    ]] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  const w = r.writes.find(x => x.day_key === '2026-07-01') || {};
  check(w.jump === 1, 'a track still playing is not a play', String(w.jump));
  check(/undated skipped\s*:\s*1/.test(r.out), 'and an undated one is skipped and SAID, not silently dropped');
}

// ── 6. a tracked song with no column ───────────────────────────────────────
console.log('\n--- 6. a song with no per-day column is named, not silently skipped');
{
  const r = run({
    ...BASE,
    scrobbles: { fanone: [[play('V12', 'LISA', '2026-07-01T10:00:00Z')]] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(/NO COLUMN/.test(r.out) && /v12/.test(r.out), 'the missing column is reported by name',
        (r.out.match(/NO COLUMN[^\n]*/) || ['(not reported)'])[0].slice(0, 80));
  check(!r.writes.some(w => 'v12' in w), 'and no write mentions it');
}

// ── 7. dry run ─────────────────────────────────────────────────────────────
console.log('\n--- 7. dry by default');
{
  const fx = {
    ...BASE,
    scrobbles: { fanone: [[play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z')]] },
  };
  const dry = run(fx, { FROM: '2026-07-01', TO: '2026-07-05' });
  check(dry.writes.length === 0, 'WRITE unset writes nothing', `${dry.writes.length} writes`);
  check(/DRY RUN/.test(dry.out), 'and says so');
  check(/rows to write\s*:\s*1/.test(dry.out), 'while still reporting what it would have done',
        (dry.out.match(/rows to write[^\n]*/) || ['(not reported)'])[0]);
  const wet = run(fx, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(wet.writes.length === 1, 'and WRITE=1 writes exactly that', `${wet.writes.length} writes`);
}

// ── 8. the Pro gate ────────────────────────────────────────────────────────
console.log('\n--- 8. a Pro-gated key stops the run instead of grinding through it');
{
  const r = run({
    ...BASE,
    linked: Array.from({ length: 40 }, (_, i) => ({ app_user_id: `u${i}`, source_username: `fan${i}` })),
    lastfmError: 33,
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.status === 2, 'it exits 2, which is distinguishable from a real failure', `exit ${r.status}`);
  check(r.writes.length === 0, 'nothing is written');
  check(/PRO-GATED/.test(r.out), 'and says plainly that this is the key, not the script');
  // TWO DIFFERENT GUARANTEES, and the first one is not this script's doing.
  // The cron's own lfmKeyRefused breaker suppresses the repeat HTTP calls, so
  // the call count stays at 1 whether or not this script stops looping. It is
  // still worth pinning: it is the property the backfill depends on, and it
  // would fail loudly if that breaker were ever removed.
  check(r.lfmCalls.length <= 3, 'the key is asked once, not once per fan',
        `${r.lfmCalls.length} calls for 40 fans`);
  // THIS is the one that tests this script. The walk must stop, not grind
  // through 182 fans learning the same fact -- and because the breaker makes
  // stopping otherwise invisible, the run has to report how far it got or
  // there is nothing to assert on. Removing the `break` makes this read 40.
  check(/reached fan 1 of 40/.test(r.out), 'and the walk stops at the first refusal',
        (r.out.match(/reached fan[^\n]*/) || ['(not reported)'])[0]);
}

// ── 9. a run that reads nobody is a failure ────────────────────────────────
console.log('\n--- 9. an empty run is not a success');
{
  // An empty fan list and a perfectly working backfill print the same cheerful
  // zeroes. Exit code is the only thing that separates them.
  const r = run({ ...BASE, linked: [] }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.status === 1, 'reading nobody exits non-zero', `exit ${r.status}`);
  check(/NOBODY WAS READ/.test(r.out), 'and says so');
}

// ── 10. the matcher is the cron's ──────────────────────────────────────────
console.log('\n--- 10. it counts what the cron counts');
{
  // Not a re-test of the matcher — that is test_scrobbler_track_lists.mjs's
  // job. This asserts the BACKFILL is wired to it, which is the thing that
  // could silently stop being true. A remix is the cheapest probe: the rule
  // that excludes it lives in the cron, so if this script ever grew its own
  // matcher the remix would start counting and six months of history would
  // disagree with every other surface.
  const r = run({
    ...BASE,
    scrobbles: { fanone: [[
      play('DDU-DU DDU-DU', 'BLACKPINK', '2026-07-01T10:00:00Z'),
      play('DDU-DU DDU-DU (Remix)', 'BLACKPINK', '2026-07-01T11:00:00Z'),
      play('DDU‐DU DDU‐DU', 'BLACKPINK', '2026-07-01T12:00:00Z'),   // the look-alike hyphen
    ]] },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  const w = r.writes.find(x => x.day_key === '2026-07-01') || {};
  check(w.ddududu === 2, 'the remix is excluded and the alternate spelling is not',
        `ddududu ${w.ddududu}`);
}

// ── 11. a dead handle is not a failed run ─────────────────────────────────
console.log('\n--- 11. a 404 handle does not fail the run');
{
  // 83 of the 353 linked Last.fm handles answer 404 or 403 -- mistyped names,
  // deleted accounts, private profiles. If each one counted as a failure the
  // script would exit 1 on every healthy run and the workflow would be
  // permanently red, which is how a red build stops meaning anything.
  const r = run({
    ...BASE,
    linked: [{ app_user_id: 'u1', source_username: 'fanone' },
             { app_user_id: 'u2', source_username: 'ghost' }],
    scrobbles: { fanone: [[play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z')]] },
    http404: ['ghost'],
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.status === 0, 'the run succeeds', `exit ${r.status}`);
  check(r.writes.length === 1, 'the readable fan is still written', `${r.writes.length} writes`);
  check(/unreadable\s*:\s*1 handle/.test(r.out), 'and the dead handle is counted, not hidden',
        (r.out.match(/unreadable[^\n]*/) || ['(not reported)'])[0]);
  // The wording matters: a 403 is a refusal, not an absence, and this repo has
  // twice shipped a label asserting "no such account" for one.
  check(/404 = no such account, 403 = refused/.test(r.out),
        'and 404 and 403 are not described as the same thing');
}

// ── 12. several handles on one account ────────────────────────────────────
console.log('\n--- 12. a fan\'s own Last.fm accounts are summed, not max-ed');
{
  // MEASURED, NOT HYPOTHETICAL: the first live dry run found 353 handles
  // across 181 accounts, with 33 accounts carrying 172 of them and one
  // carrying 38. A fan's two Last.fm accounts are different listening, not
  // duplicates of each other, and api/cron-scrobbles adds them for that
  // reason -- so writing each handle separately max-merges the second against
  // what the first just wrote and silently DISCARDS the smaller one.
  const r = run({
    ...BASE,
    linked: [{ app_user_id: 'u1', source_username: 'handleA' },
             { app_user_id: 'u1', source_username: 'handleB' }],
    scrobbles: {
      handleA: [[play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z'),
                 play('JUMP', 'BLACKPINK', '2026-07-01T11:00:00Z')]],
      handleB: [[play('JUMP', 'BLACKPINK', '2026-07-01T12:00:00Z')]],
    },
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.writes.length === 1, 'one write for the account, not one per handle',
        `${r.writes.length} writes`);
  // 3, not 2. A max would give 2 and look entirely plausible.
  check(r.writes[0]?.jump === 3, 'and the two handles are added together',
        `jump ${r.writes[0]?.jump}`);
}

console.log('\n--- 12b. one dead handle does not cost a fan their other one');
{
  // The exact failure api/cron-scrobbles shipped: a per-account loop with no
  // try/catch, where the first unreachable handle threw out of the whole fan.
  // A fifth of the board contributed nothing for days. The dead handle is
  // listed FIRST here on purpose -- ordered the other way, a broken build
  // passes.
  const r = run({
    ...BASE,
    linked: [{ app_user_id: 'u1', source_username: 'ghost' },
             { app_user_id: 'u1', source_username: 'handleA' }],
    scrobbles: { handleA: [[play('JUMP', 'BLACKPINK', '2026-07-01T10:00:00Z')]] },
    http404: ['ghost'],
  }, { FROM: '2026-07-01', TO: '2026-07-05', WRITE: '1' });
  check(r.writes[0]?.jump === 1, 'the working handle is still counted',
        `jump ${r.writes[0]?.jump ?? '(no write at all)'}`);
  check(r.status === 0, 'and the run succeeds', `exit ${r.status}`);
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
