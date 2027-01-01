/*
 * WHICH OF THE FIVE A CREDIT STRING NAMES -- the project's ONE attribution rule.
 *
 * MOVED HERE VERBATIM from api/wrapped.js on 2027-01-01, unchanged, because a
 * SECOND caller arrived: the daily to-do list needs "did this fan play a song
 * by JISOO today", and the cron counts plays from six sources that each hand
 * over their own shape of play list.
 *
 * IT IS SHARED RATHER THAN COPIED, and that is the whole point of this file.
 * CLAUDE.md records FOUR title matchers drifting apart for a month, so that the
 * same play counted for a Last.fm fan and not for one on the extension -- "the
 * same number meaning two different things depending on how the fan listens".
 * A credit rule has exactly that shape and would fail exactly that way: the
 * Wrapped would credit `JENNIE, Grand Theft Auto VI` to JENNIE while the daily
 * list did not, and nothing anywhere would say so.
 *
 * IT LIVES UNDER api/ AND THAT IS NOT A DETAIL. It was first put at the repo
 * root as lib/artist_credit.mjs, reasoning that every file in api/ becomes a
 * Vercel route. True, and beside the point: VERCEL ONLY BUNDLES WHAT IS UNDER
 * api/, so the next deploy could not resolve the import and /api/wrapped
 * returned FUNCTION_INVOCATION_FAILED for ~4.5 hours on the Recap's launch day.
 * api/beta.js was already the pattern -- a shared module inside api/, imported
 * rather than routed. No local test can catch that: the harnesses resolve
 * imports from disk, where the repo root is perfectly reachable, so all nine
 * suites were green against a build that could not start.
 *
 * Importing api/wrapped.js for this one function would still drag Supabase and
 * beta.js into the cron's bundle for nothing, which is why it is its own file
 * rather than living there.
 *
 * NOT TO BE COPIED INTO index.html EITHER. The client already carries its own
 * title matcher (_scrobbleKey); a second artist rule there is the same trap one
 * layer out.
 */

// LAST.FM CREDITS BY STRING, so attribution is a rule over strings and not a
// lookup. The strings really in use, read off a live response rather than
// imagined: "BLACKPINK", "JISOO", "Jennie", "Lisa", "Rosé", "Lady Gaga,
// BLACKPINK", "Dua Lipa, BLACKPINK", "LISA, Anitta, Rema, FIFA Sound",
// "JENNIE, Grand Theft Auto VI".
export const WR_MEMBER_BY_NORM = new Map([
  ['blackpink', 'BLACKPINK'],
  ['jisoo', 'JISOO'],
  ['jennie', 'JENNIE'],
  ['rose', 'ROSÉ'],
  ['lisa', 'LISA'],
]);

// THE FIVE, IN THE ORDER EVERY SURFACE LISTS THEM: the group, then the members
// in debut-position order. DERIVED from the map above rather than written out
// again, because a second copy of this list is a thing to keep in step by hand
// and nothing would report it drifting -- the shape this whole file exists to
// avoid. Two callers need the list as well as the rule: the daily to-do list
// renders a row per artist, and the cron zeroes a counter per artist.
export const WR_MEMBERS = [...new Set(WR_MEMBER_BY_NORM.values())];

// LOOK-ALIKES, CHECKED CASE-SENSITIVELY AND BEFORE ANYTHING ELSE.
//
// Matching is case-insensitive because Last.fm's own canonical casing varies
// between "JISOO" and "Jennie" and "Lisa", so a case-sensitive rule would
// simply miss members. But case-folding alone merges BLACKPINK's LISA with
// `LiSA`, the Japanese singer, whose anime songs are perfectly likely to sit
// in a BLINK's library -- and her plays would land silently in LISA's row.
// This repo has already shipped and reverted exactly that merge on the
// Stats.fm side, where the fix was to let an id decide; Last.fm gives us no
// id we trust on every row, so the look-alike is named instead.
//
// THE RESIDUAL IS REAL AND IS NOT PAPERED OVER: another artist whose name
// case-folds onto one of ours and is not on this list would be counted. The
// list is the whole of the defence, so a name added here needs a reason.
export const WR_NOT_OURS = new Set(['LiSA']);

// Accent-folded as well as case-folded, because ROSÉ scrobbles as "Rosé" and
// as "Rose" -- the same person under two spellings, which is the one thing
// folding is unambiguously right for. Folding CASE can merge two people;
// folding an accent cannot.
export const wrNorm = (v) => String(v || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().trim();

// Which of the five a credit string names, as a Set. Empty means none of them,
// which is correct and common: Tame Impala's own Dracula counts for nobody,
// while "Tame Impala, JENNIE" counts for JENNIE. That is the credited-at-all
// rule, applied per RELEASE rather than per title.
export function wrCreditedTo(credit) {
  const out = new Set();
  // Split on the separators a credit really uses. A segment is matched WHOLE,
  // never as a substring: a substring rule would catch "Rosewood" for ROSÉ and
  // there would be nothing in any log to say so.
  // THE SEPARATOR SET IS EVIDENCE, NOT GUESSWORK. Each of these was read off
  // `chartCoverage.unparsedTop` on live data -- the counter named the credits
  // it was missing and these are what it named:
  //
  //   BLACKPINK • Recommended for you   284 plays   a Spotify UI artefact that
  //   LISA • Recommended for you        200 plays   fans scrobble as the ARTIST
  //   JISOO X ZAYN                      160 plays   an " X " separator
  //   지수(JISOO)                        152 plays   Korean name, latin in parens
  //
  // The bullet form is already on the record here: CLAUDE.md lists
  // 'ROSÉ • Recommended for you' as an `also:` entry on the Last.fm side, so
  // it is a known shape rather than one account's oddity.
  //
  // Parentheses are split rather than stripped, so BOTH halves get a chance to
  // match -- 지수(JISOO) yields 지수 and JISOO, and the latin half is the one we
  // know. Safe here because this runs on ARTIST credits only; a track title's
  // release suffix never reaches it.
  for (const seg of String(credit || '')
      .split(/\s*(?:[,&\u2022\u00b7\u00d7()\[\]\/|]|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bwith\b|\bvs\.?\b)\s*/i)) {
    const t = seg.trim();
    if (!t || WR_NOT_OURS.has(t)) continue;
    const m = WR_MEMBER_BY_NORM.get(wrNorm(t));
    if (m) out.add(m);
  }
  return out;
}
