// TODAY'S FIGURE ON THE BADGES PAGE IS FLOORED AGAINST THE SERVER'S OWN ROW.
//
// Run: node .github/scripts/test_today_server_floor.mjs
//
// WHY THIS EXISTS. The badges page computes today's counts from the scrobblers
// the BROWSER can read: Last.fm, Libre.fm, ListenBrainz, Musicat, Stats.fm and
// the extension. A source read only by api/cron-scrobbles.js — Chartsfy today,
// whatever is added server-first next — contributes nothing to that sum, by
// construction and with nothing anywhere reporting it.
//
// For a year the week grid reconciled PAST days against api/user-week (the
// durable user_daily_counts archive) and deliberately excluded today:
//
//     mergeWeekDay(_breakdown, i, ds < _todayFrom ? _serverDays[…] : null)
//
// with the reasoning "today stays live, it's still climbing". That reasoning is
// satisfied by a MAX, which is exactly what mergeWeekDay applies, so the
// exclusion bought nothing and cost a fan every play from a server-only source
// until the following day — when today became a past day and the figure
// silently appeared. Reported 2026-12-16 as "that clearly shows it's not
// counting", on a page reading ADDICTED 0 while both stores held 17.
//
// WHAT IS CHECKED
//   1. the exclusion is gone and today is passed through like any other day
//   2. the DAILY CARDS are floored too — they read `todayCounts`, a different
//      number from a different place, so fixing the week cell alone leaves the
//      tile the fan is looking at at zero
//   3. the week row cannot total less than the cells drawn beneath it
//   4. mergeWeekDay really takes a MAX (driven, not read)
//   5. a source fetchSingleAccountStats has no reader for is LABELLED rather
//      than presented as a zero, and that label comes from the `else` of the
//      branch chain rather than a hand-written list of server-only sources
//
// Static analysis plus one extracted function. No browser, no network.

import { readFileSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const read = (p) => readFileSync(`${ROOT}/${p}`, 'utf8');

let fails = 0, checks = 0;
const ok  = (m, d) => { checks++; console.log(`  ok   ${m}${d ? ` (${d})` : ''}`); };
const bad = (m, d) => { checks++; fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };

const raw = read('index.html');

// COMMENTS ARE STRIPPED BEFORE ANY SOURCE-SHAPE CHECK, AND THE FIRST RUN OF
// THIS FILE PROVED WHY. §1 looks for the exclusion `ds < _todayFrom ? … : null`
// coming back — and index.html quotes that exact line in the comment explaining
// why it was removed, so the check failed against correct code and would have
// failed for ever. Deleting the comment to make the test pass is the wrong half
// to change: the comment is the record of the regression. CLAUDE.md's own rule
// is to assert the anchor matched before believing a match; here the anchor
// matched prose. Full-line `//` comments and `/* */` blocks only, so a `https://`
// inside code is untouched.
const html = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');

// Belt and braces: if the strip ever stops working, every §1 check below turns
// into a statement about this file's own prose rather than about the page.
if (/ds\s*<\s*_todayFrom\s*\?/.test(raw) && !/ds\s*<\s*_todayFrom\s*\?/.test(html)) {
  ok('comment strip works', 'the quoted regression in the comment is not read as code');
} else if (/ds\s*<\s*_todayFrom\s*\?/.test(raw)) {
  bad('comment strip works', 'the exclusion text survives the strip — §1 cannot tell prose from code');
}

// ── 1. the exclusion is gone ────────────────────────────────────────────────
console.log('\n§1  today is no longer excluded from the server floor');

// The exact shape of the regression, matched loosely enough that reinstating it
// with different spacing or a flipped comparison still trips: a conditional
// between `_serverDays` and `null` inside the mergeWeekDay call.
const reinstated = /mergeWeekDay\s*\([^)]*\?[^)]*null[^)]*\)/.test(html)
  || /ds\s*<\s*_todayFrom\s*\?/.test(html);
if (reinstated) {
  bad('no conditional hands mergeWeekDay a null for today',
      'the `ds < _todayFrom ? _serverDays[…] : null` exclusion is back — today will read 0 for every server-only source');
} else {
  ok('no conditional hands mergeWeekDay a null for today');
}

if (/mergeWeekDay\s*\(\s*_breakdown\s*,\s*i\s*,\s*_serverDays\[\s*dayKeyOf\(ds\)\s*\]\s*\)/.test(html)) {
  ok('every day, today included, is passed its own server row');
} else {
  bad('every day, today included, is passed its own server row',
      'the mergeWeekDay call no longer passes _serverDays[dayKeyOf(ds)] unconditionally');
}

// The fetch must still ask for a range that CONTAINS today, or there is no row
// to floor against and §1 passes while the figure stays 0. api/user-week has no
// upper bound unless `to` is given, so the absence of `&to=` is the guarantee.
const weekFetch = html.match(/fetch\(`\/api\/user-week\?appUserId=[^`]*`/g) || [];
const badgesFetch = weekFetch.find(s => s.includes('${dayKeyOf(weekFrom)}'));
if (!badgesFetch) {
  bad('the badges page still fetches the week from /api/user-week');
} else if (/&to=/.test(badgesFetch)) {
  bad('the week fetch is not capped before today',
      'an upper bound was added, so today has no server row to be floored against');
} else {
  ok('the week fetch is not capped before today', 'no &to=, so user-week returns today as well');
}

// ── 2. the daily cards are floored too ──────────────────────────────────────
console.log('\n§2  the daily cards read a floored todayCounts');

// The grid's number.
if (/const count = todayCounts\[t\.id\] \|\| 0;/.test(html)) {
  ok('the daily card still reads todayCounts[t.id]');
} else {
  bad('the daily card still reads todayCounts[t.id]',
      'the grid moved to another figure — re-point this test at it before trusting §2');
}

const floorBlock = html.match(
  /const _serverToday = _serverDays\[dayKeyOf\(_todayFrom\)\][\s\S]{0,420}?\n\s*\}/);
if (!floorBlock) {
  bad('todayCounts is floored against the server row',
      'no `_serverToday` floor found — the week cell may be right while the tile reads 0');
} else {
  ok('todayCounts is floored against the server row');
  const b = floorBlock[0];
  if (/for \(const k of SCROBBLE_TRACK_IDS\)/.test(b)) {
    ok('the floor walks SCROBBLE_TRACK_IDS', 'so a new release is covered without an edit');
  } else {
    bad('the floor walks SCROBBLE_TRACK_IDS', 'a hand-written id list here goes stale on the next release');
  }
  if (/Math\.max\(\s*combined\.todayCounts\[k\]\s*\|\|\s*0\s*,\s*_serverToday\[k\]\s*\)/.test(b)) {
    ok('it is a MAX, so it can never lower a live figure');
  } else {
    bad('it is a MAX, so it can never lower a live figure',
        'an assignment here would let a stale server row cut a climbing count');
  }
  if (/typeof _serverToday\[k\] === 'number'/.test(b)) {
    ok('a track the server did not return is left to the client sum',
        'an unmigrated column must not force a real count to 0');
  } else {
    bad('a track the server did not return is left to the client sum');
  }
}

// Order matters: the floor has to land before the stamp and the submit, or the
// three surfaces carry three different numbers for the same day.
const iFloor  = html.indexOf('const _serverToday = _serverDays[dayKeyOf(_todayFrom)]');
const iStamp  = html.indexOf('persistTodayStamp(primaryUsername, combined.todayCounts)');
const iSubmit = html.indexOf('submitToLeaderboard(combined.info, combined.totalPlays, combined.todayCounts');
if (iFloor > 0 && iStamp > iFloor && iSubmit > iFloor) {
  ok('the floor is applied before the stamp and the submit');
} else {
  bad('the floor is applied before the stamp and the submit',
      `floor@${iFloor} stamp@${iStamp} submit@${iSubmit}`);
}

// ── 3. the week row adds up to its own cells ─────────────────────────────────
console.log('\n§3  the week total is never less than the cells under it');

if (/combined\.weekCounts\[k\] = Math\.max\(combined\.weekCounts\[k\] \|\| 0, _cells\)/.test(html)) {
  ok('weekCounts is floored against the sum of the rendered day cells');
} else {
  bad('weekCounts is floored against the sum of the rendered day cells',
      'raising a day cell without raising the week leaves a row that does not add up to its own total');
}
if (/weekDays\[_todayIdx\]\.counts\[k\] =\s*\n?\s*Math\.max\(weekDays\[_todayIdx\]\.counts\[k\] \|\| 0, combined\.todayCounts\[k\] \|\| 0\)/.test(html)) {
  ok("today's cell is floored against the daily card beside it");
} else {
  bad("today's cell is floored against the daily card beside it",
      'the grid and the week row can disagree on the same day');
}

// ── 4. mergeWeekDay really maxes (driven, not read) ──────────────────────────
console.log('\n§4  mergeWeekDay takes a MAX — driven against the real function');

const fnSrc = html.match(/function mergeWeekDay\(breakdown, i, serverDay\)[\s\S]*?\n\}/);
if (!fnSrc) {
  bad('mergeWeekDay could be extracted from index.html');
} else {
  const IDS = ['jump', 'addicted', 'flower'];
  // eslint-disable-next-line no-new-func
  const mergeWeekDay = new Function('SCROBBLE_TRACK_IDS', 'zeroTrackCounts',
    `${fnSrc[0]}; return mergeWeekDay;`
  )(IDS, () => Object.fromEntries(IDS.map(k => [k, 0])));

  const client = [{ weekDayCounts: [{ jump: 5, addicted: 0, flower: 2 }] }];

  const a = mergeWeekDay(client, 0, { jump: 1, addicted: 17, flower: 2 });
  if (a.addicted === 17) ok('a server-only count reaches the day', 'addicted 0 + server 17 → 17');
  else bad('a server-only count reaches the day', `addicted read ${a.addicted}, expected 17`);
  if (a.jump === 5) ok('a client figure ahead of the server is not lowered', 'jump 5 vs server 1 → 5');
  else bad('a client figure ahead of the server is not lowered', `jump read ${a.jump}, expected 5`);
  if (a.flower === 2) ok('equal figures are not added', 'flower 2 + server 2 → 2, not 4');
  else bad('equal figures are not added', `flower read ${a.flower}, expected 2 — a MAX became a SUM`);

  const b = mergeWeekDay(client, 0, null);
  if (b.addicted === 0 && b.jump === 5) ok('no server row degrades to the client sum');
  else bad('no server row degrades to the client sum', JSON.stringify(b));

  const c = mergeWeekDay(client, 0, { jump: 9 });
  if (c.jump === 9 && c.flower === 2) {
    ok('a track absent from the server row keeps its client value', 'flower stays 2');
  } else {
    bad('a track absent from the server row keeps its client value', JSON.stringify(c));
  }
}

// ── 5. a server-only account is labelled, not shown as a zero ────────────────
console.log('\n§5  a source the browser cannot read says so');

const fnStats = html.match(/async function fetchSingleAccountStats\(source, username\)[\s\S]*?\n  return res;\n\}/);
if (!fnStats) {
  bad('fetchSingleAccountStats could be located');
} else {
  const s = fnStats[0];
  if (/\}\s*else\s*\{[\s\S]*res\.serverOnly = true;/.test(s)) {
    ok('the label comes from the `else` of the branch chain');
  } else {
    bad('the label comes from the `else` of the branch chain',
        'a hand-written list of server-only sources has to be edited in lockstep with the branches it mirrors');
  }
  // The regression that would make the else unreachable: a `chartsfy` branch of
  // its own, or any list naming the readable sources.
  if (/source === 'chartsfy'/.test(s)) {
    bad('no per-source special case was added for chartsfy',
        'the derived `else` is the point — a named branch reintroduces the parallel list');
  } else {
    ok('no per-source special case was added for chartsfy');
  }
  if (/res\.serverOnlyNote = /.test(s)) {
    ok('the row carries a note explaining the zero');
  } else {
    bad('the row carries a note explaining the zero',
        'a bare 0 on a linked account asserts "this account sent nothing", which nobody checked');
  }
}

if (/a\.serverOnly \?/.test(html) && /a\.serverOnlyNote/.test(html)) {
  ok('the breakdown popup renders the note');
} else {
  bad('the breakdown popup renders the note',
      'the flag is set and never shown — the fan still reads a bare 0');
}

console.log(`\n${fails ? `FAILED — ${fails} of ${checks} checks` : `PASS — ${checks} checks`}`);
process.exit(fails ? 1 : 0);
