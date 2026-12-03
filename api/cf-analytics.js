// ── CLOUDFLARE WEB ANALYTICS, READ BACK INTO OUR OWN ADMIN PANEL ───────────
//
// Cloudflare collects the same things our Redis counter does — visitors, top
// pages, referrers, countries — and collects them for free. This reads them
// out of Cloudflare's GraphQL API so the admin panel keeps working after the
// Redis counter is removed, instead of sending an admin off to a separate
// dashboard.
//
// IT ANSWERS IN EXACTLY THE SHAPE `?visit=stats` ANSWERS IN
// ({ ok, days:[{day,visitors}], total, pages, referrers, countries }), which
// is the whole point: the tile's chart, bars and labels are unchanged and
// only the URL moves. A second shape would have meant a second renderer, and
// then two renderers drifting.
//
// COSTS NOTHING, AND THAT IS WHY IT EXISTS. No Redis: no PFADD, no HINCRBY,
// no key to expire. Cloudflare's API is free and this is read by hand by one
// admin. The in-process memo below exists to survive someone leaning on
// Refresh, not to save money there is none of.
//
// ── THE UNIT IS NOT THE SAME AS OURS, AND THE DIFFERENCE IS NOT SMALL ──────
// Our counter counts UNIQUE BROWSERS per UTC day (a HyperLogLog of visitor
// ids). Cloudflare's `visits` counts ARRIVALS — a page view whose referrer is
// not this site — so one person who opens the site in the morning and again
// after lunch is 1 for us and 2 for Cloudflare, while a person who never
// leaves the tab is 1 for both. Neither is wrong; they answer different
// questions. So:
//   · do NOT present one as a correction of the other,
//   · do NOT expect the week-long comparison to produce a single clean ratio,
//   · `pageViews` is carried alongside precisely so the comparison can be
//     made on more than one axis.
// The ad-blocker gap runs the other way (Cloudflare's beacon is fetched from
// static.cloudflareinsights.com, which uBlock Origin, Brave and AdGuard block
// by default; our ping was same-origin and was not), so the two effects push
// in OPPOSITE directions and a raw ratio hides both.
//
// ── WHAT IS VERIFIED AND WHAT IS NOT ───────────────────────────────────────
// Written before any Cloudflare API token existed, so the GraphQL dimension
// names below (`requestPath`, `refererHost`, `countryName`) come from
// Cloudflare's documented RUM schema and have NOT been exercised against a
// live account. If one is wrong the API says so precisely, and this handler
// passes those messages through verbatim rather than flattening them to
// "failed" — see `errors` in the payload. `?fields=1` asks the API itself
// which dimensions the dataset has, which settles any such question in one
// call instead of by guessing again.
//
// Day boundary is UTC, like everything else on this site. Cloudflare's `date`
// dimension is already a UTC date, so there is no conversion to get wrong —
// and no named timezone appears anywhere in this file, deliberately.

const GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql';
const DATASET = 'rumPageloadEventsAdaptiveGroups';
// The only host whose page views are real audience. Overridable, because a
// domain change should not need a code change.
const SITE_HOST = process.env.CF_SITE_HOST || 'www.blinksunited.com';

const dayKeyUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

// One query, four aggregations. Separate round trips would be four times the
// latency for no benefit — the API takes aliases over the same dataset.
// THE FILTER IS INLINED, NOT A TYPED VARIABLE, AND THAT IS DELIBERATE.
// A `$filter: <name>!` declaration has to name the input type exactly, and
// the name is not what it looks like: the dataset is
// `rumPageloadEventsAdaptiveGroups` but its types carry an `Account` prefix
// (`AccountRumPageloadEventsAdaptiveGroupsDimensions`, confirmed by walking
// the schema). The first version declared the unprefixed name and would
// have been rejected outright. An inline literal names no type at all, so
// there is nothing left to get wrong — and the values are ours (a hex site
// tag and two ISO timestamps), never user input.
// ── A LONG RANGE IS ASKED FOR IN SHORT PIECES ─────────────────────────────
// Cloudflare samples this dataset by how much it is asked for, measured on
// one day's data: 2 days and 7 days both come back sampleInterval 1 reading
// 86 visits, while 30 days reads 50 and every figure is a multiple of ten.
// So a month of history does not have to be an estimate — it is thirty days
// that each fit inside an unsampled window. Chunk the range, ask for every
// chunk as its own alias in the SAME request, and add them up: one HTTP
// call, exact figures, and no storage of our own.
const CHUNK_DAYS = 7;

function dayChunks(start, end, span = CHUNK_DAYS) {
  const a = Date.parse(start), b = Date.parse(end);
  const out = [];
  for (let from = a; from < b; from += span * 86400000) {
    const to = Math.min(from + span * 86400000 - 1, b);
    out.push({ start: new Date(from).toISOString(), end: new Date(to).toISOString() });
  }
  return out.length ? out : [{ start, end }];
}

function buildQuery({ siteTag, start, end, host = SITE_HOST, limit = 25, span = CHUNK_DAYS } = {}) {
  if (siteTag && !/^[A-Za-z0-9_-]{1,64}$/.test(siteTag)) throw new Error('bad siteTag');
  if (host && !/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new Error('bad host');
  // ONLY THE LIVE SITE. The same beacon ships in every Vercel preview
  // deployment and in anything served from localhost, and they all report
  // under this site tag: the first live read found `127.0.0.1` and nine
  // `blackpink-project-*.vercel.app` hosts inside a 218-page-view day.
  // Counting our own development traffic as audience is not a rounding
  // error — on a quiet day it is most of the figure.
  const chunks = dayChunks(start, end, span);
  const body = chunks.map((c, i) => {
    const f = `filter: { siteTag: "${siteTag}", requestHost: "${host}", `
            + `datetime_geq: "${c.start}", datetime_leq: "${c.end}" }`;
    const grp = (alias, dim) => `
      ${alias}_${i}: ${DATASET}(${f}, limit: ${limit}, orderBy: [count_DESC]) {
        count
        dimensions { ${dim} }
      }`;
    return `
      daily_${i}: ${DATASET}(${f}, limit: 1000, orderBy: [date_ASC]) {
        count
        sum { visits }
        avg { sampleInterval }
        dimensions { date }
      }${grp('pages', 'requestPath')}${grp('referrers', 'refererHost')}${grp('countries', 'countryName')}`;
  }).join('');

  return `query BUVisitors($accountTag: String!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {${body}
    }
  }
}`;
}

// Which site are we? `siteTag` is itself a dimension of the dataset, so the
// question can be asked of the analytics API we already have permission for,
// instead of the REST site listing — which answered 403 (Cloudflare error
// 10000) under a token carrying Account Analytics: Read, and needs a
// permission their own docs do not agree on. Asking the data rather than the
// directory removes that dependency entirely.
function buildSiteTagQuery({ start, end }) {
  return `query BUSites($accountTag: String!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      ${DATASET}(filter: { datetime_geq: "${start}", datetime_leq: "${end}" }, limit: 50, orderBy: [count_DESC]) {
        count
        dimensions { siteTag requestHost }
      }
    }
  }
}`;
}

// Cloudflare returns only the days it saw. A window has to show its empty days
// too — a gap in a chart reads as "nothing happened", a missing row reads as
// nothing at all, and the second is how a dead beacon goes unnoticed.
function mapResponse(json, { days }) {
  const acct = json?.data?.viewer?.accounts?.[0];
  if (!acct) return null;

  const byDay = new Map();
  // HOW HEAVILY SAMPLED. `rumPageloadEventsAdaptiveGroups` is an *adaptive*
  // dataset: Cloudflare records a fraction of events and the counts come back
  // already scaled up, so at an interval of 10 every figure is a multiple of
  // ten and a country with one real visitor reads 0 or 10 — never 1. That is
  // not a rounding nicety, it is the difference between "no Italian visitors"
  // and "one Italian visitor we did not sample", so the figure travels with
  // the data instead of being inferred from round numbers.
  let sampleInterval = 1;
  // The range arrives as one alias per chunk (daily_0, daily_1, …). A day
  // belongs to exactly one chunk, so these are added, never merged — and the
  // worst sample interval across the chunks is the one reported, because a
  // single sampled chunk makes the whole window an estimate.
  const chunkKeys = Object.keys(acct).filter(k => /^daily_\d+$/.test(k)).sort();
  for (const key of chunkKeys) {
    for (const row of acct[key] || []) {
      const d = row?.dimensions?.date;
      if (!d) continue;
      sampleInterval = Math.max(sampleInterval, Number(row?.avg?.sampleInterval) || 1);
      const cur = byDay.get(d) || { visitors: 0, pageViews: 0 };
      byDay.set(d, {
        visitors:  cur.visitors  + (Number(row?.sum?.visits) || 0),
        pageViews: cur.pageViews + (Number(row?.count) || 0),
      });
    }
  }

  const keys = [];
  for (let i = 0; i < days; i++) keys.push(dayKeyUTC(Date.now() - i * 86400000));
  const rows = keys.map(d => ({
    day: d,
    visitors:  byDay.get(d)?.visitors  || 0,
    pageViews: byDay.get(d)?.pageViews || 0,
  }));

  // A breakdown is summed across the chunks by name. ONE CAVEAT, AND IT IS
  // REAL: each chunk returns only its own top N, so a value that is 26th in
  // every week and would have been 10th over the month is missing from all
  // of them. That trims the long tail; it cannot distort the leaders, which
  // is what this panel is read for. The daily totals above have no such
  // caveat — a day sits in exactly one chunk and is returned whole.
  const roll = (prefix, dim) => {
    const tot = new Map();
    for (const key of Object.keys(acct).filter(k => k.startsWith(prefix + '_'))) {
      for (const r of acct[key] || []) {
        let name = String(r?.dimensions?.[dim] ?? '');
        // An empty referrer is a direct arrival, and "" renders as a blank
        // row that looks like a bug. Cloudflare's own dashboard calls it this.
        if (dim === 'refererHost' && !name) name = '(direct)';
        if (!name) continue;
        tot.set(name, (tot.get(name) || 0) + (Number(r?.count) || 0));
      }
    }
    return [...tot.entries()].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
  };

  return {
    days: rows,
    sampleInterval: Math.round(sampleInterval * 100) / 100,
    total:     rows.reduce((n, r) => n + r.visitors, 0),
    pageViews: rows.reduce((n, r) => n + r.pageViews, 0),
    pages:     roll('pages', 'requestPath'),
    referrers: roll('referrers', 'refererHost'),
    countries: roll('countries', 'countryName'),
    chunks:    chunkKeys.length,
  };
}

// The site tag is not the beacon token and the two are easy to confuse. If it
// is not configured we ask Cloudflare which sites the account has rather than
// guess, and say which one was picked — a silently wrong site would report
// real-looking numbers for somebody else's traffic.
async function resolveSiteTag(token, accountTag, hint, { start, end }) {
  const r = await fetch(GRAPHQL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: buildSiteTagQuery({ start, end }), variables: { accountTag } }),
  });
  const j = await r.json().catch(() => null);

  // REFUSED IS NOT ABSENT. The first version of this called the REST site
  // listing and reported a 403 as "no Web Analytics sites on this account" —
  // a conclusion the code had not checked, the same mistake as "Last.fm has
  // no such account" and the Libre.fm block, both already in CLAUDE.md.
  if (j?.errors?.length) {
    return { error: `Cloudflare refused the site lookup — ${j.errors.map(e => e?.message).join('; ')}` };
  }
  const rows = j?.data?.viewer?.accounts?.[0]?.[DATASET] || [];
  if (!rows.length) {
    return { error: `no page views recorded for this account in the last window, so the site tag cannot be identified from the data (set CF_SITE_TAG to skip this)` };
  }

  // Several site tags can carry the same host: this site's pages briefly
  // reported under the apex token before the www one, so both tags hold
  // traffic from www.blinksunited.com. Pick the busiest matching tag — the
  // live one by definition, since only the current token receives new views
  // — and report every candidate so a wrong pick is visible rather than
  // quietly showing someone else's numbers.
  const want = String(hint || '').toLowerCase();
  const byTag = new Map();
  for (const row of rows) {
    const tag = row?.dimensions?.siteTag;
    if (!tag) continue;
    const host = String(row?.dimensions?.requestHost || '');
    const cur = byTag.get(tag) || { siteTag: tag, count: 0, hosts: new Set() };
    cur.count += Number(row?.count) || 0;
    if (host) cur.hosts.add(host);
    byTag.set(tag, cur);
  }
  const all = [...byTag.values()]
    .map(c => ({ siteTag: c.siteTag, count: c.count, hosts: [...c.hosts] }))
    .sort((a, b) => b.count - a.count);
  const match = want ? all.filter(c => c.hosts.some(h => h.toLowerCase().includes(want))) : all;
  const pick = (match.length ? match : all)[0];
  return {
    siteTag: pick.siteTag,
    pickedHost: pick.hosts.join(', ') || '(no host recorded)',
    choices: all.length,
    candidates: all.map(c => ({ siteTag: c.siteTag, hosts: c.hosts, pageViews: c.count })),
  };
}

// A memo, not a cache: one process, a minute, no store behind it. Pressing
// Refresh twice should not make two API calls; nothing more is intended.
let memo = { at: 0, key: '', body: null };

export default async function handler(req, res) {
  const adminSecret = process.env.ADMIN_SECRET;
  if (!adminSecret || req.headers['x-admin-secret'] !== adminSecret) {
    return res.status(401).json({ ok: false, reason: 'Unauthorized' });
  }
  // Admin-only and read by hand: a shared cache of an authenticated answer is
  // its own mistake, and a stale figure is exactly what Refresh exists to beat.
  res.setHeader('Cache-Control', 'no-store');

  const token   = process.env.CF_ANALYTICS_TOKEN;
  const account = process.env.CF_ACCOUNT_ID;
  if (!token || !account) {
    // Named precisely, because "not configured" sends someone looking in the
    // wrong place. The client falls back to the Redis counter on this reason.
    return res.status(200).json({
      ok: false, reason: 'not configured',
      missing: [!token && 'CF_ANALYTICS_TOKEN', !account && 'CF_ACCOUNT_ID'].filter(Boolean),
    });
  }

  const days = Math.min(Math.max(parseInt(req.query.days || '30', 10) || 30, 1), 90);

  try {
    // ?fields=1 — ask the API what this dataset's dimensions are called.
    // Here because the alternative, when a name is wrong, is guessing a
    // second time.
    if (req.query.fields === '1') {
      // WALK THE SCHEMA, DO NOT GUESS TYPE NAMES. The first version asked for
      // `<DATASET>Dimensions` and got `[]` — which is what a type that does
      // not exist looks like, indistinguishable from a type with no fields.
      // An empty answer from a diagnostic is worse than an error, because it
      // reads as information. So this starts at the query root and follows
      // the fields it is actually given, naming each hop it took.
      const gql = async (query) => {
        const r = await fetch(GRAPHQL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });
        const j = await r.json().catch(() => null);
        return { status: r.status, data: j?.data, errors: j?.errors || null };
      };
      // Peel NON_NULL and LIST wrappers down to the named type.
      const TY = 'type { name kind ofType { name kind ofType { name kind ofType { name kind } } } }';
      const named = (t) => { let c = t; while (c && !c.name && c.ofType) c = c.ofType; return c?.name || null; };
      const fieldsOf = async (typeName) => {
        const { data, errors } = await gql(`{ __type(name: "${typeName}") { fields { name ${TY} } } }`);
        return { fields: data?.__type?.fields || null, errors };
      };

      const trail = [];
      const root = await gql('{ __schema { queryType { name } } }');
      const qName = root.data?.__schema?.queryType?.name;
      if (!qName) return res.status(200).json({ ok: false, reason: 'introspection is disabled or refused', errors: root.errors });
      trail.push(`query root = ${qName}`);

      let cur = qName;
      for (const hop of ['viewer', 'accounts']) {
        const { fields, errors } = await fieldsOf(cur);
        if (!fields) return res.status(200).json({ ok: false, reason: `cannot introspect ${cur}`, trail, errors });
        const f = fields.find(x => x.name === hop);
        if (!f) return res.status(200).json({ ok: false, reason: `${cur} has no field '${hop}'`, trail, has: fields.map(x => x.name).slice(0, 40) });
        cur = named(f.type);
        trail.push(`${hop} -> ${cur}`);
      }

      const acct = await fieldsOf(cur);
      // Every RUM dataset on the account, so a wrong dataset name is as
      // visible as a wrong dimension name.
      const rumSets = (acct.fields || []).filter(x => /rum/i.test(x.name)).map(x => x.name);
      const ds = (acct.fields || []).find(x => x.name === DATASET);
      if (!ds) return res.status(200).json({ ok: false, reason: `no dataset called ${DATASET}`, trail, rumDatasets: rumSets });

      const rowType = named(ds.type);
      trail.push(`${DATASET} -> ${rowType}`);
      const row = await fieldsOf(rowType);
      const dimsField = (row.fields || []).find(x => x.name === 'dimensions');
      if (!dimsField) return res.status(200).json({ ok: false, reason: `${rowType} has no 'dimensions'`, trail, rumDatasets: rumSets, rowFields: (row.fields || []).map(x => x.name) });

      const dimsType = named(dimsField.type);
      trail.push(`dimensions -> ${dimsType}`);
      const dims = await fieldsOf(dimsType);
      const names = (dims.fields || []).map(f => f.name);

      // IS IT SAMPLED? Every figure on the first rendered panel was a
      // multiple of ten (50, 60, 20, 10, 70 …), which is what scaled sample
      // counts look like and would explain a real visitor's country missing
      // entirely. Round numbers are a hint, not a finding — so list what the
      // row's aggregations actually offer, and look for a sampleInterval.
      const aggregations = {};
      for (const f of (row.fields || [])) {
        if (!['sum', 'avg', 'count', 'ratio', 'quantiles'].includes(f.name)) continue;
        const t = named(f.type);
        if (!t || t === 'UInt64' || t === 'Float64' || t === 'Int64') { aggregations[f.name] = t; continue; }
        const sub = await fieldsOf(t);
        aggregations[f.name] = (sub.fields || []).map(x => x.name);
      }
      const sampling = Object.entries(aggregations)
        .filter(([, v]) => Array.isArray(v) && v.some(n => /sample/i.test(n)))
        .map(([k, v]) => `${k}.${v.filter(n => /sample/i.test(n)).join('/')}`);

      return res.status(200).json({
        ok: names.length > 0, trail, rumDatasets: rumSets,
        dimensions: names,
        aggregations,
        samplingFields: sampling.length ? sampling : 'none offered by this dataset',
        // The ones this handler's query relies on, checked rather than hoped.
        using: { requestPath: names.includes('requestPath'), refererHost: names.includes('refererHost'), countryName: names.includes('countryName'), date: names.includes('date') },
      });
    }

    // Inclusive of today, back `days-1` whole days. datetime_geq/leq rather
    // than date_geq so the window is explicit about where it starts. Computed
    // before the site lookup because that lookup reads the same window.
    const end   = new Date();
    const start = new Date(Date.UTC(
      end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - (days - 1), 0, 0, 0));
    const win = { start: start.toISOString(), end: end.toISOString() };

    let siteTag = process.env.CF_SITE_TAG;
    let picked = null;
    if (!siteTag) {
      const found = await resolveSiteTag(token, account, 'blinksunited', win);
      if (found.error) return res.status(200).json({ ok: false, reason: found.error, hint: found.hint });
      siteTag = found.siteTag;
      picked = found;
    }
    if (!siteTag) return res.status(200).json({ ok: false, reason: 'could not determine the Cloudflare site tag' });

    const key = `${days}:${siteTag}`;
    if (memo.body && memo.key === key && Date.now() - memo.at < 60000) {
      return res.status(200).json({ ...memo.body, memo: true });
    }

    const r = await fetch(GRAPHQL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: buildQuery({ siteTag, host: SITE_HOST, ...win }),
        variables: { accountTag: account },
      }),
    });
    const j = await r.json().catch(() => null);

    // VERBATIM. A GraphQL error here names the exact field it did not like,
    // which is the one thing that turns a wrong guess into a one-line fix.
    // Collapsing it to "request failed" is how the schema question stays open.
    if (!j || j.errors?.length) {
      return res.status(200).json({
        ok: false,
        reason: j?.errors?.[0]?.message || `Cloudflare answered HTTP ${r.status}`,
        errors: j?.errors || null,
        hint: 'GET this endpoint with ?fields=1 to list the dimension names this dataset actually has.',
      });
    }

    const mapped = mapResponse(j, { days });
    if (!mapped) {
      return res.status(200).json({
        ok: false,
        reason: 'the token works but the account returned no sites — check CF_ACCOUNT_ID and the token\'s Account Analytics: Read permission',
      });
    }

    const body = {
      ok: true, source: 'cloudflare', siteTag, host: SITE_HOST,
      // Which site was picked and what else was on offer, so a wrong pick
      // shows itself instead of quietly reporting someone else's traffic.
      ...(picked ? { resolvedSite: picked.pickedHost, siteChoices: picked.choices, candidates: picked.candidates } : {}),
      ...mapped,
      note: 'Cloudflare Web Analytics. "visitors" is Cloudflare VISITS (arrivals '
          + 'from off-site), not unique browsers — the same person returning later '
          + 'in the day counts twice. Page views are counted per route, SPA '
          + 'navigation included. Misses anyone blocking the beacon.',
    };
    memo = { at: Date.now(), key, body };
    return res.status(200).json(body);
  } catch (e) {
    return res.status(200).json({ ok: false, reason: String(e && e.message || e).slice(0, 200) });
  }
}

export { buildQuery, buildSiteTagQuery, mapResponse, dayChunks, dayKeyUTC, DATASET, SITE_HOST, CHUNK_DAYS };
