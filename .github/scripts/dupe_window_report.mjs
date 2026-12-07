// Pair extension plays against scrobbler listens, and sweep the tolerance.
//
// Run:  node dupe_window_report.mjs <ext.psv> <listenbrainz.json>
//
// WHY A SWEEP RATHER THAN A THRESHOLD. The matcher this feeds has to decide
// when two records are one play. Pick the tolerance by eye and you get one of
// two silent failures: too tight and real duplicates slip through and inflate
// a fan's all-time, too wide and two genuine plays of the same song collapse
// into one and we undercount the exact behaviour a streaming campaign asks
// for. The sweep shows where the match count SATURATES — a curve that rises
// and flattens means the pairs are real; one that keeps climbing means it has
// started eating repeat plays.
//
// GREEDY NEAREST-FIRST, and that choice matters for the repeat case. Pairs
// are formed closest-first and each record is consumed once, so two plays of
// one song can only pair with two separate listens — never both with the same
// one. A naive "is there any listen within N seconds" test would report both
// as duplicates and quietly halve a looped track.
//
// Prints counts and offsets only. Spotify account labels are display names,
// so they appear as "account #N" in first-seen order.
import { readFileSync } from 'node:fs';

const [extPath, lbPath] = process.argv.slice(2);
if (!extPath || !lbPath) { console.error('usage: dupe_window_report.mjs <ext.psv> <lb.json>'); process.exit(2); }

const TOLERANCES = [15, 30, 60, 120, 300];

// Our own matcher, mirrored loosely: compare on a normalised title so a
// scrobbler's punctuation or a release suffix does not break a real pair.
const norm = (s) => (s || '').toLowerCase()
  .replace(/\([^)]*\)/g, ' ')         // release suffixes: "(from ...)"
  .replace(/[^a-z0-9]+/g, '');

// ── the extension side ───────────────────────────────────────────────
const ext = readFileSync(extPath, 'utf8').split('\n').filter(Boolean).map(line => {
  const [account, trackId, ts] = line.split('|');
  return { account: account || '(none)', trackId, ts: Number(ts) };
});

// ── the scrobbler side ───────────────────────────────────────────────
// Either shape: ListenBrainz's own payload, or a pre-normalised array that
// the workflow builds for other sources. Normalising in one place would be
// tidier, but ListenBrainz is read verbatim so a malformed response is
// visible here rather than hidden behind a transform.
const raw = JSON.parse(readFileSync(lbPath, 'utf8'));
const listens = Array.isArray(raw)
  ? raw.map(l => ({ title: l.title || '', artist: l.artist || '', ts: Number(l.ts) }))
  : (raw?.payload?.listens || []).map(l => ({
      title: l.track_metadata?.track_name || '',
      artist: l.track_metadata?.artist_name || '',
      ts: Number(l.listened_at),
    }));

console.log(`\n  extension plays: ${ext.length} · scrobbler listens: ${listens.length}`);
if (!ext.length || !listens.length) {
  console.log('  One side is empty — nothing to pair. Check the window and that both are linked.');
  process.exit(0);
}

// Account labels are display names; index them instead of printing them.
const accounts = [...new Set(ext.map(e => e.account))];
const label = (a) => `account #${accounts.indexOf(a) + 1}`;

// Map a campaign track id to the title a scrobbler reports, PARSED FROM
// api/cron-scrobbles.js rather than guessed from the id.
//
// The first version of this treated the track id as a stand-in for the title
// and allowed a loose substring match. A synthetic fixture caught it at once:
// norm('DDU-DU DDU-DU') is 'ddududdudu' and the id is 'ddududu', which share
// no prefix and neither contains the other — so that song matched NOTHING at
// any tolerance and the report would have read as "no duplicates" for a track
// that was in the session. An id is not a title; the real list is one file
// away, and parsing it is what audit-track-spellings.yml already does so the
// two cannot drift.
//
// Primary `track:` spellings only. The `also:` alternates are written as \u
// escapes in that file on purpose, so reading them from raw text would need
// the decode step the audit had to add; they are not needed here, because
// this is measuring a time offset and a missed alternate costs at most one
// unmatched row.
const TRACK_TITLES = (() => {
  const src = readFileSync(new URL('../../api/cron-scrobbles.js', import.meta.url), 'utf8');
  const start = src.indexOf('const TRACKS = [');
  const body = start < 0 ? '' : src.slice(start, src.indexOf('\n];', start));
  const map = {};
  for (const m of body.matchAll(/id:\s*'([a-z0-9]+)'[^}]*?track:\s*'([^']+)'/g)) {
    map[m[1]] = norm(m[2]);
  }
  return map;
})();
const parsed = Object.keys(TRACK_TITLES).length;
console.log(`  track titles parsed from api/cron-scrobbles.js: ${parsed}`);
if (!parsed) {
  console.log('  ::error:: parsed no titles — TRACKS has moved; every pair would read as a non-match.');
  process.exit(1);
}

const titleMatches = (listen, trackId) => {
  const want = TRACK_TITLES[trackId];
  const got = norm(listen.title);
  if (!want || !got) return false;
  // Equality after normalising (which strips bracketed release suffixes).
  // startsWith covers a suffix the brackets did not carry, e.g. a trailing
  // " - Single Version"; norm() has already removed the punctuation.
  return got === want || got.startsWith(want) || want.startsWith(got);
};

console.log('\n  ── tolerance sweep ───────────────────────────────');
console.log('  how many extension plays find a partner, per account');
for (const tol of TOLERANCES) {
  // Greedy nearest-first over every candidate pair within tolerance.
  const pairs = [];
  for (let i = 0; i < ext.length; i++) {
    for (let j = 0; j < listens.length; j++) {
      if (!titleMatches(listens[j], ext[i].trackId)) continue;
      const d = Math.abs(ext[i].ts - listens[j].ts);
      if (d <= tol) pairs.push({ i, j, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const usedE = new Set(), usedL = new Set();
  const matchedBy = {};
  const deltas = [];
  for (const p of pairs) {
    if (usedE.has(p.i) || usedL.has(p.j)) continue;
    usedE.add(p.i); usedL.add(p.j);
    const a = ext[p.i].account;
    matchedBy[a] = (matchedBy[a] || 0) + 1;
    deltas.push(ext[p.i].ts - listens[p.j].ts);
  }
  const per = accounts.map(a => {
    const total = ext.filter(e => e.account === a).length;
    return `${label(a)} ${matchedBy[a] || 0}/${total}`;
  }).join(' · ');
  const med = deltas.length
    ? [...deltas].sort((x, y) => x - y)[Math.floor(deltas.length / 2)]
    : null;
  console.log(`  ±${String(tol).padStart(3)}s  matched ${String(usedE.size).padStart(3)}/${ext.length}` +
              `  ${per}${med === null ? '' : `  (median offset ${med > 0 ? '+' : ''}${med}s, extension minus scrobbler)`}`);
}

// ── the repeat case, called out on its own ───────────────────────────
// A fan looping a track is the normal behaviour on this site, and it is the
// one case where a too-wide tolerance does real damage.
console.log('\n  ── repeated tracks in this window ────────────────');
const byIdExt = {}, byIdLb = {};
for (const e of ext) byIdExt[e.trackId] = (byIdExt[e.trackId] || 0) + 1;
for (const l of listens) {
  const hit = Object.keys(byIdExt).find(id => titleMatches(l, id));
  if (hit) byIdLb[hit] = (byIdLb[hit] || 0) + 1;
}
const medOf = (o) => { const v = Object.values(o).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : 0; };
const medExt = medOf(byIdExt), medLb = medOf(byIdLb);
console.log(`  median per track — extension ${medExt} · scrobbler ${medLb}` +
            (medExt && medLb ? `  (the sides differ in completeness by ~${(medExt / medLb).toFixed(1)}×, so compare within a side)` : ''));
const repeats = Object.keys({ ...byIdExt, ...byIdLb })
  .filter(id => (byIdExt[id] || 0) > 1 || (byIdLb[id] || 0) > 1);
if (!repeats.length) console.log('  none — no track played more than once either side.');
for (const id of repeats) {
  const e = byIdExt[id] || 0, l = byIdLb[id] || 0;
  // RATIO AGAINST THE BASELINE, NOT A RAW COMPARISON. The two sides are
  // rarely equally complete — an importer running hours behind leaves every
  // track low on the scrobbler side, and the first version of this labelled
  // all nine "scrobbler recorded fewer (it may suppress an immediate
  // repeat)", asserting a cause that was really just import lag. What is
  // readable through a uniform lag is how a track compares with the OTHERS
  // on its own side: a song played twice per pass should sit at about twice
  // the median there, on both sides, and a side where it does not is the
  // side dropping the repeat.
  const rel = (n, med) => (med ? (n / med).toFixed(1) + '×' : 'n/a');
  const note = `  (extension ${rel(e, medExt)} vs ${rel(l, medLb)} of each side's median — a track played twice a pass should read ~2× on both)`;
  console.log(`  ${id}: extension ${e} · scrobbler ${l}${note}`);
}

console.log('\n  Counts and offsets only. No titles, handles or timestamps were printed.');
