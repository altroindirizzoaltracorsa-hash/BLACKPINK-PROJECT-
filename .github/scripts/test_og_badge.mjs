// THE OG BADGE MUST FIND A FAN BY ANY OF THEIR NAMES.
//
// Run: node .github/scripts/test_og_badge.mjs
//
// `beta_testers.lfm_username` records the Last.fm name a fan signed up with.
// Both places that render the badge used to compare it against the fan's
// BOARD KEY, which is frequently a different string — `Alice9629` on the
// board, `demibandwout` on Last.fm — and which also changes on a rename or
// a relink. Measured live by probe-og-badge.yml on 2026-12-07: 95 fans
// showing the badge, 26 who are OG and showing nothing.
//
// Reported by the owner for two accounts they knew had earned it, with the
// right guess at the cause: "is it because at the beginning they signed up
// with last fm and then they had to relink their accounts".
//
// A SECOND MECHANISM MAKES IT WORSE AND IS WHY "EARLIEST WINS" MATTERS.
// autoRegisterBeta() registers whatever the CURRENT name is, so relinking
// writes a fresh beta_testers row dated today — after the OG cutoff — while
// the original sits orphaned under the old name. Matching several identities
// therefore finds BOTH rows, and taking the earliest is what keeps the real
// signup date instead of the day they happened to relink.
//
// THIRD INSTANCE OF THIS SHAPE IN THE REPO. Board key, display name and
// linked handle are three different strings; markMiss files under the
// display name while the prune that outlives it keeps only handles. That is
// why this is pinned rather than just fixed.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = new URL('../..', import.meta.url).pathname;
let fails = 0;
const check = (c, m, d = '') => {
  if (c) console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
  else { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); }
};

// ── harness: the real module with its npm imports stubbed ───────────────
const src = readFileSync(root + 'api/beta.js', 'utf8');
const IMPORTS = [
  `import { Redis } from '@upstash/redis';`,
  `import { createClient } from '@supabase/supabase-js';`,
];
let built = src, stripped = 0;
for (const line of IMPORTS) if (built.includes(line)) { built = built.replace(line, ''); stripped++; }
if (stripped !== IMPORTS.length) {
  console.log(`FAIL harness: expected to strip ${IMPORTS.length} imports, stripped ${stripped}.`);
  console.log('     api/beta.js\'s imports changed; fix IMPORTS rather than testing a module it never built.');
  process.exit(1);
}

// Two rows for one fan: the real OG signup under their Last.fm handle, and
// the later re-registration autoRegisterBeta writes after a relink.
const ROWS = [
  { lfm_username: 'demibandwout', created_at: '2026-07-04T10:00:00Z' },  // OG
  { lfm_username: 'Alice9629',    created_at: '2026-11-20T10:00:00Z' },  // after the relink
  { lfm_username: 'latecomer',    created_at: '2026-11-01T10:00:00Z' },  // never OG
];
const prelude = `
const Redis = { fromEnv: () => ({ get: async () => null, set: async () => 'OK' }) };
const createClient = () => ({
  from: () => {
    const q = {
      select: () => q, ilike: () => q, limit: () => q, eq: () => q,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (ok, no) => Promise.resolve({ data: ${JSON.stringify(ROWS)}, error: null }).then(ok, no),
    };
    return q;
  },
});
`;
const dir = mkdtempSync(join(tmpdir(), 'bu-og-'));
const modPath = join(dir, 'beta.mjs');
writeFileSync(modPath, prelude + built);
const m = await import('file://' + modPath);

const mkRes = () => {
  const r = { statusCode: null, body: null, headers: {},
    setHeader: (k, v) => { r.headers[k.toLowerCase()] = v; },
    status(c) { r.statusCode = c; return r; },
    json(b) { r.body = b; return r; }, end() { return r; } };
  return r;
};
const ask = async (query) => {
  const env0 = { ...process.env };
  process.env.SUPABASE_URL = 'https://stub.invalid';
  process.env.SUPABASE_SERVICE_KEY = 'stub';
  const res = mkRes();
  await m.default({ method: 'GET', query, headers: {} }, res);
  process.env = env0;
  return res;
};

// ── 1. found by a name that is not the board key ────────────────────────
console.log('\n--- 1. a fan is OG under ANY of their names');
{
  const byKeyOnly = await ask({ action: 'status', usernames: 'Alice9629' });
  check(byKeyOnly.body?.isBeta === true, 'the board key alone still resolves');
  check(byKeyOnly.body?.isOG === false,
        'but on its own it is NOT OG — that row was written after the relink',
        JSON.stringify(byKeyOnly.body));

  const all = await ask({ action: 'status', usernames: 'Alice9629,_demibandwout,demibandwout' });
  check(all.body?.isOG === true,
        'and with the Last.fm handle included the fan IS OG again',
        JSON.stringify(all.body));
  check(all.body?.signedUpAt?.startsWith('2026-07-04'),
        'dated from the ORIGINAL signup, not the relink',
        all.body?.signedUpAt);
}

// ── 2. earliest wins, whatever order the names arrive in ────────────────
console.log('\n--- 2. the earliest matching row wins');
{
  // Reversed, because "first match in the list" would pass the test above by
  // luck and then hand a relinked fan the wrong date in production.
  const rev = await ask({ action: 'status', usernames: 'demibandwout,Alice9629' });
  const fwd = await ask({ action: 'status', usernames: 'Alice9629,demibandwout' });
  check(rev.body?.signedUpAt === fwd.body?.signedUpAt,
        'the answer does not depend on the order the names are given',
        `${rev.body?.signedUpAt} vs ${fwd.body?.signedUpAt}`);
  check(rev.body?.matchedOn === 2, 'and it reports how many rows matched',
        String(rev.body?.matchedOn));
}

// ── 3. it has not become a free badge ───────────────────────────────────
console.log('\n--- 3. widening the match must not widen who qualifies');
{
  const late = await ask({ action: 'status', usernames: 'latecomer' });
  check(late.body?.isBeta === true && late.body?.isOG === false,
        'a tester who joined after the cutoff is still not OG');
  const none = await ask({ action: 'status', usernames: 'nobody-at-all' });
  check(none.body?.isBeta === false && none.body?.isOG === false,
        'and an unknown name is neither');
  // Case is the whole point of the original bug; it must not come back.
  const cased = await ask({ action: 'status', usernames: 'DEMIBANDWOUT' });
  check(cased.body?.isOG === true, 'matching is case-insensitive, as ilike was');
}

// ── 4. the client checks every identity too ─────────────────────────────
console.log('\n--- 4. both renderers use the shared matcher');
{
  const page = readFileSync(root + 'index.html', 'utf8');
  check(/function isOgUser\(/.test(page), 'isOgUser() exists');
  // Counted as CALL SITES inside the row template, not as occurrences of the
  // name — `function isOgUser(e) {` matches the looser pattern and made this
  // read 3, which would have masked a renderer that never adopted it.
  const uses = (page.match(/\$\{isOgUser\(e\)\s*\?/g) || []).length;
  check(uses === 2, 'and BOTH leaderboard renderers call it', `${uses} call sites`);
  check(!/ogUsers\.has\(e\.username/.test(page),
        'no renderer tests the board key on its own any more');
  // The three identities, each named explicitly: a matcher that happened to
  // check only two would pass a looser assertion.
  const body = page.slice(page.indexOf('function isOgUser('));
  const fn = body.slice(0, body.indexOf('\n}'));
  check(/e\.username/.test(fn),      'it checks the board key');
  check(/e\.displayName/.test(fn),   'it checks the display name');
  check(/linkedAccounts/.test(fn),   'it checks every linked handle');
  // And the profile panel, which asks the server rather than the set.
  check(/function ogIdentities\(/.test(page), 'the profile panel builds an identity list');
  check(/usernames=\$\{encodeURIComponent/.test(page),
        'and sends them as `usernames`, which the endpoint reads');
}

// ── 5. a PROJECTED row still resolves ───────────────────────────────────
console.log('\n--- 5. the renderer sees a projection, not the raw entry');
{
  // THIS IS THE BUG THE FIRST FIX SHIPPED. /api/leaderboard does send
  // linkedAccounts, so checking identities on the row looked right — but the
  // client rebuilds every row as
  //   { username, displayName, avatar, score, badge, inactive }
  // before rendering, and 25 of the 26 affected fans need exactly the
  // handles that projection drops. The fix recovered 1 of 26 and the owner
  // reported the badges still missing.
  //
  // So the real functions are pulled out of index.html and run against a
  // board whose rows are projected the same way the page projects them.
  const page = readFileSync(root + 'index.html', 'utf8');
  const from = page.indexOf('let ogKeys = new Set();');
  const end  = page.indexOf('\n}', page.indexOf('function isOgUser(')) + 2;
  check(from > 0 && end > from, 'the OG resolver was found in index.html');
  const code = page.slice(from, end);

  const board = {
    // Board key is nothing like the Last.fm name they signed up with.
    'Alice9629': { displayName: '_demibandwout',
                   linkedAccounts: [{ type: 'lastfm', username: 'demibandwout' }] },
    // Key matches directly — the case that already worked.
    'plainog':   { displayName: 'plainog', linkedAccounts: [] },
    // Nobody.
    'stranger':  { displayName: 'stranger',
                   linkedAccounts: [{ type: 'lastfm', username: 'someoneelse' }] },
  };
  const sandbox = {
    ogUsers: new Set(['demibandwout', 'plainog']),
    getActiveLbUsers: () => board,
  };
  const fn = new Function('ctx', `
    with (ctx) { ${code}
      rebuildOgKeys();
      return { isOgUser, ogKeys };
    }`);
  const { isOgUser, ogKeys } = fn(sandbox);

  // Exactly what the page hands a renderer: no linkedAccounts.
  const projected = (username, displayName) => ({ username, displayName, score: 0 });

  check(ogKeys.size === 2, 'two of the three board rows resolve as OG', `${ogKeys.size}`);
  check(isOgUser(projected('Alice9629', '_demibandwout')) === true,
        'a fan whose OG name is only on a LINKED HANDLE still gets the badge');
  check(isOgUser(projected('plainog', 'plainog')) === true,
        'and so does one whose board key matches directly');
  check(isOgUser(projected('stranger', 'stranger')) === false,
        'while a stranger does not');

  // The resolver must run after BOTH the board and the OG list have loaded.
  check(/await Promise\.all\(\[fetchLbData\(force\), fetchOgUsers\(\)\]\);\s*\n[^\n]*\n\s*rebuildOgKeys\(\);/.test(page),
        'and it is rebuilt right after both of them load');
}

console.log(`\nFAILURES: ${fails}`);
process.exit(fails ? 1 : 0);
