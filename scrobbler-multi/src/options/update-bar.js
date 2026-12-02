/* The "a newer build exists" bar at the top of the popup.
 *
 * Its own file, and a module, for one reason: options.js is a classic script
 * and cannot import, while MV3's CSP forbids an inline <script>. Reusing
 * update-check.js here rather than re-deriving the comparison keeps ONE
 * version-compare in the extension — two copies of that rule is how the popup
 * ends up disagreeing with the badge about whether an update is due.
 */
import { pendingUpdate } from '../update-check.js';

(async () => {
  const u = await pendingUpdate();
  if (!u) return;

  const bar = document.getElementById('update-bar');
  if (!bar) return;

  const link = document.getElementById('update-link');
  link.href = u.url;
  link.textContent = 'Get v' + u.latest;
  // Chrome does not reliably navigate from a popup that is closing, so the
  // click opens a real tab and then closes the popup itself.
  link.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: u.url });
    window.close();
  });

  document.getElementById('update-text').textContent =
    'Version ' + u.latest + ' is out — you are on ' + u.current + '.';
  bar.hidden = false;
})();
