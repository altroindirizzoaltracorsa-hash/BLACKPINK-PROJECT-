/* The "a newer build exists" bar at the top of the popup.
 *
 * Its own file, and a module, for one reason: options.js is a classic script
 * and cannot import, while MV3's CSP forbids an inline <script>. Reusing
 * update-check.js here rather than re-deriving the comparison keeps ONE
 * version-compare in the extension — two copies of that rule is how the popup
 * ends up disagreeing with the badge about whether an update is due.
 */
import { pendingUpdate } from '../update-check.js';

async function render() {
  const bar = document.getElementById('update-bar');
  if (!bar) return;
  const u = await pendingUpdate();
  if (!u) { bar.hidden = true; return; }

  const link = document.getElementById('update-link');
  link.href = u.url;
  link.textContent = 'Get v' + u.latest;
  // Chrome does not reliably navigate from a popup that is closing, so the
  // click opens a real tab and then closes the popup itself.
  link.onclick = (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: u.url });
    window.close();
  };

  document.getElementById('update-text').textContent =
    'Version ' + u.latest + ' is out — you are on ' + u.current + '.';
  bar.hidden = false;
}

render();
// The server's verdict can change while the popup is open (it rides the scrobble
// responses), so keep the bar in step the same way the activity panel refreshes.
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.buUpdate) render();
  });
} catch (e) { /* no storage events — the initial render still stands */ }
