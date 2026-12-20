// Every `source` the server writes to linked_accounts must be one the database
// will accept.
//
// Run: node .github/scripts/test_linked_account_sources.mjs
//
// WHY THIS EXISTS. `linked_accounts.source` carries a CHECK constraint listing
// the scrobblers by name. A source string the server writes and the constraint
// refuses is rejected by Postgres with 23514 — and that rejection is invisible
// at every level above the database unless somebody reads the error. On
// 2026-12-16 the Chartsfy link had been storing its OAuth tokens and no
// linked_accounts row at all: 1 row in chartsfy_tokens with both tokens, 0 rows
// in linked_accounts. The fan was redirected to "Chartsfy connected" anyway and
// the account page listed nothing, which is how it was reported — "it's not
// sending scrobbles and nowhere on our website says connected".
//
// The constraint had already been widened once, for librefm/musicat/statsfm.
// Widening it is a step somebody has to remember, in a different file, in a
// different language, that nothing in the JS half references. So it is compared
// here instead of remembered.
//
// THIS CHECKS THE TWO LISTS AGREE. It cannot check the constraint was APPLIED
// to the live database — `apply-sql` does that, and only the data says whether
// it ran. A green run here means the repo is consistent, not that production is.
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url).pathname;
let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

// ── what the database allows ────────────────────────────────────────────────
// The live constraint is whichever CHECK was applied LAST, so the migration
// wins over the table definition when both are present. Both are read: a table
// definition left behind is what a fresh project or a `supabase db reset` gets,
// and a project rebuilt from a stale file would reintroduce the same bug with
// every migration apparently applied.
const sqlFiles = [
  'supabase/linked_accounts.sql',
  ...readdirSync(root + 'supabase/migrations')
    .filter(f => f.endsWith('.sql'))
    .map(f => 'supabase/migrations/' + f),
];

const CHECK_RE = /source\s+in\s*\(([^)]*)\)/gi;
const allowedPerFile = new Map();
for (const f of sqlFiles) {
  const txt = readFileSync(root + f, 'utf8');
  if (!/linked_accounts/.test(txt)) continue;
  for (const m of txt.matchAll(CHECK_RE)) {
    const set = new Set([...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
    if (set.size) allowedPerFile.set(f, set);
  }
}

check(allowedPerFile.size > 0,
      'a source CHECK constraint was found to compare against',
      [...allowedPerFile.keys()].join(', ') || 'none — the regex found nothing');

// ── what the server writes ──────────────────────────────────────────────────
// Read from the real insert/upsert payloads rather than from a hand-kept list,
// so a new scrobbler added tomorrow is covered with nothing to remember.
const apiDir = root + 'api/';
const written = new Map();  // source -> file that writes it
for (const f of readdirSync(apiDir).filter(f => f.endsWith('.js'))) {
  const txt = readFileSync(apiDir + f, 'utf8');
  // Only files that actually touch the table, so an unrelated `source: 'kworb'`
  // (api/streams.js is full of them) is not dragged in.
  if (!/from\(['"]linked_accounts['"]\)/.test(txt)) continue;
  for (const m of txt.matchAll(/source:\s*'([a-z0-9_]+)'/gi)) written.set(m[1], f);
}

check(written.size > 0,
      'the server writes at least one source, so this test is comparing something',
      [...written.keys()].join(', ') || 'none found');

// ── they have to agree ──────────────────────────────────────────────────────
// A SUPERSEDED MIGRATION IS EXPECTED TO BE NARROWER, and the first version of
// this test did not allow for that: it required every file to allow every
// source, so add_statsfm_source.sql failed for not knowing about a scrobbler
// added after it. A migration is a record of one change, not a current
// statement, and demanding it stay current would mean editing history on every
// release — the opposite of what a migration is for.
//
// So two things have to hold, and the second is the one that was broken:
//   * the TABLE DEFINITION allows everything, because that is what a fresh
//     project, a preview branch or a `supabase db reset` actually creates;
//   * SOME migration allows everything, because that is what an existing
//     database has to be brought up to. Without one, a live project stays on
//     whatever the last migration said and rejects the new source for ever.
const wrote = [...written.keys()];
const missingIn = (allowed) => wrote.filter(s => !allowed.has(s));

const tableDef = allowedPerFile.get('supabase/linked_accounts.sql');
check(tableDef && missingIn(tableDef).length === 0,
      'the table definition allows every source the server writes',
      !tableDef ? 'no CHECK found in supabase/linked_accounts.sql'
                : (missingIn(tableDef).length ? `REJECTED: ${missingIn(tableDef).join(', ')}`
                                              : [...tableDef].join(', ')));

const widest = [...allowedPerFile.entries()]
  .filter(([f]) => f.startsWith('supabase/migrations/'))
  .find(([, allowed]) => missingIn(allowed).length === 0);
check(!!widest,
      'and a migration exists that brings a live database up to the same list',
      widest ? widest[0]
             : `nothing to apply — ${wrote.join(', ')} would be rejected in production`);

// ── and the write has to be read ────────────────────────────────────────────
// The constraint being right is worth nothing if the next failure is swallowed
// the same way. A bare `await sb.from('linked_accounts').insert(...)` resolves
// on failure and tells nobody; the error has to be destructured and acted on.
const auth = readFileSync(root + 'api/chartsfy-auth.js', 'utf8');
check(/const\s*\{\s*error:\s*\w+\s*\}\s*=\s*await\s+sb\.from\('linked_accounts'\)/.test(auth),
      "the Chartsfy link reads the result of its linked_accounts write",
      /await\s+sb\.from\('linked_accounts'\)/.test(auth) ? 'write found' : 'no write found at all');

// ON CONFLICT cannot name an expression index, and the real uniqueness here is
// on `(source, lower(source_username))`. An upsert pointed at a column list
// that does not match a constraint fails with 42P10 — silently, under a bare
// await. Pinned as the absence of the thing that cannot work, because the
// column list reads perfectly plausible.
check(!/from\('linked_accounts'\)[\s\S]{0,400}?onConflict:\s*'[^']*app_user_id[^']*source_username/.test(auth),
      'and does not upsert onto a constraint that does not exist',
      'onConflict app_user_id,source,source_username matches no index on this table');

// The global unique index means "already linked" can mean "linked to someone
// else", and keeping the tokens in that case would have the cron read one
// Chartsfy account's plays for two fans.
check(/23505/.test(auth) && /chartsfy_already_linked/.test(auth),
      'and a duplicate is decided on the error code rather than assumed to be ours',
      /23505/.test(auth) ? 'handled' : 'no 23505 branch');

// Whatever reason the server can bounce with, the page has to be able to say.
// A reason with no message renders as a bare code to the fan.
const html = readFileSync(root + 'index.html', 'utf8');
const reasons = [...auth.matchAll(/bounce\(res,\s*'([a-z0-9_]+)'\)/g)].map(m => m[1]);
const unspoken = [...new Set(reasons)].filter(r => !html.includes(r));
check(unspoken.length === 0,
      'every bounce reason has a message on the page',
      unspoken.length ? `no message for: ${unspoken.join(', ')}` : `${new Set(reasons).size} reasons`);

// ── and the OUTAGE BANNER has to know the same list ─────────────────────────
//
// `WORKING_SOURCES` in lfm-notice.js is a third copy of the scrobbler names,
// in a third file, that nothing else references — the exact shape this test
// already exists for. It decides whether the site-wide bar stops telling a fan
// their plays are not counting.
//
// CHARTSFY WAS MISSING FROM IT FOR FOUR DAYS AFTER CHARTSFY STARTED COUNTING,
// and the failure is silent in the worst direction: the fan connects, the
// plays really do count, and the bar keeps saying every visit that they will
// not add to the daily goal until a scrobbler is connected. Nothing errors.
// The one surface built to recruit fans onto working scrobblers was calling
// the newest one a failure.
//
// THE RULE IS EVERY SERVER-WRITTEN SOURCE EXCEPT THE TWO THAT GENUINELY
// CANNOT COUNT, named here so the exclusions are decisions rather than gaps:
//   lastfm   — the thing that is down; it is what the bar is about.
//   librefm  — Cloudflare refuses our datacenter IPs, so the cron can never
//              read one (settled by probe-librefm.yml: even libre.fm's own
//              homepage 403s from here).
// Anything else reaching linked_accounts reaches the board without Last.fm,
// so a fan who has one is counting and must stop being told otherwise.
// THE INPUT IS THE PAGE'S OWN LABEL MAP, NOT `wrote`, AND THE FIRST VERSION
// OF THIS CHECK GOT THAT WRONG. `written` is built by grepping `source: '…'`,
// which only chartsfy-auth.js writes that way — so the check ran over ONE
// source while its message claimed every countable one, and would have sat
// green through the next scrobbler being forgotten. A check that passes on
// less than it says is the shape this repo keeps paying for.
//
// `ACCOUNT_SOURCE_LABELS` is the right authority: it is what the account page
// shows a fan as linkable, so anything in it is something a fan can connect
// and then expect to be counted for.
const CANNOT_COUNT = ['lastfm', 'librefm'];
const notice = readFileSync(root + 'lfm-notice.js', 'utf8');
const wsLine = notice.match(/var\s+WORKING_SOURCES\s*=\s*\[([^\]]*)\]/);
check(!!wsLine, 'lfm-notice.js still declares WORKING_SOURCES',
      wsLine ? 'found' : 'not found — the banner check below cannot mean anything');

const labelsLine = html.match(/const\s+ACCOUNT_SOURCE_LABELS\s*=\s*\{([^}]*)\}/);
const linkable = labelsLine ? [...labelsLine[1].matchAll(/([a-z0-9_]+)\s*:/gi)].map(m => m[1]) : [];
// ASSERT THE ANCHOR MATCHED ENOUGH TO MEAN SOMETHING. An empty parse would
// make every comparison below trivially true.
check(linkable.length >= 5,
      'the account page\'s linkable-source list was read',
      linkable.length ? linkable.join(', ') : 'ACCOUNT_SOURCE_LABELS not found');

const working = wsLine ? [...wsLine[1].matchAll(/'([a-z0-9_]+)'/gi)].map(m => m[1]) : [];
const shouldCount = linkable.filter(s => !CANNOT_COUNT.includes(s));
const unlisted = shouldCount.filter(s => !working.includes(s));
// `shouldCount.length` is in the condition, not just the message. Without it this
// check passes when BOTH lists come back empty — a renamed ACCOUNT_SOURCE_LABELS
// reported `covering ` and `ok`, i.e. a green tick for having compared nothing.
// The anchor above fails the run either way, so this is belt to its braces; the
// shape is the one this repo keeps losing to, so it is closed where it lives.
check(wsLine && shouldCount.length >= 3 && unlisted.length === 0,
      'the outage banner treats every countable source as counting',
      unlisted.length
        ? `connecting these leaves the bar up for ever: ${unlisted.join(', ')}`
        : shouldCount.length < 3
          ? `only ${shouldCount.length} countable source(s) found — nothing was really compared`
          : `${working.length} listed, covering ${shouldCount.join(', ')}`);

// AND THE TWO EXCLUSIONS ARE STILL EXCLUDED. Adding lastfm here would hide the
// bar from exactly the fans it exists for — the ones whose only scrobbler is
// the one that cannot be read.
const wrongly = CANNOT_COUNT.filter(s => working.includes(s));
check(wrongly.length === 0,
      'and does not count the sources that cannot reach the board',
      wrongly.length ? `listed as working: ${wrongly.join(', ')}` : CANNOT_COUNT.join(', ') + ' both absent');

console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
