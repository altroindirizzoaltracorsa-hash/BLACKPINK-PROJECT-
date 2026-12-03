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
const REST    = 'https://api.cloudflare.com/client/v4';
const DATASET = 'rumPageloadEventsAdaptiveGroups';

const dayKeyUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

// One query, four aggregations. Separate round trips would be four times the
// latency for no benefit — the API takes aliases over the same dataset.
function buildQuery({ limit = 25 } = {}) {
  const f = 'filter: $filter';
  const grp = (alias, dim, extra = '') => `
      ${alias}: ${DATASET}(${f}, limit: ${limit}, orderBy: [count_DESC]) {
        count
        dimensions { ${dim} }${extra}
      }`;
  return `query BUVisitors($accountTag: String!, $filter: ${DATASET}Filter_InputObject!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      daily: ${DATASET}(${f}, limit: 1000, orderBy: [date_ASC]) {
        count
        sum { visits }
        dimensions { date }
      }${grp('pages', 'requestPath')}${grp('referrers', 'refererHost')}${grp('countries', 'countryName')}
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
  for (const row of acct.daily || []) {
    const d = row?.dimensions?.date;
    if (!d) continue;
    byDay.set(d, {
      visitors:  Number(row?.sum?.visits) || 0,
      pageViews: Number(row?.count) || 0,
    });
  }

  const keys = [];
  for (let i = 0; i < days; i++) keys.push(dayKeyUTC(Date.now() - i * 86400000));
  const rows = keys.map(d => ({
    day: d,
    visitors:  byDay.get(d)?.visitors  || 0,
    pageViews: byDay.get(d)?.pageViews || 0,
  }));

  const roll = (list, dim) => (list || [])
    .map(r => ({ name: String(r?.dimensions?.[dim] ?? ''), count: Number(r?.count) || 0 }))
    // An empty referrer is a direct arrival, and "" renders as a blank row
    // that looks like a bug. Cloudflare's own dashboard calls it this.
    .map(r => (dim === 'refererHost' && !r.name ? { ...r, name: '(direct)' } : r))
    .filter(r => r.name)
    .sort((a, b) => b.count - a.count);

  return {
    days: rows,
    total:     rows.reduce((n, r) => n + r.visitors, 0),
    pageViews: rows.reduce((n, r) => n + r.pageViews, 0),
    pages:     roll(acct.pages, 'requestPath'),
    referrers: roll(acct.referrers, 'refererHost'),
    countries: roll(acct.countries, 'countryName'),
  };
}

// The site tag is not the beacon token and the two are easy to confuse. If it
// is not configured we ask Cloudflare which sites the account has rather than
// guess, and say which one was picked — a silently wrong site would report
// real-looking numbers for somebody else's traffic.
async function resolveSiteTag(token, accountTag, hint) {
  const r = await fetch(`${REST}/accounts/${accountTag}/rum/site_info/list?per_page=50`,
                        { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => null);

  // REFUSED IS NOT ABSENT, and the first version of this said "no Web
  // Analytics sites on this account" for a 403 — a conclusion the code had
  // not checked, which is the same mistake as "Last.fm has no such account"
  // and the Libre.fm block, both recorded in CLAUDE.md. A refusal says
  // nothing about whether the sites exist.
  //
  // Cloudflare's body names the missing permission; dropping it leaves an
  // admin with a status code and a guess. This listing needs a DIFFERENT
  // permission from the GraphQL read (their own docs disagree on which),
  // so it is the one failure most likely to be a permission and most
  // cheaply fixed by being told so.
  if (!r.ok) {
    const msg = (j?.errors || []).map(e => `${e?.code}: ${e?.message}`).join('; ');
    return {
      error: `Cloudflare refused the site listing (HTTP ${r.status})${msg ? ' — ' + msg : ''}`,
      hint: r.status === 403
        ? 'The token reached Cloudflare but may not carry the permission this listing needs. '
          + 'Either add the permission it names above to the token, or skip the listing '
          + 'entirely by setting CF_SITE_TAG in Vercel.'
        : undefined,
    };
  }
  const sites = j?.result || [];
  if (!sites.length) return { error: 'the account has no Web Analytics sites (the listing succeeded and was empty)' };
  const want = String(hint || '').toLowerCase();
  const hit = want ? sites.find(s => String(s?.ruleset?.zone_name || s?.host || '').toLowerCase().includes(want)) : null;
  const pick = hit || sites[0];
  return {
    siteTag: pick?.site_tag || pick?.siteTag,
    pickedHost: pick?.ruleset?.zone_name || pick?.host || '(unnamed)',
    choices: sites.length,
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
      return res.status(200).json({
        ok: names.length > 0, trail, rumDatasets: rumSets,
        dimensions: names,
        // The ones this handler's query relies on, checked rather than hoped.
        using: { requestPath: names.includes('requestPath'), refererHost: names.includes('refererHost'), countryName: names.includes('countryName'), date: names.includes('date') },
      });
    }

    let siteTag = process.env.CF_SITE_TAG;
    let picked = null;
    if (!siteTag) {
      const found = await resolveSiteTag(token, account, 'blinksunited');
      if (found.error) return res.status(200).json({ ok: false, reason: found.error, hint: found.hint });
      siteTag = found.siteTag;
      picked = found;
    }
    if (!siteTag) return res.status(200).json({ ok: false, reason: 'could not determine the Cloudflare site tag' });

    const key = `${days}:${siteTag}`;
    if (memo.body && memo.key === key && Date.now() - memo.at < 60000) {
      return res.status(200).json({ ...memo.body, memo: true });
    }

    // Inclusive of today, back `days-1` whole days. datetime_geq/leq rather
    // than date_geq so the window is explicit about where it starts.
    const end   = new Date();
    const start = new Date(Date.UTC(
      end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - (days - 1), 0, 0, 0));

    const r = await fetch(GRAPHQL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: buildQuery(),
        variables: {
          accountTag: account,
          filter: {
            siteTag,
            datetime_geq: start.toISOString(),
            datetime_leq: end.toISOString(),
          },
        },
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
      ok: true, source: 'cloudflare', siteTag,
      ...(picked ? { resolvedSite: picked.pickedHost, siteChoices: picked.choices } : {}),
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

export { buildQuery, mapResponse, dayKeyUTC, DATASET };
