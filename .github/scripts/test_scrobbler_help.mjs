// The scrobbler explanation must be READABLE, and must stay out of
// `.settings-hint`.
//
// Run: node .github/scripts/test_scrobbler_help.mjs
//
// WHY THIS EXISTS. On 2026-12-20 the two scrobbler cards carried five
// paragraphs explaining how each route counts — correct copy, every word of
// it, set in `.settings-hint`: **0.56rem at 20% opacity**. Reported from a
// phone as "this is barely visible. Make it a pop up." It was not small
// print, it was invisible print, and nothing in the repo could tell the
// difference: every check anyone had written asked whether the words were
// PRESENT. They were. A fan could not read them.
//
// So this test does not ask whether the copy exists. It asks whether it is
// legible, which is the property that failed, and it asks in the two places
// that failure can come back:
//
//   1. THE TYPE. `.sb-sheet p` and `.sb-lede` must be appreciably bigger and
//      brighter than `.settings-hint`. The numbers are read out of the CSS
//      rather than written here twice, so this compares the two classes as
//      they actually are — if someone dims the sheet to match the hints, or
//      brightens the hints and the gap closes from the other side, the
//      comparison is still the right one.
//   2. THE PLACE. The load-bearing sentences must be reachable from both
//      cards and must NOT be inside a `.settings-hint` again. Moving a
//      paragraph back is a one-line edit that looks tidy in a diff.
//
// IT DELIBERATELY DOES NOT PIN THE WORDING. The copy will change; the
// promise is that a fan can read it and reach it. What is pinned is that the
// overlap rule — the one instruction a fan can get WRONG rather than merely
// not know, and whose cost lands on their own figures — survives somewhere
// legible, and that both cards open the sheet, because a fan reading either
// card is choosing between the two routes.
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url).pathname;
const html = readFileSync(root + 'index.html', 'utf8');
let fails = [];
const check = (c, m, d) => { console.log((c ? '  ok   ' : '  FAIL ') + m + (d ? ` (${d})` : '')); if (!c) fails.push(m); };

// ── read the type off the CSS, do not restate it ────────────────────────────
// Returns { size, alpha } for a selector's own rule block. `alpha` is 1 for an
// opaque colour; `rgba(...)`'s fourth component otherwise.
function typeOf(selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = html.match(re);
  if (!m) return null;
  const body = m[1];
  const family = body.match(/font-family:\s*([^;]+)/);
  const size = body.match(/font-size:\s*([\d.]+)rem/);
  const rgba = body.match(/color:\s*rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/);
  const named = /color:\s*(var\(--white\)|#[0-9a-f]{3,8})/i.test(body);
  return {
    family: family ? family[1].trim() : null,
    size: size ? parseFloat(size[1]) : null,
    alpha: rgba ? parseFloat(rgba[1]) : (named ? 1 : null),
  };
}

// Replaces one level of `var(--token)` with the token's own value from `:root`.
// One level is enough for this file and keeps the failure legible; a token that
// cannot be found returns null rather than passing through unresolved, because
// an unresolvable name is exactly the case that must not read as "fine".
function resolveFamily(decl) {
  if (!decl) return null;
  const m = decl.match(/var\(\s*(--[a-z-]+)\s*\)/i);
  if (!m) return decl;
  const tok = html.match(new RegExp('\\' + m[1] + ':\\s*([^;]+);'));
  return tok ? decl.replace(m[0], tok[1].trim()) : null;
}

const hint = typeOf('.settings-hint');
check(!!hint && hint.size !== null && hint.alpha !== null,
      'the baseline (.settings-hint) was read out of the CSS',
      hint ? `${hint.size}rem at alpha ${hint.alpha}` : '.settings-hint not found');

// THE ANCHOR IS ASSERTED BEFORE ANYTHING IS COMPARED AGAINST IT. A regex that
// stops matching reports `null`, and `null > 0.2` is false in a way that reads
// as a real failure while meaning "the test broke" — or, with the comparison
// written the other way round, passes on nothing at all.
for (const [sel, what] of [['.sb-sheet p', 'the sheet body'], ['.sb-lede', "the card's own line"]]) {
  const t = typeOf(sel);
  check(!!t && t.size !== null && t.alpha !== null,
        `${what} (${sel}) declares a size and a colour`,
        t ? `${t.size}rem at alpha ${t.alpha}` : 'rule not found');
  if (!t || t.size === null || t.alpha === null || !hint) continue;

  // 1.25x the size and 3x the opacity of the class that caused the report.
  // Stated as ratios against `.settings-hint` rather than as absolute numbers
  // so the two cannot quietly converge from either direction.
  check(t.size >= hint.size * 1.25,
        `${what} is appreciably larger than a settings hint`,
        `${t.size}rem vs ${hint.size}rem`);
  check(t.alpha >= hint.alpha * 3 && t.alpha >= 0.7,
        `${what} is appreciably brighter than a settings hint`,
        `alpha ${t.alpha} vs ${hint.alpha}`);

  // THE FACE IS THE THIRD AXIS, and it was the last one to be fixed. `body`
  // sets `--mono`, so a paragraph that declares no family IS monospaced — the
  // copy was correctly sized and bright and still read as hard work. Prose in
  // a monospace face is slower at any size, and the failure is silent because
  // nothing about the markup looks wrong. So the family must be DECLARED (a
  // missing declaration means it inherited the mono default) and must not be
  // the mono token.
  check(!!t.family, `${what} declares its own font-family`,
        t.family || 'none — so it inherits body\'s var(--mono)');
  // RESOLVED, not taken at face value. `var(--sans)` would satisfy a bare
  // "is it mono?" test however that token is defined, so the token is looked
  // up in `:root` and the check is made against what it actually holds —
  // otherwise this passes on a promise rather than on a face.
  const resolved = resolveFamily(t.family);
  check(!!resolved, `${what}'s font stack resolves`, resolved || 'unresolved token');
  check(!!resolved && !/monospace|DM Mono/i.test(resolved),
        `${what} is not set in a monospace face`, resolved || 'inherited');
}

// The section headers are the sheet's navigation — a fan scanning for "which
// one do I use" reads these and nothing else. The first version of the sheet
// set them in `--muted` (45%), i.e. dimmer than every word beneath them: the
// reported fault reproduced one level down, inside its own fix.
const h4 = html.match(/\.sb-sheet h4\s*\{([^}]*)\}/);
check(!!h4 && !/color:\s*var\(--muted\)/.test(h4[1]),
      'the sheet headings are not set in --muted',
      h4 ? (h4[1].match(/color:\s*([^;]+)/) || [, '?'])[1].trim() : '.sb-sheet h4 not found');

// ── the place ───────────────────────────────────────────────────────────────
const sheet = html.match(/<div id="sb-help-overlay"[\s\S]*?\n<\/div>\n<script>/);
check(!!sheet, 'the help sheet markup is present');
const sheetHtml = sheet ? sheet[0] : '';

check(/function openScrobblerHelp/.test(html) && /function closeScrobblerHelp/.test(html),
      'the sheet can be opened and closed');

// BOTH CARDS, not one. A fan looking at either card is deciding between the
// two routes, so a card that cannot open the sheet answers half the question.
for (const which of ['chartsfy', 'extension']) {
  check(html.includes(`openScrobblerHelp('${which}')`),
        `the ${which} card opens the sheet`);
}
check(html.includes('id="sb-help-extension"'),
      'the sheet carries the anchor the extension card scrolls to');

// THE OVERLAP RULE IS THE ONE A FAN CAN GET WRONG, and it inflates their own
// figures when they do. Matched on its substance, not its sentence. The copy
// is whitespace-collapsed first because it is wrapped across source lines, so
// a regex written against the rendered sentence would otherwise fail on
// correct markup — and be "fixed" by unwrapping the paragraph.
const flat = sheetHtml.replace(/\s+/g, ' ');
check(/counted twice/i.test(flat) && /nothing removes it\b[^<]*automatically/i.test(flat),
      'the sheet says the same listening on both routes is counted twice and is not removed automatically');

// AND IT IS NOT BACK IN A SETTINGS HINT. The regression is one tidy-looking
// line: move a paragraph from the sheet onto the card and it is invisible
// again, with every word still present for anything that greps.
const cards = html.match(/<label class="settings-label">Chartsfy<\/label>[\s\S]*?Connect browser extension/);
check(!!cards, 'the two scrobbler cards were located');
if (cards) {
  const hintParas = [...cards[0].matchAll(/class="settings-hint"[^>]*>([\s\S]*?)<\/p>/g)].map(m => m[1]);
  const buried = hintParas.filter(t => /counted twice|All Time|daily limit|two hours|one-account-per-link/i.test(t));
  check(buried.length === 0,
        'no load-bearing explanation is back inside a .settings-hint',
        buried.length ? buried.map(t => t.replace(/\s+/g, ' ').trim().slice(0, 60)).join(' | ') : 'none');
}

console.log(fails.length ? `\nFAILURES: ${fails.length}` : '\nFAILURES: 0');
process.exit(fails.length ? 1 : 0);
