// THE EXTENSION'S VERSION LIVES IN FOUR PLACES AND THEY MUST AGREE.
//
// Run: node .github/scripts/test_extension_version.mjs
//
//   scrobbler-multi/manifest.json        what a fan's browser reports
//   api/ingest-scrobble.js  EXT_LATEST   what the server tells the extension
//   blinks-scrobbler-v<V>-chrome.zip     what /extension actually hands out
//   extension-guide.html                 the link and the number beside it
//
// WHY THIS IS WORTH A TEST. Every disagreement here fails SILENTLY, and three
// of the four fail in the direction of "nobody is told anything":
//
//   server behind manifest  -> no fan is ever notified of any update, which
//                              is the entire point of the feature, and the
//                              only symptom is an absence
//   server ahead of zip     -> every fan is told to update, follows the link,
//                              downloads the build they already run, and is
//                              told again tomorrow
//   guide behind the zip    -> the page offers a version that 404s, or offers
//                              an older one than it claims
//
// None of those throws, logs, or turns a run red on its own. The feature was
// built precisely because an unpacked extension cannot update itself; a
// version mismatch quietly restores the situation it was built to fix.
import { readFile, access } from 'node:fs/promises';
import { createRequire } from 'node:module';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const ok  = (m, d) => console.log(`  ok   ${m}${d ? ` (${d})` : ''}`);
const bad = (m, d) => { fails++; console.log(`  FAIL ${m}${d ? ` (${d})` : ''}`); };

// 1. the manifest — the version a browser actually reports
const manifest = JSON.parse(await readFile(`${ROOT}/scrobbler-multi/manifest.json`, 'utf8'));
const V = manifest.version;
/^\d+\.\d+\.\d+$/.test(V)
  ? ok('manifest version is dotted numeric', V)
  : bad('manifest version is dotted numeric', V);

// 2. the server constant
const ingest = await readFile(`${ROOT}/api/ingest-scrobble.js`, 'utf8');
const m = ingest.match(/const EXT_LATEST = '([^']+)'/);
if (!m) bad('api/ingest-scrobble.js declares EXT_LATEST');
else if (m[1] !== V) bad('EXT_LATEST matches the manifest', `server says ${m[1]}, manifest says ${V}`);
else ok('EXT_LATEST matches the manifest', V);

// The field has to actually be SENT, not merely declared. A constant nothing
// reads is the same as no constant, and reads as working.
/ext:\s*extInfo\(\)/.test(ingest)
  ? ok('the ingest response carries ext: extInfo()')
  : bad('the ingest response carries ext: extInfo()', 'EXT_LATEST is declared but never sent');

// 3. the published zip, named for that version and holding that manifest
const zip = `blinks-scrobbler-v${V}-chrome.zip`;
let haveZip = true;
try { await access(`${ROOT}/${zip}`); ok(`${zip} is in the repo`); }
catch { haveZip = false; bad(`${zip} is in the repo`, 'the guide links a file that is not there'); }

if (haveZip) {
  // Read the zip's own manifest: a file NAMED for a version can still hold a
  // different one if it was rebuilt without re-zipping, which is the mistake
  // this catches.
  const require = createRequire(import.meta.url);
  const { execFileSync } = require('node:child_process');
  try {
    const out = execFileSync('unzip', ['-p', `${ROOT}/${zip}`, 'manifest.json'], { encoding: 'utf8' });
    const zv = JSON.parse(out).version;
    zv === V ? ok('the zip holds that same version', zv)
             : bad('the zip holds that same version', `zip manifest says ${zv}, repo manifest says ${V}`);
  } catch (e) {
    bad('the zip holds a readable manifest.json at its root', String(e.message).slice(0, 80));
  }
  // Load unpacked needs manifest.json at the TOP of the chosen folder. A zip
  // that nests everything one level down installs as nothing, with a browser
  // error the fan has to interpret.
  try {
    const names = execFileSync('unzip', ['-Z1', `${ROOT}/${zip}`], { encoding: 'utf8' }).split('\n');
    names.includes('manifest.json')
      ? ok('manifest.json sits at the zip root', 'Load unpacked works on the unzipped folder')
      : bad('manifest.json sits at the zip root', 'it is nested — Load unpacked would reject the folder');
    // The update check must be IN the thing we hand out, or the whole feature
    // ships disabled.
    for (const f of ['src/update-check.js', 'src/options/update-bar.js']) {
      names.includes(f) ? ok(`  ${f} is in the zip`)
                        : bad(`  ${f} is in the zip`, 'the update check would not ship');
    }
  } catch (e) { bad('the zip is listable', String(e.message).slice(0, 80)); }
}

// 4. the guide: links that exact file and shows that exact number
const guide = await readFile(`${ROOT}/extension-guide.html`, 'utf8');
guide.includes(`href="/${zip}"`)
  ? ok('extension-guide.html links the current zip')
  : bad('extension-guide.html links the current zip', `expected href="/${zip}"`);
guide.includes(V)
  ? ok('extension-guide.html names the current version', V)
  : bad('extension-guide.html names the current version', V);
// And must not still be advertising an older build anywhere.
const stale = [...guide.matchAll(/\b(\d+\.\d+\.\d+)\b/g)].map(x => x[1]).filter(x => x !== V);
stale.length ? bad('no older version numbers left in the guide', [...new Set(stale)].join(', '))
             : ok('no older version numbers left in the guide');

// 5. the route exists, or /extension is a 404 again
const vercel = JSON.parse(await readFile(`${ROOT}/vercel.json`, 'utf8'));
(vercel.rewrites || []).some(r => r.source === '/extension' && r.destination === '/extension-guide.html')
  ? ok('/extension is routed to the guide')
  : bad('/extension is routed to the guide', 'the download page would 404');

// ── 6. THE RUNTIME RULE, driven against a stubbed chrome API ──────────────
//
// Everything above checks that four numbers agree. This checks the thing that
// actually runs in a fan's browser, because the two failure modes here are
// both invisible: a compare that ranks 1.5.10 below 1.5.9 (string ordering)
// would stop notifying exactly when the numbers get interesting, and a badge
// that is never cleared would nag a fan who has already updated, for ever.
{
  const store = {};
  let badge = null;
  globalThis.chrome = {
    runtime: { getManifest: () => ({ version: '1.5.5' }) },
    action: {
      setBadgeText: async ({ text }) => { badge = text; },
      setBadgeBackgroundColor: async () => {},
    },
    storage: { local: {
      set: async (o) => Object.assign(store, o),
      get: async (k) => (k in store ? { [k]: store[k] } : {}),
      remove: async (k) => { delete store[k]; },
    } },
  };
  const { compareVersions, noteServerVersion, pendingUpdate } =
    await import('../../scrobbler-multi/src/update-check.js');

  compareVersions('1.5.10', '1.5.9') > 0
    ? ok('1.5.10 is newer than 1.5.9', 'numeric, not string, ordering')
    : bad('1.5.10 is newer than 1.5.9', 'string compare would rank it lower');
  compareVersions('1.5.5', '1.5.5') === 0 ? ok('equal versions compare equal')
                                          : bad('equal versions compare equal');
  compareVersions('1.6', '1.5.9') > 0 ? ok('a shorter newer version still wins', '1.6 > 1.5.9')
                                      : bad('a shorter newer version still wins');

  await noteServerVersion({ ext: { latest: '1.5.6', url: 'https://x/e' } });
  badge === '\u2191' ? ok('a newer server version badges the icon')
                     : bad('a newer server version badges the icon', `badge=${JSON.stringify(badge)}`);
  (await pendingUpdate())?.latest === '1.5.6'
    ? ok('the popup is told which version to offer')
    : bad('the popup is told which version to offer');

  // Same version: the badge must go away, or it outlives its reason.
  await noteServerVersion({ ext: { latest: '1.5.5' } });
  badge === '' ? ok('matching versions clear the badge')
               : bad('matching versions clear the badge', `badge=${JSON.stringify(badge)}`);
  (await pendingUpdate()) === null ? ok('and clear the popup bar')
                                   : bad('and clear the popup bar');

  // A server that says nothing has NO OPINION. Treating silence as "up to
  // date" would let one malformed response cancel a real pending update.
  await noteServerVersion({ ext: { latest: '1.5.7' } });
  await noteServerVersion({ ok: true });
  (await pendingUpdate())?.latest === '1.5.7'
    ? ok('a response with no ext field leaves a pending update alone')
    : bad('a response with no ext field leaves a pending update alone');
}

console.log(fails ? `\n${fails} failure(s)` : '\nall good');
process.exit(fails ? 1 : 0);
