/*
 * What order does ListenBrainz return listens, and what do min_ts / max_ts do?
 *
 * Read-only. Public account only; prints epoch integers and counts and nothing
 * else -- never a title, an artist, or one of our fans' handles. The question
 * is about the endpoint, not about anybody's listening.
 *
 * IN A FILE RATHER THAN INLINE IN THE WORKFLOW. It started as a `node -e '...'`
 * in shell single quotes, and the word "account's" closed the string: bash
 * died with `syntax error near unexpected token '('` and the probe never ran.
 * A script with apostrophes in its prose cannot live inside single quotes.
 */
const U = process.env.LB_USER || "rob";
const N = Number(process.env.LB_COUNT || 5);
const B = `https://api.listenbrainz.org/1/user/${encodeURIComponent(U)}/listens`;
const get = async (params) => {
  const qs = new URLSearchParams({ count: String(N), ...params });
  const r = await fetch(`${B}?${qs}`, { headers: { Accept: "application/json" } });
  if (!r.ok) return { err: `HTTP ${r.status}` };
  const d = await r.json();
  const ls = d?.payload?.listens || [];
  return { n: ls.length, ts: ls.map(l => l.listened_at),
           count: d?.payload?.count, latest: d?.payload?.latest_listen_ts,
           oldest: d?.payload?.oldest_listen_ts };
};
const show = (label, r) => {
  if (r.err) { console.log(`${label}: ${r.err}`); return; }
  const asc = r.ts.length > 1 && r.ts.every((v, i) => i === 0 || v >= r.ts[i - 1]);
  const desc = r.ts.length > 1 && r.ts.every((v, i) => i === 0 || v <= r.ts[i - 1]);
  console.log(`${label}: n=${r.n} order=${asc ? "ASCENDING (oldest first)" : desc ? "descending (newest first)" : "neither"}`);
  console.log(`    ts: ${r.ts.join(" ")}`);
};

// THE WINDOW IS DERIVED FROM THE ACCOUNT, not pinned to the backfill is.
// The first run of this probe asked about 30 June -> 31 December and got
// n=0 from every bounded call -- because that account last listened in
// February, so every "min_ts" section was measuring an empty range and
// could not tell a working bound from a broken one. An empty answer that
// reads like a finding is this repo's most-repeated failure.
const probe = await (await fetch(`${B}?count=1`, { headers: { Accept: "application/json" } })).json();
const newest = probe?.payload?.listens?.[0]?.listened_at;
if (!Number.isFinite(newest)) {
  console.log(`::error::${U} has no listens at all; nothing to measure.`);
  process.exit(1);
}
const TO   = newest + 1;
const FROM = newest - 30 * 86400;
console.log(`derived from the account OWN newest listen (${newest}); 30-day window`);
console.log(`user=${U} count=${N} window=${FROM}..${TO}`);
console.log("");
console.log("=== 1. what the four bound combinations return ===");
show("no bounds        ", await get({}));
show("min_ts only      ", await get({ min_ts: FROM }));
show("max_ts only      ", await get({ max_ts: TO - 1 }));
show("BOTH min and max ", await get({ min_ts: FROM, max_ts: TO - 1 }));

console.log("");
console.log("=== 2. the walk the backfill actually performs ===");
console.log("    (min_ts pinned, max_ts moved to the LAST item of the page minus one)");
let maxTs = TO - 1;
for (let i = 1; i <= 4; i++) {
  const r = await get({ min_ts: FROM, max_ts: maxTs });
  if (r.err) { console.log(`  page ${i}: ${r.err}`); break; }
  console.log(`  page ${i}: asked max_ts=${maxTs}  got n=${r.n}  first=${r.ts[0] ?? "-"}  last=${r.ts[r.ts.length - 1] ?? "-"}`);
  if (!r.n) { console.log("    EMPTY -> this is where the walk stops"); break; }
  maxTs = r.ts[r.ts.length - 1] - 1;
}

console.log("");
console.log("=== 3. the same walk with the cursor from the MINIMUM timestamp ===");
console.log("    (what the walk should do if the response is ascending)");
let mx = TO - 1;
for (let i = 1; i <= 4; i++) {
  const r = await get({ min_ts: FROM, max_ts: mx });
  if (r.err) { console.log(`  page ${i}: ${r.err}`); break; }
  const lo = Math.min(...r.ts);
  console.log(`  page ${i}: asked max_ts=${mx}  got n=${r.n}  min=${Number.isFinite(lo) ? lo : "-"}`);
  if (!r.n) break;
  mx = lo - 1;
}

console.log("");
console.log("=== 4. max_ts ALONE, walked back (no min_ts at all) ===");
let m2 = TO - 1;
for (let i = 1; i <= 4; i++) {
  const r = await get({ max_ts: m2 });
  if (r.err) { console.log(`  page ${i}: ${r.err}`); break; }
  console.log(`  page ${i}: asked max_ts=${m2}  got n=${r.n}  first=${r.ts[0] ?? "-"}  last=${r.ts[r.ts.length - 1] ?? "-"}`);
  if (!r.n) break;
  m2 = Math.min(...r.ts) - 1;
}
console.log("");
console.log("done.");
