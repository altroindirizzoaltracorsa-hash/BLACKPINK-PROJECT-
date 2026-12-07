import { Redis } from '@upstash/redis';
import { createClient } from '@supabase/supabase-js';

// Exported so api/wrapped.js can count OG members against the SAME date.
// A second copy of this constant is the drift this repo keeps paying for —
// the Wrapped would quietly disagree with the badge about who is OG, and
// nothing would say so.
export const OG_CUTOFF = new Date('2026-09-01T00:00:00Z');

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const action = req.query.action;

  // ── GET /api/beta?action=status&username=X ────────────────────
  if (req.method === 'GET' && action === 'status') {
    // A FAN HAS SEVERAL NAMES AND THE BADGE IS RECORDED UNDER ONE OF THEM.
    //
    // beta_testers.lfm_username is the Last.fm name someone signed up with.
    // This used to be asked only about the fan's BOARD KEY, so anyone whose
    // key is not that name — `Alice9629` on the board, `demibandwout` on
    // Last.fm — stopped being OG with nothing said. Measured by
    // probe-og-badge.yml on 2026-12-07: 26 fans were OG and showing no
    // badge, against 95 showing one.
    //
    // So `usernames` takes every identity the client knows for that fan
    // (board key, display name, each linked handle) and the EARLIEST
    // matching row wins — a fan who relinked has a second, later row from
    // autoRegisterBeta, and taking the earliest is what keeps their original
    // signup date rather than the day they happened to relink.
    //
    // `username` is still accepted so an older client keeps working.
    const raw = (req.query.usernames || req.query.username || '').trim();
    if (!raw) return res.status(400).json({ error: 'username(s) required' });
    const names = [...new Set(
      raw.split(',').map(s => s.trim()).filter(Boolean).map(s => s.slice(0, 100))
    )].slice(0, 25);
    if (!names.length) return res.status(400).json({ error: 'username(s) required' });

    const sb = supabase();
    if (!sb) return res.status(200).json({ isBeta: false, isOG: false });

    // in() is case-sensitive where ilike was not, so the comparison is done
    // on a lowered copy of both sides rather than by asking Postgres.
    const wanted = new Set(names.map(n => n.toLowerCase()));
    const { data, error } = await sb.from('beta_testers')
      .select('lfm_username, created_at')
      .limit(5000);

    if (error) {
      console.error('[beta status] supabase error:', error.message);
      return res.status(200).json({ isBeta: false, isOG: false, _error: error.message });
    }

    const mine = (data || []).filter(r => wanted.has(String(r.lfm_username || '').toLowerCase()));
    if (!mine.length) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ isBeta: false, isOG: false });
    }
    mine.sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at));
    const first = mine[0];

    const isOG = new Date(first.created_at) < OG_CUTOFF;
    res.setHeader('Cache-Control', 'no-store');
    // matchedOn is the count, never the name: it answers "did this come from
    // an identity other than the obvious one" without putting a handle in a
    // response the page may log.
    return res.status(200).json({ isBeta: true, isOG, signedUpAt: first.created_at,
                                  matchedOn: mine.length });
  }

  // ── GET /api/beta?action=og-users ─────────────────────────────
  if (req.method === 'GET' && action === 'og-users') {
    const sb = supabase();
    if (!sb) return res.status(200).json({ og: [] });

    const { data, error } = await sb.from('beta_testers')
      .select('lfm_username, created_at')
      .lt('created_at', OG_CUTOFF.toISOString());

    if (error) return res.status(200).json({ og: [] });

    const og = (data || []).map(r => r.lfm_username.toLowerCase());
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ og });
  }

  // ── POST /api/beta (signup) ───────────────────────────────────
  if (req.method === 'POST' && !action) {
    const { lfm_username, twitter_handle } = req.body || {};
    if (!lfm_username?.trim()) return res.status(400).json({ error: 'lfm_username required' });

    const lfm = lfm_username.trim().slice(0, 100);
    const twitter = twitter_handle?.trim().slice(0, 100) || null;

    const sb = supabase();
    if (!sb) return res.status(503).json({ error: 'Server not configured' });

    const { data: existing } = await sb.from('beta_testers')
      .select('id, created_at')
      .ilike('lfm_username', lfm)
      .maybeSingle();

    if (existing) {
      return res.status(200).json({ ok: true, alreadySigned: true, signedUpAt: existing.created_at });
    }

    const { data, error } = await sb.from('beta_testers')
      .insert({ lfm_username: lfm, twitter_handle: twitter })
      .select('created_at')
      .single();

    if (error) return res.status(500).json({ error: error.message });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({ ok: true, signedUpAt: data.created_at });
  }

  // ── POST /api/beta?action=backfill ────────────────────────────
  if (req.method === 'POST' && action === 'backfill') {
    const sb = supabase();
    if (!sb) return res.status(503).json({ error: 'Supabase not configured' });

    const redis = Redis.fromEnv();
    const lbData = await redis.get('bu_leaderboard_v1');
    const users = lbData?.users || {};
    const usernames = Object.values(users).map(u => u.username || '').filter(Boolean);

    if (!usernames.length) return res.status(200).json({ ok: true, registered: 0 });

    let registered = 0;
    let skipped = 0;
    const failed = [];

    for (const username of usernames) {
      const { error } = await sb.from('beta_testers').insert({ lfm_username: username.slice(0, 100) });
      if (!error) registered++;
      else if (error.code === '23505') skipped++;
      else failed.push({ username, error: error.message });
    }

    return res.status(200).json({ ok: true, registered, skipped, failed });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
