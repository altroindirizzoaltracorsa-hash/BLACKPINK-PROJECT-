/**
 * Read-only diagnostic: did a specific SessionBox Spotify account's plays reach
 * blinksunited? Queries extension_scrobbles by spotify_account (case-insensitive)
 * since a given UTC instant, and prints the per-track_id counts, the time span
 * covered, and the most recent rows.
 *
 * The extension's own popup keeps only a shared 400-event history across ALL
 * accounts, so a quiet account drops out of it in minutes at release-week
 * traffic and reads "No scrobbles yet" even though its plays were stored. This
 * answers the real question — are the rows in the table — which the popup can't.
 *
 * Read-only: SELECT only, no writes. Safe to remove once it's been run.
 *
 * Usage: ACCOUNT=jisooflower SINCE=2026-12-28 node probe-account-scrobbles.mjs
 */

const SUPABASE_URL  = process.env.SUPABASE_URL;
const SERVICE_KEY   = process.env.SUPABASE_SERVICE_KEY;
const ACCOUNT       = (process.env.ACCOUNT || '').trim();
const SINCE         = (process.env.SINCE || '').trim();   // ISO date or datetime (UTC)

async function main() {
  if (!SUPABASE_URL || !SERVICE_KEY) { console.error('SUPABASE_URL / SUPABASE_SERVICE_KEY not set'); process.exit(1); }
  if (!ACCOUNT) { console.error('ACCOUNT not set'); process.exit(1); }
  const since = SINCE || new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);

  const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };
  const q = `${SUPABASE_URL}/rest/v1/extension_scrobbles`
    + `?select=spotify_account,track_id,artist,title,listened_at`
    + `&spotify_account=ilike.${encodeURIComponent(ACCOUNT)}`
    + `&listened_at=gte.${encodeURIComponent(since)}`
    + `&order=listened_at.desc&limit=5000`;

  const r = await fetch(q, { headers });
  if (!r.ok) { console.error(`extension_scrobbles query failed: HTTP ${r.status} ${await r.text()}`); process.exit(1); }
  const rows = await r.json();

  console.log(`=== extension_scrobbles for spotify_account ILIKE "${ACCOUNT}" since ${since} (UTC) ===`);
  console.log(`rows: ${rows.length}`);
  if (!rows.length) {
    // Distinguish "this account never reached the server" from "name differs":
    // show which account names ARE present recently, so a label mismatch is obvious.
    const sr = await fetch(
      `${SUPABASE_URL}/rest/v1/extension_scrobbles?select=spotify_account&listened_at=gte.${encodeURIComponent(since)}&order=listened_at.desc&limit=4000`,
      { headers });
    if (sr.ok) {
      const all = await sr.json();
      const names = {};
      for (const x of all) names[x.spotify_account || '(blank)'] = (names[x.spotify_account || '(blank)'] || 0) + 1;
      const top = Object.entries(names).sort((a, b) => b[1] - a[1]);
      console.log(`\nNo rows for that account. Distinct spotify_account values seen since ${since} (${top.length} accounts):`);
      for (const [n, c] of top) console.log(`  ${c.toString().padStart(5)}  ${n}`);
    }
    return;
  }

  const times = rows.map(r => r.listened_at).sort();
  console.log(`earliest: ${times[0]}`);
  console.log(`latest:   ${times[times.length - 1]}`);

  const byTrack = {};
  for (const x of rows) byTrack[x.track_id] = (byTrack[x.track_id] || 0) + 1;
  console.log(`\nper track_id:`);
  for (const [t, c] of Object.entries(byTrack).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${c.toString().padStart(5)}  ${t}`);
  }

  console.log(`\nmost recent 30 rows (listened_at · track_id · artist — title):`);
  for (const x of rows.slice(0, 30)) {
    console.log(`  ${x.listened_at}  ${String(x.track_id).padEnd(12)}  ${x.artist} — ${x.title}`);
  }

  // The user's Stats-for-Spotify evidence named three tonight plays; surface any
  // row near those so "did THIS play land" is answerable at a glance.
  console.log(`\nrows mentioning JUMP / SO HOT / Pink Venom tonight:`);
  const hits = rows.filter(x => /jump|so hot|pink venom/i.test(`${x.title}`));
  for (const x of hits.slice(0, 40)) console.log(`  ${x.listened_at}  ${x.track_id}  ${x.title}`);
  if (!hits.length) console.log('  (none in title — note SO HOT remix / Pink Venom bucket as bp_group, and matchTrack normalizes titles)');
}

main().catch(e => { console.error(e); process.exit(1); });
