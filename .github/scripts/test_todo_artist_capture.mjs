// THE NON-CAMPAIGN ARTIST CAPTURE: ListenBrainz and Stats.fm.
//
// Run: node .github/scripts/test_todo_artist_capture.mjs
//
// WHAT IS UNDER TEST AND WHY IT NEEDS ITS OWN FILE. The daily to-do list asks
// "did this fan play a song by each of the five today", where ANY song by that
// artist counts. For ListenBrainz and Stats.fm nothing stores a play, so the
// answer is produced where those lists are already in memory: the cron buckets
// the plays no campaign matcher claimed and writes five counts per fan per day
// into user_artist_days.
//
// That makes TWO properties load-bearing, and they fail in opposite directions:
//
//   * DISJOINT FROM THE CAMPAIGN HALF. The list ADDS this to the campaign
//     figures it reads from user_daily_counts, which both sources already feed.
//     Anything counted in both halves is counted twice on the page.
//
//   * ATTRIBUTED WITH THE SHARED RULE, NOT THE CASE-INSENSITIVE ONE.
//     countTracks in api/statsfm.js folds case ('LiSA' onto 'LISA'), which is
//     right THERE because a title prefix has already matched. Here the artist
//     name is the only condition, so folding case walks the Japanese singer's
//     whole catalogue into LISA's row -- a merge this repo has already shipped
//     and reverted once on that very file's MEMBER_MAP.
//
// Neither is visible in a figure: a double count and a stranger's plays both
// look like an enthusiastic fan.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

let fails = 0, checks = 0;
const check = (cond, label, detail = '') => {
  checks++;
  if (cond) console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  else { fails++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`); }
};
const section = (t) => console.log(`\n--- ${t}`);

// ── STAGING ────────────────────────────────────────────────────────────────
//
// Both modules are staged into /tmp because neither can be imported as it
// stands: api/cron-scrobbles.js opens with an unguarded Redis.fromEnv(), and
// api/statsfm.js is an edge module. Their shared sibling import is REPOINTED at
// the real file rather than stubbed -- it is the rule under test and a stub
// would make this file assert against a copy of it.
//
// A HARNESS THAT CANNOT LOAD THE MODULE ASSERTS NOTHING and prints no FAIL line
// while doing it. Every build below fails a CHECK instead of throwing.
const AC_REAL = JSON.stringify(resolve(ROOT, 'api/artist_credit.js'));

async function stage(rel, drops, rewrites, exportLine, name, prelude = '') {
  const src = readFileSync(resolve(ROOT, rel), 'utf8');
  let b = src;
  for (const line of drops) {
    if (!b.includes(line)) { check(false, `harness: ${rel} no longer has import`, line); return null; }
    b = b.replace(line, '');
  }
  for (const [line, to] of rewrites) {
    if (!b.includes(line)) { check(false, `harness: ${rel} no longer has import`, line); return null; }
    b = b.replace(line, to);
  }
  const p = join(mkdtempSync(join(tmpdir(), 'bu-todoart-')), name);
  writeFileSync(p, prelude + b + `\n${exportLine}\n`);
  try { return await import('file://' + p); }
  catch (e) { check(false, `harness: could not load staged ${rel}`, e.message); return null; }
}

const CRON_AC = "import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';";
const cron = await stage('api/cron-scrobbles.js',
  [`import { Redis } from '@upstash/redis';`,
   `import { createClient } from '@supabase/supabase-js';`,
   `import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';`],
  [[CRON_AC, CRON_AC.replace("'./artist_credit.js'", AC_REAL)]],
  'export { TODO_ARTIST_COLUMN, writeTodoArtistDays, todoArtistLog };',
  'cron.mjs',
  `const Redis = { fromEnv: () => ({}) };
const createClient = () => ({});
const fetchChartsfyPlays = async () => null;
const chartsfyCountingEnabled = () => true;
`);

const SFM_AC = "import { wrCreditedTo } from './artist_credit.js';";
const sfm = await stage('api/statsfm.js', [],
  [[SFM_AC, SFM_AC.replace("'./artist_credit.js'", AC_REAL)]],
  // NOTHING APPENDED: countTracks, sfmTrackIdOf and countNonCampaignArtists are
  // all `export`ed by api/statsfm.js itself, and naming one in both places is a
  // DUPLICATE EXPORT -- a SyntaxError, so this harness would assert nothing
  // while printing no FAIL line.
  '', 'sfm.mjs');

check(typeof cron?.countNonCampaignLbArtists === 'function', 'harness built the ListenBrainz rule');
check(typeof sfm?.countNonCampaignArtists === 'function', 'harness built the Stats.fm rule');
if (!cron || !sfm) { console.log(`\nchecks: ${checks}\nFAILURES: ${fails}`); process.exit(1); }

const lb = cron.countNonCampaignLbArtists;
const sa = sfm.countNonCampaignArtists;

// A ListenBrainz listen, in the shape fetchLbRecentListens returns.
const listen = (track_name, artist_name) => ({ track_metadata: { track_name, artist_name } });
// A Stats.fm top/tracks item, in the shape that endpoint returns.
const item = (name, artists, streams = 1) =>
  ({ track: { name, artists: artists.map(n => ({ name: n })) }, streams });

// ── 1. THE CAMPAIGN HALF IS NOT COUNTED HERE ───────────────────────────────
section('a campaign track is left to the campaign half, on BOTH paths');
{
  const r = lb([listen('JUMP', 'BLACKPINK')]);
  check(r.BLACKPINK === 0, 'ListenBrainz: JUMP counts 0 here', `BLACKPINK=${r.BLACKPINK}`);

  const r2 = sa([item('JUMP', ['BLACKPINK'])]);
  check(r2.BLACKPINK === 0, 'Stats.fm: JUMP counts 0 here', `BLACKPINK=${r2.BLACKPINK}`);

  // THE POINT OF THE WHOLE FEATURE: a song outside the campaign DOES count.
  const r3 = lb([listen('Pink Venom', 'BLACKPINK')]);
  check(r3.BLACKPINK === 1, 'ListenBrainz: Pink Venom counts 1', `BLACKPINK=${r3.BLACKPINK}`);
  const r4 = sa([item('Typa Girl', ['BLACKPINK'])]);
  check(r4.BLACKPINK === 1, 'Stats.fm: Typa Girl counts 1', `BLACKPINK=${r4.BLACKPINK}`);
}

// ── 2. `LiSA` IS NOBODY ────────────────────────────────────────────────────
section('the Japanese singer `LiSA` credits NOBODY, case-sensitively');
{
  // 99 plays so a leak is unmistakable rather than a rounding argument.
  const many = Array.from({ length: 99 }, () => listen('Gurenge', 'LiSA'));
  const r = lb(many);
  check(r.LISA === 0, 'ListenBrainz: 99 LiSA plays stay out of LISA', `LISA=${r.LISA}`);

  const r2 = sa([item('Gurenge', ['LiSA'], 99)]);
  check(r2.LISA === 0, 'Stats.fm: 99 LiSA streams stay out of LISA', `LISA=${r2.LISA}`);

  // And the real LISA still counts, or the guard would be "exclude everyone".
  const r3 = sa([item('MONEY', ['LISA'], 4)]);
  check(r3.LISA === 4, 'Stats.fm: BLACKPINK LISA still counts', `LISA=${r3.LISA}`);
  const r4 = lb([listen('LALISA', 'LISA')]);
  check(r4.LISA === 1, 'ListenBrainz: BLACKPINK LISA still counts', `LISA=${r4.LISA}`);
}

// ── 3. THE CREDIT RULE, NOT A SUBSTRING ────────────────────────────────────
section('a credit is matched whole, and a collaboration credits everyone named');
{
  const r = lb([
    listen('Sour Candy', 'Lady Gaga, BLACKPINK'),
    listen('One of the Girls', 'The Weeknd, JENNIE, Lily-Rose Depp'),
    listen('Dracula', 'Tame Impala'),
    listen('Rosewood', 'Rosewood'),
    listen('Lisandro', 'Lisandro'),
  ]);
  check(r.BLACKPINK === 1, 'a featured credit counts for BLACKPINK', `BLACKPINK=${r.BLACKPINK}`);
  check(r.JENNIE === 1, 'a three-way credit counts for JENNIE', `JENNIE=${r.JENNIE}`);
  check(r.JISOO === 0 && r.LISA === 0 && r['ROSÉ'] === 0,
        'and for nobody else on that line',
        `JISOO=${r.JISOO} ROSÉ=${r['ROSÉ']} LISA=${r.LISA}`);

  // THE FIXTURE GOT THIS WRONG FIRST, and the wrong version is worth keeping as
  // a check of its own. `Power Trip` carries the suffixed credit this project
  // went 46% short on -- and it is ALSO a campaign track, so the campaign half
  // claims it and it must count 0 HERE. A fixture using it to prove the credit
  // rule is really proving the disjointness rule, and reads as a bug in the
  // credit rule when it fails.
  const pt = lb([listen('Power Trip', 'JENNIE, Grand Theft Auto VI')]);
  check(pt.JENNIE === 0,
        'Power Trip is a CAMPAIGN track, so the suffixed credit counts 0 here',
        `JENNIE=${pt.JENNIE}`);
  check(r['ROSÉ'] === 0 && r.LISA === 0,
        'Rosewood and Lisandro credit nobody -- matched WHOLE, not as substrings',
        `ROSÉ=${r['ROSÉ']} LISA=${r.LISA}`);

  // A play credited to two of ours counts for BOTH. The list is five
  // independent "did they touch this artist" questions, not a total.
  const r2 = sa([item('On The Ground', ['ROSÉ', 'JENNIE'])]);
  check(r2['ROSÉ'] === 1 && r2.JENNIE === 1,
        'a two-member credit ticks both boxes', `ROSÉ=${r2['ROSÉ']} JENNIE=${r2.JENNIE}`);
}

// ── 4. ROSÉ'S ACCENT, BOTH SPELLINGS ───────────────────────────────────────
section('ROSÉ counts under both of her spellings');
{
  const r = lb([listen('Gone', 'Rosé'), listen('Gone', 'Rose')]);
  check(r['ROSÉ'] === 2, 'accented and unaccented are the same person', `ROSÉ=${r['ROSÉ']}`);
}

// ── 5. STREAMS ARE WEIGHED, NOT ITEMS ──────────────────────────────────────
section('Stats.fm weighs an item by its stream count');
{
  // top/tracks returns one item per SONG with a count, where ListenBrainz
  // returns one entry per PLAY. Reducing a Stats.fm item to 1 would report a
  // heavy listener as having played each song once.
  const r = sa([item('Pink Venom', ['BLACKPINK'], 37)]);
  check(r.BLACKPINK === 37, '37 streams count 37, not 1', `BLACKPINK=${r.BLACKPINK}`);
}

// ── 6. THE STORE'S COLUMN MAP COVERS EVERY ARTIST ──────────────────────────
section('the five display names all map to a column');
{
  const { WR_MEMBERS } = await import('file://' + resolve(ROOT, 'api/artist_credit.js'));
  const cols = cron.TODO_ARTIST_COLUMN;
  const missing = WR_MEMBERS.filter(m => !cols[m]);
  // A NAME WITH NO COLUMN IS A SILENT ZERO: writeTodoArtistDays would send
  // `p_undefined`, the RPC would reject the call, and the whole fan's capture
  // would be lost -- reported only as a `failed` line nobody is watching for.
  // `ROSÉ` is the one to get wrong, being the only accented name.
  check(missing.length === 0, 'every WR_MEMBERS name has a column', `missing=[${missing}]`);
  check(new Set(Object.values(cols)).size === WR_MEMBERS.length,
        'and no two artists share a column', JSON.stringify(cols));
  const sql = readFileSync(resolve(ROOT, 'supabase/2027_01_user_artist_days.sql'), 'utf8');
  for (const c of Object.values(cols)) {
    check(new RegExp(`^\\s+${c}\\s+integer`, 'm').test(sql), `the table really has a \`${c}\` column`);
  }
}

// ── 7. A SOURCE THAT DID NOT ANSWER IS NOT WRITTEN AS ZERO ─────────────────
section('an unread source is skipped, an empty-but-read one is written');
{
  const calls = [];
  const sb = { rpc: async (fn, args) => { calls.push({ fn, args }); return { error: null }; } };
  await cron.writeTodoArtistDays(sb, 'uid-1', '2027-01-01', {
    // read: false is what a throttled Stats.fm window and a pre-v5 cached
    // payload BOTH look like. Neither is evidence about the fan.
    statsfm:      { read: false, counts: { BLACKPINK: 0, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 }, songsSeen: 0, truncated: false },
    // read: true with every count 0 is a real measurement: this fan's
    // ListenBrainz answered and held nothing but campaign tracks.
    listenbrainz: { read: true,  counts: { BLACKPINK: 0, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 }, songsSeen: 12, truncated: false },
  }, 'somefan');
  check(calls.length === 1, 'exactly one row written', `${calls.length} rpc call(s)`);
  check(calls[0]?.args?.p_source === 'listenbrainz',
        'and it is the source that ANSWERED', `source=${calls[0]?.args?.p_source}`);
  check(calls[0]?.args?.p_songs_seen === 12, 'the window width travels with it',
        `songs_seen=${calls[0]?.args?.p_songs_seen}`);
}

// ── 8. A FAILED WRITE IS REPORTED, NEVER THROWN ────────────────────────────
section('a write failure is reported and does not fail the refresh');
{
  cron.todoArtistLog.length = 0;
  const sb = { rpc: async () => ({ error: { message: 'relation does not exist' } }) };
  let threw = null;
  try {
    await cron.writeTodoArtistDays(sb, 'uid-2', '2027-01-01', {
      listenbrainz: { read: true, counts: { BLACKPINK: 3, JISOO: 0, JENNIE: 0, 'ROSÉ': 0, LISA: 0 }, songsSeen: 5, truncated: false },
    }, 'somefan');
  } catch (e) { threw = e; }
  // A DIAGNOSTIC STORE MUST NOT BE ABLE TO FAIL A REFRESH that has already
  // computed every published figure.
  check(threw === null, 'it does not throw', threw ? String(threw.message) : '');
  // ...AND MUST NOT FAIL SILENTLY EITHER. Nothing published reads this store
  // except the to-do list, where a failed write is indistinguishable from a fan
  // who did not play anything. The raw Chartsfy store shipped with the same
  // hazard and got `RAW STORE FAILED` for the same reason.
  const entry = cron.todoArtistLog.find(e => e.user === 'somefan');
  check(!!entry?.failed, 'and the reason is in the report', JSON.stringify(entry || null));
}

// ── 9. THE RULE IS IMPORTED, NEVER RE-WRITTEN ──────────────────────────────
section('both paths use the shared credit rule rather than a copy');
{
  for (const rel of ['api/cron-scrobbles.js', 'api/statsfm.js']) {
    const s = readFileSync(resolve(ROOT, rel), 'utf8');
    check(/from '\.\/artist_credit\.js'/.test(s), `${rel} imports the shared rule`);
    // A mirrored rule cannot detect a change to the rule it mirrors, so the
    // thing to pin is that there is no second copy to drift.
    check(!/function wrCreditedTo\s*\(/.test(s), `${rel} does not redefine it`);
  }
  // AND THE CASE-SENSITIVE GUARD IS WHAT THIS PATH DEPENDS ON. Folding case in
  // artist_credit.js would pass every behavioural check above the moment
  // 'LiSA' left WR_NOT_OURS, so the list itself is pinned.
  const ac = readFileSync(resolve(ROOT, 'api/artist_credit.js'), 'utf8');
  check(/WR_NOT_OURS = new Set\(\['LiSA'\]\)/.test(ac),
        "and 'LiSA' is still named in WR_NOT_OURS");
}

// ── 10. STATS.FM'S TWO RULES ARE DELIBERATELY DIFFERENT ────────────────────
section('countTracks folds case and countNonCampaignArtists does not');
{
  // THE ASYMMETRY IS THE DESIGN, and symmetry is the regression. countTracks is
  // allowed to fold case because a title prefix has already matched; this path
  // has only the name, so folding it merges two people. Asserted as BEHAVIOUR
  // from both sides, because a comment saying "on purpose" invites disagreement
  // while a failing check invites checking.
  const counted = sfm.countTracks([{ track: { name: 'Rockstar', artists: [{ name: 'LiSA' }] }, streams: 5 }]);
  check((counted.rockstar || 0) === 5,
        'countTracks still counts a `LiSA`-spelled Rockstar (prefix matched first)',
        `rockstar=${counted.rockstar}`);
  const artists = sa([item('Gurenge', ['LiSA'], 5)]);
  check(artists.LISA === 0, 'while the artist path refuses the same spelling', `LISA=${artists.LISA}`);
}

// ── 11. A WINDOW NOBODY READ IS null, NOT ZEROS ────────────────────────────
section('an unread Stats.fm window is absent, not a confident zero');
{
  // SOURCE ASSERTIONS, AND THE REASON IS WORTH STATING. The behaviour lives in
  // api/statsfm.js's default handler, which is an edge function that needs a
  // live fetch and a Redis cache to reach -- there is no seam to drive it
  // through here, and a stub of both would be asserting against a copy of the
  // handler rather than the handler.
  //
  // What that cannot see is a guard present but wired to the wrong flag, so
  // BOTH ENDS of the contract are pinned: the producer conditions on whether
  // the window was really read, and the consumer conditions on the field being
  // there at all. Either one alone passes while the pair is broken.
  const sfmSrc = readFileSync(resolve(ROOT, 'api/statsfm.js'), 'utf8');
  const produced = sfmSrc.match(/artistsToday: todayRead \? countNonCampaignArtists\(todayItems\) : null,/g) || [];
  check(produced.length === 1,
        'api/statsfm.js returns null for a window it did not read',
        `${produced.length} match(es)`);
  // `todayRead` must come from the RESPONSE, not from the item list: `[]` is
  // what a throttled call leaves behind AND what a quiet day leaves behind, so
  // deriving the flag from `todayItems.length` re-creates the conflation the
  // field exists to remove.
  const flag = sfmSrc.match(/const todayRead = !!\(ttr && ttr\.ok\);/g) || [];
  check(flag.length === 1,
        'and that flag is the HTTP response, never the item count',
        `${flag.length} match(es)`);

  const cronSrc = readFileSync(resolve(ROOT, 'api/cron-scrobbles.js'), 'utf8');
  const consumed = cronSrc.match(/if \(sfm\.artistsToday\) \{/g) || [];
  check(consumed.length === 1,
        'and the cron writes nothing when the field is absent',
        `${consumed.length} match(es)`);
  // An absent field is ALSO what a payload cached under the old key looks like,
  // which is why the key had to move with the shape.
  check(/sfmcache:v5:/.test(sfmSrc),
        'the cache key moved with the payload shape (v5)');
}

console.log(`\nchecks: ${checks}`);
console.log(`FAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
