const $ = (sel, root = document) => root.querySelector(sel);

function send(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        // Touch lastError so a dropped response (service worker restarting) doesn't
        // spam the console; resolve undefined and let callers keep their current UI.
        void chrome.runtime.lastError;
        resolve(r);
      });
    } catch (e) { resolve(undefined); }
  });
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

// Base URL of the blinksunited site, for the live "streaming now" fetch.
let liveSite = 'https://blinksunited.com';

// ---------- settings ----------

function loadSettings(settings) {
  const b = settings.blinks || {};
  liveSite = b.site || liveSite;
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

// When the link page saves the token via the content script, reflect it live.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) refresh();
});

// ---------- Spotify account rows ----------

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
  loadSettings(settings);

  const list = $('#profiles');
  list.innerHTML = '';
  const entries = Object.values(profiles);
  $('#empty').classList.toggle('hidden', entries.length > 0);
  for (const p of entries) list.appendChild(renderProfile(p));
}

// ---------- live "blinks streaming now" ----------

async function renderLive() {
  let data = null;
  try {
    const site = (liveSite || 'https://blinksunited.com').replace(/\/$/, '');
    const res = await fetch(`${site}/api/ingest-scrobble?live=1`, { cache: 'no-store' });
    data = await res.json();
  } catch (e) { data = null; }
  if (!data) return; // leave whatever's on screen (offline / worker restarting)

  const n = typeof data.liveBlinks === 'number' ? data.liveBlinks : 0;
  $('#live-count').textContent = n;

  // Names are optional — the server adds `liveStreamers` only once deployed. Until
  // then we still show the count; the list just stays empty.
  const streamers = Array.isArray(data.liveStreamers) ? data.liveStreamers : [];
  const who = $('#live-who');
  who.innerHTML = '';
  for (const s of streamers) {
    const name = typeof s === 'string' ? s : (s && (s.name || s.handle)) || '';
    if (!name) continue;
    const chip = document.createElement('span');
    chip.className = 'who-chip';
    chip.textContent = name;
    who.appendChild(chip);
  }
  $('#live-empty').classList.toggle('hidden', n > 0);
}

// ---------- scrobble activity (live) ----------

function fmtTime(ms) {
  try { return new Date(ms).toLocaleTimeString(); } catch (e) { return ''; }
}

// UTC wall-clock (HH:MM), shown next to local time so the UTC day divider's
// grouping is unambiguous even in the hour where local and UTC days differ.
function fmtTimeUTC(ms) {
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
    }) + ' UTC';
  } catch (e) {
    return new Date(ms).toISOString().slice(11, 16) + ' UTC';
  }
}

// The scrobbling day is the UTC day (00:00 UTC) — the same boundary blinksunited
// counts by — so these dividers line up with the leaderboard/goal instead of
// drifting by timezone. Row times stay in local time; the divider is labelled UTC
// so the two don't look contradictory in the hour around midnight.
function utcDayKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
}
function utcDayLabel(ms) {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
    }) + ' · UTC';
  } catch (e) {
    return new Date(ms).toISOString().slice(0, 10) + ' · UTC';
  }
}

// Which account the activity panel is filtered to ('__all__' = every account).
let selectedAccount = '__all__';

// One-line description of an account's live state (for the status line).
function describeStatus(s) {
  const mmss = (x) => `${Math.floor((x || 0) / 60)}:${String(Math.floor((x || 0) % 60)).padStart(2, '0')}`;
  const pos = s.dur ? `${mmss(s.pos)} / ${mmss(s.dur)}` : mmss(s.pos);
  const track = s.track ? s.track : '—';
  if (s.state === 'playing')   return `▶ Now playing — ${track} · ${pos}`;
  if (s.state === 'completed') return `✓ Playlist finished${s.playlist ? ` (“${s.playlist}”)` : ''} — idle (won't restart on its own)`;
  if (s.state === 'stopped')   return `⏸ Stopped — ${track} · ${pos} · extension will reload & resume shortly`;
  return '· Idle';
}

async function renderStats() {
  const stats = await send({ type: 'getStats' });
  // Background momentarily unavailable (MV3 service worker restarting, or a tab
  // reload causing a burst) → keep whatever is on screen instead of blanking the
  // list to "No scrobbles yet". It repopulates on the next 3s tick.
  if (!stats || typeof stats !== 'object') return;
  const countsMap = stats.counts || {};
  const history = stats.history || [];
  $('#stat-total').textContent = stats.total || 0;

  // If the selected account disappeared (e.g. stats cleared), fall back to All.
  if (selectedAccount !== '__all__' && !countsMap[selectedAccount]) selectedAccount = '__all__';

  const entries = Object.entries(countsMap).sort((a, b) => b[1].count - a[1].count);
  const states = stats.states || {};
  const completedPlaylists = stats.completedPlaylists || {};

  // ---- account chips act as filters ----
  const counts = $('#stat-counts');
  counts.innerHTML = '';
  const mkChip = (id, label, count) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    // State marker: ▶ playing · ✓ playlist finished (idle) · ⏸ stopped (not
    // restarting on its own). Hover for detail.
    const st = states[id];
    const mark = st === 'completed' ? '✓' : st === 'playing' ? '▶' : st === 'stopped' ? '⏸' : '';
    const cls = st === 'completed' ? 'done' : st === 'playing' ? 'playing' : st === 'stopped' ? 'stopped' : '';
    chip.className = 'stat-chip' + (selectedAccount === id ? ' sel' : '') + (cls ? ' ' + cls : '');
    if (st === 'completed') {
      const pl = completedPlaylists[id];
      chip.title = pl ? `Playlist completed — “${pl}”. Idle (not restarting).` : 'Playlist completed — idle (not restarting).';
    } else if (st === 'stopped') {
      chip.title = 'Stopped mid-track — the extension will reload & resume it shortly. Click to see where.';
    } else if (st === 'playing') {
      chip.title = 'Playing now.';
    }
    chip.innerHTML = `<span>${escapeHtml(label)}</span><b>${count}</b>${mark ? `<i class="chip-mark" aria-hidden="true">${mark}</i>` : ''}`;
    chip.addEventListener('click', () => { selectedAccount = id; renderStats(); });
    counts.appendChild(chip);
  };
  mkChip('__all__', 'All', stats.total || 0);
  for (const [id, c] of entries) mkChip(id, c.label, c.count);

  // ---- per-track breakdown for the current selection ----
  const bd = $('#stat-breakdown');
  bd.innerHTML = '';

  // Live status for the selected account: is it playing, did its playlist finish
  // (idle), or did it stop somewhere and not restart — and exactly where.
  const statusMap = stats.status || {};
  if (selectedAccount !== '__all__' && statusMap[selectedAccount]) {
    const s = statusMap[selectedAccount];
    const line = document.createElement('div');
    line.className = 'bd-status st-' + s.state;
    line.textContent = describeStatus(s);
    bd.appendChild(line);
  }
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
  let lastDay = null;
  for (const h of shown) {
    // Insert a date divider whenever the UTC day changes (history is newest-first).
    const day = utcDayKey(h.t);
    if (day !== lastDay) {
      const divider = document.createElement('div');
      divider.className = 'hist-day';
      divider.textContent = utcDayLabel(h.t);
      hist.appendChild(divider);
      lastDay = day;
    }
    const el = document.createElement('div');
    el.className = 'hist';
    const at = h.played != null ? ` at ${h.played}s` : '';
    const to = h.pct != null ? ` to ${h.pct}%` : '';
    el.innerHTML = `<div class="hist-line1"><span class="hist-n">[${h.n}]</span> `
      + `<span class="hist-verb">Scrobbled</span>${at}${to}</div>`
      + `<div class="hist-track">${escapeHtml(h.title)} • ${escapeHtml(h.artist)}</div>`
      + `<div class="hist-meta">${escapeHtml(h.account)} · ${fmtTime(h.t)} · ${fmtTimeUTC(h.t)}</div>`;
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
renderLive();
// Keep the activity panel + live count fresh while the popup is open.
setInterval(renderStats, 3000);
setInterval(renderLive, 15000);
