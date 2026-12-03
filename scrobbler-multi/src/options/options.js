const $ = (sel, root = document) => root.querySelector(sel);

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

let toastTimer;
function toast(text, isErr = false) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('err', isErr);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

// ---------- blinksunited connection ----------

let currentSettings = null;

function loadSettings(settings) {
  const b = settings.blinks || {};
  $('#blinks-enabled').checked = !!b.enabled;
  $('#blinks-token').value = b.token || '';
  $('#blinks-site').value = b.site || '';
  const status = $('#blinks-status');
  const linked = !!(b.enabled && b.token);
  status.textContent = linked ? 'connected' : 'not connected';
  status.classList.toggle('on', linked);
}

$('#connect-blinks').addEventListener('click', () => {
  const site = ($('#blinks-site').value.trim() || 'https://blinksunited.com').replace(/\/$/, '');
  chrome.tabs.create({ url: `${site}/extension-link.html` });
  toast('Log in on the page that opened — it links automatically.');
});

$('#save-blinks').addEventListener('click', async () => {
  const res = await send({
    type: 'saveBlinks',
    enabled: $('#blinks-enabled').checked,
    token: $('#blinks-token').value.trim(),
    site: $('#blinks-site').value.trim(),
  });
  if (!res || !res.ok) { toast('Save failed.', true); return; }
  const c = res.check || {};
  if (c.valid === true) toast(`blinksunited connected${c.profile ? ` as ${c.profile}` : ''}.`);
  else if (c.valid === false) toast(c.error || 'Saved, but the token/site check failed.', true);
  else toast('Saved.');
  refresh();
});

// Toggling "On" without re-logging in: keep the stored token/site, flip enabled.
$('#blinks-enabled').addEventListener('change', async () => {
  await send({
    type: 'saveBlinks',
    enabled: $('#blinks-enabled').checked,
    token: $('#blinks-token').value.trim(),
    site: $('#blinks-site').value.trim(),
  });
  refresh();
});

// When the link page saves the token via the content script, reflect it live.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) refresh();
});

// ---------- live "blinks streaming now" ----------

async function renderLive() {
  const el = $('#live-blinks');
  try {
    const site = ((currentSettings && currentSettings.blinks && currentSettings.blinks.site) || 'https://blinksunited.com').replace(/\/$/, '');
    const res = await fetch(`${site}/api/ingest-scrobble?live=1`, { cache: 'no-store' });
    const d = await res.json().catch(() => ({}));
    const n = typeof d.liveBlinks === 'number' ? d.liveBlinks : null;
    if (n == null) { el.hidden = true; return; }
    $('#live-blinks-num').textContent = n;
    $('#live-blinks-label').textContent = n === 1 ? 'blink streaming now' : 'blinks streaming now';
    el.hidden = false;
  } catch (e) { el.hidden = true; }
}

// ---------- per-profile (Spotify accounts) ----------

function renderProfile(profile) {
  const node = $('#profile-tpl').content.firstElementChild.cloneNode(true);

  const enabled = $('.p-enabled', node);
  enabled.checked = profile.enabled !== false;
  enabled.addEventListener('change', () =>
    send({ type: 'toggleProfile', profileId: profile.id, enabled: enabled.checked }));

  $('.p-label', node).textContent = profile.label || profile.id;

  $('.p-remove', node).addEventListener('click', async () => {
    await send({ type: 'removeProfile', profileId: profile.id });
    refresh();
  });

  return node;
}

async function refresh() {
  const { settings, profiles } = await send({ type: 'getState' });
  currentSettings = settings;
  loadSettings(settings);
  renderLive();

  const list = $('#profiles');
  list.innerHTML = '';
  const entries = Object.values(profiles);
  $('#empty').classList.toggle('hidden', entries.length > 0);
  for (const p of entries) list.appendChild(renderProfile(p));
}

// ---------- scrobble activity (live) ----------

function fmtTime(ms) {
  try { return new Date(ms).toLocaleTimeString(); } catch (e) { return ''; }
}

// Which account the activity panel is filtered to ('__all__' = every account).
let selectedAccount = '__all__';

async function renderStats() {
  const stats = await send({ type: 'getStats' }) || { total: 0, counts: {}, history: [] };
  const countsMap = stats.counts || {};
  const history = stats.history || [];
  $('#stat-total').textContent = stats.total || 0;

  // If the selected account disappeared (e.g. stats cleared), fall back to All.
  if (selectedAccount !== '__all__' && !countsMap[selectedAccount]) selectedAccount = '__all__';

  const entries = Object.entries(countsMap).sort((a, b) => b[1].count - a[1].count);

  // ---- account chips act as filters ----
  const counts = $('#stat-counts');
  counts.innerHTML = '';
  const mkChip = (id, label, count) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'stat-chip' + (selectedAccount === id ? ' sel' : '');
    chip.innerHTML = `<span>${escapeHtml(label)}</span><b>${count}</b>`;
    chip.addEventListener('click', () => { selectedAccount = id; renderStats(); });
    counts.appendChild(chip);
  };
  mkChip('__all__', 'All', stats.total || 0);
  for (const [id, c] of entries) mkChip(id, c.label, c.count);

  // ---- per-track breakdown for the current selection ----
  const bd = $('#stat-breakdown');
  bd.innerHTML = '';
  const relevant = selectedAccount === '__all__'
    ? entries.map((e) => e[1])
    : [countsMap[selectedAccount]].filter(Boolean);
  const trackTotals = {};
  for (const c of relevant) {
    for (const [key, tr] of Object.entries(c.tracks || {})) {
      const cur = trackTotals[key] || { title: tr.title, artist: tr.artist, count: 0 };
      cur.count += tr.count;
      trackTotals[key] = cur;
    }
  }
  const trackEntries = Object.values(trackTotals).sort((a, b) => b.count - a.count);
  if (trackEntries.length) {
    const head = document.createElement('div');
    head.className = 'bd-head';
    head.textContent = selectedAccount === '__all__'
      ? 'Per track — all accounts'
      : `Per track — ${countsMap[selectedAccount].label}`;
    bd.appendChild(head);
    for (const tr of trackEntries) {
      const row = document.createElement('div');
      row.className = 'bd-row';
      row.innerHTML = `<span class="bd-title">${escapeHtml(tr.title)} • ${escapeHtml(tr.artist)}</span>`
        + `<b>${tr.count}</b>`;
      bd.appendChild(row);
    }
  }

  // ---- chronological history, filtered to the selection ----
  const hist = $('#stat-history');
  hist.innerHTML = '';
  const shown = selectedAccount === '__all__'
    ? history
    : history.filter((h) => h.accountId === selectedAccount);
  $('#stat-empty').classList.toggle('hidden', shown.length > 0);
  for (const h of shown) {
    const el = document.createElement('div');
    el.className = 'hist';
    const at = h.played != null ? ` at ${h.played}s` : '';
    const to = h.pct != null ? ` to ${h.pct}%` : '';
    el.innerHTML = `<div class="hist-line1"><span class="hist-n">[${h.n}]</span> `
      + `<span class="hist-verb">Scrobbled</span>${at}${to}</div>`
      + `<div class="hist-track">${escapeHtml(h.title)} • ${escapeHtml(h.artist)}</div>`
      + `<div class="hist-meta">${escapeHtml(h.account)} · ${fmtTime(h.t)}</div>`;
    hist.appendChild(el);
  }
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

$('#clear-stats').addEventListener('click', async () => {
  await send({ type: 'clearStats' });
  renderStats();
});

$('#refresh').addEventListener('click', refresh);
refresh();
renderStats();
// Keep the activity panel and the live "streaming now" pulse fresh while open.
setInterval(renderStats, 3000);
setInterval(renderLive, 20000);
