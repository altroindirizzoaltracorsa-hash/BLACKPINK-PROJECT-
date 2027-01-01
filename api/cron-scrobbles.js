import { Redis } from '@upstash/redis';
// Chartsfy's hosts, scopes and rotating-token rules all live in one file --
// a second copy of its authorize host is the drift this repo keeps paying for.
import { fetchChartsfyPlays, chartsfyCountingEnabled } from './chartsfy-auth.js';
// The project's ONE artist-credit rule. Used here only for the NON-CAMPAIGN
// artist capture below (ListenBrainz and Stats.fm) -- campaign matching stays
// with trackMatches, which decides a TITLE and is a different question.
import { wrCreditedTo, WR_MEMBERS } from './artist_credit.js';
import { createClient } from '@supabase/supabase-js';

const redis = Redis.fromEnv();
const LASTFM_KEY = '666b8ef2f3cc360fbc20df275fba2981';
const LASTFM_BASE = 'https://ws.audioscrobbler.com/2.0/';
const LIBREFM_BASE = 'https://libre.fm/2.0/';
const LB_BASE     = 'https://api.listenbrainz.org/1/';
const LB_KEY = 'bu_leaderboard_v1';
// Per-Last.fm-account cache of the figures that only move when the account
// scrobbles, so an idle account costs one request instead of eighteen. Its own
// key, NOT a field on the entries in LB_KEY: that key is 235 KB and every
// visitor downloads it through /api/leaderboard, so a ~40 KB cache hung off it
// would be paid for by every reader of the site. Here it is two Redis commands
// per cron run and nobody else ever reads it.
const LFM_CACHE_KEY = 'bu_lfm_cache_v1';
// ONE FROZEN NUMBER PER ROW PER TRACK: what the fan's all-time already was
// when source windowing started for them. Windowing makes a second scrobbler
// report "plays since you connected" instead of "plays ever", which is right
// going forward and would SHORTEN the badge of every fan who already had one
// linked. This holds the difference so nothing a fan already earned is taken
// away, and growth still shows immediately because it is added, not a floor.
//
// Its own key, deliberately NOT a field on bu_leaderboard_v1: that key is
// 235 KB and every visitor downloads it, so twenty more numbers per row would
// bill every reader for the cron's bookkeeping. Same reasoning as
// bu_lfm_cache_v1.
const SRC_BASE_KEY = 'bu_src_base_v1';
// Where the next run starts walking the board. See the rotation note in the
// handler: the point is that a run which cannot finish must not fail the same
// people every time.
const SCROBBLE_CURSOR_KEY = 'bu_scrobble_cursor_v1';
// One refresh at a time — see the lock in the handler. 10 minutes: comfortably
// over the ~4 minutes a full run takes, comfortably under the hourly cadence,
// so a run killed before it can release its own lock costs one slot and not
// the day.
const CRON_LOCK_KEY  = 'bu_scrobble_cron_lock';
const CRON_LOCK_TTL_S = 600;
// ── Accounts Last.fm does not have ──
// username (lowercased) → { hits, since, last, probed }. About 29 of ~200 rows
// are things like "blackPink@gmail.com", "Userlast.fm" or a pasted profile URL
// — people typed the wrong thing into the signup box. Every one of them cost a
// Last.fm call and a slice of the run's time budget EVERY HOUR, forever, and a
// run that spends its budget stops before the end of the board.
//
// SKIPPED, NEVER DELETED. A 404 also means "renamed their Last.fm", and the
// row holds that blink's history. Their entry and their numbers are untouched;
// all that stops is the hourly call. Three consecutive 404/403s before a
// username is treated this way, so one bad night at Last.fm cannot retire
// anybody.
//
// AND IT LETS GO BY ITSELF. Once a day one call is allowed through for each
// skipped name (the probe), so an account that comes back rejoins on its own —
// otherwise this is a trap: the one thing we would never find out is that we
// were wrong. A successful refresh clears the mark outright.
// v2, and the version bump is the point: every retirement in v1 was recorded
// under a rule now known to be wrong (403 counted as "no such account") and
// under the pre-isolation behaviour where ONE dead linked account threw the
// whole fan. `blackpinkshazam` was retired by both at once — a Libre.fm 403 on
// a second handle, which aborted the row, three times. Those hits are not
// evidence of anything, and leaving them would keep real listeners skipped for
// up to 24h each while the fix sat deployed and ineffective. Starting the key
// fresh costs one retry per affected row (~44 rows, ~1 call each) and only
// genuine repeated 404s can accumulate again.
// ── v3: KEYED ON THE ACCOUNT, NOT THE BOARD ROW ──────────────────────────────
//
// Every v2 entry was recorded under `entry.username` -- the board row -- while
// the prune kept linked HANDLES, so for any fan whose display name differs from
// their handle the record was deleted in the same run and `hits` never reached
// DEAD_AFTER. That is why `dead: []` kept appearing beside ten real 404s.
//
// The obvious reading is "mis-keyed, make the prune keep the row key". That is
// the WRONG fix, and the owner is the one who said why: ONE DISPLAY NAME CAN
// HOLD MANY SCROBBLING ACCOUNTS (one row on this board carries 38 Last.fm
// handles plus 2 Stats.fm accounts). Retiring a ROW means one dead handle
// silences every working account on it -- which is exactly the blackpinkshazam
// failure recorded at markMiss below, where a Libre.fm 403 on a different
// handle took out a working Last.fm account, because isDead short-circuited the
// whole fan before the account loop ever ran.
//
// So the broken prune was failing SAFE, by accident: nothing accumulated, so
// nothing was wrongly retired. Retirement fired only where a row key happened
// to equal its single handle -- the ~38 mistyped-handle rows -- i.e. only the
// case that cannot do this damage.
//
// v3 keys on `type:handle`, skips the ACCOUNT and never the row, and reports
// per account. The key is bumped rather than reused because a v2 entry is a row
// name under the row rule and is not evidence about any handle; a stale one
// could never match a `type:handle` key anyway, so leaving it would just be
// dead weight nobody could read. Cost of starting fresh: one retry per handle.
const LFM_DEAD_KEY   = 'bu_lfm_dead_v3';
const DEAD_AFTER     = 3;                  // consecutive misses before skipping
const DEAD_PROBE_MS  = 24 * 60 * 60 * 1000; // how often a skipped account is retried
const GOAL_HISTORY_KEY = 'bu_goal_history_v1';
const GOAL_PRIMARY   = 15000;
const GOAL_SECONDARY = 20000;

// Community daily goal = JUMP + Shut Down + DDU-DU DDU-DU + GO (Less Than a Lover
// is intentionally excluded), summed across all board entries for the current day,
// de-duplicating linked-account secondary keys. Same formula the client
// (computeDailyCommunityTotal) and the POST record-goal path use, so all three agree.
function communityGoalTotal(users, todayDDMM) {
  const secondaryKeys = new Set();
  for (const [k, d] of Object.entries(users || {})) {
    if (Array.isArray(d.linkedAccounts)) {
      for (const a of d.linkedAccounts) {
        const ak = (a.username || '').toLowerCase();
        if (ak && ak !== k) secondaryKeys.add(ak);
      }
    }
  }
  return Object.entries(users || {}).reduce((sum, [k, d]) => {
    if (secondaryKeys.has(k.toLowerCase())) return sum;
    const s = d.scores || {};
    if (s.daily_date !== todayDDMM) return sum;
    // Whole campaign incl. the Fallen Angel EP — matches computeDailyCommunityTotal
    // (client) and the record-goal path in leaderboard.js so all three agree.
    return sum + (s.daily_jump || 0) + (s.daily_shutdown || 0) + (s.daily_ddududu || 0) + (s.daily_go || 0)
      + (s.daily_ltal || 0) + (s.daily_fallenangel || 0) + (s.daily_heaven || 0) + (s.daily_sawadika || 0) + (s.daily_click || 0) + (s.daily_newtrick || 0) + (s.daily_v12 || 0) + (s.daily_cobra || 0) + (s.daily_tarantino || 0) + (s.daily_cutuoff || 0) + (s.daily_sweat || 0) + (s.daily_addicted || 0) + (s.daily_sth || 0) + (s.daily_lwm || 0) + (s.daily_powertrip || 0) + (s.daily_sunshowers || 0) + (s.daily_ccety || 0) + (s.daily_flower || 0) + (s.daily_solo || 0) + (s.daily_ttte || 0) + (s.daily_rockstar || 0);
  }, 0);
}

function supabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

// EXPORTED (2027-01-01) so the daily to-do list reads the SAME list rather than
// a second copy of which songs belong to which member. Every entry already
// carries an `artist`, so the campaign half of that list is a grouping of this
// array and cannot disagree with what the board counts. Importers must do it
// LAZILY -- this module opens with an unguarded Redis.fromEnv() and a static
// import would take the importer down wherever Upstash is unset.
export const TRACKS = [
  { id: 'jump',     artist: 'BLACKPINK', track: 'JUMP' },
  { id: 'shutdown', artist: 'BLACKPINK', track: 'Shut Down' },
  // Same song, five more spellings Last.fm files separately — 83,302 plays,
  // measured by audit-track-spellings.yml on 2026-11-29. The typographic
  // variant is written as an ESCAPE on purpose: 'DDU\u2010DU' and 'DDU-DU'
  // look identical in an editor, so a literal here would be unreviewable and
  // a silent mix-up would add a variant that matches nothing, forever.
  //
  // DELIBERATELY NOT COUNTED — different recordings, not spellings of this
  // one: '(Remix)' (326,726 plays), '(Live)' (73,801), '(Remix Version)
  // [Live]' (20,354), '(remix)' (1,073), '(JP Ver.)' (16,973) and
  // 'DDU-DU-DDU-DU (Live)' (785). That is a campaign-rules call, not a
  // technical one. NOTE THE ASYMMETRY IT LEAVES: trackKey() strips
  // parentheticals, so the day and week counts DO include those remixes and
  // live versions. All-time and daily therefore disagree by design here —
  // narrowing the day/week matcher would lower fans' visible daily numbers,
  // which nobody asked for.
  { id: 'ddududu',  artist: 'BLACKPINK', track: 'DDU-DU DDU-DU', also: [
    { artist: 'BLACKPINK', track: 'DDU\u2010DU DDU\u2010DU' },
    { artist: 'BLACKPINK', track: 'DDU-DU-DDU-DU' },
    { artist: 'BLACKPINK', track: '\ub69c\ub450\ub69c\ub450 DDU-DU DDU-DU' },
    { artist: 'BLACKPINK', track: 'DDU DU DDU DU' },
    { artist: 'BLACKPINK', track: 'DDU-DU DDU-DU (\ub69c\ub450\ub69c\ub450)' },
  ] },
  { id: 'ltal',     artist: 'Jennie',    track: 'Less Than a Lover' },
  { id: 'go',       artist: 'BLACKPINK', track: 'GO' },
  // LISA solo single (2026). Matched by name+artist like the others; counts toward
  // the campaign *_all sums + community goal and drives its own SAWADIKA board.
  // The Korean artist name is a spelling of LISA; 549 plays. The video
  // scrobbles — '(Official Music Video)' 1,487 and '(Dance Performance Video)'
  // 574 — are deliberately NOT counted as plays of the song.
  { id: 'sawadika', artist: 'LISA',      track: 'SaWaDiKa', also: [
    { artist: '\ub9ac\uc0ac(Lisa)', track: 'SaWaDiKa' },
  ] },
  // JISOO solo single (2026). Matched by name+artist like the others; counts toward
  // the campaign *_all sums + community goal and drives its own CLICK board.
  { id: 'click',    artist: 'JISOO',     track: 'CLICK' },
  // Fallen Angel EP (JENNIE) — grouped under the "Fallen Angel EP" leaderboard tab.
  // Tracked for their own per-track boards only; deliberately kept OUT of the
  // campaign *_all ranking sums and the durable user_daily_counts columns (those
  // stay campaign-scoped; EP history is a follow-up once the columns are migrated).
  { id: 'fallenangel', artist: 'Jennie', track: 'Fallen Angel' },
  { id: 'heaven',      artist: 'Jennie', track: 'Heaven' },
  // ROSÉ solo single (2026-09-17). Matched by name+artist like the others; counts
  // toward the campaign *_all sums + community goal and drives its own NEW TRICK
  // board. No plays exist until release, so it contributes 0 until then.
  // 3,233 plays under two other artist spellings of the same song. The second
  // is a malformed artist string some scrobbler emits — the play is real and
  // it is this song, so it counts; the dedup makes it harmless if Last.fm ever
  // folds it into the main artist.
  { id: 'newtrick',    artist: 'ROSÉ',   track: 'new trick', also: [
    { artist: 'Ros\u00e9', track: 'new trick' },
    { artist: 'ROS\u00c9 \u2022 Recommended for you', track: 'new trick' },
  ] },
  // PRESS PLAY EP (LISA, 2026-10-23) — grouped under the "Press Play EP"
  // leaderboard tab. SaWaDiKa is track 1 of this EP and is NOT repeated here: it
  // shipped as a single in September, so it keeps the id, the history and the
  // campaign scope it already had, and only moves under the EP tab in the UI.
  // The rest follow the Fallen Angel EP's treatment exactly — their own per-track
  // boards and the community total, but kept OUT of the campaign *_all ranking
  // sums and out of the durable user_daily_counts columns, which stay
  // campaign-scoped.
  { id: 'v12',        artist: 'LISA',   track: 'V12' },
  { id: 'cobra',      artist: 'LISA',   track: 'Cobra' },
  { id: 'tarantino',  artist: 'LISA',   track: 'Tarantino' },
  { id: 'cutuoff',    artist: 'LISA',   track: 'Cut U Off' },
  { id: 'sweat',      artist: 'LISA',   track: 'Sweat' },
  { id: 'addicted',   artist: 'JISOO',  track: 'ADDICTED' },
  // JENNIE for the Netflix film "Steps" (2026-11-06). THE FULL TITLE, SUFFIX
  // AND ALL. This list feeds two matchers with different tolerances:
  // trackKey() (the week's scrobbles) strips (...) and so takes either
  // spelling, but fetchTrackPlays -> track.getInfo is an EXACT string lookup
  // and takes only the one fans actually scrobble. It shipped bare, and that
  // second path answered userplaycount=None against two accounts carrying 43
  // and 25 plays of it — Last.fm keeps the spellings as separate tracks and
  // autocorrect does not bridge them, so the all-time figure read 0 while
  // today and this week read correctly.
  // Must stay byte-identical to index.html's TRACKS entry; the two copies
  // feed the same Last.fm call from different surfaces and
  // test_track_titles_match.mjs fails if they drift.
  { id: 'sth',        artist: 'Jennie', track: 'Someone to Hold (from the Netflix Film "Steps")' },
  // LISA for the documentary ALWAYS LALISA (2026-11-18, 00:00 KST). THE BARE
  // TITLE — and that is a MEASUREMENT, not the house style.
  //
  // The entry above carries Spotify's full suffixed title because that is what
  // its scrobbles arrive as. I assumed the same here and probe-lastfm-title
  // said no. Asked 45 minutes after release, with autocorrect off and on:
  //   'Leave With Me'                              HIT   playcount 124
  //   'Leave With Me (Featured in Always Lalisa)'  MISS  Track not found
  //   'Leave With Me (Featured in Always LALISA)'  MISS  Track not found
  // So the suffix is Spotify's display title and not what scrobblers write.
  // fetchTrackPlays -> track.getInfo is an EXACT string lookup with no
  // normalisation, so the suffixed spelling would have returned nothing and
  // the all-time per-track figure would have sat at 0 while today and this
  // week — matched through trackKey(), which strips (...) — read correctly.
  // That is the "the card says 2" shape, and it is invisible from the page.
  //
  // THE RULE IS NOT "use Spotify's title", it is "use the one that resolves".
  // Run probe-lastfm-title.yml for the next release; it answers in seconds and
  // needs no account, because it asks about the track and not about a person.
  // Must stay byte-identical to index.html's TRACKS entry —
  // test_track_titles_match.mjs fails if the two copies drift.
  // Same recording, released again with a suffix — 3,183 plays, 1,100
  // listeners, i.e. 3.4% of this song's real total.
  { id: 'lwm',        artist: 'LISA',   track: 'Leave With Me', also: [
    { artist: 'Lisa', track: 'Leave With Me (Featured in Always Lalisa)' },
  ] },
  // JENNIE on "Grand Theft Auto VI: The Album" (2026-11-20, midnight local).
  // THE BARE TITLE, and that is a MEASUREMENT like the two entries above it.
  //
  // Last.fm already holds this as 'pOwEr tRiP' — stylized alternating caps,
  // which is how the credit reads — and probe-lastfm-title says the bare
  // spelling RESOLVES to it: track.getInfo('Jennie','Power Trip') hits
  // last.fm/music/Jennie/_/pOwEr+tRiP with autocorrect both off and on. So the
  // exact-string path is satisfied by this spelling, and the suffixed forms
  // ("Power Trip (From Grand Theft Auto VI: The Album)", with and without
  // quotes) do not exist on Last.fm at all — both MISS.
  //
  // The week/today path is safe either way: trackKey() lowercases before it
  // strips, so 'pOwEr tRiP' and 'Power Trip' both reduce to 'powertrip'. The
  // stylization is therefore invisible to our matcher and only ever mattered
  // to the exact lookup, which is the one that was probed.
  //
  // Probed at 3 listeners / 3 plays, hours into the release. Worth re-probing
  // if the all-time figure ever looks low against the daily one: that is the
  // shape of Last.fm having split the spellings into two tracks.
  // RE-PROBED 2026-11-29 because fans reported their Power Trip counts low,
  // which is the exact trigger the note above named. The suffixed form it
  // claimed "does not exist on Last.fm at all" now holds 11,913 listeners
  // across two credits — it did not exist when probed hours after release,
  // and the claim was never re-checked. Measured, all four distinct tracks:
  //
  //   Jennie                      / Power Trip                         114,938  <- this line
  //   Jennie                      / Power Trip (from GTAVI: The Album)  83,925  <- also[0]
  //   JENNIE, Grand Theft Auto VI / Power Trip (from GTAVI: The Album)   11,811  <- also[1]
  //   JENNIE, Grand Theft Auto VI / Power Trip                               1  <- also[2]
  //
  // TWO SPOTIFY RELEASES ARE WHY: 1cyE4XiRueT0ANCp3CuJOK is credited "JENNIE,
  // Grand Theft Auto VI" and 66owIEhGwAjAi2yPmwa2dU just "JENNIE", so what a
  // fan scrobbles depends on which one they played. On the SPOTIFY side those
  // two ids report the IDENTICAL play_count (5,333,737) — a merged count, so
  // /streams must keep counting one of them and summing would double count.
  // The split is a Last.fm-side problem only.
  //
  // The 1-play variant is kept deliberately: it costs one request per account
  // on a full read and currently represents one person, but it is a real
  // distinct track and the instruction was to count them all. Drop it first if
  // the call budget ever needs the room.
  { id: 'powertrip',  artist: 'Jennie', track: 'Power Trip', also: [
    { artist: 'Jennie',                      track: 'Power Trip (from GTAVI: The Album)' },
    { artist: 'JENNIE, Grand Theft Auto VI', track: 'Power Trip (from GTAVI: The Album)' },
    { artist: 'JENNIE, Grand Theft Auto VI', track: 'Power Trip' },
  ] },
  // JISOO for THE ANGRY BIRDS MOVIE 3 (2026-11-20, 2PM KST). The bare title,
  // confirmed by probe-lastfm-title after release rather than guessed — the
  // suffixed spellings Spotify uses do not exist as separate Last.fm tracks.
  // ADDED LATE, and that is the point of the note: the song was out for five
  // and a half hours before it was in this list, so nothing counted a play of
  // it in that window. The plays themselves are not lost — the day and week
  // figures are RE-DERIVED from each account's Last.fm history on every run
  // rather than accumulated, and adding a track to TRACKS invalidates the
  // per-user cache precisely so a new release cannot be served as a cached 0.
  // THE SUFFIXED TITLE, WITH ITS MISMATCHED QUOTES — straight open (U+0022),
  // curly close (U+201D). That is Spotify's own metadata, not a scrobbler
  // quirk: the identical string comes from the discography API (track
  // 43LLlCRgC6fYYqIaXGLmpd) and from every fan's scrobbles.
  //
  // THE BARE TITLE WAS CARRIED HERE FIRST AND HAD TO BE CHANGED. On 2026-11-22
  // Last.fm finished indexing and the two spellings are SEPARATE tracks:
  //   'Sun Showers (From "The Angry Birds Movie 3”)'  1,716 listeners
  //   'Sun Showers'                                      15 plays in total
  // track.getInfo is an exact-string lookup, so the bare title was reading a
  // near-empty track: one fan with 255 real plays returned userplaycount 0.
  // That is the "Someone to Hold" failure, caught this time by a daily check
  // instead of by someone noticing a zero.
  //
  // DAY AND WEEK COUNTS NEVER DEPENDED ON THIS and still do not — norm()/
  // trackKey strip the parenthetical on both sides, so they matched the whole
  // time. Only the all-time figure needed the exact spelling.
  //
  // MUST STAY BYTE-IDENTICAL to index.html's entry; test_track_titles_match
  // fails if they drift. Do not let an editor normalise the curly quote.
  { id: 'sunshowers', artist: 'JISOO',  track: 'Sun Showers (From "The Angry Birds Movie 3”)' },
  // LISA, out 2026-12-04T00:00:00Z. SPOTIFY'S TITLE, which is 'Christmas Came
  // Early' with NO "This Year" — the artwork lettering and the lnk.to landing
  // title both carry "This Year" and the official meta tags say "Christmas
  // COME Early This Year", so three plausible strings were in circulation and
  // only one of them is what a Spotify listener scrobbles. Taken from the
  // discovery probe reading Spotify's own discography, not from the artwork.
  // NOT YET AUDITED FOR LAST.FM VARIANTS: audit-track-spellings.yml is the
  // tool for that and it cannot run while the Last.fm key is Pro-gated
  // (error 33). Re-run it the day the key works; "This Year" is the variant
  // to look for, and unlike a parenthetical suffix trackKey() will NOT
  // collapse it, so if fans scrobble that form it needs its own `also` entry.
  { id: 'ccety',      artist: 'LISA',   track: 'Christmas Came Early' },
  // THE FOUR 1 BILLION PROJECT TARGETS, promoted to tracked songs 2026-12-16
  // at the owner's request so they count toward the daily and weekly goals.
  // They were /streams targets only since 2026-12-15: their Spotify totals
  // showed on the page and their share cards drew, but a fan scrobbling one
  // earned nothing and moved no goal.
  //
  // `track` MUST stay byte-identical to index.html's TRACKS entry, as the
  // notes on sunshowers and ccety above say. `artist: 'ROSÉ'` is NFC (one
  // U+00C9), matching every other ROSÉ entry in this file.
  //
  // NO `also:` LIST YET, AND THAT IS A KNOWN GAP. audit-track-spellings.yml
  // is what finds a song's other Last.fm spellings, and it needs the API key,
  // which is Pro-gated (error 33). These are catalogue singles with years of
  // scrobbles, so splits are likely -- Power Trip was 46% short from exactly
  // this. Run the audit for all four the day the key works, and expect the
  // fingerprint meanwhile: all-time low while daily looks right.
  { id: 'flower',     artist: 'JISOO',  track: 'FLOWER' },
  { id: 'solo',       artist: 'JENNIE', track: 'SOLO' },
  { id: 'ttte',       artist: 'ROSÉ',   track: 'toxic till the end' },
  { id: 'rockstar',   artist: 'LISA',   track: 'Rockstar' },
];

// A fresh per-track accumulator, one key per TRACKS entry, all at 0.
//
// EVERY counting object in this file must come from here rather than be
// written out, because the failure mode of a hand-written one is silent and
// looks exactly like the truth. The accumulate sites are all `obj[t.id] += n`
// over TRACKS; a missing key makes that `undefined + n` = NaN, NaN survives
// every later `+=`, and the publish line's `|| 0` turns it into a clean,
// plausible ZERO. No throw, no log, no missing field -- just a song reading
// "nobody played this" while the scrobbler reported real plays.
//
// Measured 2026-12-16: FLOWER / SOLO / toxic till the end / Rockstar joined
// TRACKS and not these literals, so every cron-written daily count for them
// was 0. The only fans showing anything were the ones who had opened the site
// that day, because the CLIENT posts its own scores and line ~1934's
// Math.max(..., previous) preserved them -- which made it look like a
// per-account problem rather than a server one.
const zeroCounts = () => Object.fromEntries(TRACKS.map(t => [t.id, 0]));

// Less Than a Lover leaves the campaign at the reset cutoff. Per-track ltal values
// are still stored (each fan's profile keeps them), but the *_all ranking sums drop
// ltal from that moment so it no longer affects leaderboard placement.
const LTAL_STOP_MS = Date.UTC(2026, 7, 17, 0, 0, 0); // 2026-08-17 00:00 UTC
const ltalInRank = () => Date.now() < LTAL_STOP_MS;

// ── Day boundary: 00:00 UTC (same logic as client) ────────────
// Day boundary = 00:00 UTC — Spotify's own rollover, and the same boundary
// index.html buckets scores against. It was computed as 2 AM Rome, which equals
// 00:00 UTC only on summer time; when DST ended on 2026-10-25 it slid to 01:00
// UTC and stopped matching. No hour or city is named here — the reset is
// formatted in the reader's local clock where it is displayed.
function getDayBounds() {
  const n = new Date();
  const dayStart = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
  return { from: Math.floor(dayStart / 1000), to: Math.floor((dayStart.getTime() + 86400000) / 1000) };
}
function getWeekBounds() {
  const { from: dayFrom } = getDayBounds();
  const dayFromDate = new Date(dayFrom * 1000);
  const dow = dayFromDate.getUTCDay();
  const daysToMon = dow === 0 ? 6 : dow - 1;
  const weekStart = new Date(dayFromDate.getTime() - daysToMon * 86400000);
  return { from: Math.floor(weekStart / 1000), to: Math.floor((weekStart.getTime() + 7 * 86400000) / 1000) };
}
function ddmm(date) {
  return `${String(date.getUTCDate()).padStart(2,'0')}/${String(date.getUTCMonth()+1).padStart(2,'0')}`;
}
function dayKey(unixSeconds) {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}
function fullDateLabel(date) {
  return `${String(date.getUTCDate()).padStart(2,'0')}/${String(date.getUTCMonth()+1).padStart(2,'0')}/${date.getUTCFullYear()}`;
}

// ── The Chartsfy day repair ────────────────────────────────────
//
// `user_daily_counts.chartsfy_counts` holds Chartsfy's per-track share of that
// day, as of the last run that counted it, BESIDE that day's totals.
//
// THE SHARE LIVES IN THE ROW, NOT IN REDIS, AND THAT IS THE WHOLE DESIGN. The
// first version kept it in a Redis key, which put the total and the share in
// two stores with no transaction between them: whichever was written first, a
// failure of the other either lost the correction or re-applied it on the next
// run, so an ordering had to be chosen and a loss accepted. The owner's framing
// removed the problem instead of managing it — keep Chartsfy's OWN day figure,
// take the larger of successive readings, and leave every other scrobbler's
// finished contribution alone:
//
//     others   = stored_total - chartsfy_counts      (derived, never stored)
//     repaired = others + max(chartsfy_counts, now)
//
// Which is the same arithmetic the Redis version computed — this is a
// robustness change, not a correctness fix — but now it is ONE atomic write,
// re-running is identical by construction, there is no baseline to advance and
// nothing to skip for want of a key. `others` is whatever is left after
// subtracting Chartsfy's part, so anything that legitimately raised the day in
// between (a client submit, a later extension read) is carried along untouched.
//
// Six hours past midnight, against a lag of ~1-2h. Generous on purpose: being
// early costs one no-op pass, being late loses the day for good, and those are
// not symmetrical. **It deliberately does not depend on Chartsfy's own
// schedule**, which is unmeasured — whether their hourly check runs at a fixed
// minute, staggered per account or drifting is not something we can see, and a
// window tuned to it would silently stop fitting when they changed it. The pass
// re-reads until the figure stops growing, which needs no such knowledge.
const CFY_REPAIR_WINDOW_S = 6 * 3600;

// Only Chartsfy fans, and written as its own upsert for the same reason
// `by_source` is: a batch upsert must carry the same columns for every row, and
// including this one for a fan who has no Chartsfy (or whose read failed this
// run) would write NULL over a share we had recorded. Its failure modes are
// both safe — the total is already written, and a missing share makes the next
// repair skip rather than guess.
async function storeChartsfyBaseline(sb, chartsfyByUser, dayFrom) {
  if (!sb || !chartsfyByUser.size) return 0;
  const k = dayKey(dayFrom);
  const rows = [];
  for (const [uid, c] of chartsfyByUser) {
    if (!c.today) continue;          // unread: leave whatever is recorded alone
    rows.push({ app_user_id: uid, day_key: k, chartsfy_counts: c.today });
  }
  if (!rows.length) return 0;
  const { error } = await sb
    .from('user_daily_counts')
    .upsert(rows, { onConflict: 'app_user_id,day_key' });
  if (error) throw error;
  return rows.length;
}

// Adds (now - baseline) onto yesterday's stored row. Returns what it did, so a
// run that repairs nothing can be told from one that was never asked to.
async function repairYesterdayChartsfy(sb, chartsfyByUser, dayFrom) {
  // `skippedTracks` starts NULL, not []. An empty array means "checked, every
  // tracked song has a column"; null means the check never ran because this
  // returned early. Absent is not zero — the same rule the baseline below is
  // built on.
  const out = { considered: 0, repaired: 0, noBaseline: 0, plays: 0, atHours: null, skippedTracks: null };
  if (!sb || !chartsfyByUser.size) return out;
  // Outside the window there is nothing left to catch, and re-reading every
  // fan's row all day would spend Supabase round trips to compute zero.
  const sinceMidnight = Math.floor(Date.now() / 1000) - dayFrom;
  if (sinceMidnight > CFY_REPAIR_WINDOW_S) return out;
  // HOW LATE THIS RUN IS, reported on every pass that actually recovers
  // something. This is the answer to "when can we stop looking", and it comes
  // from our own operation rather than from guessing Chartsfy's schedule: a
  // week of runs says what the real tail is, because a pass that recovers
  // plays at +4.5h is direct evidence that stopping at +4 would have lost
  // them. The 6h window was chosen without data; this is what will justify it
  // or move it.
  out.atHours = Math.round((sinceMidnight / 3600) * 10) / 10;

  const yKey = dayKey(dayFrom - 86400);
  const ids = [...chartsfyByUser.keys()].filter(id => chartsfyByUser.get(id).yesterday);
  if (!ids.length) return out;
  out.considered = ids.length;

  // SELECTED AS `*`, AND WHICH COLUMNS COME BACK IS THE POINT.
  //
  // This used to name all 25 TRACKS ids, so ONE unmigrated column threw the
  // whole repair away — every fan, every song. Found 2026-12-30: it had been
  // answering `column user_daily_counts.v12 does not exist` on every pass that
  // had work to do, caught into the payload, run still green. It read as
  // healthy because the passes OUTSIDE the 6h window return at the check above
  // without ever querying (`atHours: null`), so three runs in four looked
  // clean; of the runs that had something to repair it was failing 1 for 1.
  // That is exactly the failure each of the seven guarded per-track upserts
  // further down this file avoids with its own try/catch, and the repair was
  // the one path that never got the treatment.
  //
  // `*` IS SAFE HERE, and the comment it replaces was right about a thing this
  // function does not do. It warned that `*` would carry `by_source` and
  // `updated_at` into a write with no business rewriting them — true of a
  // `{ ...stored }`, and the row below is built field by field. `stored` is
  // read BY KEY ONLY (`stored[t.id]`, `stored.chartsfy_counts`) and never
  // spread, so nothing unasked-for can reach the upsert.
  //
  // And it answers the question for free: the keys that come back ARE this
  // table's columns, read from the data instead of from a second hand-written
  // list that would go stale the next time a song ships ahead of its migration.
  const { data: existing, error } = await sb
    .from('user_daily_counts')
    .select('*')
    .eq('day_key', yKey)
    .in('app_user_id', ids);
  if (error) throw error;
  const exMap = new Map((existing || []).map(r => [r.app_user_id, r]));

  // The songs this table can actually hold, taken from a row rather than from
  // a list. Every row of one table carries the same keys, so any one answers
  // it; with NO rows there is nothing to repair anyway, because every fan
  // below hits the `!stored` continue. So an empty set costs nothing here and
  // cannot invent a column.
  const present = new Set(existing && existing[0] ? Object.keys(existing[0]) : []);
  const repairable = TRACKS.filter(t => present.has(t.id));
  // NAMED, NEVER SILENT. A song with no column is a day of its Chartsfy plays
  // lost for good — Chartsfy holds about five days, so nothing recovers them
  // later — and a repair reporting `repaired: 3` with no mention of what it
  // could not touch reads as a complete job.
  out.skippedTracks = TRACKS.filter(t => !present.has(t.id)).map(t => t.id);

  const rows = [];
  for (const id of ids) {
    const now = chartsfyByUser.get(id).yesterday;
    const stored = exMap.get(id);
    // No row for that day means the fan was never counted then; there is
    // nothing to add to, and inventing a row from one source alone would
    // publish a day that never existed.
    if (!stored) continue;

    // ABSENT IS NOT ZERO. A null share means we never recorded what Chartsfy
    // had contributed by the time the day closed; reading it as 0 would make
    // the fan's whole Chartsfy day look new and add it on top of a row that
    // already holds most of it. Skipped, and counted so the skip is visible.
    const base = stored.chartsfy_counts;
    if (!base || typeof base !== 'object') { out.noBaseline++; continue; }

    // Chartsfy's own figure for that day, taking the larger of the two
    // readings. It only grows as Chartsfy catches up; a SMALLER re-read is a
    // play deleted upstream, not a retraction to act on, and subtracting would
    // take away plays a different scrobbler contributed.
    //
    // OVER `repairable`, NOT `TRACKS`: a song with no column cannot be written
    // and must not be counted as moved either, or `out.plays` would report
    // plays this pass did not recover.
    const merged = {};
    let moved = 0;
    for (const t of repairable) {
      const b = base[t.id] || 0;
      const n = now[t.id]  || 0;
      merged[t.id] = Math.max(b, n);
      moved += merged[t.id] - b;
    }
    // DEFENSIVE, not load-bearing, and marked so rather than left to read as
    // essential: `merged` replaces the stored baseline, so dropping a key would
    // make this row's `chartsfy_counts` forget a song it had recorded. Nothing
    // reads a past day's baseline once its window closes, so no figure depends
    // on this — it keeps the column honest as a record. Carried at its RECORDED
    // value, never max'd with `now`: the baseline means "what we have written
    // for this song", and for a song with no column that is nothing.
    for (const t of TRACKS) if (!(t.id in merged) && base[t.id] != null) merged[t.id] = base[t.id];
    if (!moved) continue;

    // `others` is derived, never stored: whatever the row holds minus the part
    // that was Chartsfy's. So a figure some OTHER source raised in the
    // meantime is carried along untouched, which is the half that makes this
    // safe to run repeatedly.
    //
    // `repairable` again: naming a column this table does not have is what
    // made the upsert reject the whole batch.
    const row = { app_user_id: id, day_key: yKey, chartsfy_counts: merged };
    for (const t of repairable) {
      const others = (stored[t.id] || 0) - (base[t.id] || 0);
      row[t.id] = Math.max(0, others) + merged[t.id];
    }
    rows.push(row);
    out.plays += moved;
  }

  if (rows.length) {
    const { error: upErr } = await sb
      .from('user_daily_counts')
      .upsert(rows, { onConflict: 'app_user_id,day_key' });
    if (upErr) throw upErr;
    out.repaired = rows.length;
  }
  return out;
}

// ── Past-leaderboard archive ───────────────────────────────────
async function archivePeriod(sb, period, periodKey, label, users) {
  if (!sb || !periodKey || !Object.keys(users).length) return;
  await sb.from('leaderboard_archive').upsert(
    { period, period_key: periodKey, label, users, archived_at: new Date().toISOString() },
    { onConflict: 'period,period_key' }
  );
}

// ── Daily badge tiers ─────────────────────────────────────────
const TIER_ICONS = ['🩷','💓','💗','💖','💝','⚡','🌟','👑','🔥','✨'];
function makeDailyTiers(base, shortName) {
  return TIER_ICONS.map((icon, i) => ({ min: base * (i + 1), mult: i + 1, label: `${shortName} ×${i + 1}`, icon }));
}
const DAILY_TIERS = {
  jump:     makeDailyTiers(80, 'JUMP'),
  shutdown: makeDailyTiers(36, 'SHUT DOWN'),
  ddududu:  makeDailyTiers(20, 'DDU-DU'),
  ltal:     makeDailyTiers(30, 'LESS THAN A LOVER'),
  go:       makeDailyTiers(30, 'GO'),
};
function getDailyBadge(trackId, count) {
  const tiers = DAILY_TIERS[trackId] || [];
  let badge = null;
  for (const t of tiers) { if (count >= t.min) badge = t; }
  return badge;
}
function buildTodayStamps(todayCounts) {
  const stamps = {};
  for (const t of TRACKS) {
    const count = todayCounts[t.id] || 0;
    const badge = getDailyBadge(t.id, count);
    if (badge) stamps[t.id] = { mult: badge.mult, icon: badge.icon, label: badge.label, count };
  }
  return stamps;
}

async function persistStamp(sb, username, todayKey, stamps) {
  if (!sb || !Object.keys(stamps).length) return;
  const { data } = await sb.from('user_stamps').select('stamps')
    .eq('lfm_username', username).eq('day_key', todayKey).maybeSingle();
  const merged = data?.stamps || {};
  for (const [id, s] of Object.entries(stamps)) {
    if (!merged[id] || s.mult >= merged[id].mult) merged[id] = s;
  }
  await sb.from('user_stamps').upsert(
    { lfm_username: username, day_key: todayKey, stamps: merged, updated_at: new Date().toISOString() },
    { onConflict: 'lfm_username,day_key' }
  );
}

// A scrobbler handle as it should be compared and fetched. People write a
// Stats.fm handle as '@name', and some linked it that way; Stats.fm's own API
// does not resolve '@name' and answers with nothing, so that account silently
// contributes zero. Trim and drop the '@'.
const normHandle = (u) => String(u || '').trim().replace(/^@+/, '');

// ONE BUILDER FOR AN ACCOUNT'S KEY -- the loop's duplicate check (every source)
// and the skip list (lastfm/librefm only). Shared by the account loop and the
// prune. Two hand-written copies is how v2 failed, and the first draft of v3
// re-created it in a new costume: the prune spelled the handle
// `.trim().toLowerCase()` and missed `normHandle`'s leading-@ strip, so a board
// handle stored as `@hafsablink` -- there is one -- would be marked under
// `lastfm:hafsablink` and pruned under `lastfm:@hafsablink`, deleting the
// record in the run that wrote it. Silently, exactly as before.
const acctKeyOf = (type, username) => `${type}:${normHandle(username).toLowerCase()}`;

// ── Last.fm helpers ───────────────────────────────────────────
// The spelling TRACKS currently uses, as one string. A cache entry records the
// signature it was written under so that CORRECTING A TITLE invalidates it —
// the per-id check cannot, because the id does not change. See `covered`.
// PER TRACK, not one string for the whole list. A single global signature
// answers "has anything changed?" and nothing more, so the only response to a
// mismatch is to re-read all twenty titles for every account — which, with
// multi-account fans, measured 185 Last.fm calls per user and bought THREE
// users in a 150-second run. Correct, and so slow the board would take days
// to come back.
//
// Per track it answers "WHICH titles changed?", and the answer to the Sun
// Showers correction is one. Re-reading one figure costs one call.
const trackSig = (t) => `${t.artist}\u001f${t.track}`
  // `also` IS PART OF THE SIGNATURE. Without it, adding a spelling leaves
  // every cached entry valid and idle fans keep being served the old, low
  // all-time figure indefinitely — the same way the Sun Showers title
  // correction failed to reach anyone who had stopped scrobbling.
  + (t.also || []).map(a => `\u001e${a.artist}\u001f${a.track}`).join('');
const TRACKS_SIG = Object.fromEntries(TRACKS.map(t => [t.id, trackSig(t)]));

const LASTFM_RETRYABLE_ERRORS = new Set([8, 11, 16]);
// 29 = Rate Limit Exceeded, kept SEPARATE from the three above because it needs
// a different answer. An 8/11/16 is this one request's bad luck, so sleeping on
// it privately is right. A 29 is the KEY being over budget: every other request
// in flight is about to get one too, so the whole run has to slow down.
const LASTFM_RATE_LIMIT_ERROR = 29;
// 6 = "Track not found" — NOT A FAILURE, and treating it as one took the board
// down the moment "Sun Showers" was added to TRACKS. Last.fm creates a track's
// page on its first scrobble anywhere, so for the first hours of a release
// track.getInfo answers 6 for a song thousands of people are playing. That
// throw propagated out of refreshUser's Promise.all and failed the WHOLE user,
// so one brand-new title failed every account that had scrobbled anything:
// 46 of 51 on run 44721468785, every one of them "error 6: Track not found".
// The five that survived were the idle ones, which skip the per-track reads
// altogether — which is the shape that identifies this rather than a key
// problem.
//
// A track with no page has a userplaycount of 0 for everyone, so 0 is the
// honest answer and the only one that lets the other 17 figures through.
const LASTFM_TRACK_NOT_FOUND = 6;
// "Pro Required" -- the whole API key refused, not one account. Last.fm began
// returning it on every method on 2026-12-01. Permanent until the key's owner
// holds Pro or Last.fm exempts it, so it is never worth retrying.
const LASTFM_PRO_REQUIRED = 33;
// WHICH TITLES CAME BACK 6, so that swallowing the error cannot hide a title
// WE have wrong. That is the real risk here: error 6 is also what a misspelled
// entry in TRACKS returns, and "Someone to Hold" already cost this repo an
// all-time figure that read 0 while the day and week counts were correct. A
// missing title is reported in the response body and the workflow warns on it,
// so a release-day 6 (which clears itself) and a permanently wrong title (which
// does not) look the same for one day and then diverge.
//
// Module-level like lfmCalls, and zeroed per run for the same reason.
let lfmMissingTracks = new Set();
// Linked accounts skipped because the same account is on the row twice under
// two spellings. REPORTED rather than silently dropped: a skip nobody can see
// is how a fan's second real account would disappear and look fine.
//
// Module-level because the dedup happens inside refreshUser while the response
// is assembled in the handler — a run-scoped const was out of scope there and
// threw ReferenceError on the first row that had a duplicate. Zeroed per run,
// like lfmCalls and lfmMissingTracks, or it reports every duplicate this
// container has ever seen.
let duplicateAccounts = [];
// Linked Last.fm/Libre.fm accounts that answered 404/403 this run — the account
// is not there. Isolated rather than fatal (see the catch in refreshUser), and
// REPORTED for the same reason duplicates are: an account quietly contributing
// nothing is indistinguishable from a fan who stopped listening.
//
// Measured 2026-11-22 over the whole board: 83 of 353 handles fail, spread
// across 44 of 212 entries. Ten of the 83 cannot be usernames at all (a pasted
// profile URL, a pasted page title, two email addresses, a Spotify user id,
// placeholder text). The rest are well-formed, which does NOT establish the
// account was deleted — 'Kat', 'CAMILA', 'Faith', 'JOSEPHINE' are first names
// typed into the Last.fm field and were never accounts. A string cannot tell
// "deleted" from "never entered correctly", so this list is named for what is
// observed (the fetch failed) and not for a cause it cannot know.
let deadAccounts = [];

// Kept SEPARATE from deadAccounts on purpose: these are accounts we could not
// read because the API key is refused (error 33), which says nothing about the
// account itself — see the note at the push site. Reported under their own
// heading so a reader is never invited to go and "fix" a handle that is fine.
let proAccounts = [];

// ── THE SKIP LIST'S EVIDENCE, COLLECTED PER ACCOUNT ──────────────────────────
//
// refreshUser isolates each account and does NOT rethrow for a fan who still
// has something readable, so the only place the handler used to learn of a 404
// was the all-dead rethrow -- a second reason `hits` almost never accumulated.
// These carry the per-account outcome out to the handler, which owns deadList.
//
// Keys are `type:handle`, matching `acctKey` in the loop, so the mark, the
// skip and the prune all speak one language. Applied ONCE after the user loop
// rather than per fan: fans refresh three at a time, and draining a shared
// array mid-flight would hand one fan's marks to another's drain.
let lfmAcctFail = [];    // failed this run, with the real error text
let lfmAcctAlive = [];   // read successfully this run
let lfmAcctSkipped = []; // on the skip list, not asked this run
// Set by the handler, which is where deadList lives. Defaults to "nothing is
// dead" so refreshUser behaves normally for any caller that never sets it --
// a test harness, or a future second entry point.
let lfmAcctIsDead = () => false;

// One line per Chartsfy account the watermark read this run. Module-level and
// surfaced in the response, following deadAccounts/proAccounts, because a value
// returned only from refreshUser never reaches the run log -- and the 600-play
// ceiling this replaced was live for days with nothing but a console.warn to
// say so. A diagnostic nobody can read is the fault this file keeps recording.
let chartsfyWindowLog = [];

// THE LAST.FM <-> EXTENSION DEDUP, REPORTED THE SAME WAY AND FOR THE SAME
// REASON. It ships gated OFF, so the field that matters most is the one saying
// it did not run: a reader seeing nothing cannot tell "no twins" from "never
// asked", and this file records that confusion four times over. `ran` is true
// only when the gate was open AND the extension read succeeded, so a zero under
// `ran: true` really does mean this fan had no twins.
let lfmDedupLog = [];

// ── THE NON-CAMPAIGN ARTIST CAPTURE, REPORTED ON THE SAME TERMS ─────────────
//
// Reported at all because NOTHING PUBLISHED READS THIS STORE YET except the
// daily to-do list, and a to-do list with an unticked box is exactly what a
// silent write failure looks like. The raw Chartsfy store shipped with the same
// hazard and got `RAW STORE FAILED` for the same reason: a store nobody watches
// fails quietly and surfaces a year later as an empty history.
//
// Only fans with something to say appear, so a board of 184 Last.fm-only fans
// does not bury the handful this covers -- the "317 identical lines" fault.
let todoArtistLog = [];

// WHY THERE IS A RATE GATE HERE AT ALL — the scrobble outage of early November
// 2026, reported as "no están contando mis reproducciones desde hace días".
//
// refreshUser fired 18 Last.fm calls per account inside one Promise.all, three
// accounts at a time, with no pacing: ~54 requests in flight and ~70/s
// sustained against a documented ceiling (ToS 4.4) of an average of 5/s. So
// the key was exhausted a few seconds into every run, and because the board is
// walked in a fixed order (Object.values of the stored object), it was always
// the SAME users who got served and always the same ones who did not:
//
//   run of 2026-11-03 10:08 UTC   refreshed  46 · failed 155 (152 of them a 29)
//   run of 2026-11-02 20:31 UTC   refreshed  88 · failed 112 ( 99 of them a 29)
//
// and the 46 were a strict subset of the 88 — a prefix, not a scatter, which is
// what a drained bucket looks like and what a flaky API does not. Everyone past
// the cut-off kept their last-known numbers (refreshUser throws, the caller
// keeps the old entry), so the board looked populated and healthy while three
// quarters of it was frozen.
//
// ONE key serves this cron, /api/lastfm (every visitor), /api/artwork and
// /api/control-ranking, so the cron never has the whole budget to itself and
// has to run under the ceiling rather than at it.
//
// A single shared slot clock, so the pacing holds however many callers a
// Promise.all launches at once: each request claims the next free instant and
// sleeps until it. Per function instance, which is the scope of one cron run.
const LFM_RATE_PER_SEC = Number(process.env.LASTFM_RATE_PER_SEC || 4);
let lfmNextSlot = 0;
let lfmCalls = 0;

// How many linked Chartsfy accounts this run SKIPPED because the counting gate
// is off. Module-level and zeroed per run, like lfmCalls. Reported rather than
// merely implied: the whole hazard of a gate is that "off" and "nobody has
// linked one" look identical from the outside, so a figure of 0 would be read
// as "the gate is doing nothing" when it may be the only thing standing between
// the board and a double count.
let chartsfyGated = 0;

async function lfmSlot() {
  lfmCalls++;
  const now = Date.now();
  const at  = Math.max(now, lfmNextSlot);
  lfmNextSlot = at + 1000 / LFM_RATE_PER_SEC;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
}
// A 29 is the key's budget, not this request's, so the back-off goes on the
// SHARED clock. Sleeping privately would leave the other callers queued behind
// an unchanged clock, and they would all resume hammering in unison.
function lfmPenalty(ms) { lfmNextSlot = Math.max(lfmNextSlot, Date.now() + ms); }

// ── ONCE THE KEY IS REFUSED, STOP ASKING FOR THE REST OF THE RUN ────────────
//
// Error 33 is a fact about the KEY, not about the request, so the second call
// of a run already knows the answer to the three-hundredth. Before this, a run
// sent 314 requests that could not succeed (measured, run 47026631525) and
// spent 100s of its 240s budget doing it — four runs a day, ~1,250 refused
// requests, every one of them a round trip to a service we have just asked for
// an exemption. Asking politely while hammering the door is not a good look,
// and it is the one part of this outage that is ours to stop.
//
// PER-RUN AND NEVER PERSISTED, which is the whole safety of it. The flag is
// reset at the top of every run, so the first Last.fm call of the next run
// goes out for real and the pipeline heals BY ITSELF within one run of the key
// working again — no deploy, no manual switch, nothing to remember. Caching
// "Last.fm is off" in Redis would have been the obvious version and would have
// kept it off after an exemption landed, which is exactly the failure this
// file records for the Sun Showers title and the `bu_lfm_dead_v1` key: a
// cached verdict outliving the thing it was a verdict about.
//
// It throws the SAME shape lfmFetch would have thrown, error code attached, so
// every caller downstream — the per-account isolation, the all-dead guard,
// markMiss, the proRequired counter — behaves identically to a real refusal.
// A short-circuit that threw something of its own wording would silently
// change all four, which is the mistake the all-dead guard's note describes.
let lfmKeyRefused = false;
function keyRefusedError() {
  const err = new Error(
    `Last.fm error ${LASTFM_PRO_REQUIRED}: Pro Required - key refused earlier this run, not re-asked (HTTP 403)`);
  err.lfmError = LASTFM_PRO_REQUIRED;
  err.noRetry  = true;
  return err;
}

async function lfmFetch(params, attempt = 0) {
  // Before the slot clock: a call we are not making must not take a pacing
  // slot either, or 300 skipped calls would still cost 300/LFM_RATE_PER_SEC
  // seconds of sleep and the run would be no faster than before.
  if (lfmKeyRefused) throw keyRefusedError();
  const url = LASTFM_BASE + '?' + new URLSearchParams({ ...params, api_key: LASTFM_KEY, format: 'json' });
  let data;
  await lfmSlot();
  try {
    const r = await fetch(url);
    if (!r.ok) {
      // READ THE BODY BEFORE THROWING. Last.fm sends its own error code in the
      // body even on a non-2xx, and `HTTP 403` discards the one detail that
      // separates "this key is switched off" (error 33, everybody) from "this
      // profile is private" (a plain 403, one account). Throwing only the
      // status is why the Pro-only change could be counted as 201 ordinary
      // per-account refusals and leave every workflow green.
      let body = null;
      try { body = await r.json(); } catch { /* not JSON: keep the status */ }
      const code = body && body.error;
      // The status stays IN the message: the per-account isolation below and
      // markMiss both test /HTTP (404|403)/, and dropping it would turn a
      // private profile into a fatal error for the whole fan.
      const err = new Error(code
        ? `Last.fm error ${code}: ${body.message || ''} (HTTP ${r.status})`
        : `Last.fm HTTP ${r.status}`);
      if (code) err.lfmError = code;
      // Trip the breaker on the FIRST 33. Nothing else trips it: a 29 is the
      // budget and recovers within the same run, a 500 is their bad morning
      // and the next account may well succeed.
      if (code === LASTFM_PRO_REQUIRED) lfmKeyRefused = true;
      // Retrying a refused key costs ~2s per call and cannot succeed. With
      // every method returning 33, that was the whole run budget.
      if (code === LASTFM_PRO_REQUIRED) err.noRetry = true;
      throw err;
    }
    data = await r.json();
  } catch (e) {
    if (!e?.noRetry && attempt < 2) {
      await new Promise(res => setTimeout(res, 500 * 3 ** attempt));
      return lfmFetch(params, attempt + 1);
    }
    throw e;
  }
  if (data?.error) {
    if (data.error === LASTFM_RATE_LIMIT_ERROR && attempt < 3) {
      // Seconds, not the 500ms the others get: a rate limit that has already
      // tripped does not clear in half a second. The recursion's own lfmSlot()
      // is what performs the wait, so this both backs THIS request off and
      // holds everyone else.
      lfmPenalty(2000 * 2 ** attempt);
      return lfmFetch(params, attempt + 1);
    }
    if (LASTFM_RETRYABLE_ERRORS.has(data.error) && attempt < 2) {
      await new Promise(res => setTimeout(res, 500 * 3 ** attempt));
      return lfmFetch(params, attempt + 1);
    }
    const err = new Error(`Last.fm error ${data.error}: ${data.message || ''}`);
    // Carried numerically so a caller can test the CODE rather than regex the
    // message, which is how `rateLimited` has to do it below and is fragile.
    err.lfmError = data.error;
    throw err;
  }
  return data;
}

// Libre.fm implements the same AudioScrobbler 2.0 API as Last.fm (no api_key).
async function librefmFetch(params) {
  const url = LIBREFM_BASE + '?' + new URLSearchParams({ ...params, format: 'json' });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Libre.fm HTTP ${r.status}`);
  const data = await r.json();
  if (data?.error) throw new Error(`Libre.fm error ${data.error}: ${data.message || ''}`);
  return data;
}

async function fetchTrackPlays(username, artist, track, fetchFn = lfmFetch) {
  let d;
  try {
    d = await fetchFn({ method: 'track.getInfo', artist, track, username });
  } catch (e) {
    // "Track not found" is an answer, not an outage — see LASTFM_TRACK_NOT_FOUND.
    // Libre.fm's error object has no code attached, hence the message fallback.
    const code = e?.lfmError;
    if (code === LASTFM_TRACK_NOT_FOUND || /error 6\b/.test(String(e?.message || ''))) {
      lfmMissingTracks.add(`${artist} — ${track}`);
      return 0;
    }
    throw e;
  }
  return parseInt(d?.track?.userplaycount || '0', 10);
}

// ── ONE SONG, SEVERAL LAST.FM TRACKS ────────────────────────────────────────
//
// Last.fm files a song under (artist, title) and will happily hold the same
// song several times when a release carries more than one credit or title.
// Power Trip, probed 2026-11-29 after fans reported their counts looking low:
//
//   Jennie                      / Power Trip                          114,938
//   Jennie                      / Power Trip (from GTAVI: The Album)   83,925
//   JENNIE, Grand Theft Auto VI / Power Trip (from GTAVI: The Album)    11,811
//   JENNIE, Grand Theft Auto VI / Power Trip                                1
//
// Asking for the bare title alone saw 114,938 of 210,675 plays — a 46%
// undercount, ~12,000 listeners invisible. The day/week path never had this
// problem: trackKey() strips the parenthetical and the artist compare is
// `includes`, so every variant matches. Only the all-time figure, which comes
// from Last.fm's EXACT (artist, title) lookup, was short.
//
// THE DEDUP IS NOT OPTIONAL, because Last.fm autocorrects. 'pOwEr tRiP'
// resolves to name='Power Trip' artist='Jennie' with the SAME mbid as the bare
// title, so querying both spellings would add one track's plays twice and
// invent plays nobody made. So this sums by Last.fm's RESOLVED identity
// (mbid when present, else resolved artist+name) and skips a variant that
// collapses onto one already counted. That makes a redundant variant harmless
// rather than harmful, which is what lets `also` be edited without re-probing
// every spelling by hand.
async function fetchTrackInfo(username, artist, track, fetchFn = lfmFetch) {
  let d;
  try {
    d = await fetchFn({ method: 'track.getInfo', artist, track, username });
  } catch (e) {
    const code = e?.lfmError;
    if (code === LASTFM_TRACK_NOT_FOUND || /error 6\b/.test(String(e?.message || ''))) {
      lfmMissingTracks.add(`${artist} — ${track}`);
      return null;
    }
    throw e;
  }
  const plays = parseInt(d?.track?.userplaycount || '0', 10);
  const name  = String(d?.track?.name || track);
  const art   = String(d?.track?.artist?.name || d?.track?.artist || artist);
  const mbid  = String(d?.track?.mbid || '');
  return { plays, key: mbid || `${art.toLowerCase()}\u001f${name.toLowerCase()}` };
}

// Sum one song across every Last.fm track it is filed under. A track with no
// `also` costs exactly one request, as before — 19 of the 20 are unchanged.
async function fetchTrackPlaysAll(username, t, fetchFn = lfmFetch) {
  const variants = [{ artist: t.artist, track: t.track }, ...(t.also || [])];
  const seen = new Set();
  let total = 0;
  for (const v of variants) {
    const r = await fetchTrackInfo(username, v.artist, v.track, fetchFn);
    if (!r || seen.has(r.key)) continue;
    seen.add(r.key);
    total += r.plays;
  }
  return total;
}

async function fetchArtistPlays(username, artist, fetchFn = lfmFetch) {
  const d = await fetchFn({ method: 'artist.getInfo', artist, username });
  return parseInt(d?.artist?.stats?.userplaycount || '0', 10);
}

// The account's whole-library scrobble count. One cheap call that answers the
// only question worth asking before the expensive ones: has this account
// recorded ANY play since we last looked? If it has not, none of the 16
// per-track all-time totals can have moved, and the week's scrobble list cannot
// have gained a row either — so 17 of the 18 requests are re-reading numbers we
// already hold.
//
// null means "could not tell" (missing or unparseable — Libre.fm does not
// always answer with a playcount), which falls through to the full refresh.
// Never 0 for that case: 0 is a real answer from a brand-new account and would
// match a cached 0 forever.
async function fetchUserPlaycount(username, fetchFn = lfmFetch) {
  const d  = await fetchFn({ method: 'user.getInfo', user: username });
  const pc = parseInt(d?.user?.playcount, 10);
  return Number.isFinite(pc) ? pc : null;
}

async function fetchRecentScrobbles(username, from, to, maxPages = 50, fetchFn = lfmFetch) {
  const results = [];
  let page = 1;
  while (true) {
    const d = await fetchFn({ method: 'user.getRecentTracks', user: username, from, to, limit: 200, page });
    const tracks = d?.recenttracks?.tracks || d?.recenttracks?.track || [];
    const arr = Array.isArray(tracks) ? tracks : [tracks];
    results.push(...arr.filter(t => t['@attr']?.nowplaying !== 'true'));
    const total = parseInt(d?.recenttracks?.['@attr']?.totalPages || '1');
    if (page >= total || page >= maxPages) break;
    page++;
  }
  return results;
}

// Title key for campaign matching: drop (feat…)/[remix] parentheticals, then all
// spacing + punctuation, so a stylized or re-spaced scrobble still matches the
// campaign entry — "SaWaDiKa" / "Sa Wa Di Ka" / "SaWaDiKa (Thai Ver.)" all → key
// "sawadika". Still a FULL-title match (not a prefix), so "GO" never catches
// "Good". Mirrors the extension ingest matcher so every source counts alike.
function trackKey(s) {
  return String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9]/g, '');
}
// Accent-insensitive artist compare — ROSÉ scrobbles as "Rosé" or "Rose", so a
// plain includes('rosé') drops every non-accented play (new trick is ROSÉ's only
// track, so it was the only one affected). Strip diacritics on both sides.
const deAccent = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// ── A REMIX OR A LIVE CUT IS A DIFFERENT RECORDING, NOT A SPELLING ──────────
//
// Decided 2026-11-29: do not count remixes or live versions "unless they are
// merged by spotify itself". Spotify decides, not us — which is a better rule
// than any taste call, because it is checkable.
//
// WHY THIS IS A SEPARATE TEST AND NOT A CHANGE TO trackKey(): trackKey strips
// (...) and [...] so that a RELEASE SUFFIX still matches, and that part must
// not break — 'Power Trip (from GTAVI: The Album)', 'Sun Showers (From "The
// Angry Birds Movie 3")' and 'Leave With Me (Featured in Always Lalisa)' are
// the same recording under a longer name. The same strip also silently folded
// in 'DDU-DU DDU-DU (Remix)' and '(Live)'. So the bracket content is now
// EXAMINED rather than discarded, and only markers that denote a different
// recording disqualify a match.
//
// MEASURED, not assumed: a Spotify-style ' - Remix' suffix never matched in
// the first place, because trackKey keeps the suffix's letters
// ('ddududduduremix' != 'ddududdudu'). Only the parenthetical forms were ever
// counted, which is why brackets are the only thing this inspects.
//
// It is applied ONLY to the scrobbled title, never to our own `t.track`. A
// tracked song whose official title one day contains "Version" would other-
// wise stop matching itself — a trap worth avoiding even though no current
// title does.
const DIFFERENT_RECORDING = /\b(?:remix(?:es|ed)?|live|ver|version|instrumental|acoustic|karaoke|a\s*cappella|demo|reprise|sped\s*up|slowed|music\s*video|performance\s*video|dance\s*practice|mv)\b/i;

// Exactly the text trackKey() throws away. A ' - suffix' is already fatal to
// the match (above), so brackets are the whole story.
// WHAT THE TITLE SAYS ABOUT ITSELF, BEYOND THE SONG'S NAME: the bracketed
// segments, and a Spotify-style ' - Remix' / ' - Live' suffix.
//
// THE DASH HALF IS HERE FOR api/statsfm.js, AND THAT IS WHY ALL FOUR COPIES
// CARRY IT. On this matcher and the two other title-EQUALITY ones a dash
// suffix is already fatal — trackKey/keyName keep the suffix's letters, so
// 'ddududduduremix' never equals 'ddududdudu' — so inspecting it changes
// nothing here. api/statsfm.js matches by PREFIX, where 'ddu-du ddu-du -
// remix' matches outright. Writing the rule two different ways for two
// different matchers is how they drift; one text in four places is checkable,
// and test_artist_credit_parity.mjs drives all four over the same titles.
//
// Split on a SPACED dash only. 'DDU-DU DDU-DU' must survive intact, and it
// does because its hyphens have no spaces around them.
function variantText(s) {
  const str = String(s || '');
  const brackets = (str.match(/\(([^)]*)\)|\[([^\]]*)\]/g) || []).join(' ');
  const parts = str.split(/\s+[-–—]\s+/);
  return (brackets + ' ' + (parts.length > 1 ? parts.slice(1).join(' ') : '')).trim();
}

// SPOTIFY'S MERGES OVERRIDE THE EXCLUSION. When Spotify folds a version into
// the original, every id in the group returns the IDENTICAL play_count — that
// is what collapse_merged() in fetch_artist_streams.py detects, and what
// `merged_with` records on the group side. Spotify is then calling them one
// product, so a scrobble of that version counts.
//
// EMPTY BECAUSE NOTHING IS MERGED, measured 2026-11-29 across all NINE tracked
// DDU-DU DDU-DU variants: 903,916,577 / 96,008,604 / 82,306,248 / 43,300,854 /
// 14,269,431 / 11,076,652 / 8,708,746 / 5,689,630 / 4,103,382 — every one
// distinct. So nothing is being let through today, and that is a measurement
// rather than a default.
//
// HOW TO RE-READ IT: run `check-spotify-merges.yml` — one dispatch, one
// verdict. It groups every tracked Spotify variant of a campaign song and
// reports any that share a play_count. Verified 2026-11-29 across all 20
// campaign songs: only DDU-DU DDU-DU has tracked variants at all (nine), and
// none is merged. Spotify both merges and re-splits, so a title here is as
// removable as it is addable, and the verdict is DATED — re-run it rather than
// inherit this note, which is the mistake the Power Trip comment made.
//
// KNOWN BLIND SPOT, stated rather than implied away: the exclusion keys on
// marker WORDS, so a live recording titled '- ARENA TOUR OSAKA' or
// '- TOKYO DOME' carries no marker and would be counted if a fan scrobbled it
// in brackets. No such spelling exists on Last.fm today (audit-track-spellings
// .yml found none), so there is no current undercount or overcount — but
// marker matching is not airtight by construction.
const SPOTIFY_MERGED_VARIANTS = new Set([]);

function isDifferentRecording(name) {
  const v = variantText(name);
  if (!v || !DIFFERENT_RECORDING.test(v)) return false;
  return !SPOTIFY_MERGED_VARIANTS.has(String(name || '').trim().toLowerCase());
}

function trackMatches(name, artist, t) {
  return !isDifferentRecording(name)
      && trackKey(name) === trackKey(t.track)
      && deAccent(artist).includes(deAccent(t.artist));
}

// WHICH tracked song a Last.fm/Libre.fm/ListenBrainz scrobble is, or null.
//
// Factored out of countByTrack so the DEDUP and the COUNTING cannot disagree
// about what a scrobble is. They must be the same rule or a play can be dropped
// as a twin of one song while being counted toward another -- a mismatch that
// shows up as a figure that is short by a few, with nothing anywhere to say so.
// The Chartsfy side has `cfyTrackIdFor` for exactly this reason.
export function lfmTrackIdFor(s) {
  const name   = (s?.name || '').toLowerCase();
  // `|| s.artist` FELL THROUGH TO THE OBJECT and threw -- see the note that
  // used to live here, now below in countByTrack's caller history: Last.fm
  // sends { '#text': '…' }, and an EMPTY '#text' is falsy, so `||` handed back
  // the object and .toLowerCase() blew up, failing that fan's whole refresh.
  const artist = String(s?.artist?.['#text'] ?? s?.artist ?? '').toLowerCase();
  for (const t of TRACKS) if (trackMatches(name, artist, t)) return t.id;
  return null;
}

function countByTrack(scrobbles) {
  const counts = {};
  for (const t of TRACKS) counts[t.id] = 0;
  // ONE RULE, shared with the dedup -- see lfmTrackIdFor above, which also
  // carries the `?? ` / String() hardening that a malformed credit needs (an
  // empty '#text' is falsy, so `||` once handed back the object itself and
  // .toLowerCase() threw, failing that fan's whole refresh with nothing in any
  // log; found by test_artist_credit_parity feeding the matchers an empty
  // credit).
  for (const s of scrobbles) {
    const id = lfmTrackIdFor(s);
    if (id) counts[id]++;
  }
  return counts;
}

// ── ListenBrainz helpers ──────────────────────────────────────
async function lbFetch(path, params = {}) {
  const qs = Object.keys(params).length ? '?' + new URLSearchParams(params) : '';
  const r = await fetch(LB_BASE + path + qs, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`ListenBrainz HTTP ${r.status}`);
  return r.json();
}

async function fetchLbTrackCounts(username) {
  const counts = {}; for (const t of TRACKS) counts[t.id] = 0;
  const d = await lbFetch(`stats/user/${encodeURIComponent(username)}/recordings`, { count: 100, range: 'all_time' });
  for (const rec of d?.payload?.recordings || []) {
    const name   = (rec.track_name  || '').toLowerCase().trim();
    const artist = (rec.artist_name || '').toLowerCase();
    for (const t of TRACKS) {
      if (trackMatches(name, artist, t)) { counts[t.id] += rec.listen_count || 0; break; }
    }
  }
  return counts;
}

async function fetchLbArtistPlays(username) {
  try {
    const d = await lbFetch(`stats/user/${encodeURIComponent(username)}/artists`, { count: 100, range: 'all_time' });
    const bp = (d?.payload?.artists || []).find(a => (a.artist_name || '').toLowerCase().includes('blackpink'));
    return bp?.listen_count || 0;
  } catch { return 0; }
}

async function fetchLbRecentListens(username, from, to) {
  const results = [];
  let maxTs = to;
  for (let page = 0; page < 50; page++) {
    const d = await lbFetch(`user/${encodeURIComponent(username)}/listens`, { min_ts: from, max_ts: maxTs, count: 100 });
    const listens = d?.payload?.listens || [];
    if (!listens.length) break;
    results.push(...listens);
    if (listens.length < 100) break;
    maxTs = listens[listens.length - 1].listened_at - 1;
    if (maxTs < from) break;
  }
  return results;
}

function countLbByTrack(listens) {
  const counts = {}; for (const t of TRACKS) counts[t.id] = 0;
  for (const l of listens) {
    const name   = (l.track_metadata?.track_name  || '').toLowerCase().trim();
    const artist = (l.track_metadata?.artist_name || '').toLowerCase();
    for (const t of TRACKS) {
      if (trackMatches(name, artist, t)) { counts[t.id]++; break; }
    }
  }
  return counts;
}

export const zeroArtistCounts = () => Object.fromEntries(WR_MEMBERS.map(m => [m, 0]));

// The five display names above as this store's five column names. One place,
// so the column order can never be read off the object's key order by accident.
const TODO_ARTIST_COLUMN = {
  BLACKPINK: 'bp', JISOO: 'jisoo', JENNIE: 'jennie', 'ROSÉ': 'rose', LISA: 'lisa',
};

// ── WRITE TODAY'S NON-CAMPAIGN ARTIST COUNTS ────────────────────────────────
//
// One row per (fan, day, source), merged upward by user_artist_day_merge() --
// see supabase/2027_01_user_artist_days.sql for why greatest() and not replace.
//
// A SOURCE THAT DID NOT ANSWER IS SKIPPED, NOT WRITTEN AS ZERO. `read` is set
// only by a branch that really got a list back; a throttled Stats.fm window and
// a payload cached before this field existed both leave it false. Because the
// store merges upward a zero would in fact be harmless to the figures -- but it
// would stamp `updated_at` and `songs_seen` as though the day had been measured,
// and the next person reading this table cannot tell a measured zero from an
// unmeasured one.
//
// AN ALL-ZERO READ IS STILL WRITTEN, and that is the opposite case: a fan whose
// ListenBrainz answered and held nothing but campaign tracks genuinely scored
// nothing here, and the row is the evidence that we looked.
//
// NEVER THROWS. A diagnostic store must not be able to fail a refresh that has
// already computed every published figure; the reason is pushed to the report
// instead, because this is the one store with no other reader to notice.
async function writeTodoArtistDays(sb, appUserId, day, byArtist, username) {
  if (!sb || !appUserId || !day) return;
  for (const [source, v] of Object.entries(byArtist)) {
    if (!v || !v.read) continue;
    const args = {
      p_app_user_id: String(appUserId),
      p_day_key: day,
      p_source: source,
      p_songs_seen: v.songsSeen || 0,
      p_truncated: !!v.truncated,
    };
    for (const m of WR_MEMBERS) args['p_' + TODO_ARTIST_COLUMN[m]] = v.counts[m] || 0;
    try {
      const { error } = await sb.rpc('user_artist_day_merge', args);
      if (error) throw new Error(error.message || String(error));
      const total = WR_MEMBERS.reduce((s, m) => s + (v.counts[m] || 0), 0);
      // Only when there is something to say: a source that answered and found
      // no non-campaign plays is the common case and not worth a line.
      if (total > 0 || v.truncated) {
        todoArtistLog.push({
          user: username, source, counts: { ...v.counts },
          songsSeen: v.songsSeen || 0, truncated: !!v.truncated,
        });
      }
    } catch (e) {
      todoArtistLog.push({
        user: username, source, failed: String(e && e.message || e),
      });
    }
  }
}

// ── EVERY OTHER BLACKPINK LISTEN, BY ARTIST ─────────────────────────────────
//
// The companion to countLbByTrack above, for the daily to-do list, where any
// song by one of the five counts and not only the 25 campaign tracks.
//
// DISJOINT FROM countLbByTrack BY CONSTRUCTION. It walks the same listens and
// keeps only the ones that matcher refuses -- `trackMatches`, the same
// function, asked the same question -- so a listen cannot land in both halves
// however that matcher changes. That matters because the to-do list ADDS this
// to the campaign figures it reads from user_daily_counts, which ListenBrainz
// already feeds: anything counted twice here is counted twice on the list.
//
// THE CREDIT RULE IS wrCreditedTo AND THE TITLE RULE STAYS trackMatches.
// They answer different questions and this is the one place both are needed at
// once: "is this a tracked song" is a title question with an artist check
// attached, while "whose song is this" has only the name to go on. The shared
// rule is what keeps `JENNIE, Grand Theft Auto VI` credited to JENNIE on this
// list and on the Wrapped both, and `LiSA` -- the Japanese singer, whose anime
// songs sit in plenty of BLINK libraries -- credited to nobody on either.
//
// A listen credited to two of ours counts for BOTH. The list is five
// independent "did they touch this artist" questions, not a total that could
// double; `Lady Gaga, BLACKPINK` is a BLACKPINK play and nothing else, and a
// member collaboration is a play for each of them.
export function countNonCampaignLbArtists(listens) {
  const out = zeroArtistCounts();
  for (const l of listens || []) {
    const name   = (l.track_metadata?.track_name  || '').toLowerCase().trim();
    const artist = (l.track_metadata?.artist_name || '').toLowerCase();
    if (TRACKS.some(t => trackMatches(name, artist, t))) continue;
    // The RAW credit string, not the lowercased copy trackMatches wants: the
    // look-alike guard is case-SENSITIVE, so handing it `lisa` would defeat the
    // one thing standing between BLACKPINK's LISA and somebody else's row.
    for (const m of wrCreditedTo(l.track_metadata?.artist_name || '')) {
      if (m in out) out[m]++;
    }
  }
  return out;
}

// Chartsfy returns the same plain { track, artist } shape ListenBrainz does,
// so it goes through the SAME trackMatches rather than getting a matcher of
// its own. There are already four title matchers across five paths here, and
// the last time one drifted the extension and Stats.fm counted
// `DDU-DU DDU-DU (Remix)` toward the campaign track for a month while Last.fm
// fans did not -- the same number meaning two different things depending on
// how a fan listened. Nothing new to keep in step is the whole point.
// WHICH tracked song is this play, or none. Split out of countCfyByTrack
// rather than copied beside it: the watermark below needs a play's track id to
// key its dedup entry, and a second copy of the matching rule is exactly the
// drift the comment above is about. countCfyByTrack now calls this, so there is
// still one Chartsfy matcher and it is still trackMatches.
function cfyTrackIdFor(p) {
  const name   = (p?.track  || '').toLowerCase().trim();
  const artist = (p?.artist || '').toLowerCase();
  for (const t of TRACKS) {
    if (trackMatches(name, artist, t)) return t.id;
  }
  return null;
}

function countCfyByTrack(plays) {
  const counts = {}; for (const t of TRACKS) counts[t.id] = 0;
  for (const p of plays) {
    const id = cfyTrackIdFor(p);
    if (id) counts[id]++;
  }
  return counts;
}

// ── THE CHARTSFY WATERMARK ──────────────────────────────────────
//
// WHY THE WHOLE-WINDOW READ HAD TO GO. This branch used to ask Chartsfy for
// min(weekFrom, yesterday) -> now on EVERY hourly run: 2 days on a Monday, 7 by
// Sunday. Measured 2026-12-24/25 against a real account at ~395 plays/day, that
// is ~2,800 plays by Sunday; Chartsfy pages at 50 and CAPS there whatever we
// ask (asked 200, got 50); and every page costs PACE_MS = 1100 because their
// 429 carries `retry-after: 1`. So a Sunday read is 56 pages = 62 SECONDS for
// ONE account, against SCROBBLE_RUN_BUDGET_MS = 240s for the whole 213-row
// board -- and fetchChartsfyPlays rightly returns null rather than a short
// week, so the fan counted ZERO. Every run, every day, reported by nothing but
// one console.warn.
//
// IT FAILED IN THE WORST DIRECTION: a light account fits under the cap and a
// heavy one never does, so Chartsfy "worked" for a 650-plays-a-YEAR test
// account and was dead for exactly the fans a streaming campaign runs on.
//
// Raising the cap cannot fix it and neither can going faster -- both measured,
// both written up in api/chartsfy-auth.js. The budget is per client_id, shared
// across every fan, so ~200 linked accounts cost ~200 SEQUENTIAL pages at any
// pace. Only asking for less fixes it.
//
// SO: READ ONLY WHAT IS NEW. Runs are an hour apart and only the last hour is
// ever new -- one page. Same lever that took Last.fm from ~32 calls a fan to
// ~4, and the same hazard it carried: a figure that ACCUMULATES can drift,
// where one re-derived from scratch every run is self-correcting. Three things
// bound that here, and none is optional:
//
//  1. PER-DAY BUCKETS, NOT A RUNNING TOTAL. Every window the callers want
//     (today, yesterday, this week) is day-aligned, because getDayBounds and
//     dayKey are both UTC midnight. So the cache stores a count per UTC day and
//     each figure is SUMMED from those buckets on every run. A wrong bucket can
//     only ever be wrong for its own day; it cannot leak into the others, and
//     nothing is carried forward as an opaque total.
//
//  2. DEDUP BY PLAY, so a re-read is free. Chartsfy re-checks Last.fm hourly
//     and drops `nowplaying` tracks, so a play can ARRIVE LATE carrying an
//     earlier timestamp -- after our watermark has already passed it. The read
//     therefore starts CFY_OVERLAP_MS before the watermark and every counted
//     play is keyed `<playedAt>|<trackId>`; a key we already hold is skipped.
//     Without the overlap those late plays are lost; without the dedup the
//     overlap counts them twice.
//
//  3. THE READ CAN NEVER OUTRUN THE DEDUP WINDOW. Both the read floor and the
//     `seen` pruning use CFY_MAX_LOOKBACK_H, so every play a read can possibly
//     return is one whose key is still held. Widen one without the other and a
//     re-read silently double counts -- which is the one failure mode here that
//     INFLATES, and this repo is explicit that inflation is the worse kind
//     because it flatters and nobody reports it.
//
// A gap longer than the lookback loses whatever fell in it, for good. That is
// recorded (`gapAt`) rather than smoothed over, so a short week reads as a
// known hole instead of a quiet wrong number.
const CFY_WINDOW_KEY     = 'bu_cfy_window_v1';
const CFY_OVERLAP_MS     = 3 * 3600_000;   // re-read this far behind the watermark
// 50, NOT A ROUND NUMBER PICKED FOR FEEL: the repair below needs YESTERDAY, and
// at 23:59 today yesterday 00:00 is 48 hours behind. Anything under 48 leaves a
// cold start holding a partial yesterday depending on the hour it ran, which is
// a figure that is wrong only sometimes -- the hardest kind to notice. 50 is 48
// plus slack. The first version was 30 and §7 caught it.
const CFY_MAX_LOOKBACK_H = 50;             // the hard ceiling on any one read
const CFY_COLD_PAGES     = 30;            // only ever spent on a cold/stale start
const CFY_KEEP_DAYS      = 10;             // the week plus yesterday, with slack
const CFY_TTL_S          = 60 * 60 * 24 * 40;

// ── THE CHARTSFY/EXTENSION DEDUP ────────────────────────────────
//
// MEASURED 2026-12-27, not assumed. The owner wired one Spotify account
// through BOTH routes -- the BU extension straight to us, and Web Scrobbler ->
// Last.fm -> Chartsfy -> us -- and asked whether the two sides carry the same
// plays. Over a settled two-hour window: Chartsfy 44, extension 40, MATCHED
// 40. That is 100% of the extension's plays, median offset ONE SECOND, max 6s,
// eleven of them on the same second. Every one of those plays was being added
// into todayCounts and weekCounts twice.
//
// (An earlier read of the same pair said 58%. That window ended at `now` and
// Chartsfy lags Last.fm by ~33 minutes, so its tail was simply missing. The
// figure was the window, not the data -- see &ending_hours_ago= in
// chartsfy-auth.js.)
//
// THE DANGEROUS CASE IS NOT THE ONE THIS FIXES, and it is why the rule below
// is as narrow as it is. Campaign streamers run the SAME PLAYLIST ON SEVERAL
// SPOTIFY ACCOUNTS AT ONCE. If account A feeds the extension and account B
// feeds Last.fm, their plays also land within seconds of each other -- and
// those are TWO REAL STREAMS, two royalties, two plays the fan earned. A dedup
// that collapses them deletes work somebody did, which is worse than the
// over-count it is fixing: an inflated number annoys, a deleted play drives a
// fan off. Timestamps alone CANNOT tell the two situations apart, so three
// things narrow it instead:
//
//   1. THE TRACK MUST MATCH. A Chartsfy play of JUMP can only ever cancel an
//      extension play of JUMP. On its own this does not separate the two cases
//      (parallel accounts play the same song too), but it removes every
//      accidental collision with an ADJACENT, different track -- which with the
//      skipper running is a play every 90 seconds.
//   2. THE TOLERANCE IS TIGHT. The measured same-event offset was 0-6s, so 15
//      covers it with margin while staying far below any realistic gap between
//      two separately-started streams. Two tabs a fan opened by hand are
//      seconds to minutes apart and drift from there.
//   3. ONE TO ONE. An extension play cancels at most ONE Chartsfy play, so a
//      single row can never wipe a run of them.
//
// Still not proof, and it is not claimed as proof: a fan who starts two
// accounts within fifteen seconds on the same song loses one. `CFY_DEDUP_TOL_S`
// exists so that can be tightened without a deploy, and every run reports what
// it dropped and the widest offset it dropped at, so the figure is tunable
// against data rather than against this paragraph.
const CFY_DEDUP_TOL_MS = Math.max(0, Math.min(120,
  Number(process.env.CFY_DEDUP_TOL_S || 15) || 15)) * 1000;

// AN ALLOWLIST, NOT A TRUTHINESS TEST -- the same shape as
// chartsfyCountingEnabled, and for the same reason: `CFY_DEDUP=false` is a
// non-empty string and therefore truthy in JS, and so is `disabled`, which is
// a plausible thing to type into a box with that name. The recognised words
// turn it OFF, so a typo fails to the decided state (deduping) rather than
// silently restoring the double count.
function cfyDedupEnabled(env = process.env) {
  const raw = String(env.CFY_DEDUP ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

// LAST.FM <-> EXTENSION. Shipped defaulting **OFF** on 2026-12-28 and flipped
// **ON** the same day; it now matches cfyDedupEnabled above, and SFM_DEDUP
// below is the only one still off.
//
// The extension sends every qualifying Spotify play straight to us; its only
// gate is `profile.enabled === false`. So a fan whose Spotify ALSO scrobbles to
// Last.fm -- Spotify's own connection, Pano, Web Scrobbler -- has one listen
// arriving twice, and until this nothing subtracted that pair. It is invisible
// today only because the Pro gate (error 33) means Last.fm contributes nothing;
// buying Pro switches it on with no deploy, because `lfmKeyRefused` is per-run
// and never persisted.
//
// ON SINCE 2026-12-28, AND THE UNLOCK CONDITION BELOW WAS SATISFIED BY A
// MEASUREMENT ALREADY TAKEN -- not by a new one. Kept verbatim is why it was
// off: the Chartsfy dedup shipped ON only after `?overlap=1` sized it (40 of 40
// twins, median 1s, widest 6s), and this pair was held back because "no such
// measurement exists for this pair and none can be taken while the key is
// refused, because the offsets come from Last.fm plays we cannot read".
//
// THAT LAST CLAUSE IS FALSE, and the timestamp audit is what showed it.
// CHARTSFY'S `playedAt` IS LAST.FM'S `date.uts` RELAYED -- Chartsfy reads the
// fan's Last.fm -- so the 40-of-40 run WAS a measurement of this very clock
// pair: a Last.fm-stamped play time against an extension-stamped one. What
// Chartsfy adds is latency in handing us the play, not an offset inside the
// timestamp. Both sides stamp the play's START (extension `startedAt`, Last.fm
// `date.uts`), so 1s median / 6s widest against a 15s tolerance is this pair's
// number, obtained without the key. The caveat that belongs with it: those were
// the owner's own test accounts, and a clock offset is a property of the two
// sources rather than of the fan, so it transfers -- the density caveat on
// `?overlap=1` applies to the MATCHING, not to the offset.
//
// So the reasoning that held it back ("dropping on an unmeasured tolerance is
// the one direction that cannot be undone") still stands; the tolerance simply
// is not unmeasured. Re-measure directly once the key works -- that is a
// confirmation, not a precondition.
//
// LANDED BEFORE PRO ON PURPOSE, which is the whole reason it could go in blind.
// While the key is refused there are no Last.fm plays to dedup against, so this
// flip is a NO-OP today and becomes live the moment the key works, in the same
// run -- `lfmKeyRefused` is per-run and never persisted. Flipping it afterwards
// instead would race a deploy against the first refresh that succeeds, and an
// inflated DAY keeps its floor for good (the Math.max guards below), so the gap
// is the one cost here that cannot be taken back.
//
// NOT FIXED BY THIS, said plainly: the dedup runs at the day/week counting
// sites only. All-time still double counts for a both-linked fan, because
// Last.fm hands us one `userplaycount` integer with no breakdown and there is
// nothing to subtract from it.
//
// An OFF-allowlist, so a typo fails to the decided state (ON) rather than
// silently reversing it: `LFM_DEDUP=disabled` is a non-empty string and would
// read as truthy under any truthiness test. Turning it off takes a COMMIT, not
// the redeploy button -- a Vercel env var is read by a BUILD.
function lfmDedupEnabled(env = process.env) {
  const raw = String(env.LFM_DEDUP ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

// Its own dial, NOT shared with CFY_DEDUP_TOL_S. The two pairs have different
// upstreams and measured differently: Chartsfy re-reads Last.fm hourly and
// batches, while a Last.fm scrobble is stamped by the player at play time, so
// there is no reason to expect one number to fit both. Sharing a constant would
// also mean tuning this pair silently retunes the measured one.
const LFM_DEDUP_TOL_S  = Number(process.env.LFM_DEDUP_TOL_S || 15);
const LFM_DEDUP_TOL_MS = Math.max(0, LFM_DEDUP_TOL_S) * 1000;

// ── STATS.FM <-> LAST.FM: the BIGGEST pair on the board, and its own gate ────
//
// Measured 2026-12-28 rather than guessed at, which overturned the ordering
// this work was started on: 16 fans carry both Stats.fm and Last.fm against 11
// carrying the extension and Last.fm, so the extension pair shipped first was
// the SECOND biggest. The reasoning that picked it -- "Last.fm reaches 86% of
// the board, so any intersection is mostly that source's own size" -- is also
// wrong: only 16 of 48 Stats.fm fans have Last.fm at all. Fans largely pick one
// scrobbler, so these intersections are far smaller than the reach suggests and
// have to be counted, not inferred.
//
// Both sources read the fan's Spotify, so a fan running both reports the same
// listening twice, exactly as the extension pair does.
//
// OFF FOR THE SAME REASON AS LFM_DEDUP, and it is not caution for its own
// sake: the offsets between a Stats.fm play and the matching Last.fm scrobble
// have never been measured, and they CANNOT be while the key is Pro-refused,
// because half of every pair is a Last.fm play we cannot read. Over-dedup
// deletes a real play and is afterwards indistinguishable from a play never
// made; under-dedup over-counts and is recoverable. So the wiring lands now
// and the arithmetic waits for the number.
//
// UNLOCK CONDITION: once the key works, measure the offsets for a fan carrying
// both, read the widest against SFM_DEDUP_TOL_S, then set SFM_DEDUP=1 -- with a
// COMMIT, not the redeploy button.
//
// WHAT THIS PAIR DOES NOT FIX, stated here because it is invisible from the
// code: 3 fans carry Last.fm AND Stats.fm AND the extension. Per-pair rules do
// not compose. One play down three routes counts 3; dropping its single
// Last.fm copy leaves 2, whichever pair drops it. Closing that needs an
// extension<->Stats.fm rule, which has no Last.fm in it and so is double
// counting TODAY, Pro gate or not.
function sfmDedupEnabled(env = process.env) {
  const raw = String(env.SFM_DEDUP ?? '').trim().toLowerCase();
  return ['1', 'true', 'on', 'yes'].includes(raw);
}

// A third dial, not shared with either of the other two. Stats.fm is an import
// pipeline with its own lag, Chartsfy re-reads Last.fm hourly, and a Last.fm
// scrobble is stamped by the player at play time -- three different clocks,
// and no reason one number fits all three. Sharing would also mean tuning this
// pair silently retunes the one that was actually measured.
const SFM_DEDUP_TOL_S  = Number(process.env.SFM_DEDUP_TOL_S || 15);
const SFM_DEDUP_TOL_MS = Math.max(0, SFM_DEDUP_TOL_S) * 1000;

// Same allowlist shape again, for the same reason. OFF stops the raw store and
// leaves every published figure untouched -- the counters do not read this
// table.
function cfyStoreEnabled(env = process.env) {
  const raw = String(env.CFY_STORE ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

const CFY_STORE_CHUNK = 500;

// ── KEEP THE PLAYS, NOT JUST THE TALLY ─────────────────────────────────────
//
// Called BEFORE the dedup, deliberately. `dropExtensionTwins` is right for
// counting and wrong for a permanent record: its tolerance is knowingly
// imperfect (measured 2026-12-27 under the skipper, 15s matched 30 of 33 twins
// and the tail runs between 45s and 90s), so baking today's figure into stored
// rows would make it unfixable. Stored raw, a better tolerance can be applied
// at read time; the campaign counters still see the deduped list.
//
// A FAILURE HERE MUST NOT COST A COUNT. The counting path is proven and this
// write is new, so every error is caught and reported rather than thrown: the
// worst case is a gap in a table nothing published depends on yet.
async function storeChartsfyRawPlays(sb, appUserId, chartsfyUsername, plays) {
  if (!cfyStoreEnabled()) return { stored: false, rows: 0, reason: 'off' };
  if (!sb || !appUserId || !chartsfyUsername) return { stored: false, rows: 0, reason: 'no-client' };

  // OCCURRENCE IS GROUPED BY THE COLUMNS THE CONSTRAINT NAMES, exactly, and on
  // the stored strings rather than a lowercased form of them -- Postgres
  // compares the text case-sensitively, so a key that normalised here would
  // assign occurrences the constraint disagrees with, and the re-read would
  // stop being a no-op.
  const nth = new Map();
  const rows = [];
  for (const p of plays) {
    const ms = Date.parse(p?.playedAt);
    if (!Number.isFinite(ms)) continue;              // same guard as the tally
    const artist = String(p?.artist ?? '').trim();
    const track  = String(p?.track  ?? '').trim();
    if (!artist || !track) continue;                 // both are NOT NULL
    const played_at = new Date(ms).toISOString();
    const k = `${played_at}|${artist}|${track}`;
    const n = nth.get(k) || 0;
    nth.set(k, n + 1);
    rows.push({
      app_user_id: appUserId,
      chartsfy_username: chartsfyUsername,
      artist, track, played_at,
      occurrence: n,
      // A CACHE, never the identity. Null for an untracked play, which is the
      // population this table exists for -- re-derivable from the strings when
      // the matcher improves.
      track_id: cfyTrackIdFor(p),
    });
  }
  if (!rows.length) return { stored: true, rows: 0 };

  let written = 0;
  for (let i = 0; i < rows.length; i += CFY_STORE_CHUNK) {
    const chunk = rows.slice(i, i + CFY_STORE_CHUNK);
    try {
      // ignoreDuplicates => ON CONFLICT DO NOTHING, which is what makes the 3h
      // overlap re-read free instead of doubling.
      const { error } = await sb.from('chartsfy_scrobbles').upsert(chunk, {
        onConflict: 'app_user_id,chartsfy_username,played_at,artist,track,occurrence',
        ignoreDuplicates: true,
      });
      if (error) return { stored: false, rows: written, reason: error.message || 'insert failed' };
      written += chunk.length;
    } catch (e) {
      return { stored: false, rows: written, reason: e?.message || 'insert threw' };
    }
  }
  return { stored: true, rows: written };
}

// The fan's extension plays over the same span, as track -> sorted timestamps.
// null means UNREAD, which is NOT the same as "they have none": an unread
// extension side must leave Chartsfy's plays alone, because dropping on a
// failed read would delete plays nobody could see had gone.
// `spotifyAccount` is OPTIONAL and is only ever passed by the probe. Production
// deliberately pools every account a fan runs, because the dedup is one-to-one
// and rows in a (track, +/-tolerance) bucket are interchangeable for counting.
// A MEASUREMENT cannot pool them: one exposed fan runs 56 accounts, and at that
// density a play finds SOME same-song neighbour whether or not it is the same
// event, so an unscoped match rate is not evidence about the tolerance.
async function extensionTimesByTrack(sb, appUserId, fromMs, toMs, spotifyAccount = null) {
  if (!sb || !appUserId) return null;
  const PAGE = 1000, CAP = 20000;
  const out = new Map();
  try {
    for (let off = 0; off < CAP; off += PAGE) {
      // PAGED: PostgREST silently caps a select at 1000 rows and returns a
      // complete-looking result. A truncated read here would under-dedup, i.e.
      // fail toward the status quo -- but silently, which is the part that
      // matters.
      let sel = sb.from('extension_scrobbles')
        .select('listened_at, track_id')
        .eq('app_user_id', appUserId);
      if (spotifyAccount) sel = sel.eq('spotify_account', spotifyAccount);
      const { data, error } = await sel
        .gte('listened_at', new Date(fromMs).toISOString())
        .lt('listened_at', new Date(toMs).toISOString())
        // `id` completes the sort. `listened_at` is second-granular and a fan
        // can run dozens of Spotify accounts, so ties are the norm, not the
        // edge -- and an unordered tie makes a paginated read hand the same
        // row back on two pages. Here that is the IRREVERSIBLE direction: a
        // phantom duplicate becomes an extra dedup candidate, which can cancel
        // a real Last.fm play that nothing afterwards can tell from a play
        // never made. Measured on the Wrapped's community total, which came
        // back four different ways for one quantity (api/wrapped.js allRows).
        .order('listened_at', { ascending: true })
        .order('id', { ascending: true })
        .range(off, off + PAGE - 1);
      if (error) return null;
      if (!data || !data.length) break;
      for (const r of data) {
        const ms = Date.parse(r?.listened_at);
        if (!Number.isFinite(ms) || !r?.track_id) continue;
        if (!out.has(r.track_id)) out.set(r.track_id, []);
        out.get(r.track_id).push(ms);
      }
      if (data.length < PAGE) break;
    }
  } catch { return null; }
  for (const arr of out.values()) arr.sort((x, y) => x - y);
  return out;
}

// Drop each Chartsfy play that has an unclaimed extension play of the SAME
// TRACK within the tolerance. Pure, so the rule can be driven directly by a
// test instead of inferred from the cron's behaviour.
//
// NEAREST FIRST, and the reason is NOT the one first written here. That said
// "a far play would claim the twin a nearer one needed, and the nearer one
// would survive as a duplicate" -- which sounds right and is false. Worked
// through: when nearest and first-in-range actually diverge, first-in-range
// drops MORE, because pairing greedily across a wide gap frees a tight
// candidate for the next play. It fails toward deleting plays, not toward
// keeping them.
//
// What nearest-first really buys is that no pair is ever made across a wide
// gap while a tight one is available. That matters twice: the drop stays the
// conservative one when the pairing is ambiguous, and `maxOffsetMs` keeps
// meaning "how far apart the same event looked" rather than an artefact of
// iteration order -- which is the number the tolerance will be tuned against.
// Sorting the Chartsfy plays by time then keeps the pairing stable run to run.
//
// `msOf` DEFAULTS TO CHARTSFY'S SHAPE so every existing call is unchanged, and
// exists because Last.fm states a play's time as `date.uts` (Unix SECONDS, as a
// string) while Chartsfy sends an ISO `playedAt`. Taking an accessor keeps one
// pairing rule for every source instead of a second copy per shape -- and a
// second copy is what this file records going wrong four times over, as four
// title matchers that drifted.
export function dropExtensionTwins(plays, extByTrack, idOf, tolMs,
                                   msOf = (p) => Date.parse(p?.playedAt)) {
  if (!extByTrack || !(extByTrack instanceof Map) || !extByTrack.size) {
    return { kept: plays, dropped: 0, maxOffsetMs: 0, offsets: [] };
  }
  const used = new Map();                       // track -> Set of claimed indices
  const timed = plays.map((p, i) => ({ p, i, ms: msOf(p) }))
    .sort((a, b) => (a.ms - b.ms) || (a.i - b.i));
  // `offsets` EXISTS FOR THE PROBE, and it is why the probe measures the real
  // rule instead of a copy of it. A mirrored pairing cannot detect a change to
  // the branch it mirrors -- so the number that a tolerance gets tuned against
  // has to come out of this function, not out of a second implementation that
  // happens to agree with it today.
  const drop = new Set();
  let dropped = 0, maxOffsetMs = 0;
  const offsets = [];
  // SIGNED TOO, because |offset| cannot tell a CLOCK SKEW from genuine jitter
  // and the two have opposite fixes: a skew is a constant to subtract, jitter
  // is a tolerance to widen. The extension stamps with the fan's own browser
  // clock while Stats.fm's instant is derived from Spotify's, so a machine
  // running a minute fast shifts every offset the same way -- which reads as
  // "this pair is loose" in an absolute median and is nothing of the kind.
  // A separate array, never a change to `offsets`: ?overlap=1 reads that one
  // and a silent change of meaning there is the fault this file keeps logging.
  const signedOffsets = [];
  for (const { p, i, ms } of timed) {
    if (!Number.isFinite(ms)) continue;
    const id = idOf(p);
    if (!id) continue;                          // untracked plays are not counted anyway
    const times = extByTrack.get(id);
    if (!times || !times.length) continue;
    if (!used.has(id)) used.set(id, new Set());
    const claimed = used.get(id);
    let best = -1, bestD = Infinity, bestSigned = 0;
    for (let j = 0; j < times.length; j++) {
      if (claimed.has(j)) continue;
      // + = the CANDIDATE MAP's stamp is the later of the two. Said in terms of
      // the parameter and not of one caller: this function is called with the
      // extension as the candidate map, with Stats.fm as the candidate map, and
      // by ?sfmlfm=1 with Stats.fm against Last.fm, so a comment naming any one
      // source reads as a fact about the sign and is wrong for the other two.
      const signed = times[j] - ms;
      const d = Math.abs(signed);
      if (d > tolMs) continue;
      if (d < bestD) { bestD = d; best = j; bestSigned = signed; }
    }
    if (best < 0) continue;
    claimed.add(best);                          // ONE TO ONE
    drop.add(i);
    dropped++;
    offsets.push(bestD);
    signedOffsets.push(bestSigned);
    if (bestD > maxOffsetMs) maxOffsetMs = bestD;
  }
  return { kept: plays.filter((_, i) => !drop.has(i)), dropped, maxOffsetMs, offsets, signedOffsets };
}

// ── THE OFFSET PROBE: how far apart do the SAME listen's two reports land? ──
//
// This is the measurement `LFM_DEDUP` is gated on. The Chartsfy dedup was
// switched on only after `?overlap=1` sized it (40 of 40 twins, median 1s,
// widest 6s); this pair has no such number because the Pro gate refuses the
// key, and dropping on an unmeasured tolerance is the one direction that
// cannot be undone.
//
// IT MEASURES THE REAL PAIRING RULE. `dropExtensionTwins` is called with the
// production accessor and production resolver and its `offsets` are read back,
// rather than a second implementation that agrees with it today. The number
// has to transfer to the live path or it is worth nothing.
//
// AGGREGATES ONLY. The repository is public, so Actions logs are public: this
// returns counts, percentages and second-offsets, and never a title, an artist,
// a username other than the one asked for, or an individual timestamp.
//
// FOUR WAYS IT REFUSES A VERDICT, each because the alternative reads as an
// answer. Every one of these was learned on the Chartsfy side:
//   - the key is refused (error 33). A Pro-gated read returns NO plays, which
//     is identical to "this fan listened to nothing" and supports the opposite
//     conclusion. This is the state the whole repo is in today.
//   - either side is empty. `matched: 0` out of nothing reads as "disjoint,
//     safe to enable" and means "there was nothing to compare".
//   - the extension read hit its cap. An arbitrary slice of one side produces a
//     zero indistinguishable from a real zero.
//   - several Spotify accounts are pooled on the extension side. One exposed
//     fan here runs 56; at that density a play will find SOME same-song
//     neighbour whether or not it is the same event, so a high match rate stops
//     being evidence. `ext_account` scopes it.
async function lastfmExtOverlap({ sb, handle, appUserId, endingHoursAgo, hours,
                                  extAccount = null, tolSweepS = [5, 15, 45, 90] }) {
  // RE-PROBE THE KEY, for the reason spelled out on sfmLfmOverlap: the flag is
  // module-level and reset only at the top of a REFRESH run, so on a warm
  // lambda a probe would inherit a refusal from an earlier request and report
  // Pro as lapsed when it is not.
  lfmKeyRefused = false;
  const out = {
    handle, hours, endingHoursAgo,
    windowSettled: endingHoursAgo >= 1,
    extAccount: extAccount || null,
    verdict: null, refusedBecause: [],
  };
  // A WINDOW ENDING AT `now` CANNOT MEASURE THIS. Spotify's own Last.fm
  // connection and the third-party scrobblers all lag, so the newest minutes
  // hold extension plays whose Last.fm twin has not arrived yet and every one
  // of them reads as "not a duplicate". The Chartsfy probe measured 58% in that
  // zone against 100% one window back.
  if (!out.windowSettled) out.refusedBecause.push('window ends too recently (pass ending_hours_ago>=1)');

  const toMs   = Date.now() - endingHoursAgo * 3600_000;
  const fromMs = toMs - hours * 3600_000;
  out.windowFrom = new Date(fromMs).toISOString();
  out.windowTo   = new Date(toMs).toISOString();

  // ── the Last.fm side ──
  let scrobbles = null;
  try {
    scrobbles = await fetchRecentScrobbles(
      handle, Math.floor(fromMs / 1000), Math.floor(toMs / 1000), 12, lfmFetch);
  } catch (e) {
    const msg = String(e?.message || e);
    out.lastfmError = msg;
    // NAMED, not folded into "no plays". Error 33 is a fact about the KEY and
    // says nothing whatever about this fan -- the Pro gate fires before the
    // user lookup, so even a username that cannot exist answers 33.
    out.lastfmProGated = /error 33|Pro Required/i.test(msg) || /HTTP 403/.test(msg);
    out.refusedBecause.push(out.lastfmProGated
      ? 'Last.fm key is Pro-gated (error 33) -- this says nothing about the fan'
      : `Last.fm read failed: ${msg}`);
  }
  if (scrobbles) {
    // Only the tracked songs can pair at all: the extension side is keyed by
    // track_id, so an untracked play has nothing to match against.
    const tracked = scrobbles.filter(s => !!lfmTrackIdFor(s));
    out.lastfmPlays        = scrobbles.length;
    out.lastfmTrackedPlays = tracked.length;
    out.lastfmTruncated    = scrobbles.length >= 12 * 200;
    if (out.lastfmTruncated) out.refusedBecause.push('Last.fm read hit the 12-page cap');
    if (!tracked.length) out.refusedBecause.push('no tracked Last.fm plays in this window');
    scrobbles = tracked;
  }

  // ── the extension side ──
  const extByTrack = await extensionTimesByTrack(
    sb, appUserId, fromMs - 120_000, toMs + 120_000, extAccount || null);
  if (!extByTrack) {
    out.extensionRead = false;
    out.refusedBecause.push('extension read failed');
  } else {
    out.extensionRead  = true;
    out.extensionPlays = [...extByTrack.values()].reduce((n, a) => n + a.length, 0);
    if (!out.extensionPlays) out.refusedBecause.push('no extension plays in this window');
  }

  // HOW MANY SPOTIFY ACCOUNTS ARE POOLED, asked separately because
  // extensionTimesByTrack filters on app_user_id ALONE and cannot answer it.
  if (sb && appUserId) {
    try {
      const { data } = await sb.from('extension_scrobbles')
        .select('spotify_account')
        .eq('app_user_id', appUserId)
        .gte('listened_at', new Date(fromMs - 120_000).toISOString())
        .lt('listened_at',  new Date(toMs + 120_000).toISOString())
        .limit(5000);
      const accts = new Set((data || []).map(r => r.spotify_account).filter(Boolean));
      // UNSCOPED ON PURPOSE: this counts every Spotify account the fan runs in
      // the window, while `extensionPlays` above is scoped to `ext_account`
      // when one was passed. Printing them on one line as "N plays, M
      // accounts" reads as "these N plays came from M accounts", which is a
      // different population and not what either number means. Hence the
      // explicit name rather than a bare count.
      out.extensionAccountsThisFan = accts.size;
      out.extensionPlaysScopedTo = extAccount || null;
      if (accts.size > 1 && !extAccount) {
        out.refusedBecause.push(
          `${accts.size} Spotify accounts pooled on the extension side -- pass ext_account to scope it`);
      }
    } catch { out.extensionAccountsThisFan = null; }
  }

  // ── the sweep ──
  // Run at each tolerance so the answer shows where the TAIL ENDS rather than
  // only that there is one. A single run says "90% matched"; the sweep says
  // whether the other 10% sit at 16s or at 10 minutes, which is the difference
  // between a tolerance that needs widening and a population that is not twins.
  if (scrobbles?.length && extByTrack && out.extensionPlays) {
    const msOf = (s) => parseInt(s?.date?.uts || '0', 10) * 1000;
    out.sweep = tolSweepS.map((tolS) => {
      // A FRESH extension map per tolerance: dropExtensionTwins claims rows
      // one-to-one, and a shared map would let an earlier pass' claims shrink
      // what a later one can match, so each row would be measured against a
      // different candidate set.
      const fresh = new Map([...extByTrack].map(([k, v]) => [k, [...v]]));
      const r = dropExtensionTwins(scrobbles, fresh, lfmTrackIdFor, tolS * 1000, msOf);
      const sorted = [...r.offsets].sort((a, b) => a - b);
      const signedSorted = [...(r.signedOffsets || [])].sort((a, b) => a - b);
      const med = (arr) => arr.length ? arr[Math.floor(arr.length / 2)] : null;
      return {
        toleranceS: tolS,
        matched:    r.dropped,
        ofTracked:  scrobbles.length,
        matchedPct: Math.round((r.dropped / scrobbles.length) * 1000) / 10,
        medianOffsetMs: med(sorted),
        // A signed median near the absolute one means every pair leans the SAME
        // way, i.e. a skew. One near zero with a large absolute median means
        // real spread. Read them together or neither says anything.
        medianSignedOffsetMs: med(signedSorted),
        maxOffsetMs:    r.maxOffsetMs,
        unmatched:  scrobbles.length - r.dropped,
      };
    });
    const live = out.sweep.find(x => x.toleranceS === Math.round(LFM_DEDUP_TOL_MS / 1000));
    if (live) out.atLiveTolerance = live;
  }

  out.verdict = out.refusedBecause.length ? 'NO VERDICT' : 'SETTLED';
  // Said in the body, never only in a comment: a hedge that lives beside the
  // figure survives being quoted, and this file records a measurement that
  // "became a quoted fact the moment it was summarised".
  out.caveat = 'One fan, one window. The tolerance is a decision about every '
    + 'fan, so read the sweep across several accounts and several windows '
    + 'before changing LFM_DEDUP_TOL_S.';
  return out;
}

// ── DID CONVERTING THE STATS.FM STAMP HELP? ─────────────────────────────────
//
// ONE COPY, read by both probes. Two copies of a verdict is two chances to say
// different things about the same pair of columns, which is the drift this file
// records four title matchers paying for.
//
// IT DECIDES ON MATCH COUNT FIRST, AND THE EARLIER VERSION DID NOT -- WHICH IS
// WHY IT CALLED ITS OWN PREDICTED RESULT "UNTESTED". It compared medians only,
// so a raw column that paired NOTHING had no median, and the verdict read
// `UNTESTED -- one side matched nothing at the tightest tolerance`. But raw
// pairing nothing while converted pairs plenty is not an absence of evidence:
// it is the strongest possible form of the predicted result, because the whole
// prediction was that raw end times sit a song length away and cannot pair at a
// tight tolerance. The live calibration on 2026-12-29 reported exactly that and
// was read as "we could not tell", when it had in fact told us.
//
// So: compare how many each column paired, and fall back to the medians only
// when the counts tie. UNTESTED is reserved for the one case that really is
// untested -- NEITHER column paired anything, i.e. there was nothing to compare.
function stampVerdictFrom(cv, rw, toleranceS) {
  const at = `at ${toleranceS}s`;
  if (!cv || !rw) return 'UNTESTED -- one of the two columns was not swept';
  const cm = cv.matched || 0, rm = rw.matched || 0;
  if (!cm && !rm) {
    return `UNTESTED -- NEITHER column paired anything ${at}, so there was nothing to compare`;
  }
  const meds = `median ${rw.medianOffsetMs == null ? 'n/a' : rw.medianOffsetMs + 'ms'} raw`
    + ` -> ${cv.medianOffsetMs == null ? 'n/a' : cv.medianOffsetMs + 'ms'} converted`;
  if (cm !== rm) {
    return `CONVERSION ${cm > rm ? 'HELPS' : 'DOES NOT HELP'}: paired ${rm} raw -> ${cm} converted ${at} (${meds})`;
  }
  // Equal counts, both non-zero: the medians are the only thing left that can
  // separate them, and here both exist by construction.
  if (cv.medianOffsetMs == null || rw.medianOffsetMs == null) {
    return `INCONCLUSIVE -- both columns paired ${cm} ${at} and a median is missing (${meds})`;
  }
  return cv.medianOffsetMs < rw.medianOffsetMs
    ? `CONVERSION HELPS: both paired ${cm} ${at}, ${meds}`
    : `CONVERSION DOES NOT HELP: both paired ${cm} ${at}, ${meds}`;
}

// ── WHAT INSTANT DOES STATS.FM STAMP, AND DOES IT HONOUR OUR WINDOW? ────────
//
// Two questions, one data pull, and NEITHER needs Last.fm -- which is the
// point: both can be answered while the key is Pro-refused.
//
// (1) THE STAMP. Read off the code, Stats.fm gives `endTime` -- the instant a
//     play FINISHED -- while the extension stamps `startedAt`, Last.fm gives
//     `date.uts` and Chartsfy relays it: three starts. So the raw field cannot
//     be compared with any of them, and at a 15s tolerance the Stats.fm pair
//     would match essentially nothing while reporting that it ran. The fix is
//     `endTime - playedMs`. This measures whether that lands where it should,
//     by comparing BOTH against the extension, which stamps a start and is a
//     table we own.
//
//     The prediction is the whole test: raw offsets should cluster near one
//     SONG LENGTH, converted offsets near zero. A sweep that only ever saw the
//     converted figures could not tell a good conversion from a tolerance wide
//     enough to swallow a bad one -- which is exactly the trap, because fitting
//     a ~3-minute tolerance to a wrong comparison deletes real plays, and a
//     deleted play cannot afterwards be told from one never made.
//
// (2) THE WINDOW. Raised by the owner: Stats.fm's APP shows days in the fan's
//     local time, so if its API snapped our bounds to its own day, "since 00:00
//     UTC" would quietly mean "since local midnight" -- an hour of yesterday
//     folded into today, every day, for every Stats.fm fan.
//
//     ASKED OF THE RAW END TIMES, NEVER THE CONVERTED ONES. A converted start
//     can legitimately sit before `after` (a play that ENDED just inside the
//     window began outside it), so measuring the conversion's output here would
//     manufacture the very finding it is looking for. The end time cannot: if
//     any returned play ENDED before the instant we asked from, the bound was
//     widened. That is a fact about their API with no inference in it.
async function statsfmCalibration({ sb, host, statsfmHandle, appUserId,
                                    endingHoursAgo, hours, extAccount = null,
                                    tolSweepS = [15, 45, 90, 300] }) {
  const out = {
    statsfmHandle, hours, endingHoursAgo,
    windowSettled: endingHoursAgo >= 1,
    extAccount: extAccount || null,
    verdict: null, refusedBecause: [],
  };
  // Same refusal as the Last.fm probe, for the same reason: the newest minutes
  // hold extension plays Stats.fm has not imported yet, and every one of them
  // reads as "not a match". Stats.fm is an import pipeline, so if anything its
  // lag is longer.
  if (!out.windowSettled) out.refusedBecause.push('window ends too recently (pass ending_hours_ago>=1)');

  const toMs   = Date.now() - endingHoursAgo * 3600_000;
  const fromMs = toMs - hours * 3600_000;
  out.windowFrom = new Date(fromMs).toISOString();
  out.windowTo   = new Date(toMs).toISOString();

  // ── the Stats.fm side ──
  // `plays=` is in SECONDS (the endpoint range-checks it as such), and
  // playsEnd=1 asks for the raw end times beside the converted starts.
  const d = await fetchStatsfmDay(
    host, statsfmHandle, null, null, null, Math.floor(fromMs / 1000), true);
  if (!d) {
    out.statsfmRead = false;
    out.refusedBecause.push('Stats.fm read failed or was throttled -- this says nothing about the fan');
  } else {
    out.statsfmRead      = true;
    out.playsRead        = d.playsRead ?? null;
    out.playsResolved    = d.playsResolved ?? null;
    out.playsUntracked   = d.playsUntracked ?? null;
    out.playsUnresolved  = d.playsUnresolved ?? null;
    out.playsBadDuration = d.playsBadDuration ?? null;
    out.playsTruncated   = d.playsTruncated ?? null;
    // The durations, so a raw-vs-converted column that barely differs can be
    // explained rather than guessed at: a near-zero median duration means the
    // conversion is a no-op, while a full song length means the shift is real
    // and the columns agree only because a repeated playlist re-pairs it.
    out.playedMsStats    = d.playedMsStats ?? null;
    // ABSENT IS NOT EMPTY. null means the window was never read; {} means it was
    // read and this fan played none of the tracked songs. Folding the first into
    // the second is how a throttled call reads as a clean "no overlap".
    if (d.playTimes == null) out.refusedBecause.push('Stats.fm returned no per-play window (unread, not empty)');
    // A deploy predating the conversion returns end times under the same field
    // name. The figures would look perfectly reasonable and mean the opposite.
    out.playTimesMeans = d.playTimesMeans ?? null;
    if (d.playTimes != null && out.playTimesMeans !== 'play-start') {
      out.refusedBecause.push(
        `playTimes does not declare itself as play-start (got ${JSON.stringify(out.playTimesMeans)}) `
        + '-- the deployment predates the conversion, so these would be END times');
    }
    if (d.playTimesEnd == null) out.refusedBecause.push('raw end times were not returned (playsEnd=1 not honoured)');
  }

  // ── (2) DOES THE WINDOW HOLD? ──
  // Measured against the RAW end times, and against `fromMs` exactly. Reported
  // whatever the answer, because "nothing landed before the bound" is the
  // result, not the absence of one.
  if (d?.playTimesEnd) {
    const ends = Object.values(d.playTimesEnd).flat().filter(Number.isFinite);
    out.windowCheck = {
      playsWithEndTimes: ends.length,
      earliestEnd: ends.length ? new Date(Math.min(...ends)).toISOString() : null,
      askedFrom: new Date(fromMs).toISOString(),
      // Positive = a play ended BEFORE the instant we asked from, i.e. the
      // bound was widened. Zero or negative = honoured.
      overshootMs: ends.length ? Math.max(0, fromMs - Math.min(...ends)) : null,
    };
    const over = out.windowCheck.overshootMs;
    out.windowCheck.verdict = !ends.length
      // NAMED rather than reported as "honoured". No plays means nothing was
      // tested, which is not the same answer and supports a different decision.
      ? 'UNTESTED -- no plays came back in this window'
      : over > 60_000
        ? `WIDENED by ${Math.round(over / 60_000)} min -- the bounds are NOT honoured`
        : 'HONOURED -- nothing came back from before the instant asked for';
    // The hour that a local-day snap would fold in, named so the number can be
    // checked against it rather than eyeballed.
    out.windowCheck.note = 'If Stats.fm snapped to the fan\'s LOCAL midnight the overshoot would be '
      + 'their UTC offset in minutes (60 for Rome in winter), not a few seconds.';
  }

  // ── the extension side ──
  const extByTrack = await extensionTimesByTrack(
    sb, appUserId, fromMs - 600_000, toMs + 600_000, extAccount || null);
  if (!extByTrack) {
    out.extensionRead = false;
    out.refusedBecause.push('extension read failed');
  } else {
    out.extensionRead  = true;
    out.extensionPlays = [...extByTrack.values()].reduce((n, a) => n + a.length, 0);
    if (!out.extensionPlays) out.refusedBecause.push('no extension plays in this window');
  }
  // Pooled accounts make a match meaningless here for the same reason they do
  // on the Last.fm side: at enough density a play finds SOME same-song
  // neighbour whether or not it is the same event. extensionTimesByTrack
  // filters on app_user_id alone and cannot answer this, so it is asked
  // separately.
  if (sb && appUserId) {
    try {
      const { data: rows } = await sb.from('extension_scrobbles')
        .select('spotify_account')
        .eq('app_user_id', appUserId)
        .gte('listened_at', new Date(fromMs - 600_000).toISOString())
        .lt('listened_at',  new Date(toMs + 600_000).toISOString())
        .limit(5000);
      const accts = new Set((rows || []).map(r => r.spotify_account).filter(Boolean));
      // UNSCOPED ON PURPOSE: this counts every Spotify account the fan runs in
      // the window, while `extensionPlays` above is scoped to `ext_account`
      // when one was passed. Printing them on one line as "N plays, M
      // accounts" reads as "these N plays came from M accounts", which is a
      // different population and not what either number means. Hence the
      // explicit name rather than a bare count.
      out.extensionAccountsThisFan = accts.size;
      out.extensionPlaysScopedTo = extAccount || null;
      if (accts.size > 1 && !extAccount) {
        out.refusedBecause.push(
          `${accts.size} Spotify accounts pooled on the extension side -- pass ext_account to scope it`);
      }
    } catch { out.extensionAccountsThisFan = null; }
  }

  // ── (1) THE STAMP: raw vs converted, same plays, same extension rows ──
  //
  // Driven through dropExtensionTwins with the production accessor, so the
  // offsets are the ones the live pairing rule would see. A second
  // implementation that agrees with it today is worth nothing: the number this
  // produces is what a tolerance gets set from.
  const sweepOne = (byTrackTimes, label) => tolSweepS.map((tolS) => {
    // A FRESH candidate map per tolerance. Claims are one-to-one, so a shared
    // map would let an earlier pass shrink what a later one can match and each
    // row would be measured against a different candidate set.
    const fresh = new Map([...extByTrack].map(([k, v]) => [k, [...v]]));
    // The Stats.fm plays stand in as the "scrobbles" being matched, each a
    // plain { tid, ms } that the resolver and accessor below read directly.
    const plays = [];
    for (const [tid, times] of Object.entries(byTrackTimes)) {
      for (const ms of times) if (Number.isFinite(ms)) plays.push({ tid, ms });
    }
    plays.sort((a, b) => a.ms - b.ms);
    const r = dropExtensionTwins(plays, fresh, (p) => p.tid, tolS * 1000, (p) => p.ms);
    const sorted = [...r.offsets].sort((a, b) => a - b);
    // SIGNED TOO. |offset| cannot tell a CLOCK SKEW from real jitter, and the
    // two have opposite fixes: a skew is a constant to subtract, jitter is a
    // tolerance to widen (or a reason not to dedup at all). The extension
    // stamps with the fan's own browser clock while Stats.fm's instant derives
    // from Spotify's, so a machine running fast shifts every pair the same way
    // -- which reads as "this pair is loose" and is nothing of the kind.
    // A signed median near the absolute one means skew; near zero with a large
    // absolute median means spread. Read them together or neither says a thing.
    const signedSorted = [...(r.signedOffsets || [])].sort((a, b) => a - b);
    const med = (arr) => (arr.length ? arr[Math.floor(arr.length / 2)] : null);
    return {
      which: label,
      toleranceS: tolS,
      ofStatsfmPlays: plays.length,
      matched: r.dropped,
      matchedPct: plays.length ? Math.round((r.dropped / plays.length) * 1000) / 10 : null,
      medianOffsetMs: med(sorted),
      medianSignedOffsetMs: med(signedSorted),
      maxOffsetMs: r.maxOffsetMs,
    };
  });

  // CLIPPED TO THE WINDOW'S END, because Stats.fm's is not. /streams is asked
  // with `after=<ours>&before=Date.now()`, so the per-play read always runs to
  // NOW however far back `ending_hours_ago` puts our window -- at the default
  // that is two hours of Stats.fm plays with no extension rows beside them,
  // every one of which would read as "not a match" for a reason that has
  // nothing to do with the stamp, and would depress both columns while looking
  // like a finding about the conversion.
  //
  // Each column clips on its OWN instant rather than sharing one decision: the
  // two maps are independently sorted, so index i in one is not necessarily the
  // same play as index i in the other, and pairing them up would be an
  // assumption rather than a fact. The per-column `ofStatsfmPlays` in the sweep
  // is what makes any difference between the denominators visible.
  const clip = (byTrack) => Object.fromEntries(
    Object.entries(byTrack).map(([tid, times]) => [tid, times.filter(ms => ms <= toMs)]));

  if (extByTrack && out.extensionPlays && d?.playTimes && d?.playTimesEnd) {
    out.sweepConverted = sweepOne(clip(d.playTimes), 'converted start (endTime - playedMs)');
    out.sweepRawEnd    = sweepOne(clip(d.playTimesEnd), 'raw endTime');
    // THE COMPARISON IS THE RESULT, not either column on its own. A conversion
    // that did nothing and a tolerance wide enough to hide it produce the same
    // "converted" numbers; only the pair distinguishes them.
    // THE TIGHTEST SWEPT TOLERANCE, taken from the sweep rather than written as
    // 15: a caller passing a different sweep would otherwise be judged at a
    // tolerance it never swept, and `find(=== 15)` falling through to `[0]`
    // hides that instead of reporting it.
    const tightest = Math.min(...out.sweepConverted.map(x => x.toleranceS));
    const cv = out.sweepConverted.find(x => x.toleranceS === tightest);
    const rw = out.sweepRawEnd.find(x => x.toleranceS === tightest);
    out.stampVerdict = stampVerdictFrom(cv, rw, tightest);
  }

  out.verdict = out.refusedBecause.length ? 'NO VERDICT' : 'SETTLED';
  out.caveat = 'One fan, one window, and the extension is the only start-stamped '
    + 'source we can check against without Last.fm. Read it across several '
    + 'windows before setting SFM_DEDUP_TOL_S, and remember a PAUSED play makes '
    + 'endTime - playedMs earlier than the true start, so some spread is real.';
  return out;
}

// ── THE PAIR `SFM_DEDUP` ACTUALLY GUARDS: STATS.FM AGAINST LAST.FM ──────────
//
// The other two probes each measure one source against the EXTENSION, because
// that was the only start-stamped table reachable while the Last.fm key was
// Pro-refused. Neither is this pair. `lfmDropSfmTwins` drops a LAST.FM play
// whose twin Stats.fm already reported, and until Pro landed half of every such
// pair was unreadable, so the tolerance it runs at has never been measured
// against the data it is applied to.
//
// IT DRIVES THE PRODUCTION RULE, not a copy of it: the same
// `dropExtensionTwins`, the same `lfmTrackIdFor`, the same `date.uts` accessor
// and the same Stats.fm `playTimes` map that `lfmDropSfmTwins` builds. A
// mirrored pairing cannot detect a change to the branch it mirrors, and the
// number this produces is what a tolerance gets set from.
//
// BOTH COLUMNS, raw end times and converted starts, for the reason the
// calibration states: a conversion that did nothing and a tolerance wide enough
// to swallow a bad one produce identical "converted" figures, so only the
// comparison distinguishes them. Here the prediction is sharper than it was
// against the extension, because both sides of this pair are reports of the
// same scrobble rather than two independent observations: raw should sit near
// one song length, converted near zero.
//
// AGGREGATES ONLY. The repository is public and so are Actions logs: counts,
// percentages and second-offsets, never a title, an artist, an individual
// timestamp, or any handle but the two asked for.
async function sfmLfmOverlap({ host, lastfmHandle, statsfmHandle,
                               endingHoursAgo, hours,
                               statsfmAccountsOnRow = 1,
                               collectOffsets = false,
                               tolSweepS = null }) {
  // THE LIVE TOLERANCE IS ALWAYS IN THE SWEPT SET, and that union lives HERE
  // rather than at the dispatch so that every caller gets it -- a direct caller
  // (the test is one) would otherwise sweep a set that does not contain the
  // tolerance in force. Without it, raising SFM_DEDUP_TOL_S off a swept value
  // makes `atLiveTolerance` silently absent, which reads as "we did not measure
  // that" and means "the figure you are about to act on was never swept".
  tolSweepS = [...new Set([...(tolSweepS || [15, 45, 90, 300]), SFM_DEDUP_TOL_S])]
    .filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  // RE-PROBE THE KEY. `lfmKeyRefused` is module-level and reset only at the top
  // of a REFRESH run -- which a probe returns long before reaching -- so on a
  // warm lambda that once saw error 33 every later probe short-circuits and
  // reports the key as Pro-gated when Pro is working perfectly well. The
  // refusal would be worded correctly and read as "Pro has lapsed", which is a
  // cause nobody checked. Found by driving this probe twice in one process.
  //
  // Per CALL rather than per request, so a direct caller behaves like the live
  // one; the saving the flag exists for is about a 213-fan refresh, and at a
  // dozen pairs a re-probe costs a dozen `noRetry` calls.
  lfmKeyRefused = false;
  const out = {
    lastfmHandle, statsfmHandle, hours, endingHoursAgo,
    windowSettled: endingHoursAgo >= 1,
    verdict: null, refusedBecause: [],
  };
  // A WINDOW ENDING AT `now` CANNOT MEASURE THIS, and here it is worse than on
  // the extension side: Stats.fm is an import pipeline, so the newest minutes
  // hold Last.fm scrobbles whose Stats.fm twin has not been imported yet and
  // every one of them reads as "not a duplicate".
  if (!out.windowSettled) out.refusedBecause.push('window ends too recently (pass ending_hours_ago>=1)');

  const toMs   = Date.now() - endingHoursAgo * 3600_000;
  const fromMs = toMs - hours * 3600_000;
  out.windowFrom = new Date(fromMs).toISOString();
  out.windowTo   = new Date(toMs).toISOString();

  // ── the Last.fm side ──
  let scrobbles = null;
  try {
    scrobbles = await fetchRecentScrobbles(
      lastfmHandle, Math.floor(fromMs / 1000), Math.floor(toMs / 1000), 12, lfmFetch);
  } catch (e) {
    const msg = String(e?.message || e);
    out.lastfmError = msg;
    // NAMED, never folded into "no plays". Error 33 is a fact about the KEY and
    // says nothing about this fan -- the Pro gate fires before the user lookup,
    // so even a username that cannot exist answers 33. If this ever comes back
    // true again, Pro has lapsed and the whole measurement is void.
    out.lastfmProGated = /error 33|Pro Required/i.test(msg) || /HTTP 403/.test(msg);
    out.refusedBecause.push(out.lastfmProGated
      ? 'Last.fm key is Pro-gated (error 33) -- this says nothing about the fan'
      : `Last.fm read failed: ${msg}`);
  }
  if (scrobbles) {
    // Only the tracked songs can pair: the Stats.fm map is keyed by our own
    // track id, so an untracked play has nothing to match against -- and it is
    // not counted by either side anyway.
    const tracked = scrobbles.filter(s => !!lfmTrackIdFor(s));
    out.lastfmPlays        = scrobbles.length;
    out.lastfmTrackedPlays = tracked.length;
    out.lastfmTruncated    = scrobbles.length >= 12 * 200;
    if (out.lastfmTruncated) out.refusedBecause.push('Last.fm read hit the 12-page cap');
    if (!tracked.length) out.refusedBecause.push('no tracked Last.fm plays in this window');
    scrobbles = tracked;
  }

  // ── the Stats.fm side ──
  // `plays=` is in SECONDS and playsEnd=1 asks for the raw end times beside the
  // converted starts. Same call the live dedup makes.
  const d = await fetchStatsfmDay(
    host, statsfmHandle, null, null, null, Math.floor(fromMs / 1000), true);
  if (!d) {
    out.statsfmRead = false;
    out.refusedBecause.push('Stats.fm read failed or was throttled -- this says nothing about the fan');
  } else {
    out.statsfmRead      = true;
    out.playsRead        = d.playsRead ?? null;
    out.playsResolved    = d.playsResolved ?? null;
    out.playsUntracked   = d.playsUntracked ?? null;
    out.playsUnresolved  = d.playsUnresolved ?? null;
    out.playsBadDuration = d.playsBadDuration ?? null;
    out.playsTruncated   = d.playsTruncated ?? null;
    // The durations, so a raw-vs-converted column that barely differs can be
    // explained rather than guessed at: a near-zero median duration means the
    // conversion is a no-op, while a full song length means the shift is real
    // and the columns agree only because a repeated playlist re-pairs it.
    out.playedMsStats    = d.playedMsStats ?? null;
    // ABSENT IS NOT EMPTY. null means the window was never read; {} means it was
    // read and this fan played none of the tracked songs. Folding the first into
    // the second is how a throttled call reads as a clean "no overlap", which is
    // the reading that would wrongly justify leaving the gate shut.
    if (d.playTimes == null) out.refusedBecause.push('Stats.fm returned no per-play window (unread, not empty)');
    out.playTimesMeans = d.playTimesMeans ?? null;
    // A deployment predating the conversion returns END times under this same
    // field name. The figures would look perfectly reasonable and mean the
    // opposite, which is exactly why the field declares itself.
    if (d.playTimes != null && out.playTimesMeans !== 'play-start') {
      out.refusedBecause.push(
        `playTimes does not declare itself as play-start (got ${JSON.stringify(out.playTimesMeans)}) `
        + '-- the deployment predates the conversion, so these would be END times');
    }
    if (d.playTimesEnd == null) out.refusedBecause.push('raw end times were not returned (playsEnd=1 not honoured)');
  }

  // ── the sweep ──
  //
  // CLIPPED TO THE WINDOW'S END, because Stats.fm's read is not. /streams is
  // asked with `after=<ours>&before=Date.now()`, so the per-play read always
  // runs to NOW however far back `ending_hours_ago` puts the window. Unclipped,
  // those trailing plays have no Last.fm rows beside them, every one reads as
  // "not a match" for a reason that has nothing to do with the stamp, and both
  // columns are depressed while looking like a finding about the conversion.
  const clip = (byTrack) => Object.fromEntries(
    Object.entries(byTrack).map(([tid, times]) => [tid, times.filter(ms => ms <= toMs)]));

  // Last.fm states a play time as `date.uts`, Unix SECONDS as a string. The
  // default accessor reads an ISO `playedAt`; seconds handed to a millisecond
  // reader ask about 1970, find nothing, and look exactly like a fan with no
  // twins. Same accessor as `lfmDropSfmTwins`, and that sameness is the point.
  const msOf = (s) => parseInt(s?.date?.uts || '0', 10) * 1000;

  const sweepOne = (byTrackTimes, label) => tolSweepS.map((tolS) => {
    // A REAL `Map`, and a fresh one per tolerance. dropExtensionTwins tests
    // `instanceof Map` and returns the list UNCHANGED for anything else, so a
    // plain object disables the whole measurement silently and reads as "this
    // fan has no twins" -- the same shape of failure the live wiring was
    // mutation-tested against. Fresh because claims are one-to-one: a shared
    // map would let an earlier pass shrink what a later one can match, so each
    // tolerance would be measured against a different candidate set.
    const fresh = new Map(Object.entries(byTrackTimes).map(([k, v]) => [k, [...v]]));
    const candidates = [...fresh.values()].reduce((n, a) => n + a.length, 0);
    const r = dropExtensionTwins(scrobbles, fresh, lfmTrackIdFor, tolS * 1000, msOf);
    const sorted = [...r.offsets].sort((a, b) => a - b);
    const signedSorted = [...(r.signedOffsets || [])].sort((a, b) => a - b);
    const med = (arr) => (arr.length ? arr[Math.floor(arr.length / 2)] : null);
    return {
      which: label,
      toleranceS: tolS,
      ofLastfmTracked: scrobbles.length,
      statsfmCandidates: candidates,
      matched: r.dropped,
      matchedPct: scrobbles.length ? Math.round((r.dropped / scrobbles.length) * 1000) / 10 : null,
      medianOffsetMs: med(sorted),
      // Read the two medians TOGETHER or neither says anything. A signed median
      // near the absolute one means every pair leans the same way, i.e. a
      // constant offset that can be subtracted. One near zero beside a large
      // absolute median means real spread, which a constant cannot fix and only
      // a wider tolerance can -- and those have opposite consequences.
      medianSignedOffsetMs: med(signedSorted),
      maxOffsetMs: r.maxOffsetMs,
      unmatched: scrobbles.length - r.dropped,
      // THE RAW OFFSETS, for the pooled scan only. They are plain millisecond
      // deltas -- no title, no artist, no instant -- so they carry nothing
      // about the fan, but they bloat a single-fan response, and the scan
      // cannot pool medians (a median of medians is not a median).
      ...(collectOffsets ? { offsetsMs: sorted, signedOffsetsMs: signedSorted } : {}),
    };
  });

  // DO THE TWO SIDES EVEN DESCRIBE THE SAME LISTENING? Asked because the owner
  // named a Spotify account feeding BOTH services, where nearly every play
  // should pair and only 3-4% did. A match rate cannot distinguish the three
  // things that produce a low one, and they have opposite fixes:
  //
  //   - the two sources hold DIFFERENT plays (different Spotify logins after
  //     all, or one service missing most of them). Then there is nothing to
  //     dedup and the tolerance is irrelevant.
  //   - they hold the same plays over DIFFERENT SPANS -- Stats.fm's import runs
  //     behind, so the newest hours of the window exist on one side only. The
  //     overlap is then smaller than the window and the rate is measured
  //     against the wrong denominator.
  //   - they hold the same plays at the same times and the STAMPS disagree by
  //     more than the widest tolerance swept. Only this one is ours to fix.
  //
  // Both checks below use data already in hand. Spans are reported as hours
  // BEFORE the window's end, never as instants: the question is the shape of
  // the overlap, and an instant would put a named fan's listening in a public
  // log for no gain.
  const countsOf = (byTrack) => Object.fromEntries(
    Object.entries(byTrack || {}).map(([tid, times]) => [tid, times.length])
      .filter(([, n]) => n > 0));
  const spanOf = (msList) => {
    const v = msList.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return null;
    const h = (ms) => Math.round(((toMs - ms) / 3600_000) * 10) / 10;
    return { count: v.length, oldestHoursBeforeEnd: h(v[0]), newestHoursBeforeEnd: h(v[v.length - 1]) };
  };
  if (scrobbles?.length || d?.playTimes) {
    const sfmClipped = d?.playTimes ? clip(d.playTimes) : {};
    const lfmCounts = {};
    const lfmTimes = [];
    for (const s of (scrobbles || [])) {
      const tid = lfmTrackIdFor(s);
      if (!tid) continue;
      lfmCounts[tid] = (lfmCounts[tid] || 0) + 1;
      lfmTimes.push(msOf(s));
    }
    const sfmCounts = countsOf(sfmClipped);
    // Per tracked song, side by side. Similar counts with no pairs means the
    // stamps are the problem; counts that are nothing like each other means the
    // two accounts are not hearing the same music, whatever is linked to what.
    out.perTrack = Object.fromEntries(
      [...new Set([...Object.keys(lfmCounts), ...Object.keys(sfmCounts)])].sort()
        .map(tid => [tid, { lastfm: lfmCounts[tid] || 0, statsfm: sfmCounts[tid] || 0 }]));
    const lfmTotal = Object.values(lfmCounts).reduce((a, b) => a + b, 0);
    const sfmTotal = Object.values(sfmCounts).reduce((a, b) => a + b, 0);
    // One number for "how alike are the two shapes": the overlap of the two
    // per-song count distributions over the larger total. 100% means every song
    // was played the same number of times on both sides, which is what ONE
    // Spotify account feeding both services has to look like.
    const shared = Object.values(out.perTrack)
      .reduce((n, v) => n + Math.min(v.lastfm, v.statsfm), 0);
    out.perTrackAgreementPct = Math.max(lfmTotal, sfmTotal)
      ? Math.round((shared / Math.max(lfmTotal, sfmTotal)) * 1000) / 10 : null;
    // The two sides' own tracked totals, because the percentage alone cannot
    // say whether a low reading means "different listening" or "one side
    // barely played in this window". A denominator has to travel with a ratio.
    out.agreementSides = { lastfmTracked: lfmTotal, statsfmTracked: sfmTotal };
    out.lastfmSpan = spanOf(lfmTimes);
    out.statsfmSpan = spanOf(Object.values(sfmClipped).flat());

    // WHAT A COUNT-BASED DEDUP WOULD DO, SIMULATED AND APPLIED NOWHERE.
    // Timestamp matching cannot reach this pair: the two sides hold the same
    // songs in the same volumes and stamp them across almost disjoint stretches
    // of the day, so every tolerance finds ~3%. Comparing COUNTS per song needs
    // no instants at all -- today the cron adds both sides, and the proposal is
    // to take the larger instead, which removes exactly the overlap.
    //
    //   now      = lastfm + statsfm      (what every figure carries today)
    //   proposed = max(lastfm, statsfm)  per song, summed
    //   removed  = now - proposed = sum of min(lastfm, statsfm) = `shared`
    //
    // REPORTED, NEVER APPLIED. A daily figure is a high-water mark, so a day
    // composed wrongly cannot be lowered afterwards, and the whole point of
    // measuring first is that this number is the one the owner decides on.
    // It is also WINDOW-SCOPED: it says what would come off the probe's own
    // window, not off a site day, so do not read it as a daily figure.
    out.countDedup = {
      now: lfmTotal + sfmTotal,
      proposed: Object.values(out.perTrack)
        .reduce((n, v) => n + Math.max(v.lastfm, v.statsfm), 0),
      wouldRemove: shared,
      wouldRemovePct: (lfmTotal + sfmTotal)
        ? Math.round((shared / (lfmTotal + sfmTotal)) * 1000) / 10 : null,
      appliedAnywhere: false,
      windowHours: hours,
    };
  }

  if (scrobbles?.length && d?.playTimes && d?.playTimesEnd) {
    out.sweepConverted = sweepOne(clip(d.playTimes), 'converted start (endTime - playedMs)');
    out.sweepRawEnd    = sweepOne(clip(d.playTimesEnd), 'raw endTime');
    // THE COMPARISON IS THE RESULT, not either column alone -- and it is
    // decided by the SHARED helper, so this probe and the calibration cannot
    // reach different conclusions about the same two columns.
    const tightest = Math.min(...out.sweepConverted.map(x => x.toleranceS));
    const cv = out.sweepConverted.find(x => x.toleranceS === tightest);
    const rw = out.sweepRawEnd.find(x => x.toleranceS === tightest);
    out.stampVerdict = stampVerdictFrom(cv, rw, tightest);
    // Named separately from the stamp, because "the conversion helps" and "a
    // tolerance of N would be right" are different claims and the first does
    // not establish the second.
    const widest = out.sweepConverted.find(x => x.toleranceS === SFM_DEDUP_TOL_S);
    if (widest) out.atLiveTolerance = widest;
  }

  // THE CANDIDATE SET IS NARROWER HERE THAN IN PRODUCTION, which no other
  // refusal covers. `sfmPlayTimes()` MERGES every Stats.fm account on the row
  // into one map before matching; this probe asks one account at a time. So a
  // fan with several Stats.fm accounts is measured against fewer candidates
  // than the live rule would see, and the match rate is a FLOOR rather than an
  // estimate. Not a refusal -- the offsets themselves still transfer -- but it
  // bounds the rate, so it is reported rather than left to be inferred.
  out.statsfmAccountsOnRow = statsfmAccountsOnRow;
  if (statsfmAccountsOnRow > 1) {
    out.candidateSetNote = `this row carries ${statsfmAccountsOnRow} Stats.fm accounts and production `
      + 'merges them before matching, so the match rate here is a floor, not an estimate';
  }

  out.verdict = out.refusedBecause.length ? 'NO VERDICT' : 'SETTLED';
  // In the body, never only in a comment: a hedge beside the figure survives
  // being quoted, and this file records a measurement that became a quoted fact
  // the moment it was summarised.
  out.caveat = 'One Last.fm handle, one Stats.fm account, one window. A LOW match rate '
    + 'does NOT mean the tolerance is too tight: it also happens when this Last.fm account '
    + 'is not fed by the Spotify account Stats.fm reads, in which case there are no twins '
    + 'to find and nothing is being double counted either. That binding exists in no table '
    + 'we own, so read the OFFSETS of the pairs that did match -- those transfer -- and '
    + 'read them across several windows before changing SFM_DEDUP_TOL_S.';
  return out;
}

// ── THE POOLED SCAN: the same measurement across every both-linked row ───────
//
// ONE FAN WAS NEVER ENOUGH, and the single-row probe says so in its own caveat.
// The first live run made that concrete: the row asked for had an active
// Stats.fm account (187 plays) and three Last.fm handles that recorded nothing
// at all, so there were no twins to measure -- a perfectly healthy fan who
// cannot answer the question.
//
// IT NAMES NOBODY. The repository is public and so are Actions logs, and
// walking the board means touching rows that are not the person running it. So
// this returns counts, percentages and millisecond offsets and NEVER a handle,
// a row key, a title or an instant -- not even masked. The single-row probe
// takes a handle because the caller already typed it; a scan has no such
// excuse.
//
// IT REUSES THE PER-ROW PROBE rather than pairing again, so the pooled figure
// and the single-fan figure cannot disagree about the same window.
//
// POOLED FROM THE RAW OFFSETS, never from the per-row medians: a median of
// medians is not a median, and with most rows contributing a handful of pairs
// it would weight a two-pair row equally with a two-hundred-pair one. This file
// already records a pooled percentage that hid one listener's bedtime; the
// defence is to pool the observations and report the spread, not to average
// summaries.
async function sfmLfmScan({ host, rows, endingHoursAgo, hours,
                            limit = 8, offset = 0, maxHandlesPerRow = 3,
                            budgetMs = 200_000 }) {
  const started = Date.now();
  const out = {
    windowFrom: new Date(Date.now() - (endingHoursAgo + hours) * 3600_000).toISOString(),
    windowTo:   new Date(Date.now() - endingHoursAgo * 3600_000).toISOString(),
    hours, endingHoursAgo,
  };

  const candidates = rows.filter((e) => {
    const la = e.linkedAccounts || [];
    return la.some(a => a.type === 'lastfm' || a.type === 'librefm')
        && la.some(a => a.type === 'statsfm');
  });
  out.rowsOnBoard = rows.length;
  out.rowsCarryingBothSources = candidates.length;
  out.scanFrom = offset;

  const slice = candidates.slice(offset, offset + limit);
  out.rowsAsked = slice.length;

  // Tallied by CAUSE, because "0 pairs" has several, they need different
  // actions, and a single total hides which one you are looking at.
  const tally = {
    rowsRead: 0,
    rowsWhereLastfmSilent: 0,       // read fine, genuinely no scrobbles
    rowsWhereStatsfmSilent: 0,      // read fine, no tracked plays
    rowsWhereLastfmProGated: 0,     // the key -- says nothing about the fan
    rowsWhereLastfmFailed: 0,
    rowsWhereStatsfmUnread: 0,
    rowsWithBothActive: 0,
    rowsThatPairedSomething: 0,
    // THE SIMULATION IS A FLOOR ON THESE ROWS, NOT A MEASUREMENT. Production
    // reads and ADDS every Stats.fm account on a row; this probe compares the
    // Last.fm side against ONE of them, so a row carrying several understates
    // the overlap. Understating removes too little, which over-counts -- the
    // recoverable direction -- but a floor reported as a figure is how a
    // measurement gets quoted past what it measured. Named, never folded in.
    rowsWhereSimUnderstates: 0,
  };
  // tolerance -> pooled offsets
  const pooledAbs = new Map();
  const pooledSigned = new Map();
  const pooledDen = new Map();      // tolerance -> total tracked Last.fm plays considered
  // raw-endTime column, abs only, for the comparison
  const pooledRaw = new Map();
  // The count-based simulation, pooled. Separate counters rather than a map,
  // because this is one figure per row and not a sweep over tolerances.
  let countNow = 0, countProposed = 0, countRemoved = 0;
  let countRowsAffected = 0, countWorstRow = 0;
  const agreeRows = [];

  for (const e of slice) {
    if (Date.now() - started > budgetMs) { out.stoppedForTime = true; break; }
    const la = e.linkedAccounts || [];
    const lfmHandles = la.filter(a => a.type === 'lastfm' || a.type === 'librefm')
      .map(a => normHandle(a.username)).filter(Boolean).slice(0, maxHandlesPerRow);
    const sfmHandle = normHandle(
      (la.find(a => a.type === 'statsfm') || {}).username || '');
    if (!sfmHandle || !lfmHandles.length) continue;

    let rowPaired = false, rowLfmPlays = 0, rowSfmTracked = 0;
    let rowCount = null;
    // WHERE DO OVERLAPPING AND DISJOINT ROWS SEPARATE? These travel with the
    // best-overlap handle pair, never pooled across handles, for the reason the
    // count figure is: a row's handles are routes to one person.
    let rowAgree = null, rowLfmSide = 0, rowSfmSide = 0;
    let rowProGated = false, rowLfmFailed = false, rowSfmUnread = false;
    for (const lh of lfmHandles) {
      if (Date.now() - started > budgetMs) { out.stoppedForTime = true; break; }
      const r = await sfmLfmOverlap({
        host, lastfmHandle: lh, statsfmHandle: sfmHandle,
        endingHoursAgo, hours, collectOffsets: true,
        statsfmAccountsOnRow: la.filter(a => a.type === 'statsfm').length,
      });
      rowProGated = rowProGated || r.lastfmProGated === true;
      rowLfmFailed = rowLfmFailed || (!!r.lastfmError && !r.lastfmProGated);
      rowSfmUnread = rowSfmUnread || r.statsfmRead === false;
      rowLfmPlays += r.lastfmTrackedPlays || 0;
      rowSfmTracked = Math.max(rowSfmTracked, r.playsResolved || 0);
      for (const s of (r.sweepConverted || [])) {
        if (!pooledAbs.has(s.toleranceS)) {
          pooledAbs.set(s.toleranceS, []); pooledSigned.set(s.toleranceS, []);
          pooledDen.set(s.toleranceS, 0);
        }
        pooledAbs.get(s.toleranceS).push(...(s.offsetsMs || []));
        pooledSigned.get(s.toleranceS).push(...(s.signedOffsetsMs || []));
        pooledDen.set(s.toleranceS, pooledDen.get(s.toleranceS) + (s.ofLastfmTracked || 0));
      }
      for (const s of (r.sweepRawEnd || [])) {
        if (!pooledRaw.has(s.toleranceS)) pooledRaw.set(s.toleranceS, []);
        pooledRaw.get(s.toleranceS).push(...(s.offsetsMs || []));
      }
      // THE COUNT-BASED SIMULATION, pooled per ROW and not per handle. A row's
      // handles are alternative routes to one person, so adding each handle's
      // overlap would count the same listening several times over -- the very
      // fault being measured. The biggest overlap on the row is the honest
      // reading: it is the one handle most likely to be the Spotify account
      // Stats.fm reads, and the owner's own row is the proof that such a
      // handle exists while its siblings are near-silent.
      if (r.countDedup && r.countDedup.wouldRemove > (rowCount?.wouldRemove ?? -1)) {
        rowCount = r.countDedup;
        rowAgree = r.perTrackAgreementPct;
        rowLfmSide = r.agreementSides?.lastfmTracked || 0;
        rowSfmSide = r.agreementSides?.statsfmTracked || 0;
      }
      // STOP AT THE FIRST HANDLE THAT PAIRS, not at the first that answers.
      // The first live run found a row whose FIRST Last.fm handle was silent
      // while the account was real -- taking only handle one would have scored
      // that row "no overlap" and moved on.
      if ((r.sweepConverted || []).some(s => s.matched > 0)) { rowPaired = true; break; }
    }
    tally.rowsRead++;
    if (rowProGated) tally.rowsWhereLastfmProGated++;
    if (rowLfmFailed) tally.rowsWhereLastfmFailed++;
    if (rowSfmUnread) tally.rowsWhereStatsfmUnread++;
    if (!rowProGated && !rowLfmFailed && !rowLfmPlays) tally.rowsWhereLastfmSilent++;
    if (!rowSfmUnread && !rowSfmTracked) tally.rowsWhereStatsfmSilent++;
    if (rowLfmPlays && rowSfmTracked) tally.rowsWithBothActive++;
    if (rowPaired) tally.rowsThatPairedSomething++;
    if (la.filter(a => a.type === 'statsfm').length > 1) tally.rowsWhereSimUnderstates++;
    if (rowLfmPlays && rowSfmTracked && rowAgree != null) {
      // ANONYMISED AND SORTED LATER. No handle, no row key, no title, no
      // instant -- this repo is public and so is the Actions log, and a scan
      // touches rows belonging to people other than whoever ran it. What a
      // threshold needs is the SHAPE of the distribution, which survives
      // anonymisation intact.
      agreeRows.push({
        agreementPct: rowAgree,
        wouldRemove: rowCount ? rowCount.wouldRemove : 0,
        // Both sides' volume travels WITH the percentage, because a row where
        // one side barely played reads low for want of data rather than for
        // being disjoint, and the percentage alone cannot say which.
        lastfmTracked: rowLfmSide,
        statsfmTracked: rowSfmSide,
        thinnerSide: Math.min(rowLfmSide, rowSfmSide),
        // THE CEILING, AND IT IS WHY THIS METRIC CANNOT DO THE JOB IT WAS
        // BUILT FOR. `shared` is the sum of per-song minima, so it can never
        // exceed the thinner side's total, and agreement is `shared` over the
        // thicker one -- therefore agreement <= thinner/thicker, ARITHMETICALLY,
        // however perfectly the overlapping part matches. A row whose sides
        // differ fourfold in volume cannot read above 25% whatever its plays
        // are. So a low reading is evidence about VOLUME ASYMMETRY first and
        // about play identity only in whatever headroom is left, and a row
        // sitting AT its ceiling has every play on its thin side matched
        // song-for-song -- the opposite of disjoint.
        ceilingPct: Math.max(rowLfmSide, rowSfmSide)
          ? Math.round((Math.min(rowLfmSide, rowSfmSide) / Math.max(rowLfmSide, rowSfmSide)) * 1000) / 10
          : null,
      });
    }
    if (rowCount) {
      countNow += rowCount.now;
      countProposed += rowCount.proposed;
      countRemoved += rowCount.wouldRemove;
      if (rowCount.wouldRemove > 0) {
        countRowsAffected++;
        countWorstRow = Math.max(countWorstRow, rowCount.wouldRemove);
      }
    }
  }
  out.tally = tally;

  const pct = (arr, p) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  };
  out.pooledConverted = [...pooledAbs.keys()].sort((a, b) => a - b).map((tolS) => {
    const abs = pooledAbs.get(tolS), sgn = pooledSigned.get(tolS), den = pooledDen.get(tolS);
    return {
      toleranceS: tolS,
      pairsMatched: abs.length,
      ofLastfmTrackedPlays: den,
      matchedPct: den ? Math.round((abs.length / den) * 1000) / 10 : null,
      // PERCENTILES, not just a median. A tolerance is a decision about the
      // TAIL -- p50 says where the bulk sits and p90/p99 say what widening
      // would actually buy, which a median cannot.
      p50Ms: pct(abs, 50), p90Ms: pct(abs, 90), p99Ms: pct(abs, 99),
      maxMs: abs.length ? Math.max(...abs) : null,
      // Signed beside absolute: near-equal means one constant offset to
      // subtract, near-zero means real spread that only a wider window absorbs.
      signedP50Ms: pct(sgn, 50),
    };
  });
  // WHAT THE COUNT-BASED DEDUP WOULD REMOVE across every row read. Simulated;
  // nothing is applied. `rowsAffected` is the number of people it would touch,
  // and `worstRowRemoved` is the largest single row, because a pooled total
  // hides whether this is a wide shallow trim or one heavy listener -- the
  // exact mistake the hour-concentration figure made in this file.
  // ── WHERE DO OVERLAPPING AND DISJOINT ROWS SEPARATE? ──
  // The question a gate needs answered before the count dedup could ship: a
  // row whose two accounts carry ONE set of plays must be deduped, and a row
  // whose accounts carry DIFFERENT listening must not be. Agreement is the
  // discriminator the owner's own row supplied -- 88.6% where the Spotify
  // account is confirmed shared, 24-25% on a sibling handle.
  //
  // IT REPORTS THE DISTRIBUTION AND REFUSES TO NAME A THRESHOLD. Picking one
  // from the sorted list is the whole point of looking, and a number computed
  // here would be a threshold fitted to today's rows -- which is how a figure
  // gets quoted past what it measured. The caller reads the gap, if there is
  // one; the body says so in its own words.
  const agree = agreeRows.slice().sort((a, b) => b.agreementPct - a.agreementPct);
  const bucketOf = (p) => (p >= 75 ? '75-100' : p >= 50 ? '50-74' : p >= 25 ? '25-49' : '0-24');
  const buckets = { '75-100': 0, '50-74': 0, '25-49': 0, '0-24': 0 };
  for (const r of agree) {
    buckets[bucketOf(r.agreementPct)]++;
    // Headroom, so the two causes of a low reading can be told apart at a
    // glance: at the ceiling means "thin side fully matched", well under it
    // means the plays themselves disagree.
    r.headroomPts = r.ceilingPct == null
      ? null : Math.round((r.ceilingPct - r.agreementPct) * 10) / 10;
    r.atCeiling = r.headroomPts != null && r.headroomPts <= 1;
  }
  // THE BIGGEST STEP BETWEEN ADJACENT ROWS, which is what "where do they
  // separate" means when there is a gap at all. Reported WITHOUT a verdict:
  // with a handful of rows the largest gap is the largest gap whether or not
  // the population is bimodal, so a label calling it a boundary would assert
  // a cause nobody checked. Compare it against `spread` before reading it.
  let widestGap = null;
  for (let i = 1; i < agree.length; i++) {
    const d = Math.round((agree[i - 1].agreementPct - agree[i].agreementPct) * 10) / 10;
    if (!widestGap || d > widestGap.gapPct) {
      widestGap = { gapPct: d, abovePct: agree[i - 1].agreementPct, belowPct: agree[i].agreementPct };
    }
  }
  out.agreementDistribution = {
    rows: agree.length,
    // Sorted and anonymised: the shape is what a threshold is read off, and it
    // survives having every name removed.
    sorted: agree,
    buckets,
    spread: agree.length
      ? Math.round((agree[0].agreementPct - agree[agree.length - 1].agreementPct) * 10) / 10
      : null,
    widestGap,
    // How many rows are pinned to their own ceiling. If most are, the spread
    // is a volume-asymmetry distribution wearing an agreement label, and no
    // threshold on it separates shared accounts from disjoint ones.
    rowsAtCeiling: agree.filter(r => r.atCeiling).length,
    // A row only appears here when BOTH sides played in the window, so the
    // rows that are silent are absent rather than scored 0 -- a silent side
    // and disjoint listening are different facts with opposite responses.
    caveat: 'one window; a row reads low when a side barely played, which is not '
      + 'the same as disjoint listening -- read agreementPct against thinnerSide. '
      + 'And two accounts streaming ONE playlist agree highly while being '
      + 'different plays, so high agreement is necessary and not sufficient.',
  };
  out.countDedupPooled = {
    now: countNow,
    proposed: countProposed,
    wouldRemove: countRemoved,
    wouldRemovePct: countNow ? Math.round((countRemoved / countNow) * 1000) / 10 : null,
    rowsAffected: countRowsAffected,
    worstRowRemoved: countWorstRow,
    appliedAnywhere: false,
  };
  out.pooledRawEnd = [...pooledRaw.keys()].sort((a, b) => a - b).map((tolS) => ({
    toleranceS: tolS,
    pairsMatched: pooledRaw.get(tolS).length,
    p50Ms: pct(pooledRaw.get(tolS), 50),
  }));

  const liveRow = out.pooledConverted.find(x => x.toleranceS === SFM_DEDUP_TOL_S);
  out.atLiveTolerance = liveRow || null;
  out.hasMore = offset + slice.length < candidates.length;
  out.tookMs = Date.now() - started;
  // SAID IN THE BODY. A scan that paired nothing is not evidence that nobody
  // double counts -- it is equally a window in which nobody listened on both
  // services, and the two look identical from here.
  out.caveat = 'Pooled across rows, one window. Zero pairs does NOT establish that '
    + 'nobody double counts: it is also what a quiet window looks like, and what it '
    + 'looks like when each fan\'s Last.fm is fed by a different Spotify account from '
    + 'the one Stats.fm reads. Read rowsWithBothActive first -- only those rows could '
    + 'have answered at all.';
  return out;
}

async function chartsfyWindowCounts({ sb, redis, appUserId, chartsfyUsername,
                                      dayFrom, weekFrom, nowMs = Date.now() }) {
  const key = `${CFY_WINDOW_KEY}:${appUserId}:${String(chartsfyUsername || '').toLowerCase()}`;
  let cache = null;
  try { cache = await redis.get(key); } catch { cache = null; }
  // A cache we cannot read the shape of is treated as absent, not patched up:
  // a half-understood watermark is how plays get skipped.
  if (!cache || cache.v !== 1 || typeof cache.days !== 'object' || !cache.days
      || !Number.isFinite(cache.upTo)) {
    cache = null;
  }

  const floorMs = nowMs - CFY_MAX_LOOKBACK_H * 3600_000;
  // Cold is "we have no usable watermark, or it is older than we can safely
  // re-read". Both take the same bounded window -- asking for the real gap
  // would be the overflowing read this whole function exists to retire.
  const cold = !cache || cache.upTo < floorMs;
  let fromMs = cold ? floorMs : Math.max(floorMs, cache.upTo - CFY_OVERLAP_MS);

  let plays = await fetchChartsfyPlays({
    sb, redis, appUserId, chartsfyUsername,
    fromISO: new Date(fromMs).toISOString(),
    toISO:   new Date(nowMs).toISOString(),
    maxPages: cold ? CFY_COLD_PAGES : 12,
  });

  // A COLD START MUST NOT BE ABLE TO FAIL FOR EVER, which is the trap the old
  // code fell into: an account heavy enough to overflow the budget counted zero
  // on every run, permanently. 50 hours at ~400 plays/day is ~17 pages and fits
  // CFY_COLD_PAGES, but a heavier fan overflows even that -- and if the cold
  // read is the only attempt, they are back to the original bug.
  //
  // So fall back to the smallest useful window: start the watermark at roughly
  // now and accumulate forward from there. The fan counts from this run on,
  // which is the thing that matters; the price is that their earlier plays
  // today, and yesterday, are never back-filled. That is recorded in
  // `coverageFrom`, not left to be discovered as a quiet shortfall.
  let coldTruncated = false;
  if (!plays && cold) {
    coldTruncated = true;
    fromMs = nowMs - CFY_OVERLAP_MS;
    plays = await fetchChartsfyPlays({
      sb, redis, appUserId, chartsfyUsername,
      fromISO: new Date(fromMs).toISOString(),
      toISO:   new Date(nowMs).toISOString(),
      maxPages: 12,
    });
  }

  // UNREAD LEAVES THE CACHE UNTOUCHED. Advancing the watermark past a span we
  // failed to read would skip it for ever, and the cache would look healthy
  // while being permanently short.
  if (!plays) return null;

  // ── DEDUP AGAINST THE EXTENSION ──
  // Before the tally, so the cached day buckets hold deduped counts and a
  // dropped play is never written in the first place.
  //
  // THE LAG WORKS IN OUR FAVOUR HERE. Chartsfy runs ~33 minutes behind the
  // extension, so by the time a play reaches this branch its extension twin has
  // long since been stored -- the dedup is looking BACKWARDS at a settled side,
  // not racing it. The reverse (a Chartsfy play arriving before its twin) would
  // survive this run and cannot be withdrawn later, because `seen` only ever
  // adds. That is the deliberate direction: a missed duplicate over-counts,
  // which is recoverable, while a retroactive subtraction could not tell its
  // own correction from a real play.
  // WHAT CHARTSFY RETURNED, taken BEFORE the dedup shortens `plays`. The first
  // live run reported `read 21, DEDUPED 216` because this was read off the
  // kept list afterwards -- a line saying we dropped ten times more plays than
  // we read, which is arithmetically impossible and therefore tells the reader
  // nothing except that one of the two numbers is lying. `read` has to be the
  // figure the other three are subtracted FROM:
  //     playsRead = counted + skipped + deduped + untracked
  const playsFetched = plays.length;

  // Raw store, BEFORE the dedup shortens `plays`. See storeChartsfyRawPlays.
  const rawStore = await storeChartsfyRawPlays(sb, appUserId, chartsfyUsername, plays);

  let deduped = 0, dedupMaxOffsetMs = 0, dedupRead = false;
  if (cfyDedupEnabled()) {
    const extByTrack = await extensionTimesByTrack(sb, appUserId, fromMs - CFY_DEDUP_TOL_MS,
                                                   nowMs + CFY_DEDUP_TOL_MS);
    dedupRead = extByTrack !== null;
    if (extByTrack) {
      const r = dropExtensionTwins(plays, extByTrack, cfyTrackIdFor, CFY_DEDUP_TOL_MS);
      plays = r.kept; deduped = r.dropped; dedupMaxOffsetMs = r.maxOffsetMs;
    }
  }

  const days = { ...(cache?.days || {}) };
  const seen = { ...(cache?.seen || {}) };
  let newest = cache?.newest || null;
  let counted = 0, skipped = 0;

  // TALLY THE READ FIRST, THEN DIFF IT AGAINST WHAT IS RECORDED. The first
  // version deduped on EXISTENCE -- `if (seen[k]) skip` -- which silently threw
  // away a real play whenever two shared a timestamp and a track. Not
  // hypothetical: Last.fm stamps are second-granular, an import or a re-scrobble
  // can put two on the same second, and the §7 fixture feeds exactly that. A
  // dedup that loses real plays is the same class of fault as one that doubles
  // them, just quieter. So `seen` holds a COUNT and only the plays beyond the
  // count already recorded are new.
  const batch = new Map();
  for (const p of plays) {
    const ms = Date.parse(p?.playedAt);
    if (!Number.isFinite(ms)) continue;
    const iso = new Date(ms).toISOString();
    // Tracked or not, a play proves the fan is active, so `newest` is taken
    // from all of them -- the same reason the ListenBrainz branch feeds
    // lastScrobbleAt. Only tracked plays need a bucket or a dedup key.
    if (!newest || iso > newest) newest = iso;

    const id = cfyTrackIdFor(p);
    if (!id) continue;
    const k = `${iso}|${id}`;
    const cur = batch.get(k);
    if (cur) cur.n++; else batch.set(k, { id, ms, n: 1 });
  }

  for (const [k, b] of batch) {
    const had = Number(seen[k]) || 0;
    // ONLY EVER ADDS. A read covering less of the span than an earlier one
    // returns a smaller tally for an older key, and treating that as a
    // correction would subtract plays that really happened -- the same rule the
    // day repair follows for a lower re-read.
    const add = b.n - had;
    if (add <= 0) { skipped += b.n; continue; }
    seen[k] = b.n;
    const dk = dayKey(Math.floor(b.ms / 1000));
    if (!days[dk]) days[dk] = {};
    days[dk][b.id] = (days[dk][b.id] || 0) + add;
    counted += add;
  }

  // Pruned against the SAME floor the read is clamped to (point 3 above). The
  // timestamp comes out of the key itself, so the value stays a bare number:
  // this repo bills Upstash by the command and the byte, and a cache that grows
  // without bound is how the 10 GB went.
  for (const k of Object.keys(seen)) {
    const t = Date.parse(k.slice(0, k.indexOf('|')));
    if (!Number.isFinite(t) || t < floorMs) delete seen[k];
  }
  const keepBefore = dayKey(Math.floor(nowMs / 1000) - CFY_KEEP_DAYS * 86400);
  for (const k of Object.keys(days)) {
    if (k < keepBefore) delete days[k];
  }

  const next = {
    v: 1, upTo: nowMs, days, seen, newest,
    coverageFrom: Math.min(cache?.coverageFrom ?? fromMs, fromMs),
    gapAt: (cold && cache) ? cache.upTo : (cache?.gapAt ?? null),
  };
  // A FAILED WRITE IS SAFE HERE, and that is a property of the design rather
  // than luck: `days` is rebuilt from the cache every run, never from the
  // figure we published, so if this write is lost the next run starts from the
  // old buckets and the overlap re-adds the same plays to them. Correct, not
  // doubled.
  let stored = true;
  try { await redis.set(key, next, { ex: CFY_TTL_S }); }
  catch { stored = false; }

  const today = zeroCounts(), yesterday = zeroCounts(), week = zeroCounts();
  const todayKey = dayKey(dayFrom);
  const yestKey  = dayKey(dayFrom - 86400);
  for (const t of TRACKS) {
    today[t.id]     = (days[todayKey] || {})[t.id] || 0;
    yesterday[t.id] = (days[yestKey]  || {})[t.id] || 0;
  }
  // weekFrom and dayFrom are both UTC midnights, so stepping a day at a time
  // lands exactly on bucket keys and the last step is today.
  for (let s = weekFrom; s <= dayFrom; s += 86400) {
    const b = days[dayKey(s)] || {};
    for (const t of TRACKS) week[t.id] += b[t.id] || 0;
  }

  return {
    today, yesterday, week, newest,
    cold, coldTruncated, counted, skipped, stored,
    // THE TOLERANCE TRAVELS WITH THE OFFSET IT IS JUDGED AGAINST. "widest 13s"
    // means nothing on its own and everything next to the budget it spent, and
    // a reader who has to know `CFY_DEDUP_TOL_S` to read the line will use
    // whatever number they remember -- which is this repo's own
    // recorded-in-two-places fault, in the one line built to tune that dial.
    deduped, dedupMaxOffsetMs, dedupRead, dedupTolMs: CFY_DEDUP_TOL_MS,
    playsRead: playsFetched,
    // THE RAW STORE REPORTS, because a write nothing reads yet is a write
    // nobody notices failing -- and it would be noticed a year later, as an
    // empty recap. `rawStored: false` with a reason is the whole point; a
    // silent catch would have this table quietly stay empty while every
    // published figure looked perfect.
    rawStored: rawStore.stored, rawRows: rawStore.rows,
    ...(rawStore.reason ? { rawReason: rawStore.reason } : {}),
    coverageFrom: next.coverageFrom,
    gapAt: next.gapAt,
  };
}

// ── Extension (blinksunited-direct) plays ─────────────────────
// Self-reported plays the SessionBox extension posted to /api/ingest-scrobble,
// stored in extension_scrobbles keyed by app_user_id. These are ADDED on top of
// Last.fm/Libre/ListenBrainz counts. They don't double-count in the normal
// many->one setup because those plays are sent to blinksunited precisely because
// Last.fm filters them out — they are not also on the linked Last.fm account.
async function extensionCountsForUsers(sb, appUserIds, dayFrom, dayTo, weekFrom, weekTo) {
  // Includes the Fallen Angel EP ids so the extension's per-song plays fold into
  // overall_fallenangel / overall_heaven (the EP boards). They're excluded from
  // campaignTotal / *_all above, so this never inflates the campaign totals.
  // DERIVED FROM TRACKS, never hand-written. Every caller does
  // `counts[t.id] += n` over TRACKS, so a key this literal is missing is
  // `undefined + n` = NaN, and the publish line's `|| 0` then writes a
  // confident ZERO for a song the fan really played. That is not a
  // hypothetical: the four 1 Billion Project targets were added to TRACKS on
  // 2026-12-16 and not to this literal, and every cron-written daily count
  // for them was forced to 0 for a day. A zero is indistinguishable from
  // "nobody played it", which is why nothing reported it.
  const empty = () => zeroCounts();
  const out = { total: empty(), week: empty(), today: empty() };
  if (!sb || !appUserIds || !appUserIds.length) return out;
  // Counted in the database (see supabase/extension_counts_fn.sql) so it scales
  // to unlimited rows — no per-query 1000-row cap, no fetching every play.
  const dayISO  = new Date(dayFrom  * 1000).toISOString();
  const weekISO = new Date(weekFrom * 1000).toISOString();
  for (const uid of appUserIds) {
    const { data, error } = await sb.rpc('extension_counts', { uid, day_from: dayISO, week_from: weekISO });
    if (error || !data) continue;
    for (const r of data) {
      const id = r.track_id;
      if (!(id in out.total)) continue;
      out.total[id] += Number(r.total) || 0;
      out.week[id]  += Number(r.week)  || 0;
      out.today[id] += Number(r.today) || 0;
    }
  }
  return out;
}

// ── Refresh one user's scores ─────────────────────────────────
// linkedMap: Map(source_username.toLowerCase() -> app_user_id), used to attach
// this profile's extension_scrobbles rows to the right account.
// ── Stats.fm, fetched HERE rather than waited for ───────────────────────────
//
// Through our own /api/statsfm, on this same deployment, for three reasons:
// that endpoint already holds the only Stats.fm title matcher (prefix + artist,
// which tolerates the "(Featured in Always Lalisa)" soundtrack suffixes that
// trackKey does not), it already holds the stale-while-error cache that keeps a
// throttled scrape from zeroing a fan, and copying either one here would make a
// third place to edit on every release. Same self-call shape api/streams.js
// uses for its catalog refresh.
//
// Returns null on ANY failure, and null means "not answered" — never 0. The
// caller leaves the fan's stored numbers alone on null, because a confident
// zero written over a real figure is exactly how this provider erased people
// before.
// `sinceMs` asks for the ALL-TIME figure as a window instead of a lifetime
// total: plays since this fan connected Stats.fm. When it is given and the
// endpoint answers, `tracks` is REPLACED by that window, so every caller —
// the addition below and the providerScores subtraction further down — reads
// one value and the two cannot drift apart. Swapping it at one site and not
// the other would leave the subtraction cancelling a figure that was never
// added, which is the paired-site bug this file keeps meeting.
// `playsFromSec` asks the endpoint for PER-PLAY TIMESTAMPS over that window
// (`playTimes`), which is the only thing a cross-source dedup can work with —
// per-track totals cannot tell you whether Stats.fm's 12 plays of JUMP are the
// same 12 the fan's Last.fm reports. SECONDS, like weekFromSec and unlike
// sinceMs; the endpoint range-checks it, and the two adjacent params being in
// different units is why this one deliberately matches its neighbour.
//
// It is part of the endpoint's CACHE KEY, so this is not a free addition: a
// call with it and a call without it are different cache entries, and asking
// for it only sometimes buys a second upstream round trip for the same fan.
// That is why the gate decides it once per run and every call for a fan agrees.
async function fetchStatsfmDay(host, username, weekFromSec, dayKey = null, sinceMs = null,
                               playsFromSec = null, wantPlaysEnd = false) {
  if (!host) return null;
  const qs = new URLSearchParams({ user: username });
  if (dayKey) qs.set('day', dayKey);
  if (weekFromSec) qs.set('weekFrom', String(weekFromSec));
  if (sinceMs) qs.set('since', String(Math.floor(sinceMs)));
  if (playsFromSec) qs.set('plays', String(Math.floor(playsFromSec)));
  // Diagnostic only: the raw END times alongside the converted starts, so the
  // calibration probe can show what the conversion did instead of asserting it.
  // Nothing on the counting path passes this.
  if (wantPlaysEnd) qs.set('playsEnd', '1');
  try {
    const r = await fetch(`https://${host}/api/statsfm?${qs}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d || d.error || !d.tracks) return null;
    // The endpoint echoes the window it actually answered for. A backfill that
    // silently received today's numbers for every date would look like it
    // worked, so the day asked for is checked rather than assumed.
    if (dayKey && d.day !== dayKey) return null;
    if (sinceMs) {
      // ASKED FOR A WINDOW AND DID NOT GET ONE -> "not answered", never a
      // silent fall back to the lifetime figure. Falling back would re-count
      // every play Last.fm already holds, which is the exact thing the window
      // exists to prevent, and it would do it invisibly on a throttled call.
      if (!d.since) return null;
      return { ...d, tracks: d.since, lifetimeTracks: d.tracks };
    }
    return d;
  } catch { return null; }
}

// The window start for one linked account: the later of when the fan
// connected it and when Last.fm's figure stopped advancing. Returns null when
// there is no usable anchor, and null means "do not window" — the caller then
// leaves that source's all-time alone rather than inventing a span.
//
// A `since` that is not a sane millisecond timestamp is refused rather than
// coerced. A seconds-value passed here by mistake lands in 1970, which would
// make the window the fan's entire history: the double count this is built to
// prevent, arriving through a unit mix-up.
const SINCE_EPOCH_FLOOR = Date.UTC(2015, 0, 1);
function acctSinceMs(acct, lfmFrozenAt) {
  const raw = acct && acct.since;
  const ok = Number.isFinite(raw) && raw > SINCE_EPOCH_FLOOR && raw <= Date.now();
  const connected = ok ? raw : null;
  const floor = Number.isFinite(lfmFrozenAt) && lfmFrozenAt > SINCE_EPOCH_FLOOR ? lfmFrozenAt : null;
  if (connected == null && floor == null) return null;
  if (connected == null) return floor;
  if (floor == null) return connected;
  return Math.max(connected, floor);
}

async function refreshUser(entry, sb, linkedMap, nameInfo, lfmCache = null, host = null, baseCache = null) {
  const linkedAccounts = entry.linkedAccounts || [{ type: 'lastfm', username: entry.username }];

  // ── HOW FAR LAST.FM'S FROZEN FIGURE REACHES ────────────────────────────────
  //
  // `tFull` is the moment an account's all-time totals were last read
  // TOGETHER, so it is exactly the point past which that account's stored
  // figure counts nothing. The latest one across this fan's Last.fm and
  // Libre.fm handles is where a second source can start contributing without
  // counting the same play twice.
  //
  // 0 when the fan has no Last.fm at all, or has one we have never completed a
  // read of: there is no frozen figure to overlap, so no floor is imposed and
  // the real connect date stands.
  // ── IS THIS RUN'S PICTURE OF THE FAN COMPLETE? ────────────────────────────
  //
  // Only used to decide whether the baseline may be measured, and it is about
  // one thing: did any source contribute a FALSE ZERO this run. A Last.fm
  // account that did not answer is NOT incomplete — its all-time is carried
  // forward from cache, which is exactly the figure the published total held,
  // so the arithmetic is still right. That distinction matters right now,
  // because Last.fm has answered nothing since it went Pro-only: treating its
  // silence as incomplete would mean no baseline is ever measured, and every
  // fan's all-time would drop the moment windowing took effect.
  let sourcesComplete = true;
  let lfmFrozenAt = 0;
  if (lfmCache) {
    for (const a of linkedAccounts) {
      const ty = String(a?.type || '').toLowerCase();
      if (ty !== 'lastfm' && ty !== 'librefm') continue;
      const c = lfmCache[String(a?.username || '').toLowerCase()];
      if (c && Number.isFinite(c.tFull) && c.tFull > lfmFrozenAt) lfmFrozenAt = c.tFull;
    }
  }

  // Resolve the stable owner id. It's often missing on the in-Redis entry — a
  // legacy row, or one written before appUserId was carried across refreshes — so
  // recover it from the verified linked_accounts map: any of this profile's
  // scrobbler handles points back to the same owner. Keeping this populated is
  // what stops the self-heal from re-seeding an ALREADY-PRESENT owner under their
  // raw Last.fm handle — the bug that flipped display names (colxrzone <-> the
  // eilan3502 handle), wiped chosen names, and bounced rows off the finalized
  // board. It also hardens the dedup: two DIFFERENT signed-in owners who happen to
  // share a scrobbler handle now both carry an id, so they're never merged.
  let appUserId = entry.appUserId || null;
  if (!appUserId && linkedMap) {
    for (const a of linkedAccounts) {
      const uid = linkedMap.get((a.username || '').toLowerCase());
      if (uid) { appUserId = uid; break; }
    }
  }

  // Display name, reconciled against the auth profile so the row shows exactly what
  // the badges page shows the owner:
  //  1. Owner set a display name  -> use it (authoritative; fixes handle-named rows,
  //     e.g. the eilan3502 handle back to colxrzone).
  //  2. No display name, and the stored name is EXACTLY the owner's OAuth real name
  //     -> that's a row an earlier bug mislabeled; revert to the primary scrobbler
  //     handle, which is what the badges page renders for a name-less owner. Only
  //     when the auth list came back complete, so a partial fetch can't demote
  //     anyone, and only on that exact-match signature, so a genuinely-chosen name
  //     is never touched.
  let displayName = entry.displayName || entry.username;
  if (appUserId && nameInfo) {
    const chosen = nameInfo.chosen.get(appUserId);
    if (chosen) {
      displayName = chosen;
    } else if (nameInfo.complete) {
      // Owner set no display name → canonical is the primary scrobbler handle,
      // exactly what the badges page renders for a name-less fan. Revert any stray
      // label back to it: an OAuth real name, OR a "blinkN" that an earlier build
      // wrongly auto-assigned to an existing user. Guarded by `complete`, so a
      // partial auth fetch can never demote anyone, and a genuinely-chosen name is
      // protected above (it lands in `chosen`).
      const primary = linkedAccounts.find(a => a.type === 'lastfm' || a.type === 'librefm')
        || linkedAccounts.find(a => a.type === 'listenbrainz')
        || linkedAccounts[0];
      if (primary && primary.username && displayName.toLowerCase() !== primary.username.toLowerCase()) {
        displayName = primary.username;
      }
    }
  }

  const { from: dayFrom, to: dayTo }   = getDayBounds();
  const { from: weekFrom, to: weekTo } = getWeekBounds();
  // Which day and week the per-account cache's day/week counts belong to. UTC,
  // like every other boundary in this repo. A cached count is only reusable
  // while its window is still the current one — a scrobble can fall OUT of a
  // window without any new one arriving, which no playcount change would show.
  const dayWindowKey  = dayKey(dayFrom);
  const weekWindowKey = dayKey(weekFrom);

  // All three DERIVED FROM TRACKS — see the note on zeroCounts(). A missing
  // key here does not throw and does not log; it turns into NaN on the first
  // `+=` and is published as 0.
  const totalPlays  = zeroCounts();
  let artistPlays   = 0;
  const todayCounts = zeroCounts();
  const weekCounts  = zeroCounts();
  let lastScrobbleAt = entry.lastScrobbleAt || null;
  // Per-scrobbler split of TODAY's counts, for the personal history calendar. Each
  // key is a human label ("Last.fm · Alice9629", "BU Extension", "Musicat / Stats.fm")
  // → {jump,shutdown,ddududu,ltal,go}. Frozen into the day's row at the 00:00 UTC reset.
  const todayBySource = {};
  // CHARTSFY'S OWN CONTRIBUTION TO TODAY AND TO YESTERDAY, kept apart from the
  // totals above because a day has to be REPAIRABLE after it closes.
  //
  // Chartsfy re-checks Last.fm on its own hourly cycle, so a play from the last
  // hour of a UTC day typically reaches Chartsfy after midnight -- by which time
  // `todayKey` has moved on and nothing ever writes a previous day's row again
  // (465 day rows in the last 7 days, 0 written after their own day ended).
  // The play lands in `weekCounts` and in no day at all, so the week stops
  // equalling the sum of its days. Measured: 3.69% of this fandom's plays fall
  // in the final UTC hour, 7.25% in the final two.
  //
  // THE 23:58 END-OF-DAY SWEEP CANNOT FIX THIS, which is the whole reason the
  // repair has to exist. That slot makes the day complete for any source that
  // is fresh WHEN READ; Chartsfy is stale AT SOURCE, so reading it two minutes
  // before midnight still returns nothing for the hour about to be frozen. No
  // amount of scheduling reaches a play the upstream does not have yet.
  //
  // AND IT MUST BE ADDED, NOT MAX-MERGED. A fan's Chartsfy account and their
  // extension are different accounts carrying different listening, so no other
  // scrobbler's figure can stand in for these plays: `max(stored, chartsfy)`
  // keeps the stored total and recovers nothing. The repair below adds the
  // DELTA against this baseline, which is why the baseline has to be kept.
  // `chartsfySeen` separates "read Chartsfy, it had nothing" from "this fan has
  // no Chartsfy" -- see the return below for why a zero is not safe there.
  let chartsfySeen = false;
  const chartsfyToday     = zeroCounts();
  const chartsfyYesterday = zeroCounts();
  const srcZero = () => ({ jump: 0, shutdown: 0, ddududu: 0, ltal: 0, go: 0 });
  // Stats.fm handles this run actually fetched and counted server-side, with
  // the payload kept so the providerScores block at the bottom can roll them
  // back out if it turns out to be holding a combined figure it cannot split.
  const statsfmFetched = new Map();

  // Primary Last.fm account (first one, for stamps)
  const lfmAccount = linkedAccounts.find(a => a.type === 'lastfm');

  // ── ONE ACCOUNT, COUNTED ONCE ────────────────────────────────────────────
  //
  // THIS GUARD IS WHAT MAKES normHandle SAFE. A row can carry the same account
  // twice under two spellings — one real row has
  //   [('statsfm','epp399…'), ('statsfm','@epp399…')]
  // and today only the bare one resolves, so the '@' entry is a wasted fetch
  // that adds zero. Normalising the handle WITHOUT this guard would make both
  // spellings resolve to the same account and its plays would be added TWICE:
  // the fix for a dead fetch would have manufactured a real double count.
  // Measured before changing anything — bare handle today.sunshowers=13, '@'
  // handle `today: undefined`, board stored 13 — so there is no inflation to
  // undo today, and there must be none introduced.
  //
  // Keyed on type as well as handle: the same name on Last.fm and Libre.fm is
  // two different accounts.
  const seenAccounts = new Set();
  // How many Last.fm/Libre.fm accounts this fan has, and how many of them were
  // not there this run. Compared after the loop: a fan whose EVERY scrobbler
  // failed still fails the whole refresh, so their row keeps its last-known
  // numbers instead of being published as a fresh zero. See the check below.
  let lfmAccounts = 0, lfmAccountsDead = 0, lastDeadError = null;
  // ── THE EXTENSION SIDE, FETCHED ONCE PER FAN ────────────────────────────
  //
  // Shared by every Last.fm/Libre.fm handle on the row: a fan with two handles
  // would otherwise pay the same paged read twice. Lazy, so a fan with the gate
  // off, with nothing scrobbled, or with no extension costs nothing.
  //
  // SECONDS TO MILLISECONDS. `dayFrom`/`weekFrom`/`dayTo` are Unix SECONDS here
  // (Last.fm's own `from`/`to` units, and what `s.date.uts` is compared
  // against), while extensionTimesByTrack takes MILLISECONDS. Passing seconds
  // asks about 1970, finds no rows, and under-dedups in silence -- which looks
  // exactly like "this fan has no twins". Asserted in the test rather than
  // trusted to review.
  //
  // Padded by the tolerance at both ends so a twin that sits just outside the
  // window is still available to claim the play just inside it.
  let lfmExtCache;                      // undefined = not read, null = unread, Map = read
  const lfmExtTimes = async () => {
    if (lfmExtCache === undefined) {
      lfmExtCache = await extensionTimesByTrack(
        sb, appUserId,
        weekFrom * 1000 - LFM_DEDUP_TOL_MS,
        dayTo    * 1000 + LFM_DEDUP_TOL_MS,
      );
    }
    return lfmExtCache;
  };
  // Drop the Last.fm scrobbles the extension already sent us. Returns the list
  // unchanged when the gate is off, when the extension read failed (`null`,
  // never an empty Map -- dropping on a failed read would delete plays nobody
  // could see had gone, the same rule the Chartsfy side states), or when the
  // fan has no extension rows at all.
  // ── STATS.FM, THE SECOND CANDIDATE SOURCE ────────────────────────────────
  //
  // ORDER IS THE PROBLEM THIS MEMO SOLVES. `linkedAccounts` is walked in
  // whatever order the fan's rows come back, so a Last.fm account can be
  // reached BEFORE the Stats.fm account whose play times it needs to dedup
  // against. The alternatives were to reorder the loop (a 200-line blast
  // radius for a gated-off feature, and order-independence there is a claim
  // nobody has checked) or to fetch Stats.fm twice. Instead both the loop and
  // the dedup go through one per-run memo, so whichever arrives first pays for
  // the call and the other reads it.
  //
  // The memo also holds `null` for an account that FAILED, which is why it is
  // probed with `.has()` and not `??` -- a cached failure re-fetched on every
  // look-up would hammer a throttled upstream and, worse, could answer
  // differently within one run.
  const sfmPayloads = new Map();
  const sfmPayloadFor = async (acct) => {
    const u = normHandle(acct.username);
    const key = u.toLowerCase();
    if (sfmPayloads.has(key)) return sfmPayloads.get(key);
    const sinceAt = acctSinceMs(acct, lfmFrozenAt);
    // The per-play window is asked for ONLY when the gate is on. It is part of
    // the endpoint's cache key, so asking when nothing will read it would cost
    // every Stats.fm fan a second cache entry and a second upstream fetch.
    const d = await fetchStatsfmDay(
      host, u, weekFrom, null, sinceAt,
      sfmDedupEnabled() ? weekFrom : null,
    );
    sfmPayloads.set(key, d);
    return d;
  };
  // The fan's Stats.fm plays, merged across their Stats.fm accounts and keyed
  // by OUR track id. A Map, not an object: dropExtensionTwins requires
  // `instanceof Map` and returns the list UNCHANGED for anything else, so a
  // plain object here would disable the dedup silently and read exactly like
  // "this fan has no twins".
  //
  // undefined = not built yet · null = nothing readable · Map = built.
  // null covers both "this fan has no Stats.fm account" and "every Stats.fm
  // read failed", and the two are distinguished in the report rather than here
  // -- but never by an empty Map, because an empty Map would be a claim that
  // the fan played nothing, which a failed read cannot support.
  let sfmTimesCache;
  let sfmAccountsRead = 0, sfmAccountsUnread = 0;
  const sfmPlayTimes = async () => {
    if (sfmTimesCache !== undefined) return sfmTimesCache;
    const accts = linkedAccounts.filter(a => a.type === 'statsfm' && normHandle(a.username));
    if (!accts.length) { sfmTimesCache = null; return null; }
    const merged = new Map();
    for (const a of accts) {
      const d = await sfmPayloadFor(a);
      // playTimes is null when NOT READ -- not asked for, or that one upstream
      // call was throttled -- and {} when read and the fan played none of the
      // tracked songs. Treating the first as the second is what would make a
      // throttled call look like a clean "no twins" and count every shared
      // play twice.
      if (!d || d.playTimes == null) { sfmAccountsUnread++; continue; }
      sfmAccountsRead++;
      for (const [tid, times] of Object.entries(d.playTimes)) {
        if (!Array.isArray(times) || !times.length) continue;
        if (!merged.has(tid)) merged.set(tid, []);
        merged.get(tid).push(...times);
      }
    }
    if (!sfmAccountsRead) { sfmTimesCache = null; return null; }
    // DEFENSIVE, NOT LOAD-BEARING, and that is stated rather than guessed:
    // removing this sort fails nothing, verified by mutation. The pairing
    // search inside dropExtensionTwins scans EVERY unclaimed candidate for the
    // nearest one, so order cannot change which play is claimed. What the sort
    // buys is a deterministic merged list across accounts that arrived in
    // arbitrary order, which is worth keeping for the offsets a probe reads
    // back -- but a comment claiming it keeps "nearest" meaningful would be
    // asserting something the code does not do.
    for (const times of merged.values()) times.sort((x, y) => x - y);
    sfmTimesCache = merged;
    return merged;
  };
  // Drop the Last.fm scrobbles Stats.fm already reported. Same shape and same
  // refusals as the extension wrapper below it: unchanged when the gate is
  // off, when nothing was readable, or when there is nothing to filter.
  let sfmDeduped = 0, sfmDedupMaxOffsetMs = 0, sfmDedupRan = false;
  const lfmDropSfmTwins = async (scrobbles) => {
    if (!sfmDedupEnabled() || !scrobbles.length) return scrobbles;
    const byTrack = await sfmPlayTimes();
    if (!byTrack) return scrobbles;
    sfmDedupRan = true;
    const r = dropExtensionTwins(
      scrobbles, byTrack, lfmTrackIdFor, SFM_DEDUP_TOL_MS,
      // Last.fm states a play time as `date.uts`, Unix SECONDS as a string.
      // The default accessor reads an ISO `playedAt`; passing seconds to a
      // millisecond reader asks about 1970, finds nothing, and looks exactly
      // like a fan with no twins. Same accessor as the extension wrapper, for
      // the same reason, and asserted in the test rather than reviewed.
      (s) => parseInt(s?.date?.uts || '0', 10) * 1000,
    );
    sfmDeduped += r.dropped;
    if (r.maxOffsetMs > sfmDedupMaxOffsetMs) sfmDedupMaxOffsetMs = r.maxOffsetMs;
    return r.kept;
  };

  let lfmDeduped = 0, lfmDedupMaxOffsetMs = 0, lfmDedupRan = false;
  const lfmDropExtTwins = async (scrobbles) => {
    if (!lfmDedupEnabled() || !scrobbles.length) return scrobbles;
    const extByTrack = await lfmExtTimes();
    if (!extByTrack) return scrobbles;
    lfmDedupRan = true;
    const r = dropExtensionTwins(
      scrobbles, extByTrack, lfmTrackIdFor, LFM_DEDUP_TOL_MS,
      (s) => parseInt(s?.date?.uts || '0', 10) * 1000,
    );
    lfmDeduped += r.dropped;
    if (r.maxOffsetMs > lfmDedupMaxOffsetMs) lfmDedupMaxOffsetMs = r.maxOffsetMs;
    return r.kept;
  };

  // ── TODAY'S NON-CAMPAIGN PLAYS, BY ARTIST, FOR THE DAILY TO-DO LIST ───────
  //
  // The list asks "did this fan play a song by each of the five today", where
  // ANY song counts. The extension and Chartsfy answer that from their own
  // raw-play tables; ListenBrainz and Stats.fm had NO answer, because nothing
  // stores a play for them -- the two branches below fetch a fan's whole week
  // of listens and their whole top-100 ranking, match those against TRACKS for
  // the campaign figures, and let the rest fall out of scope on return.
  //
  // So this bucket is filled where those lists are ALREADY IN MEMORY. It costs
  // no extra request to either service, which is the only reason it can run on
  // every fan of every run.
  //
  // ONE ENTRY PER SOURCE, keyed by source rather than by account, because the
  // store's primary key is (fan, day, source): a fan with two ListenBrainz
  // handles contributes to one row, summed, which is right -- the question is
  // about the person, not the handle.
  //
  // `read` starts FALSE and is set only by a branch that really got an answer.
  // Nothing is written for a source that did not answer, because the store
  // merges upward (figures only ever rise) and an unanswered read looks
  // identical to a quiet day. Writing a confident zero is the one value that
  // store cannot take back.
  const todoArtists = {
    listenbrainz: { read: false, counts: zeroArtistCounts(), songsSeen: 0, truncated: false },
    statsfm:      { read: false, counts: zeroArtistCounts(), songsSeen: 0, truncated: false },
  };
  for (const acct of linkedAccounts) {
    const acctKey = acctKeyOf(acct.type, acct.username);
    if (!normHandle(acct.username) || seenAccounts.has(acctKey)) {
      if (seenAccounts.has(acctKey)) duplicateAccounts.push(`${entry.username}: ${acct.type}/${acct.username}`);
      continue;
    }
    seenAccounts.add(acctKey);
    if (acct.type === 'lastfm' || acct.type === 'librefm') {
      const u = acct.username;
      // SKIP THE ACCOUNT, NEVER THE FAN. This is the whole of the v3 change:
      // the budget saving that the old row-level short-circuit was built for
      // still happens here (no call, no time off the run's clock), but the
      // fan's other accounts are still read, so one retired handle can no
      // longer silence a row -- see LFM_DEAD_KEY.
      if (lfmAcctIsDead(acctKey)) { lfmAcctSkipped.push(`${entry.username}: ${acct.type}/${u}`); continue; }
      const fetchFn = acct.type === 'librefm' ? librefmFetch : lfmFetch;
      // ── HOW MANY REQUESTS THIS ACCOUNT COSTS ────────────────────────────
      //
      // One, when nothing has changed — which for most accounts is most hours.
      // This replaced a flat 18 per account per run (a hand-written
      // Promise.all of artist.getInfo + one track.getInfo per campaign track +
      // the week's scrobbles), 3 accounts at a time with no pacing, which is
      // what exhausted the shared Last.fm key and froze three quarters of the
      // board for days. See the rate-gate note above lfmFetch.
      //
      // The whole-library playcount is the gate. If it has not moved since the
      // last run then this account has recorded no play of anything, so:
      //   · the 16 per-track all-time totals cannot have changed, and
      //   · the week's scrobble list cannot have gained a row.
      // The day and week COUNTS can still change without a new scrobble, by one
      // falling out of the window, so they are only reused while the windows
      // themselves are unchanged.
      //
      // FOUR cases now — 1 / ~2 / ~4 / ~32 requests. The third is the one that
      // was missing, and it is the one almost every active account hits on an
      // hourly run: scrobbled since last time, but still inside the same day
      // and week. It used to fall into the fourth and re-read the entire week
      // plus all 18 all-time totals; it now reads forward from a watermark and
      // refreshes only the totals the delta proves could have moved. See the
      // note on `canDelta` below for the measurement that prompted it and for
      // what bounds the risk.
      const ukey   = u.toLowerCase();
      const cached = lfmCache ? lfmCache[ukey] : null;
      lfmAccounts++;
      try {
      const pc     = await fetchUserPlaycount(u, fetchFn);
      // A cache entry has to cover every track counted TODAY. Without this a
      // release added to TRACKS after the entry was written would be served
      // from it as a silent zero for everyone, every run, until they happened
      // to scrobble something — exactly the failure the auto-discovery note in
      // CLAUDE.md describes on the Spotify side.
      // AND IT HAS TO COVER THE TRACKS AS THEY ARE SPELLED NOW, not merely by
      // id. The id check alone was not enough: when Sun Showers' `track` was
      // corrected from the bare title to the suffixed one on 2026-11-22, every
      // id was still present and finite, so `covered` stayed true and an idle
      // account would have gone on being served the 0 the WRONG spelling had
      // produced — indefinitely, since an idle account never re-reads. The
      // fix reaches a fan only once they scrobble again, which is precisely
      // the fan it does not reach.
      //
      // The signature is over id + artist + title, so any future spelling
      // correction invalidates by itself. It costs one full sweep, which the
      // rotating cursor spreads over a few runs.
      //
      // SPLIT IN TWO, because the signature and the structure answer different
      // questions and conflating them caused a 504. `sigOk` is "were these
      // all-time figures read under the spelling we use now?" — a title
      // correction makes it false. `structurallyCovered` is "does this entry
      // have a usable shape, with a value for every track?" — a title
      // correction does not touch that, and neither does it touch the WEEK
      // WATERMARK: the fan's scrobble history did not change, only our name
      // for one song did.
      //
      // Gating canDelta on the signature made every account re-paginate the
      // whole week (~30 calls each instead of ~19) the moment the Sun Showers
      // title was corrected, and the run hit Vercel's 300s wall and wrote
      // NOTHING — a timed-out invocation commits no board at all, so the
      // board simply stopped updating. Worse than the stale figure it was
      // fixing.
      const structurallyCovered = !!cached && !!cached.t && !!cached.d && !!cached.w
        && TRACKS.every(t => Number.isFinite(cached.t[t.id]));
      // The tracks whose spelling has moved since this entry was written. An
      // entry from before signatures existed has none recorded, so every
      // title counts as stale and it takes one full read — once.
      const staleTitles = !cached ? []
        : TRACKS.filter(t => !cached.sig || cached.sig[t.id] !== TRACKS_SIG[t.id]);
      const sigOk   = !!cached && staleTitles.length === 0;
      const covered = structurallyCovered && sigOk;
      const idle    = pc !== null && covered && cached.pc === pc;
      // Asked SEPARATELY from `idle` now, because the delta path below needs it
      // for an account that has scrobbled.
      const winSame = !!cached && cached.dk === dayWindowKey && cached.wk === weekWindowKey;
      const sameWin = idle && winSame;
      // ── THE FOURTH CASE: SCROBBLED, SAME WINDOWS. ───────────────────────
      //
      // This is the common one on an hourly cron and it was being served by
      // the most expensive path in the file. Measured on the 19:03 UTC run of
      // 2026-11-18, a release day: 715 Last.fm calls bought TWENTY-TWO users
      // and the run stopped at its time budget with most of the board
      // untouched. 32 calls each, against a ceiling of 4/sec × 180s = 720 —
      // the run was spending every call it had.
      //
      // The 32 is not the 18 per-track reads. It is `fetchRecentScrobbles`
      // re-pulling THE WHOLE WEEK, 200 scrobbles to a page, every single run:
      // ~12 pages for a fan mid-comeback. An hour apart, only the last hour is
      // new. So read forward from the newest scrobble already counted and ADD,
      // which is one page instead of twelve.
      //
      // `ts` is that watermark. An entry written before this existed has none
      // and falls through to the full read, which writes one.
      //
      // `tFull` BOUNDS THE DRIFT, and is the part that makes this safe rather
      // than merely cheap. The all-time totals below are refreshed only for
      // tracks seen in the delta, and "seen" is OUR matcher (trackKey, which
      // strips parentheticals) while fetchTrackPlays is Last.fm's exact-title
      // lookup. The two can disagree on a stylized scrobble, and then a total
      // would sit stale indefinitely. So a cache entry is only deltable while
      // its last COMPLETE 18-track read is under a day old; after that the
      // next run does a full one whatever the windows say.
      const ALLTIME_MAX_AGE_MS = 24 * 60 * 60 * 1000;
      // NOT gated on sigOk: see the note above. A spelling change forces the
      // all-time figures to be re-read (below) but must not cost a 12-page
      // week re-read that the watermark already covers.
      const canDelta = !idle && structurallyCovered && winSame
        && Number.isFinite(cached.ts)
        && Number.isFinite(cached.tFull)
        && (Date.now() - cached.tFull) < ALLTIME_MAX_AGE_MS;

      let ap, allTime, dayBy, weekBy, newestBp = null;
      // The newest scrobble already folded into dayBy/weekBy, and when the
      // 18 all-time totals were last read in full. Both are written back below.
      let seenTs = Number.isFinite(cached?.ts) ? cached.ts : (weekFrom - 1);
      let fullAt = Number.isFinite(cached?.tFull) ? cached.tFull : null;
      if (sameWin) {
        // Nothing scrobbled, windows unchanged: every figure this account
        // contributes is one we already hold. Cost: the gate call alone.
        ap = cached.ap; allTime = cached.t; dayBy = cached.d; weekBy = cached.w;
      } else if (canDelta) {
        // Scrobbled, same windows. Read only what is new and add it on.
        const since = await fetchRecentScrobbles(u, seenTs, dayTo, 50, fetchFn);
        // Last.fm documents `from` as "only display scrobbles AFTER this time",
        // but the boundary row is filtered here anyway so the watermark scrobble
        // cannot be counted twice under either reading of that sentence.
        const freshRaw = since.filter(s => parseInt(s.date?.uts || '0', 10) > seenTs);
        // DEDUP BEFORE COUNTING, because the cache stores COUNTS, not plays:
        // whatever is counted here is added onto `cached.d`/`cached.w` and can
        // never be revisited by a later delta. Only the full read below, which
        // re-derives the whole week, can correct a past run.
        // BOTH candidate sources, composed. Each wrapper drops at most one
        // Last.fm play per twin it finds, so a play the extension and Stats.fm
        // BOTH carry still loses only its single Last.fm copy and ends up
        // counted twice -- the known three-way residual, which no pair-by-pair
        // rule can close. It is 3 fans, counted, not assumed.
        const fresh = await lfmDropSfmTwins(await lfmDropExtTwins(freshRaw));
        const addWeek = countByTrack(fresh);
        const addDay  = countByTrack(fresh.filter(s => {
          const ts = parseInt(s.date?.uts || '0', 10);
          return ts >= dayFrom && ts < dayTo;
        }));
        dayBy = {}; weekBy = {};
        for (const t of TRACKS) {
          dayBy[t.id]  = (cached.d[t.id] || 0) + (addDay[t.id]  || 0);
          weekBy[t.id] = (cached.w[t.id] || 0) + (addWeek[t.id] || 0);
        }
        // WHICH all-time totals can possibly have moved? Only the tracks that
        // appear in the delta — a Last.fm track playcount rises when you
        // scrobble that track and at no other time. So a fan who spent the
        // hour on one song costs one track read, not eighteen. If the delta
        // holds no campaign track at all, none of them moved and the artist
        // total cannot have either.
        // A SPELLING CHANGE MEANS EVERY CACHED TOTAL WAS READ AGAINST THE
        // WRONG STRING, whether or not the fan played that song this hour, so
        // "which tracks moved" is the wrong question and all of them are
        // re-read. This is the expensive half of a title correction, and it
        // is the half that is actually necessary — the week does not need
        // re-reading, which is why canDelta above ignores the signature.
        // What the fan played this hour, PLUS anything whose spelling moved —
        // a renamed title's cached total was read against the wrong string
        // whether or not they played it. Union, deduped by id: the Sun
        // Showers correction adds one read, not nineteen.
        const played = TRACKS.filter(t => (addWeek[t.id] || 0) > 0);
        const touched = [...new Map(
          [...played, ...staleTitles].map(t => [t.id, t])
        ).values()];
        // artistPlays is EVERY BLACKPINK-credited play, not just the tracked
        // ones — "Pink Venom" moves it while touching no campaign title — so it
        // is gated on the artist appearing in the delta rather than on
        // `touched`. deAccent because ROSÉ scrobbles both ways, same reason the
        // matcher below does it.
        const bpPlayed = fresh.some(s => deAccent(s.artist?.['#text'] || '').includes('blackpink'));
        allTime = { ...cached.t };
        const [apV, perTrack] = await Promise.all([
          bpPlayed
            ? fetchArtistPlays(u, 'BLACKPINK', fetchFn)
            : Promise.resolve(cached.ap),
          touched.length
            ? Promise.all(touched.map(t => fetchTrackPlaysAll(u, t, fetchFn)))
            : Promise.resolve([]),
        ]);
        ap = apV;
        touched.forEach((t, i) => { allTime[t.id] = perTrack[i]; });
        // tFull means "every title was read together, just now". Only stamp
        // it when that is actually true — a partial re-read of the renamed
        // titles is not a complete read, and claiming it is would let the
        // delta path keep trusting figures that are older than it thinks.
        if (touched.length === TRACKS.length) fullAt = Date.now();
        // FROM WHAT WAS READ, NOT WHAT WAS COUNTED. The watermark means "I have
        // already looked at everything up to here", so a scrobble dropped as an
        // extension twin still advances it. Advancing from `fresh` instead
        // leaves the mark behind a dropped newest play, so the next delta
        // re-reads it -- and if that run's extension read fails, the dedup
        // passes it through and it is counted after all. A dedup that leaks on
        // a later run's luck is worse than none, because the leak is invisible.
        for (const s of freshRaw) {
          const ts = parseInt(s.date?.uts || '0', 10);
          if (ts > seenTs) seenTs = ts;
        }
        // Left null when the delta holds no BLACKPINK play: lastScrobbleAt only
        // ever climbs and entry.lastScrobbleAt already carries the old one, so
        // there is nothing to carry forward by hand.
        // ALSO FROM WHAT WAS READ. A play already counted via the extension is
        // still a play the fan made, so it must still move "last scrobbled at".
        // Reading this off the deduped list would make an actively streaming fan
        // look idle -- and `idle` is the gate that decides whether next run
        // reads anything at all, so that mistake compounds.
        const bpEntry = freshRaw.find(s => {
          const a = (s.artist?.['#text'] || '').toLowerCase();
          return (a.includes('blackpink') || a.includes('jennie')) && s.date?.uts;
        });
        if (bpEntry) newestBp = new Date(parseInt(bpEntry.date.uts) * 1000).toISOString();
      } else {
        if (idle) {
          // Nothing scrobbled, but the day (or week) has rolled over, so the
          // windowed counts must be re-derived. The all-time totals still cannot
          // have moved. Cost: the gate call + the week fetch.
          ap = cached.ap; allTime = cached.t;
        } else {
          // Either it scrobbled, or we could not tell. Full read.
          const [apV, perTrack] = await Promise.all([
            fetchArtistPlays(u, 'BLACKPINK', fetchFn),
            // Driven off TRACKS rather than a second hand-written list. The
            // Promise.all this replaces had to be edited in lockstep with
            // TRACKS on every release — six parallel lists for one fact, which
            // is the kind of pair that drifts silently.
            Promise.all(TRACKS.map(t => fetchTrackPlaysAll(u, t, fetchFn))),
          ]);
          ap = apV;
          allTime = Object.fromEntries(TRACKS.map((t, i) => [t.id, perTrack[i]]));
          // A COMPLETE read of all 18. This stamp is what lets the delta path
          // above trust the cached totals, and what expires that trust a day
          // later — see ALLTIME_MAX_AGE_MS.
          fullAt = Date.now();
        }
        // Single fetch spanning the whole week through today -- Last.fm/Libre.fm
        // return scrobbles newest-first, so today's counts, the weekly counts,
        // and the most recent BLACKPINK scrobble can all be derived from one
        // paginated range instead of re-fetching/re-paginating once per day.
        const weekSc  = await fetchRecentScrobbles(u, weekFrom, dayTo, 50, fetchFn);
        // THE WHOLE WEEK, DEDUPED IN ONE PASS, and today taken out of the
        // result.
        //
        // NOT for the reason first written here, which was wrong and is worth
        // recording as such: it claimed that deduping the week and the day
        // separately would let one extension play be claimed twice, "because
        // dropExtensionTwins is one-to-one only WITHIN a call". Worked through,
        // that changes no count. Today's plays are a SUBSET of the week's and
        // the two buckets are counted independently, so a row re-claimed by the
        // day pass drops the same play the week pass already dropped and both
        // designs agree on every figure. The one-to-one rule is load-bearing
        // only WITHIN a bucket.
        //
        // The real reasons are plainer: it is half the work, and it leaves ONE
        // definition of which plays survived, so a later edit cannot derive the
        // day and the week from two different survivor sets.
        //
        // This path is the self-healing one: it re-derives both figures from
        // the full week, so a delta run that deduped against extension rows
        // that had not arrived yet is corrected the next time it runs.
        // Both sources, same composition and same residual as the delta path.
        // Keeping the two paths' survivor sets built the same way is the point
        // of the paragraph above: derive them differently and the week stops
        // being the sum of its days.
        const weekKept = await lfmDropSfmTwins(await lfmDropExtTwins(weekSc));
        const todaySc = weekKept.filter(s => {
          const ts = parseInt(s.date?.uts || '0', 10);
          return ts >= dayFrom && ts < dayTo;
        });
        dayBy  = countByTrack(todaySc);
        weekBy = countByTrack(weekKept);
        // The watermark the next delta reads forward from. Rebuilt from this
        // window rather than carried over: the windows may have just rolled,
        // and a stale `ts` from the previous week would make the next delta
        // skip everything before it.
        seenTs = weekFrom - 1;
        for (const s of weekSc) {
          const ts = parseInt(s.date?.uts || '0', 10);
          if (ts > seenTs) seenTs = ts;
        }
        // "blackpink" alone misses activity on Jennie's solo campaign track
        // (Less Than a Lover), which would otherwise wrongly flag an actively-
        // streaming fan as inactive just because their recent plays are all solo.
        const bpEntry = weekSc.find(s => {
          const a = (s.artist?.['#text'] || '').toLowerCase();
          return (a.includes('blackpink') || a.includes('jennie')) && s.date?.uts;
        });
        if (bpEntry) newestBp = new Date(parseInt(bpEntry.date.uts) * 1000).toISOString();
      }

      // Only cache a reading we can gate on later. pc === null means the gate
      // question is unanswerable for this account, and an entry we can never
      // trust is worse than none.
      if (pc !== null && lfmCache) {
        lfmCache[ukey] = {
          pc, ap, t: allTime, dk: dayWindowKey, wk: weekWindowKey, d: dayBy, w: weekBy,
          // ts: read forward from here next time. tFull: when all 18 all-time
          // totals were last read together, which is what expires the delta
          // path's trust in them after a day.
          ts: seenTs, tFull: fullAt,
          // What the all-time figures were read UNDER. See `covered`.
          sig: TRACKS_SIG,
        };
      }

      artistPlays += ap;
      for (const t of TRACKS) {
        totalPlays[t.id]  += allTime[t.id] || 0;
        todayCounts[t.id] += dayBy[t.id]   || 0;
        weekCounts[t.id]  += weekBy[t.id]  || 0;
      }
      todayBySource[`${acct.type === 'librefm' ? 'Libre.fm' : 'Last.fm'} · ${u}`] = {
        jump: dayBy.jump || 0, shutdown: dayBy.shutdown || 0, ddududu: dayBy.ddududu || 0,
        ltal: dayBy.ltal || 0, go: dayBy.go || 0,
      };
      // lastScrobbleAt only ever climbs, so an idle account needs no update:
      // entry.lastScrobbleAt already carries its newest play.
      if (newestBp && (!lastScrobbleAt || newestBp > lastScrobbleAt)) lastScrobbleAt = newestBp;
      // Read without throwing, so whatever this account had recorded against it
      // is cleared. The mark is per ACCOUNT, so a fan's working handle clearing
      // itself says nothing about their broken one, and vice versa.
      lfmAcctAlive.push(acctKey);
      } catch (e) {
        // ── A DEAD ACCOUNT MUST NOT TAKE THE FAN'S WORKING ONES WITH IT ─────
        //
        // There was no try/catch here, so ONE unreachable account aborted the
        // whole of refreshUser and the fan published nothing. Measured over the
        // board on 2026-11-22: 44 of 212 entries carry at least one failing
        // handle, so a FIFTH of the board contributed zero to the daily
        // community goal every single day. The clearest case: blackpinkshazam
        // has a working Last.fm with 146 BLACKPINK plays that day and a
        // Libre.fm handle that answers 403 — and scored zero because of the
        // second one. That is also why the goal had not been reached since
        // 2026-10-30 while a live recount put real activity at roughly twice
        // the figure the bar was showing.
        //
        // ONLY 404/403 IS ISOLATED, and that limit is the whole safety of it.
        // A 404/403 is a fact about ONE account: it is not there. A 500, an
        // error 29 or a socket error means WE DO NOT KNOW — and on 2026-11-26
        // Last.fm answered HTTP 500 for twelve consecutive accounts, which was
        // a bad morning upstream and nothing to do with those fans. Isolating
        // that case would publish a total with an account missing merely
        // because it was unreachable, i.e. silently cut a fan's score during
        // someone else's outage. So anything that is not 404/403 still throws
        // and the fan keeps their last-known row, exactly as before.
        if (!/HTTP (404|403)/.test(String(e?.message || ''))) throw e;
        lfmAccountsDead++;
        lastDeadError = e;
        // ERROR 33 IS NOT A FACT ABOUT THIS ACCOUNT, AND WE CAN PROVE IT.
        //
        // It still counts toward lfmAccountsDead above — the fan really has
        // nothing readable here, so the all-dead guard should still freeze
        // their row — but it must NOT be filed as an account that answered
        // 404/403, because the Pro gate is checked BEFORE the user lookup.
        // probe-lastfm-pro.yml (run 47026419245, 2026-12-03) asked for
        // `zzz-no-such-user-99887766`, a username that cannot exist, and got
        // error 33 rather than "no such user" — so a 33 carries literally no
        // information about the handle, not even whether it exists.
        //
        // Filing them together put 316 accounts under "answered 404 or 403 and
        // contributed nothing" in run 47026631525, of which ~all were the one
        // global cause. That is the third instance of the same mistake in this
        // file: "Last.fm has no such account" for a 403 on a different
        // service, then Libre.fm's Cloudflare block, now this. A label must
        // never assert a cause the code did not check.
        if (e?.lfmError === LASTFM_PRO_REQUIRED) {
          proAccounts.push(`${entry.username}: ${acct.type}/${u}`);
        } else {
          deadAccounts.push(`${entry.username}: ${acct.type}/${u}`);
          // THE SKIP LIST'S ONLY EVIDENCE. The REAL message travels with it,
          // never a synthetic one: markMiss owns the 404-only rule and tests
          // the text, so re-testing here and passing a tidy 'HTTP 404' along
          // would put a second copy of that rule in the file and hand the
          // first copy a string built to satisfy it. The mirror image of the
          // all-dead rethrow, which must likewise carry the ORIGINAL error --
          // a message of our own wording silently stopped matching and the
          // list stopped accumulating.
          //
          // So a 403 is pushed here too and markMiss declines it: refused is
          // not absent (a private profile, or libre.fm's Cloudflare block
          // refusing our whole datacenter IP). The Pro gate never reaches this
          // branch at all -- error 33 fires BEFORE the user lookup, so it says
          // nothing about the handle, not even whether it exists.
          lfmAcctFail.push({ key: acctKey, msg: String(e?.message || '') });
        }
        // Carry this account's ALL-TIME totals forward from its own cache.
        // They are cumulative and only ever climb, so the last figure read is
        // the best available, and writing 0 would visibly shorten the fan's
        // badges for a reason that is not about them. With no cache there is
        // nothing to carry — this account has never been read successfully, so
        // it has never contributed, and 0 is the honest figure rather than a
        // loss.
        // Carried forward, so the figure is right and the run still counts as
        // complete. With NO cache there is nothing to carry and this account
        // contributes a true 0 — which is honest for the board but must not
        // be frozen into a baseline.
        if (!cached) sourcesComplete = false;
        if (cached) {
          artistPlays += cached.ap || 0;
          for (const t of TRACKS) totalPlays[t.id] += (cached.t && cached.t[t.id]) || 0;
          // THE DAY AND WEEK COUNTS ARE CARRIED ONLY WHILE THE WINDOW IS STILL
          // THE SAME ONE, and this is the half that keeps the community goal
          // honest. It is a DAILY goal, so a count cached under yesterday's day
          // key IS yesterday's plays: re-filing it under today would put stale
          // listening into today's bar, which is the one thing the goal must
          // never do. Outside its window it contributes 0. Same rule for the
          // week, which can roll over without any new scrobble arriving.
          if (cached.dk === dayWindowKey) {
            for (const t of TRACKS) todayCounts[t.id] += (cached.d && cached.d[t.id]) || 0;
          }
          if (cached.wk === weekWindowKey) {
            for (const t of TRACKS) weekCounts[t.id] += (cached.w && cached.w[t.id]) || 0;
          }
        }
      }
    } else if (acct.type === 'listenbrainz') {
      const u = acct.username;
      try {
        // Same single-fetch-for-the-week approach as the Last.fm branch above.
        const [lbTotals, lbAp, weekListens] = await Promise.all([
          fetchLbTrackCounts(u),
          fetchLbArtistPlays(u),
          fetchLbRecentListens(u, weekFrom, dayTo),
        ]);
        artistPlays         += lbAp;
        // ── DERIVED, like the Last.fm path above ────────────────────────
        //
        // These three merges were twenty hand-typed lines each, one per track,
        // and were the LAST place in this file where a release had to be
        // remembered by hand. The Last.fm branch a few lines up already walks
        // TRACKS; this one did not, so a track added to TRACKS was counted for
        // a fan's Last.fm account and silently skipped for their ListenBrainz
        // one. Same shape as the three *_all sums that stopped at `lwm`.
        //
        // countLbByTrack already builds its counts BY WALKING TRACKS, so the
        // keys are guaranteed to line up — there was never a reason to spell
        // them out on this side.
        for (const t of TRACKS) totalPlays[t.id] += lbTotals[t.id] || 0;

        const todayListens = weekListens.filter(l => l.listened_at >= dayFrom && l.listened_at < dayTo);
        const lbTodayCounts = countLbByTrack(todayListens);
        for (const t of TRACKS) todayCounts[t.id] += lbTodayCounts[t.id] || 0;

        // THE NON-CAMPAIGN HALF, off the listens already in hand. Every listen
        // for the week was fetched above for the campaign counts; the ones no
        // tracked song claims were being discarded, which is the whole reason a
        // ListenBrainz fan's daily to-do list could only ever tick a box they
        // had filled with a campaign track. Zero extra requests.
        //
        // SUMMED ACROSS HANDLES, not assigned: a fan may carry several
        // ListenBrainz accounts and the store holds one row per source.
        {
          const lbArtists = countNonCampaignLbArtists(todayListens);
          for (const m of WR_MEMBERS) todoArtists.listenbrainz.counts[m] += lbArtists[m] || 0;
          todoArtists.listenbrainz.songsSeen += todayListens.length;
          // Only inside this try: reaching here means the fetch returned. A
          // throttled or failed read takes the catch below and must leave
          // `read` false, or this run writes a confident zero into a store
          // whose figures only ever rise.
          todoArtists.listenbrainz.read = true;
          // fetchLbRecentListens stops at 50 pages of 100. A fan past 5,000
          // listens in a week is beyond anything observed, but a count that
          // cannot say it was cut short gets quoted as complete.
          if (weekListens.length >= 5000) todoArtists.listenbrainz.truncated = true;
        }
        todayBySource[`ListenBrainz · ${u}`] = {
          jump: lbTodayCounts.jump || 0, shutdown: lbTodayCounts.shutdown || 0, ddududu: lbTodayCounts.ddududu || 0, ltal: lbTodayCounts.ltal || 0, go: lbTodayCounts.go || 0,
        };

        const lbWeekCounts = countLbByTrack(weekListens);
        for (const t of TRACKS) weekCounts[t.id] += lbWeekCounts[t.id] || 0;

        // ListenBrainz never fed lastScrobbleAt before -- a fan scrobbling only
        // through LB (e.g. after moving off Last.fm) would drift towards a
        // false "inactive" label as the Last.fm-only timestamp above went stale.
        try {
          const latest = await lbFetch(`user/${encodeURIComponent(u)}/listens`, { count: 1 });
          const la = latest?.payload?.listens?.[0]?.listened_at;
          if (la) {
            const ts = new Date(la * 1000).toISOString();
            if (!lastScrobbleAt || ts > lastScrobbleAt) lastScrobbleAt = ts;
          }
        } catch {}
      } catch (e) {
        // Same rule as Stats.fm: a failed read means this run under-counts the
        // fan, so no baseline may be taken from it.
        sourcesComplete = false;
        console.warn(`LB fetch failed for ${u}:`, e.message);
      }
    } else if (acct.type === 'chartsfy') {
      // DAY AND WEEK ONLY -- NO all-time contribution, deliberately.
      //
      // The 2026-12-03 rule is that a newly linked source counts only from the
      // moment it was linked, so Chartsfy must never hand us a lifetime figure
      // to add to Last.fm's frozen one. It is also why `library.read` is not
      // among the scopes we request: the endpoint that would give that number
      // is one we deliberately cannot call.
      //
      // And day/week is the half that is actually broken. For a fan whose
      // Last.fm is Pro-gated the all-time figure is frozen either way, while
      // the daily count is what the community goal, the streak and the badges
      // all run on -- so this is the whole of the value, not a first slice.
      // THE GATE GOVERNS THE ARITHMETIC, NOT THE READING -- and that split is
      // the whole point of this branch's shape.
      //
      // `chartsfyCountingEnabled` is named for what it decides: whether these
      // plays are ADDED to the day and the week. It used to decide whether
      // Chartsfy was read at all, and the raw store sits inside the read, so
      // one switch silently governed RETENTION too. Those two are not the same
      // kind of decision. Counting can be switched off and back on freely --
      // nothing is lost, because every figure is recomputed from source on the
      // next run. Retention cannot: Chartsfy holds about five days, so a week
      // with the gate off would mean a week of plays gone for good, with no
      // backfill that reaches them and nothing anywhere reporting it. The
      // irreversible half must not ride on the reversible one's switch.
      //
      // So: read and store ALWAYS; count only when the gate is open. Every
      // other effect this branch used to have while gated off stays exactly as
      // it was -- no counts, no day-repair baseline, no `todayBySource` row,
      // no `lastScrobbleAt`. The gate's behaviour is unchanged apart from the
      // plays now being kept.
      const chartsfyCounting = chartsfyCountingEnabled();
      if (!chartsfyCounting) chartsfyGated++;

      if (!appUserId) {
        // No profile to look the tokens up against, so there is nothing to
        // read and nothing to store. Not a failure of theirs, but we cannot
        // read them, so a run that was counting must not bank a baseline on
        // it. While gated off nothing is being counted, so there is no
        // baseline at stake -- see the `!w` case below for why that matters.
        if (chartsfyCounting) sourcesComplete = false;
      } else {
        // THE WHOLE WINDOW IS NO LONGER ASKED FOR. See chartsfyWindowCounts:
        // this used to request min(weekFrom, yesterday) -> now every hourly
        // run, which grows to seven days by Sunday, overflows Chartsfy's 50-per
        // -page walk, comes back null and counted the fan ZERO. The three
        // windows below are now summed from per-day buckets the watermark
        // maintains, so the request is one page of whatever is new.
        //
        // WHICH account, not just which fan: a Chartsfy account carries one
        // Last.fm (or Apple) account, so a fan with two handles links two, and
        // omitting it would read one account's plays under the other's name --
        // silently, since both answer. The cache key carries it for the same
        // reason, or a fan's second account would inherit the first's
        // watermark and skip everything before it.
        const w = await chartsfyWindowCounts({
          sb, redis, appUserId,
          chartsfyUsername: acct.username,
          dayFrom, weekFrom,
        });
        // null still means UNREAD -- an expired link, a failed page, a walk
        // that outran its pages. An empty read is a real answer ("played
        // nothing") and the two must not be confused: one is a measurement and
        // the other is its absence.
        if (!w) {
          // UNREAD blocks a baseline only when we were actually counting. With
          // the gate off this account contributes nothing either way, so a
          // failed read is not a missing contribution and must not mark the
          // run incomplete: doing so would freeze every both-linked fan's
          // source baseline for as long as the gate stayed off (CLAUDE.md: "a
          // throttled Stats.fm would bank its zero as permanent credit"), which
          // is the exact trap the original gate was written to avoid. The
          // warning still prints, because an unreadable link is worth seeing
          // whether or not we are counting it.
          if (chartsfyCounting) sourcesComplete = false;
          console.warn(`Chartsfy unread for ${acct.username || appUserId}`);
        } else {
          if (chartsfyCounting) {
            for (const t of TRACKS) {
              weekCounts[t.id]  += w.week[t.id]  || 0;
              todayCounts[t.id] += w.today[t.id] || 0;
            }

            // Yesterday, for the post-midnight repair. Summed ACROSS accounts: a
            // fan with two Chartsfy links has two of these branches, and the
            // baseline the repair diffs against has to describe all of them or
            // the second account's plays read as a delta every single run.
            //
            // GATED with the counts, deliberately: the repair WRITES
            // `user_daily_counts.chartsfy_counts`, so letting it run while the
            // gate is off would put Chartsfy's figures into the published day
            // by the back door -- the one thing the gate exists to prevent.
            chartsfySeen = true;
            for (const t of TRACKS) {
              chartsfyToday[t.id]     += w.today[t.id]     || 0;
              chartsfyYesterday[t.id] += w.yesterday[t.id] || 0;
            }
            todayBySource[`Chartsfy · ${acct.username || ''}`.trim()] = {
              jump: w.today.jump || 0, shutdown: w.today.shutdown || 0,
              ddududu: w.today.ddududu || 0, ltal: w.today.ltal || 0, go: w.today.go || 0,
            };

            // Keeps a Chartsfy-only fan from drifting toward a false "inactive"
            // label, the same reason the ListenBrainz branch above feeds this.
            // Taken from the watermark's own `newest`, which is kept across runs:
            // a delta read that returns nothing new must not read as "this fan
            // has never scrobbled", which is what taking it from THIS run's
            // plays alone would now mean.
            if (w.newest && (!lastScrobbleAt || w.newest > lastScrobbleAt)) {
              lastScrobbleAt = w.newest;
            }
          }

          // Reported so a short week is legible as a known hole rather than a
          // quiet wrong number: `cold` is a bounded start, `gapAt` is a stretch
          // longer than the lookback that nothing can recover, `skipped` is the
          // dedup doing its job on the overlap.
          //
          // PUSHED WHETHER OR NOT WE ARE COUNTING, and that is the point of the
          // decoupling: the raw store runs while the gate is off, so a store
          // that starts failing then has to be visible then. A write nothing
          // reads yet is a write nobody notices failing.
          chartsfyWindowLog.push({
            fan: entry.username || null,
            account: acct.username || null,
            cold: w.cold, coldTruncated: w.coldTruncated,
            // `counted` is plays MATCHED to a tracked song, which is not the
            // same as plays that reached the board: with `counting: false` the
            // read and the raw store happened and nothing was added to anyone's
            // day. Reported so a healthy-looking `counted: 40` under a closed
            // gate cannot be read as a published figure.
            counting: chartsfyCounting,
            counted: w.counted, skipped: w.skipped,
            // `deduped` is plays that reached us twice and were counted once.
            // `dedupRead: false` means the extension side could not be read, so
            // NOTHING was dropped -- which reads identically to "nothing to
            // drop" unless it is reported.
            deduped: w.deduped, dedupMaxOffsetMs: w.dedupMaxOffsetMs,
            dedupTolMs: w.dedupTolMs,
            dedupRead: w.dedupRead,
            stored: w.stored, playsRead: w.playsRead,
            rawStored: w.rawStored, rawRows: w.rawRows,
            ...(w.rawReason ? { rawReason: w.rawReason } : {}),
            coverageFrom: w.coverageFrom ? new Date(w.coverageFrom).toISOString() : null,
            gapAt: w.gapAt ? new Date(w.gapAt).toISOString() : null,
          });
        }
      }
    } else if (acct.type === 'statsfm') {
      // STATS.FM IS FETCHED HERE NOW. It used to be left entirely to
      // providerScores — whatever the badges page last submitted — on the
      // stated grounds that "these providers expose no per-day history to
      // re-derive it, so on a later day it's simply 0 until the fan opens
      // their badges again". The second half was the real consequence and the
      // first half was never true: /api/statsfm asks Stats.fm for an explicit
      // window, and has since it replaced the broken streams/recent pager. It
      // had simply never been asked for any window but today's.
      //
      // Cost: ONE request from here. The throttling that made this provider
      // "unfetchable" was a ~40-profile burst against the old per-fan scrape;
      // the endpoint behind this call also caches, so a run that reaches the
      // same fan twice spends nothing the second time.
      const u = normHandle(acct.username);
      // ── WHERE THE WINDOW STARTS, AND WHY IT IS NOT JUST THE CONNECT DATE ──
      //
      // The rule is "Last.fm's all-time stays frozen, anything connected
      // afterwards is summed on top from the moment it was connected". Taken
      // literally that still double counts, and this is the case that shows
      // it: a fan who linked Stats.fm in June has a connect date in June,
      // Last.fm's frozen figure covers everything up to the day it was last
      // readable, and a window from June overlaps that whole stretch.
      //
      // So the window starts at the LATER of the two: when they connected,
      // and when Last.fm's figure stopped advancing (`tFull`, the moment all
      // of that account's all-time figures were last read together). Past
      // that point Last.fm counts nothing, so nothing can be counted twice.
      //
      // It does not weaken the case the rule was written for. Someone who
      // connected a scrobbler yesterday connected it after Last.fm went
      // Pro-only on 1 December, so their connect date is already the later
      // value and they get their Last.fm all-time plus everything since
      // yesterday, exactly as asked. The floor only moves the anchor for fans
      // who linked BEFORE the freeze — the only ones who could double count.
      //
      // A fan with no Last.fm at all has no frozen figure to overlap, so
      // there is no floor and their real connect date stands.
      // Through the per-run memo, so this call and the dedup's candidate-map
      // loader share one upstream fetch whichever of them runs first. The
      // `since` anchor is computed inside it, from the same acctSinceMs the
      // long note above describes.
      const sfm = await sfmPayloadFor(acct);
      // Null is "Stats.fm did not answer", never "no plays": throttled, or the
      // since-window was refused. Either way this run's total is short by
      // whatever that account holds, so the baseline must not be measured
      // against it.
      if (!sfm) sourcesComplete = false;
      if (sfm) {
        statsfmFetched.set(u.toLowerCase(), { ...sfm, handle: u });
        const sfmDay = sfm.today || {};
        for (const t of TRACKS) {
          totalPlays[t.id]  += sfm.tracks?.[t.id] || 0;
          todayCounts[t.id] += sfmDay[t.id] || 0;
          // The WEEK, properly, when the endpoint answered for it. Falling back
          // to the day is what the provider path always did — a fan's Stats.fm
          // week was one day deep — and it is still the right fallback, because
          // the alternative on a throttled week call is to drop six days of
          // their plays rather than five.
          weekCounts[t.id]  += (sfm.week ? (sfm.week[t.id] || 0) : (sfmDay[t.id] || 0));
        }
        const row = srcZero();
        for (const k of Object.keys(row)) row[k] = sfmDay[k] || 0;
        todayBySource[`Stats.fm · ${u}`] = row;

        // THE NON-CAMPAIGN HALF. Computed inside /api/statsfm, which is the only
        // place that holds the raw top/tracks items -- by the time the payload
        // reaches here it carries nothing but TRACKS-filtered figures, so this
        // could not be derived on this side at any price.
        //
        // null means THE WINDOW CALL WAS THROTTLED, never "played nothing by
        // anyone": `artistsToday` carries its own `todayRead` flag for exactly
        // this, because `today` itself conflates the two and can afford to.
        // Absent entirely means the payload predates v5 of the cache key, which
        // must read the same way -- a deploy-shaped absence and a throttled read
        // are both "we do not know", and the store's figures only ever rise.
        if (sfm.artistsToday) {
          for (const m of WR_MEMBERS) todoArtists.statsfm.counts[m] += sfm.artistsToday[m] || 0;
          todoArtists.statsfm.read = true;
          const cov = sfm.artistsCoverage || {};
          todoArtists.statsfm.songsSeen += Number(cov.songsSeen) || 0;
          // top/tracks is capped at 100 DISTINCT songs, so a broad listener's
          // tail is not in these figures. Sticky across the fan's accounts.
          if (cov.truncated) todoArtists.statsfm.truncated = true;
        }
      }
      // sfm === null means Stats.fm did not answer. Nothing is added, and this
      // handle is deliberately NOT marked done — so the providerScores block
      // below still contributes whatever the fan last submitted, instead of
      // this run quietly dropping them to zero.
    }
    // Musicat is NOT scraped here — see the providerScores block below. Its
    // per-fan cost is ~41 requests (5 artists + 18 all-time + 18 day), which is
    // the burst that genuinely does get throttled; Stats.fm's is one.
  }

  // ── A FAN WITH NOTHING LEFT TO READ STILL FAILS ───────────────────────────
  //
  // The catch above isolates one dead account so the fan's OTHER accounts
  // still count. When there is no other account, there is nothing to isolate
  // to: every figure would be a carried-forward cache value or a zero, and
  // publishing that as a fresh refresh would stamp the row with today's date
  // and feed it to a DAILY goal. So this case throws, the caller catches it as
  // before, and the row keeps its last-known numbers — which is exactly the
  // behaviour that existed before isolation, deliberately preserved for the
  // fans it was right for.
  //
  // It applies to a fan whose ONLY scrobblers are Last.fm/Libre.fm handles and
  // all of them are gone — e.g. `kat` (two handles, both 404) or `izz`. The
  // board's most extreme row, `remspot3` (38 handles, remspot3…remspot40, all
  // 404), is NOT an instance: it also carries two Stats.fm accounts, so it
  // takes the branch below instead. Checked rather than assumed — it was cited
  // here as the example first, which was wrong.
  //
  // Gated on having NO other pollable source, because Stats.fm, ListenBrainz
  // and Musicat are fetched by the branches below and a fan whose Last.fm died
  // but whose Stats.fm works must still be refreshed from Stats.fm.
  // THE ORIGINAL ERROR IS RETHROWN, NOT A SYNTHETIC ONE, and that is load
  // bearing rather than tidiness. The caller's `markMiss` only counts a miss
  // whose message matches /HTTP (404|403)/, which is what retires a name after
  // DEAD_AFTER consecutive misses. A message of our own wording — "all 1
  // account(s) unavailable (404/403)" — does not match that regex, so the skip
  // list silently stopped accumulating and a dead name went back to being
  // retried every run forever. test_scrobble_rate caught it; it is only
  // written down here because nothing about the synthetic message looked wrong.
  if (lfmAccounts > 0 && lfmAccountsDead === lfmAccounts && lastDeadError
      && !linkedAccounts.some(a => a.username && a.type !== 'lastfm' && a.type !== 'librefm')) {
    throw lastDeadError;
  }

  // ── TODAY'S NON-CAMPAIGN ARTIST COUNTS, FOR THE DAILY TO-DO LIST ──────────
  //
  // AFTER the all-dead guard above on purpose: a fan that guard rethrows for is
  // one whose every figure this run is a carried-forward cache value, and their
  // row keeps its last-known numbers rather than being stamped with today. A
  // store written for them would be claiming a measurement that did not happen.
  await writeTodoArtistDays(sb, appUserId, dayWindowKey, todoArtists, entry.username);

  // REPORTED ONLY WHEN THERE IS SOMETHING TO SAY. Two cases, and the second is
  // the one that would otherwise be silent: twins were dropped, or the
  // extension read FAILED (`null`, not an empty Map) so the dedup stood down
  // and this fan may be double counted this run. 184 fans with nothing to
  // report would bury both -- the "317 identical lines" fault.
  if (lfmDedupEnabled() && (lfmDeduped > 0 || lfmExtCache === null)) {
    lfmDedupLog.push({
      // Named, now that a second pair writes into this list. Without it the
      // two are told apart only by which of `extensionRead`/`statsfmRead`
      // happens to be present, which is a shape to infer from rather than a
      // fact to read -- and this file records what inferring a label costs.
      pair: 'extension',
      user: entry.username,
      ran: lfmDedupRan,
      extensionRead: lfmExtCache !== null,
      deduped: lfmDeduped,
      maxOffsetMs: lfmDedupMaxOffsetMs,
      tolMs: LFM_DEDUP_TOL_MS,
    });
  }
  // The Stats.fm pair reports on the same terms and into the same list, with a
  // `pair` field so one line can never be read as the other's. The stand-down
  // case is `sfmTimesCache === null` AFTER the loader ran -- which is why it is
  // paired with `sfmAccountsUnread`: a fan with no Stats.fm account at all also
  // caches null and has nothing to report, while a fan whose Stats.fm read
  // FAILED may be double counted this run and must not be silent.
  if (sfmDedupEnabled() && (sfmDeduped > 0 || sfmAccountsUnread > 0)) {
    lfmDedupLog.push({
      pair: 'statsfm',
      user: entry.username,
      ran: sfmDedupRan,
      statsfmRead: sfmAccountsRead,
      statsfmUnread: sfmAccountsUnread,
      deduped: sfmDeduped,
      maxOffsetMs: sfmDedupMaxOffsetMs,
      tolMs: SFM_DEDUP_TOL_MS,
    });
  }

  // Add this profile's extension (blinksunited-direct) plays on top.
  if (linkedMap) {
    const appUserIds = new Set();
    for (const acct of linkedAccounts) {
      const uid = linkedMap.get((acct.username || '').toLowerCase());
      if (uid) appUserIds.add(uid);
    }
    if (appUserIds.size) {
      try {
        const ext = await extensionCountsForUsers(sb, [...appUserIds], dayFrom, dayTo, weekFrom, weekTo);
        const extToday = srcZero();
        for (const t of TRACKS) {
          totalPlays[t.id]  += ext.total[t.id]  || 0;
          weekCounts[t.id]  += ext.week[t.id]   || 0;
          todayCounts[t.id] += ext.today[t.id]  || 0;
          extToday[t.id]     = ext.today[t.id]  || 0;
        }
        if (Object.values(extToday).some(v => v > 0)) todayBySource['BU Extension'] = extToday;
      } catch (e) { console.warn('extension counts failed:', e.message); }
    }
  }

  // Musicat / Stats.fm: reuse the breakdown the badges page submitted, rather than
  // scraping those providers here. They throttle the hourly ~40-profile burst and
  // drop the heaviest accounts (e.g. a 250k-play Stats.fm), so scraping silently
  // lost their streams. The client fetched them successfully one-at-a-time, so we
  // trust that number. Overall totals always apply; the provider "today" only
  // applies while it's still the day the client captured it — these providers
  // expose no per-day history to re-derive it, so on a later day it's simply 0
  // until the fan opens their badges again (same freshness as their own profile).
  const provScores = entry.providerScores;
  if (provScores && provScores.overall) {
    const provTodayFresh = provScores.dailyDate === ddmm(new Date(dayFrom * 1000));
    const provToday = srcZero();
    // ── NOT TWICE. ───────────────────────────────────────────────────────
    //
    // `provScores.overall` and `.today` are Musicat and Stats.fm ADDED
    // TOGETHER, so once this run has fetched a fan's Stats.fm itself there is
    // no way to subtract just that half back out of a combined figure. Two
    // payload shapes have to be handled, because a fan's last submit may
    // predate the client that carries the newer one:
    //
    //   NEW — breakdown entries carry their own `overall`. Per-source, so the
    //   Stats.fm half is simply skipped and Musicat still counts in full.
    //
    //   OLD — only the combined `overall`. Then the combined figure is kept
    //   (it is the only thing that knows about Musicat) and OUR Stats.fm
    //   all-time is dropped instead. That loses nothing a fan had before:
    //   the combined overall already contains their Stats.fm total as of
    //   their last visit. Their DAY and WEEK still come from this run, which
    //   is the half that was broken — `provTodayFresh` is false on exactly
    //   the days they did not open their badges.
    const bdAll = Array.isArray(provScores.breakdown) ? provScores.breakdown : null;
    const perSource = bdAll && bdAll.length && bdAll.some(b => b && b.overall);
    const sfmCountedHere = statsfmFetched.size > 0;
    if (perSource) {
      for (const b of bdAll) {
        if (!b) continue;
        if (b.source === 'statsfm' && statsfmFetched.has(String(b.username || '').toLowerCase())) continue;
        for (const t of TRACKS) {
          totalPlays[t.id] += b.overall?.[t.id] || 0;
          if (provTodayFresh) {
            const n = b.today?.[t.id] || 0;
            todayCounts[t.id] += n;
            weekCounts[t.id]  += n;
            if (t.id in provToday) provToday[t.id] += n;
          }
        }
      }
    } else {
    for (const t of TRACKS) {
      totalPlays[t.id] += provScores.overall[t.id] || 0;
      if (provTodayFresh) {
        const n = provScores.today?.[t.id] || 0;
        todayCounts[t.id] += n;
        weekCounts[t.id]  += n;
        provToday[t.id]    = n;
      }
    }
    // An old-shape payload cannot be split, so the Stats.fm figures this run
    // fetched are rolled back out of the totals rather than counted twice.
    // Only where the combined payload actually covers them: `overall` always,
    // the day and week only when the submit is from today.
    if (sfmCountedHere) {
      // ONLY THE KEYS THE OLD PAYLOAD ACTUALLY CARRIES, which is why this reads
      // them off the payload instead of walking TRACKS. `overall`/`today` in
      // the old shape are the campaign FIVE and nothing else — every release
      // since Less Than a Lover was submitted as a zero it had no key for. So
      // subtracting the whole track set here would cancel our own Leave With
      // Me, ADDICTED and Someone to Hold figures against a payload that never
      // mentioned them, and the fan would be left on 0 for the current
      // releases: the original bug, reintroduced by its own fix.
      const covOverall = new Set(Object.keys(provScores.overall || {}));
      const covToday   = new Set(Object.keys(provScores.today   || {}));
      for (const [, sfm] of statsfmFetched) {
        for (const t of TRACKS) {
          if (covOverall.has(t.id)) totalPlays[t.id] -= sfm.tracks?.[t.id] || 0;
          if (provTodayFresh && covToday.has(t.id)) {
            todayCounts[t.id] -= sfm.today?.[t.id] || 0;
            weekCounts[t.id]  -= (sfm.week ? (sfm.week[t.id] || 0) : (sfm.today?.[t.id] || 0));
          }
        }
        if (provTodayFresh) delete todayBySource[`Stats.fm · ${sfm.handle}`];
      }
    }
    }
    if (provTodayFresh) {
      // Prefer the client's per-account split (Musicat and Stats.fm kept SEPARATE,
      // one row each, matching the badges breakdown). Fall back to a single combined
      // row for older submits that didn't carry the breakdown.
      const bd = Array.isArray(provScores.breakdown) ? provScores.breakdown : null;
      if (bd && bd.length) {
        for (const b of bd) {
          const c = b.today || {};
          if (!Object.values(c).some(v => v > 0)) continue;
          const label = `${b.source === 'statsfm' ? 'Stats.fm' : 'Musicat'} · ${b.username || ''}`.trim();
          todayBySource[label] = { jump: c.jump||0, shutdown: c.shutdown||0, ddududu: c.ddududu||0, ltal: c.ltal||0, go: c.go||0 };
        }
      } else if (Object.values(provToday).some(v => v > 0)) {
        todayBySource['Musicat / Stats.fm'] = provToday;
      }
    }
  }

  const todayLabel     = ddmm(new Date(dayFrom * 1000));
  const weekStartLabel = ddmm(new Date(weekFrom * 1000));

  // ── Registered-value floor (the "the site had my streams then deleted them" fix) ──
  // A recompute must NEVER lower a count already registered for the current day or
  // week. Last.fm, ListenBrainz and especially the Stats.fm/Musicat slice can
  // transiently come back smaller than a moment ago; without this the hourly cron
  // overwrites a higher registered value (e.g. a live 1039) with a lower one (920).
  // Counts only ever climb until the 00:00 UTC reset. OVERALL is intentionally left
  // un-floored so disconnecting a scrobbler can still legitimately reduce it.
  const _prev = entry.scores || {};
  if (_prev.daily_date === todayLabel) {
    for (const t of TRACKS) todayCounts[t.id] = Math.max(todayCounts[t.id] || 0, _prev[`daily_${t.id}`] || 0);
  }
  if (_prev.weekly_start === weekStartLabel) {
    for (const t of TRACKS) weekCounts[t.id] = Math.max(weekCounts[t.id] || 0, _prev[`weekly_${t.id}`] || 0);
  }

  // Keep Stamp Archive fresh (keyed by primary Last.fm username), using the
  // floored counts so a stamp/day-count can't regress either.
  if (lfmAccount) {
    try {
      await persistStamp(sb, lfmAccount.username, dayKey(dayFrom), buildTodayStamps(todayCounts));
    } catch {}
  }

  // Whole campaign incl. the Fallen Angel EP (LTAL + Fallen Angel + Heaven) so a
  // new release lifts the board. Mirrors CAMPAIGN_TOTAL_IDS / rankTids on the client
  // + leaderboard.js. (Per-track EP boards stay separate via overall_fallenangel/heaven.)
  // ── THE THREE *_all SUMS ARE DERIVED, NOT TYPED ──────────────────────────
  //
  // They were typed out, one `totalPlays.x +` per track, and they stopped at
  // `lwm`: so POWER TRIP had been missing from overall_all / daily_all /
  // weekly_all since the day it shipped, and Sun Showers would have been too.
  // A fan's campaign total read low by however much they had streamed the
  // newest song — the one release they were most likely to be streaming.
  //
  // The client never had this bug: index.html reduces CAMPAIGN_TOTAL_IDS
  // (campaignTotalOf). So the two sides disagreed about the same fan's total
  // depending on whether the cron or their own visit wrote it last, which is
  // invisible in either number on its own.
  //
  // TRACKS is the same set as the client's CAMPAIGN_TOTAL_IDS —
  // test_scrobbler_track_lists pins that — so reducing over it is the server's
  // equivalent of campaignTotalOf, and a release is now counted by being added
  // to TRACKS and nowhere else. Same rule as the community-goal heading being
  // built rather than written out.
  // ── NOBODY'S ALL-TIME GOES DOWN BECAUSE WE CHANGED THE RULE ───────────────
  //
  // Measured once, the first time this row is refreshed with windowing in
  // play: whatever the fan's published all-time was, minus what the new
  // arithmetic produces. From then on that difference is simply added, so the
  // figure continues from where it was and every new play still shows up the
  // run it happens. A floor would have done the first half and not the
  // second — a double-counted fan would have sat frozen for months while
  // their real plays caught up with the inflated number.
  //
  // IT IS ONLY MEASURED ON A RUN WHERE EVERY SOURCE ANSWERED. A throttled
  // Stats.fm contributes 0, so measuring then would bank that 0 as permanent
  // credit and the fan would keep it forever. `sourcesComplete` is false
  // whenever any linked source failed to answer, and the baseline simply
  // waits for a clean run.
  if (baseCache) {
    const bkey = String(entry.username || '').toLowerCase();
    let base = baseCache[bkey];
    if (!base && sourcesComplete) {
      const prev = entry.scores || {};
      base = {};
      for (const t of TRACKS) {
        const was = Number(prev[`overall_${t.id}`]) || 0;
        const now = Number(totalPlays[t.id]) || 0;
        // Never negative: if the new arithmetic is already higher there is
        // nothing to make up, and a negative would quietly cut the fan.
        base[t.id] = Math.max(0, was - now);
      }
      base.at = Date.now();
      baseCache[bkey] = base;
    }
    if (base) for (const t of TRACKS) totalPlays[t.id] += Number(base[t.id]) || 0;
  }

  const sumTracks = (counts) => TRACKS.reduce((n, t) => n + (counts[t.id] || 0), 0);
  const campaignTotal  = sumTracks(totalPlays);

  return {
    username:      displayName,
    displayName,
    linkedAccounts,
    avatar:        entry.avatar,
    // Carry the signed-in owner id across refreshes. It was being dropped here
    // (the return replaced the whole entry), which both defeated the "never merge
    // two different owners" dedup guard AND left us without a stable per-user key
    // for the daily-counts archive below. Resolved above (entry value, or
    // recovered from linked_accounts) so it stays populated.
    appUserId:     appUserId || null,
    updatedAt:     new Date().toISOString(),
    lastScrobbleAt,
    // Carry the badges-page Musicat/Stats.fm breakdown forward across refreshes so
    // it survives until the fan's next visit refreshes it.
    providerScores: entry.providerScores || null,
    // Per-scrobbler split of today's counts, for the personal history calendar.
    todayBySource,
    // Chartsfy's own share of today and of yesterday, for the day repair.
    // `null` when this fan has no readable Chartsfy account, which the repair
    // treats as "nothing to say about this fan" rather than as a zero — a zero
    // would be a claim that Chartsfy contributed nothing, and writing it as a
    // baseline would make the next run's delta the fan's whole day.
    chartsfyToday:     chartsfySeen ? chartsfyToday     : null,
    chartsfyYesterday: chartsfySeen ? chartsfyYesterday : null,
    scores: {
      overall_all:      campaignTotal,
      // DERIVED, not written out -- see zeroCounts(). Three lists of ~24
      // hand-written fields are three chances to add a track to TRACKS and
      // publish nothing for it. That is exactly what happened on
      // 2026-12-16: the four targets got their daily_* lines and NEITHER
      // overall_* NOR weekly_*, so /leaderboard's All Time and This Week
      // boards read 0 for all 213 fans with nothing anywhere saying why.
      ...Object.fromEntries(TRACKS.map(t => [`overall_${t.id}`, totalPlays[t.id] || 0])),
      overall_artist:   artistPlays,
      daily_all:        sumTracks(todayCounts),
      ...Object.fromEntries(TRACKS.map(t => [`daily_${t.id}`, todayCounts[t.id] || 0])),
      daily_date:       todayLabel,
      weekly_all:       sumTracks(weekCounts),
      ...Object.fromEntries(TRACKS.map(t => [`weekly_${t.id}`, weekCounts[t.id] || 0])),
      weekly_start:     weekStartLabel,
    },
  };
}

function computeLeader(users) {
  const entries = Object.values(users || {}).map(u => ({ username: u.displayName || u.username, score: u.scores?.overall_all || 0 }));
  entries.sort((a, b) => b.score - a.score || a.username.localeCompare(b.username));
  return entries[0]?.score > 0 ? entries[0] : null;
}

function updateLeaderStreak(data) {
  const leader = computeLeader(data.users);
  if (!leader) return;
  if (data.leaderStreak?.username?.toLowerCase() !== leader.username.toLowerCase()) {
    data.leaderStreak = { username: leader.username, since: new Date().toISOString() };
  }
}

// ── Handler ───────────────────────────────────────────────────
export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers['authorization'] !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  // Our own hostname, for the /api/statsfm self-call in refreshUser. Same shape
  // api/streams.js uses to fire its catalog refresh: the forwarded host first,
  // because on Vercel `host` can be the internal deployment name, and a literal
  // fallback so a context without either still reaches a real deployment rather
  // than fetching "https://undefined".
  const selfHost = req.headers['x-forwarded-host'] || req.headers.host || 'blinksunited.com';

  // ONE RUN AT A TIME. Two overlapping runs each read the whole board, refresh
  // a different slice of it, and write the whole thing back — so the one that
  // finishes second silently discards everything the first did, and its users
  // keep yesterday's numbers while the log for both runs says "refreshed".
  // There was no guard here at all, which was survivable only because a single
  // scheduler fired it. It is now reachable from two (a Vercel cron and the
  // GitHub backstop), and a collision is the exact failure this endpoint is
  // least able to report.
  //
  // NX with a TTL rather than a flag it clears on the way out: a run killed
  // mid-flight by a function timeout never reaches its own cleanup, and a lock
  // without an expiry would then wedge the refresh permanently — which is a
  // worse outage than the one it prevents. The TTL is well over the observed
  // ~4 minute run and under the hourly cadence.
  // ── THE OFFSET PROBE, BEFORE THE LOCK ───────────────────────────────────
  //
  // Read-only, and deliberately outside the refresh lock: a diagnostic that can
  // block the hourly refresh (or be blocked BY it, and answer "another refresh
  // is already running" to a question about data) is a diagnostic nobody can
  // use at the moment they need it.
  //
  // This is what `LFM_DEDUP` is gated on. Run it per account after Last.fm Pro
  // lands, read the sweep, then set the tolerance -- and remember that the env
  // var needs a COMMIT, not the redeploy button.
  if (req.query?.overlap === '1') {
    const q = req.query || {};
    const who = normHandle(q.user || q.handle || '');
    if (!who) {
      return res.status(400).json({ error: 'pass ?overlap=1&user=<board row or Last.fm handle>' });
    }
    const board = await redis.get(LB_KEY);
    const rows  = Object.values(board?.users || {});
    // Matched on the BOARD ROW or on any linked Last.fm handle, case-insensitively
    // and as an unambiguous prefix. Addressing a Chartsfy account by name cost
    // two probe cycles once because the page uppercases every name it draws, so
    // an exact compare refused the real spelling.
    const lc = who.toLowerCase();
    const hit = rows.find(e =>
      String(e.username || '').toLowerCase() === lc ||
      (e.linkedAccounts || []).some(a =>
        (a.type === 'lastfm' || a.type === 'librefm') &&
        normHandle(a.username).toLowerCase() === lc))
      || rows.find(e =>
        String(e.username || '').toLowerCase().startsWith(lc) ||
        (e.linkedAccounts || []).some(a =>
          (a.type === 'lastfm' || a.type === 'librefm') &&
          normHandle(a.username).toLowerCase().startsWith(lc)));
    if (!hit) return res.status(404).json({ error: 'no board row or linked Last.fm handle matches', asked: who });
    if (!hit.appUserId) {
      return res.status(200).json({
        verdict: 'NO VERDICT',
        refusedBecause: ['that row carries no appUserId, so its extension plays cannot be found'],
      });
    }
    const handles = (hit.linkedAccounts || [])
      .filter(a => a.type === 'lastfm' || a.type === 'librefm')
      .map(a => normHandle(a.username)).filter(Boolean);
    if (!handles.length) {
      return res.status(200).json({
        verdict: 'NO VERDICT',
        refusedBecause: ['that row has no Last.fm/Libre.fm handle, so there is no second source to compare'],
      });
    }
    const endingHoursAgo = Number(q.ending_hours_ago ?? 2);
    const hours          = Math.min(Number(q.hours ?? 6), 48);
    // ITS OWN CLIENT. The handler's `sb` is declared further down, so reaching
    // for it here is a temporal-dead-zone crash that `node --check` cannot see
    // and that only a live call reveals.
    const probeSb = supabase();
    if (!probeSb) {
      return res.status(200).json({
        verdict: 'NO VERDICT',
        refusedBecause: ['no Supabase client -- the extension side cannot be read at all'],
      });
    }
    const results = [];
    for (const h of handles) {
      results.push(await lastfmExtOverlap({
        sb: probeSb, handle: h, appUserId: hit.appUserId,
        endingHoursAgo, hours, extAccount: q.ext_account || null,
      }));
    }
    return res.status(200).json({
      ok: true,
      dedupEnabled: lfmDedupEnabled(),
      liveToleranceS: LFM_DEDUP_TOL_MS / 1000,
      accounts: results,
    });
  }

  // ── GET /api/cron-scrobbles?sfmcal=1&user=<row or Stats.fm handle> ────────
  //
  // Calibrate the Stats.fm timestamp against the extension, and check that
  // Stats.fm honours the window we ask for. Admin, read-only, aggregates only,
  // and deliberately OUTSIDE the refresh lock: a diagnostic that can block the
  // hourly refresh, or answer "another refresh is already running" to a
  // question about data, is one nobody can use at the moment they need it.
  //
  // NEEDS NO LAST.FM, which is the whole reason it can run today. The extension
  // stamps a play START and is a table we own, so it calibrates Stats.fm on its
  // own -- and it is what has to run BEFORE SFM_DEDUP could ever be flipped.
  if (req.query?.sfmcal === '1') {
    // No gate of its own: the whole endpoint already requires
    // `Authorization: Bearer $CRON_SECRET` at the top of this handler, which is
    // the same door the refresh comes through. A second, different check here
    // would be one more thing to keep in step, and the sibling ?overlap=1 probe
    // relies on the same one.
    const q = req.query || {};
    const who = normHandle(q.user || q.handle || '');
    if (!who) return res.status(400).json({ error: 'pass ?sfmcal=1&user=<board row or Stats.fm handle>' });
    const board = await redis.get(LB_KEY);
    const rows  = Object.values(board?.users || {});
    const lc = who.toLowerCase();
    // Exact first, then an unambiguous prefix. Addressing an account by name
    // cost two probe cycles once, because the page uppercases every name it
    // draws and an exact compare refused the real spelling.
    const match = (e, pred) =>
      pred(String(e.username || '').toLowerCase()) ||
      (e.linkedAccounts || []).some(a =>
        a.type === 'statsfm' && pred(normHandle(a.username).toLowerCase()));
    const hit = rows.find(e => match(e, s => s === lc))
             || rows.find(e => match(e, s => s.startsWith(lc)));
    if (!hit) return res.status(404).json({ error: 'no board row or linked Stats.fm handle matches', asked: who });
    if (!hit.appUserId) {
      return res.status(200).json({ verdict: 'NO VERDICT',
        refusedBecause: ['that row carries no appUserId, so its extension plays cannot be found'] });
    }
    const sfmHandles = (hit.linkedAccounts || [])
      .filter(a => a.type === 'statsfm').map(a => normHandle(a.username)).filter(Boolean);
    if (!sfmHandles.length) {
      return res.status(200).json({ verdict: 'NO VERDICT',
        refusedBecause: ['that row has no Stats.fm account, so there is nothing to calibrate'] });
    }
    // Its own client: the handler's `sb` is declared further down, so reaching
    // for it here is a temporal-dead-zone crash node --check cannot see.
    const probeSb = supabase();
    if (!probeSb) {
      return res.status(200).json({ verdict: 'NO VERDICT',
        refusedBecause: ['no Supabase client -- the extension side cannot be read at all'] });
    }
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const endingHoursAgo = Number(q.ending_hours_ago ?? 2);
    const hours          = Math.min(Number(q.hours ?? 6), 48);
    const results = [];
    for (const h of sfmHandles) {
      results.push(await statsfmCalibration({
        sb: probeSb, host, statsfmHandle: h, appUserId: hit.appUserId,
        endingHoursAgo, hours, extAccount: q.ext_account || null,
      }));
    }
    return res.status(200).json({
      ok: true,
      sfmDedupEnabled: sfmDedupEnabled(),
      liveToleranceS: SFM_DEDUP_TOL_MS / 1000,
      accounts: results,
    });
  }

  // ── GET /api/cron-scrobbles?sfmlfm=1&user=<row, Last.fm or Stats.fm handle> ─
  //
  // The measurement `SFM_DEDUP` is gated on, and the one that needed Pro. Admin,
  // read-only, aggregates only, and OUTSIDE the refresh lock for the reason the
  // sibling probes are: a diagnostic that answers "another refresh is already
  // running" to a question about data is one nobody can use when they need it.
  //
  // Needs NO extension, unlike ?sfmcal=1 and ?overlap=1 -- which is what makes
  // it the real one. It asks the two sources the live rule actually compares.
  if (req.query?.sfmlfm === '1') {
    // No gate of its own: the endpoint already requires
    // `Authorization: Bearer $CRON_SECRET` at the top of this handler, the same
    // door the refresh comes through. A second, different check here would be
    // one more thing to keep in step.
    const q = req.query || {};
    const board = await redis.get(LB_KEY);
    const rows  = Object.values(board?.users || {});
    const host0 = req.headers['x-forwarded-host'] || req.headers.host;

    // ?scan=1 -- the pooled version, over every row carrying both sources.
    // NO `user`, and it names nobody: a scan touches rows belonging to people
    // other than whoever ran it, so it returns counts and millisecond offsets
    // and never a handle.
    if (q.scan === '1') {
      return res.status(200).json({
        ok: true,
        sfmDedupEnabled: sfmDedupEnabled(),
        liveToleranceS: SFM_DEDUP_TOL_MS / 1000,
        ...(await sfmLfmScan({
          host: host0, rows,
          endingHoursAgo: Number(q.ending_hours_ago ?? 2),
          hours: Math.min(Number(q.hours ?? 6), 48),
          limit:  Math.min(Number(q.limit ?? 8), 40),
          offset: Math.max(Number(q.offset ?? 0), 0),
        })),
      });
    }

    const who = normHandle(q.user || q.handle || '');
    if (!who) return res.status(400).json({ error: 'pass ?sfmlfm=1&user=<board row, Last.fm or Stats.fm handle>, or ?sfmlfm=1&scan=1 for the pooled version' });
    const lc = who.toLowerCase();
    // Matched on the board row or on EITHER source's handle, exact first and
    // then as an unambiguous prefix. Addressing an account by name has cost two
    // probe cycles here before, because the page uppercases every name it draws
    // and an exact compare refused the real spelling.
    const match = (e, pred) =>
      pred(String(e.username || '').toLowerCase()) ||
      (e.linkedAccounts || []).some(a =>
        (a.type === 'lastfm' || a.type === 'librefm' || a.type === 'statsfm') &&
        pred(normHandle(a.username).toLowerCase()));
    const hit = rows.find(e => match(e, s => s === lc))
             || rows.find(e => match(e, s => s.startsWith(lc)));
    if (!hit) return res.status(404).json({ error: 'no board row or linked handle matches', asked: who });

    const linked = hit.linkedAccounts || [];
    // Libre.fm is INCLUDED on the Last.fm side because `lfmDropSfmTwins` filters
    // whatever `fetchRecentScrobbles` returned and does not care which of the
    // two services answered. It will refuse at the read (Cloudflare blocks our
    // datacenter IP wholesale), and that refusal is reported as itself rather
    // than as a fan with no twins.
    const lfmHandles = linked
      .filter(a => a.type === 'lastfm' || a.type === 'librefm')
      .map(a => normHandle(a.username)).filter(Boolean);
    const sfmHandles = linked
      .filter(a => a.type === 'statsfm')
      .map(a => normHandle(a.username)).filter(Boolean);
    // BOTH SIDES NAMED SEPARATELY. "this row has no second source" would be a
    // label asserting a cause nobody checked: which of the two is missing
    // decides whether this fan can be in the exposed population at all.
    if (!lfmHandles.length || !sfmHandles.length) {
      return res.status(200).json({
        verdict: 'NO VERDICT',
        lastfmAccounts: lfmHandles.length,
        statsfmAccounts: sfmHandles.length,
        refusedBecause: [!lfmHandles.length
          ? 'that row has no Last.fm/Libre.fm handle, so this pair cannot exist on it'
          : 'that row has no Stats.fm account, so this pair cannot exist on it'],
      });
    }

    const host = host0;   // one binding for this block; the scan above uses it too
    const endingHoursAgo = Number(q.ending_hours_ago ?? 2);
    const hours          = Math.min(Number(q.hours ?? 6), 48);
    // EVERY COMBINATION, because production merges the Stats.fm accounts and
    // walks the Last.fm ones in row order, so no single pairing is "the" one.
    // Capped: a row here carries 38 Last.fm handles, and 38 Last.fm reads at
    // 12 pages each would spend the key's budget on a diagnostic.
    const maxPairs = Math.min(Number(q.max_pairs ?? 4), 12);
    const results = [];
    let pairsSkipped = 0;
    for (const lh of lfmHandles) {
      for (const sh of sfmHandles) {
        if (results.length >= maxPairs) { pairsSkipped++; continue; }
        results.push(await sfmLfmOverlap({
          host, lastfmHandle: lh, statsfmHandle: sh,
          endingHoursAgo, hours,
          statsfmAccountsOnRow: sfmHandles.length,
          // No tolerance list here on purpose: sfmLfmOverlap unions the live
          // SFM_DEDUP_TOL_S into whatever it sweeps, so every caller gets it
          // and there is no second copy of that rule to drift.
        }));
      }
    }
    return res.status(200).json({
      ok: true,
      sfmDedupEnabled: sfmDedupEnabled(),
      liveToleranceS: SFM_DEDUP_TOL_MS / 1000,
      lastfmAccounts: lfmHandles.length,
      statsfmAccounts: sfmHandles.length,
      // Reported, never silent: a capped sweep that looks complete is how a
      // partial reading gets quoted as a whole one.
      pairsMeasured: results.length,
      pairsSkipped,
      accounts: results,
    });
  }

  let haveLock = false;
  try {
    haveLock = !!(await redis.set(CRON_LOCK_KEY, new Date().toISOString(), { nx: true, ex: CRON_LOCK_TTL_S }));
    if (!haveLock) {
      return res.status(200).json({ ok: true, skipped: 'another refresh is already running' });
    }
  } catch (e) {
    // Redis unreachable: the lock is a safety net, not the job. Carry on rather
    // than let a flaky GET stop every refresh.
    console.error('cron lock failed, running anyway:', e.message || e);
  }

  const data = await redis.get(LB_KEY);
  if (!data?.users) {
    if (haveLock) { try { await redis.del(CRON_LOCK_KEY); } catch {} }
    return res.status(200).json({ ok: true, skipped: 'no users' });
  }

  const sb = supabase();

  // Old-method entries (guest, just typed a username, never signed up with a
  // real account) are frozen out of the leaderboard entirely per the site's
  // migration notice: they neither count new scrobbles nor burn Last.fm API
  // calls until they create an account and re-link. The client submission
  // path already enforces this (it requires a Supabase session + verified
  // linked_accounts row), but this cron runs server-to-server with no client
  // involved, so it must check independently or it'll keep an old guest
  // entry updating forever. null (couldn't determine -- e.g. Supabase
  // unreachable this run) fails OPEN so a transient outage can't freeze
  // everyone.
  let verifiedUsernames = null;
  let linkedMap = null;
  let linkedByUser = null; // app_user_id -> [{ source, source_username }]
  if (sb) {
    try {
      const { data: linked, error } = await sb.from('linked_accounts').select('source, source_username, app_user_id');
      if (!error) {
        verifiedUsernames = new Set((linked || []).map(a => a.source_username.toLowerCase()));
        linkedMap = new Map((linked || []).map(a => [a.source_username.toLowerCase(), a.app_user_id]));
        linkedByUser = new Map();
        for (const a of (linked || [])) {
          if (!a.app_user_id) continue;
          if (!linkedByUser.has(a.app_user_id)) linkedByUser.set(a.app_user_id, []);
          linkedByUser.get(a.app_user_id).push({ source: a.source, source_username: a.source_username });
        }
      }
    } catch (e) { console.error('Failed to fetch verified linked accounts:', e); }
  }

  // Names from the Supabase auth profiles, keyed by owner id, in two maps:
  //   chosen — user_metadata.display_name, the ONLY field the badges page shows
  //            (set explicitly by the owner via updateUser). Authoritative.
  //   oauth  — name / full_name, the OAuth real name the site never displays. Kept
  //            solely so we can DETECT (and undo) a row that an earlier bug relabeled
  //            to this value, without ever showing it.
  // `complete` is true only when we paginated all the way to an empty page (proving
  // we saw every user even if perPage was clamped) and actually saw users — so a
  // partial/failed fetch can never trigger a revert.
  let nameInfo = null;
  if (sb) {
    const chosen = new Map();
    const oauth  = new Map();
    let scanned = 0, reachedEnd = false;
    try {
      for (let page = 1; page <= 50; page++) {
        const { data: au, error } = await sb.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) throw error;
        const list = au?.users || [];
        if (list.length === 0) { reachedEnd = true; break; }
        scanned += list.length;
        for (const u of list) {
          const md = u.user_metadata || u.raw_user_meta_data || {};
          const dn = (md.display_name || '').trim();
          if (dn) chosen.set(u.id, dn);
          const on = (md.name || md.full_name || '').trim();
          if (on) oauth.set(u.id, on);
        }
      }
      nameInfo = { chosen, oauth, complete: reachedEnd && scanned > 0 };
    } catch (e) {
      console.error('listUsers for display-name recovery failed:', e.message);
      nameInfo = null;
    }
  }

  function isVerified(entry) {
    if (!verifiedUsernames) return true;
    const accounts = Array.isArray(entry.linkedAccounts) && entry.linkedAccounts.length
      ? entry.linkedAccounts
      : [{ username: entry.username }];
    return accounts.some(a => verifiedUsernames.has((a.username || '').toLowerCase()));
  }

  const { from: dayFrom }  = getDayBounds();
  const { from: weekFrom } = getWeekBounds();
  const todayKey            = dayKey(dayFrom);
  const thisWeekKey         = dayKey(weekFrom);

  // NOTE: the finalized daily/weekly board is archived AFTER the refresh below
  // (every run, keyed to the CURRENT period) — NOT here on rollover. Archiving on
  // rollover snapshotted data.users at the FIRST cron after the 2am reset, by which
  // point early-bird visitors had already submitted NEXT-day scores, so the day's
  // "finalized" board froze their tiny new-day counts (e.g. a real 1,609 archived
  // as 124). Archiving the current period every run means the last pre-reset cron
  // (the 1:58am sweep) freezes the COMPLETE day, and post-reset runs archive the
  // new day instead of clobbering yesterday.
  data.currentDayKey    = todayKey;
  data.currentDayLabel  = fullDateLabel(new Date(dayFrom * 1000));
  data.currentWeekKey   = thisWeekKey;
  data.currentWeekLabel = `Week of ${fullDateLabel(new Date(weekFrom * 1000))}`;

  for (const u of data.banned || []) delete data.users[u];

  // Self-heal: re-create any verified account that has fallen off the board so a
  // user who vanishes (dropped by a past bug, or whose first submit never landed)
  // reappears on the next refresh instead of staying gone until they happen to
  // reopen their badges. Only seed users with a fetchable Last.fm/Libre.fm/
  // ListenBrainz account — a Musicat/Stats.fm-only fan can't be recomputed
  // server-side, so seeding them at 0 would misrepresent them; they still self-heal
  // the moment they open their badges (which submits their provider breakdown).
  const seeded = [];
  const seededKeys = new Set();
  if (linkedByUser && linkedByUser.size) {
    const bannedSet = new Set((data.banned || []).map(b => (b || '').toLowerCase()));
    // Usernames sitting on a LEGACY entry (no signed-in owner) — probably this
    // same fan pre-signup. We skip seeding when a scrobbler matches one of those.
    // We deliberately do NOT skip when the scrobbler is on a DIFFERENT signed-in
    // user's entry: two people (or two personas) can share a Musicat/Stats.fm
    // handle and still each deserve their own row ("same username, different
    // scrobbler / different login" are not duplicates).
    const legacyOnBoard = new Set();
    const boardOwners = new Set();
    for (const e of Object.values(data.users)) {
      if (e.appUserId) { boardOwners.add(e.appUserId); continue; }
      for (const a of (e.linkedAccounts || [])) {
        if ((a.type || a.source || '').toLowerCase() === 'extension') continue;
        const u = (a.username || '').toLowerCase();
        if (u) legacyOnBoard.add(u);
      }
    }
    for (const [uid, accts] of linkedByUser) {
      if (boardOwners.has(uid)) continue; // this signed-in user already has a row
      if (accts.some(a => legacyOnBoard.has((a.source_username || '').toLowerCase()))) continue;
      // `since` = when this fan connected this source, the anchor the
      // connect-date policy needs (see the long note in api/leaderboard.js).
      // A row seeded here has never been submitted from the client, so this is
      // genuinely the first moment we knew about the link. Stamped here as well
      // as there, or a seeded row would reach the summing step with no anchor
      // and its second source would have to fall back to a lifetime figure —
      // which is the double count the policy exists to avoid.
      const seedSince = Date.now();
      const linkedAccounts = accts
        .filter(a => a.source_username)
        .map(a => ({ type: a.source, username: a.source_username, since: seedSince }));
      const seedable = linkedAccounts.some(a => ['lastfm', 'librefm', 'listenbrainz'].includes(a.type));
      if (!seedable) continue; // provider-only: needs a client visit to be correct
      const primary = linkedAccounts.find(a => a.type === 'lastfm' || a.type === 'librefm')
        || linkedAccounts.find(a => a.type === 'listenbrainz')
        || linkedAccounts[0];
      const key = primary.username.toLowerCase();
      if (bannedSet.has(key) || data.users[key]) continue;
      data.users[key] = {
        username: primary.username,
        displayName: primary.username, // upgraded to the real display name on next visit
        linkedAccounts,
        avatar: '',
        appUserId: uid,
        scores: {},
        updatedAt: new Date(0).toISOString(),
      };
      seeded.push(primary.username);
      seededKeys.add(key);
    }
  }

  // THE ORDER THE BOARD IS WALKED IN, AND WHY IT HAS TO MOVE.
  //
  // Object.values is insertion order, and the board object is the same JSON
  // reloaded every run, so this list is identical run after run. While the
  // Last.fm key was being exhausted a few seconds in, that meant the same
  // prefix of users was refreshed every time and the same tail never was —
  // 46 of 201 on one run, 88 on another, and the 46 a strict subset of the 88.
  // Nobody in the tail was ever going to recover on their own.
  //
  // The call budget is much smaller now, but a release day (everyone active, so
  // nobody idle-gated) can still cost more than one invocation has time for. So
  // the starting point rotates: whoever we did not reach is where the next run
  // begins. A run that covers half the board still covers all of it over two,
  // and no position on the list is a bad place to be.
  //
  // Stored as a KEY, not an index: entries are added and removed between runs,
  // so an index would quietly point at somebody else.
  const allUsers  = Object.values(data.users);
  let cursorKey   = null;
  try { cursorKey = await redis.get(SCROBBLE_CURSOR_KEY); } catch { /* fall back to the top */ }
  // Only search for a cursor we actually have. Without the guard, no cursor
  // compares equal to an entry whose username is blank and the run would start
  // from whichever broken row that is, rather than from the top.
  const wanted    = typeof cursorKey === 'string' ? cursorKey.toLowerCase() : '';
  const startAt   = wanted
    ? Math.max(0, allUsers.findIndex(e => (e.username || '').toLowerCase() === wanted))
    : 0;
  const users     = startAt ? [...allUsers.slice(startAt), ...allUsers.slice(0, startAt)] : allUsers;

  // The per-account cache that makes an idle account cost one request. Read
  // once here, mutated by refreshUser, written once at the end.
  let lfmCache = null;
  try { lfmCache = (await redis.get(LFM_CACHE_KEY)) || {}; } catch { lfmCache = {}; }
  // A READ FAILURE MUST NOT LOOK LIKE "NO BASELINE YET". An empty object here
  // would have every row re-measure its baseline against a windowed total and
  // write a second one on top, inflating permanently. null means unavailable,
  // and refreshUser then leaves baselines alone entirely for that run.
  let baseCache = null;
  try { baseCache = (await redis.get(SRC_BASE_KEY)) || {}; } catch { baseCache = null; }

  // The names Last.fm does not have — see LFM_DEAD_KEY. Read once, mutated in
  // the loop, written once at the end, exactly like lfmCache. Failing open
  // (empty on a read error) means a bad Redis read costs a normal run, never a
  // run that wrongly skips the whole board.
  let deadList = null;
  try { deadList = (await redis.get(LFM_DEAD_KEY)) || {}; } catch { deadList = {}; }
  const deadNow = Date.now();
  // Skipped unless it is this name's turn to be re-tried. `probed` is when we
  // last let one through, so the daily retry is per name rather than a herd of
  // them on one run.
  const isDead = (name) => {
    const d = deadList[String(name || '').toLowerCase()];
    if (!d || !(d.hits >= DEAD_AFTER)) return false;
    return !(deadNow - (d.probed || d.last || 0) >= DEAD_PROBE_MS);
  };
  const markProbed = (name) => {
    const k = String(name || '').toLowerCase();
    if (deadList[k]) deadList[k].probed = deadNow;
  };
  const markMiss = (name, msg) => {
    // ONLY A 404 RETIRES A ROW. 403 USED TO, AND IT WAS WRONG.
    //
    // Reported by the owner of `blackpinkshazam`, whose row was being skipped
    // with "Last.fm has no such account" while https://www.last.fm/user/
    // blackpinkshazam plainly exists. Three separate errors stacked up and
    // this is the one that did the damage:
    //
    //   · the row was retired on an HTTP 403, not a 404
    //   · the 403 came from LIBRE.FM, a different service, on a different
    //     handle on the same row (`librefm/souralis`)
    //   · their Last.fm account was never fetched at all once retired,
    //     because isDead short-circuits the whole row before the loop
    //
    // 404 means "no such user" — a fact about the account. 403 means
    // REFUSED, which is a fact about the request: a private profile, an edge
    // block, or a service declining wholesale. Both Libre.fm handles on the
    // board answer 403, which is far more consistent with libre.fm refusing
    // than with both accounts having been deleted. Retiring a real listener
    // on that evidence is exactly the "skip list turns into silent data loss"
    // failure this guard was written to prevent, arriving through the one
    // status code the guard let through.
    //
    // A 403 is still ISOLATED by the catch in refreshUser, so it cannot abort
    // the fan — it simply contributes nothing this run and is retried next
    // run. That is the honest handling of "we were refused": skip the call,
    // never the person, and never claim the account is gone.
    if (!/HTTP 404/.test(String(msg || ''))) return;
    const k = String(name || '').toLowerCase();
    const d = deadList[k] || { hits: 0, since: deadNow };
    d.hits = (d.hits || 0) + 1;
    d.last = deadNow;
    deadList[k] = d;
  };
  const markAlive = (name) => { delete deadList[String(name || '').toLowerCase()]; };

  // Hand the per-account check to refreshUser, which owns the loop but not
  // deadList. Set here, next to the list it reads, so the two cannot drift.
  lfmAcctIsDead = isDead;

  // Stop cleanly rather than being killed mid-write. Whatever is left becomes
  // the next run's starting point, which is the whole point of the rotation.
  // 240s, raised from 180s. At LASTFM_RATE_PER_SEC=4 the budget IS the call
  // ceiling — 180s bought 720 calls and the two runs measured on 2026-11-18
  // spent 715 and 642 of them, i.e. the run was stopping on its clock, not on
  // anything to do with Last.fm. The delta path in refreshUser is the real fix
  // (it cuts an active account from ~32 calls to ~4); this is headroom on top.
  //
  // The ceiling is the platform's function timeout, not this number: the budget
  // is checked BETWEEN batches, so a batch already in flight can overshoot it by
  // its own length. 180s has been overshooting to ~192s, and 240s should land
  // near ~265s. Observed runs prove the limit is above 192s, which on Vercel
  // means the 300s tier. If a run is ever killed mid-write, set
  // SCROBBLE_RUN_BUDGET_MS in the Vercel env to put it back — no deploy needed,
  // which is why this is a default and not a constant.
  // ── 190s, NOT 240s, AND THE REASON IS THE WALL ABOVE IT ──────────────────
  //
  // Vercel kills this invocation at 300s. The budget only bounds the USER LOOP;
  // everything after it still has to run — the daily archive, the board write,
  // and SEVEN separate guarded user_daily_counts upserts, each a select plus an
  // upsert over every id in the run. That tail is not free and it is not
  // bounded by this number.
  //
  // At 240s it did not fit. Run 44723785222, the first one after the error-6
  // fix: HTTP 504 FUNCTION_INVOCATION_TIMEOUT at exactly 300s, so the tail
  // needed more than the 60s left for it and the response never came back —
  // which also means the lock was never released on the way out and the next
  // scheduler waits out CRON_LOCK_TTL_S instead.
  //
  // IT ONLY STARTED OVERRUNNING WHEN THE REFRESH STARTED WORKING. While error 6
  // was failing 46 of 51 users the loop gave up early and the tail was cheap, so
  // 240s looked fine. Fixing the failure is what revealed the budget was set
  // against a broken run.
  //
  // Still an env-var default, for the reason it always was: it can be moved
  // without a deploy if a run is killed mid-write again.
  //
  // 120s, DOWN FROM 190, after a second 504. The budget is checked between
  // BATCHES of three, so the loop can overshoot it by a whole batch, and a
  // batch of three accounts on the expensive path is tens of seconds of paced
  // calls on top of whatever the archive-and-upsert tail then costs. 190 left
  // too little margin for that and the invocation was killed at 300s having
  // written nothing — a timed-out run commits no board at all, which is why
  // this number is not merely a throughput dial.
  //
  // Fewer users per run, but every run COMMITS. The rotating cursor makes the
  // board whole over several runs; a run that dies at the wall makes it whole
  // over none.
  const RUN_BUDGET_MS = Number(process.env.SCROBBLE_RUN_BUDGET_MS || 120000);
  const runStartedAt  = Date.now();
  // Module-level, so it carries over on a warm instance. Zero it per run or the
  // reported figure is "every call this container ever made".
  lfmCalls    = 0;
  lfmNextSlot = 0;
  chartsfyGated = 0;
  lfmMissingTracks = new Set();
  duplicateAccounts = [];
  deadAccounts = [];
  proAccounts = [];
  lfmAcctFail = [];
  lfmAcctAlive = [];
  lfmAcctSkipped = [];
  chartsfyWindowLog = [];
  lfmDedupLog = [];
  todoArtistLog = [];
  // Reset EVERY run, so the key is re-probed once per run and recovery is
  // automatic. Do not move this, and do not persist it anywhere.
  lfmKeyRefused = false;
  let   stoppedAt     = null;   // first user not reached, if we ran out of time

  const ok        = [];
  const failed    = [];
  const unverified = [];
  // ACCOUNTS skipped this run because Last.fm repeatedly answered 404 for them
  // — `<row>: <type>/<handle>`, never a bare row name. Reported so the list is
  // visible rather than silently growing: a skip list nobody can see is how a
  // real blink disappears off the board for good.
  //
  // It held ROW names until v3, and the label that went with it said "ROW
  // SKIPPED THIS RUN", which was at least honest about what it was. A row is
  // no longer skippable: its owner is always refreshed from whatever else they
  // have linked, and only the dead handle is passed over. Filled from
  // lfmAcctSkipped after the loop, because the skip now happens inside
  // refreshUser where the accounts are.
  const dead       = [];
  // Per-user floored daily counts captured this run, keyed by owner id, for the
  // durable per-day archive (user_daily_counts). This is the store that makes
  // badges match the leaderboard/finalized board on every device: each day is
  // written under its own (app_user_id, day_key) row, so — unlike the whole-board
  // snapshot — an early-bird who opens badges just after the 2am reset can never
  // overwrite the previous day, and Musicat/Stats.fm history (which the client
  // can't re-derive for past days) is frozen here while it was still "today".
  const dailyByUser = new Map();
  // Chartsfy's share of today and yesterday per fan, for the day repair below.
  const chartsfyByUser = new Map();

  const batchSize = 3;
  for (let i = 0; i < users.length; i += batchSize) {
    if (Date.now() - runStartedAt > RUN_BUDGET_MS) {
      stoppedAt = users[i].username;
      break;
    }
    await Promise.all(users.slice(i, i + batchSize).map(async entry => {
      if (!isVerified(entry)) { unverified.push(entry.username); return; }
      // A name Last.fm does not have, outside its daily retry. Costs nothing:
      // no call, no time off the run's budget, and the row is left exactly as
      // it is. That budget is the point — the slot this frees goes to a real
      // blink further down the board.
      // NO ROW-LEVEL SKIP ANY MORE. This used to be
      // `if (isDead(entry.username)) { dead.push(entry.username); return; }`,
      // which returned BEFORE the account loop and so silenced every working
      // account on the row -- see LFM_DEAD_KEY. The skip now lives inside the
      // loop, per account, and keeps the same budget saving.
      try {
        const refreshed = await refreshUser(entry, sb, linkedMap, nameInfo, lfmCache, selfHost, baseCache);
        // Key by displayName (lowercased) so linked-account rows consolidate
        data.users[refreshed.displayName.toLowerCase()] = refreshed;
        // Remove the old key if the display name differs from the raw username
        if (entry.username.toLowerCase() !== refreshed.displayName.toLowerCase()) {
          delete data.users[entry.username.toLowerCase()];
        }
        // Durable per-day key: the signed-in owner id when we can resolve it, else a
        // RECOVERY key from the leaderboard display name ("user_<name>"). Before, an
        // entry whose owner id didn't resolve was dropped from the per-day store
        // entirely — which is what left accounts unrecoverable on the finalized board.
        // The name-keyed rows exist ONLY so those accounts can still be restored to a
        // finalized board later; they are never read back into the live leaderboard or
        // the badges history (both key off the owner id / UUID, never "user_<name>").
        // Keyed by leaderboard name, NOT the Last.fm handle, to avoid the handle↔name
        // confusion that caused earlier mislabels.
        const duKey = refreshed.appUserId
          || (refreshed.displayName ? `user_${refreshed.displayName.toLowerCase()}` : null);
        if (duKey && refreshed.chartsfyYesterday) {
          chartsfyByUser.set(duKey, {
            today:     refreshed.chartsfyToday,
            yesterday: refreshed.chartsfyYesterday,
          });
        }
        if (duKey) {
          const s = refreshed.scores || {};
          const bySrc = refreshed.todayBySource || {};
          dailyByUser.set(duKey, {
            jump:     s.daily_jump     || 0,
            shutdown: s.daily_shutdown || 0,
            ddududu:  s.daily_ddududu  || 0,
            ltal:     s.daily_ltal     || 0,
            go:       s.daily_go       || 0,
            // New releases — persisted per-user so the voting board (and badges) can
            // see them too. Written via a SEPARATE guarded upsert below, so a run
            // before the column migration lands just no-ops on these.
            sawadika:    s.daily_sawadika    || 0,
            click:       s.daily_click       || 0,
            fallenangel: s.daily_fallenangel || 0,
            heaven:      s.daily_heaven      || 0,
            newtrick:    s.daily_newtrick    || 0,
            v12:    s.daily_v12    || 0,
            cobra:    s.daily_cobra    || 0,
            tarantino:    s.daily_tarantino    || 0,
            cutuoff:    s.daily_cutuoff    || 0,
            sweat:    s.daily_sweat    || 0,
            addicted: s.daily_addicted || 0,
            sth:      s.daily_sth      || 0,
            lwm:      s.daily_lwm      || 0,
            powertrip: s.daily_powertrip || 0,
            sunshowers: s.daily_sunshowers || 0,
            ccety:    s.daily_ccety    || 0,
            flower: s.daily_flower || 0,
            solo: s.daily_solo || 0,
            ttte: s.daily_ttte || 0,
            rockstar: s.daily_rockstar || 0,
            by_source: Object.keys(bySrc).length ? bySrc : null,
          });
        }
        ok.push(refreshed.displayName);
      } catch (e) {
        failed.push({ username: entry.username, error: e.message });
        // Count it towards the skip list — but ONLY a 404/403, and only after
        // three in a row (see LFM_DEAD_KEY). This is also the line that closes
        // the probe: a retried name that fails again records a fresh `probed`,
        // so it goes quiet for another day instead of being tried every run.
        // NOTHING IS MARKED FROM HERE. The row-level mark was the v2 bug:
        // `markMiss(entry.username, …)` filed under the board row, which the
        // prune then deleted, and which -- had it survived -- would have
        // retired every account on the row. The evidence now comes from the
        // account loop itself (lfmAcctFail), which knows WHICH handle answered
        // 404. This catch only runs when refreshUser rethrows, i.e. when the
        // fan has nothing readable left, and that is not extra evidence about
        // any one account: the per-account marks for this fan were already
        // recorded on the way through.
        // A seed that can't be refreshed (e.g. Last.fm 404/403 on that account)
        // must not linger as a 0-score skeleton — drop it so the board stays clean.
        if (seededKeys.has(entry.username.toLowerCase())) {
          delete data.users[entry.username.toLowerCase()];
        }
      }
    }));
  }

  // Defensive merge: collapse two entries only when they are provably the SAME
  // person filed under two keys — e.g. a stale key left from before this
  // identity's "stable key" resolved differently on an earlier submission.
  // This MUST match by SOURCE+username pair, skip the extension source, and
  // never merge two different signed-in owners — the exact rules the POST
  // handler's cleanup uses. Matching by bare username (and counting the
  // extension) was catastrophic: every fan who links the Blinks United
  // extension shares that one constant username, so the cron treated them all
  // as one person and deleted all but the most-recently-refreshed — silently
  // dropping real, distinct accounts (blinksunited, blackpinkshazam, colxrzone…)
  // from the board every hour. "Same username, different scrobbler" and "two
  // different logins" are NOT duplicates.
  const src  = a => (a.type || a.source || '').toLowerCase();
  const acctPairs = entry => new Set(
    (entry.linkedAccounts || [])
      .filter(a => src(a) !== 'extension')
      .map(a => `${src(a)}:${(a.username || '').toLowerCase()}`)
      .filter(p => !p.endsWith(':')));
  const entries = Object.entries(data.users);
  const removedKeys = new Set();
  for (let i = 0; i < entries.length; i++) {
    const [keyA, entryA] = entries[i];
    if (removedKeys.has(keyA)) continue;
    const pairsA = acctPairs(entryA);
    if (!pairsA.size) continue;
    for (let j = i + 1; j < entries.length; j++) {
      const [keyB, entryB] = entries[j];
      if (removedKeys.has(keyB)) continue;
      // Two different signed-in accounts are never the same person, even if a
      // scrobbler username coincides.
      if (entryA.appUserId && entryB.appUserId && entryA.appUserId !== entryB.appUserId) continue;
      const pairsB = acctPairs(entryB);
      if (![...pairsB].some(p => pairsA.has(p))) continue;
      // Both rows are the same person. Normally the most-recently-refreshed row
      // survives, but first prefer the one carrying a REAL chosen display name
      // over a self-heal seed still named after its raw Last.fm handle — otherwise
      // collapsing a colxrzone/eilan3502-style pair can freeze the handle as the
      // visible name. Scores are identical (both just refreshed from the same
      // accounts), so dropping the loser never loses counts.
      const isHandleName = e => {
        const dn = (e.displayName || '').toLowerCase();
        return (e.linkedAccounts || []).some(a => (a.username || '').toLowerCase() === dn);
      };
      const aHandle = isHandleName(entryA), bHandle = isHandleName(entryB);
      let dropA;
      if (aHandle !== bHandle) {
        dropA = aHandle; // keep the real-named row
      } else {
        const aTime = new Date(entryA.updatedAt || 0).getTime();
        const bTime = new Date(entryB.updatedAt || 0).getTime();
        dropA = bTime >= aTime;
      }
      if (dropA) { delete data.users[keyA]; removedKeys.add(keyA); break; }
      delete data.users[keyB]; removedKeys.add(keyB);
    }
  }

  // ── Fallen Angel EP first-24h auto-snapshots ───────────────────────────────
  // Capture the community scrobble total of the NEW drop (Fallen Angel + Heaven)
  // at the 00:00 UTC Spotify reset and again at the 24h mark, so the release card
  // can show "at Spotify reset: X · at 24h: Y" once the first day closes. Stored on
  // the board object (persisted below) and read client-side in loadLtalStreamsGoal.
  try {
    const FAEP_RELEASE_MS = Date.parse('2026-08-28T04:00:00Z'); // 6am Rome — EP drop
    const FAEP_RESET_MS   = Date.parse('2026-08-29T00:00:00Z'); // first 2am-Rome reset after drop
    const FAEP_H24_MS     = FAEP_RELEASE_MS + 86400000;         // 6am Rome next day
    const FAEP_WEEK_MS    = FAEP_RELEASE_MS + 7 * 86400000;     // first-week close — 6am Rome, Sep 4
    const now = Date.now();
    // Capture ONLY inside a tight window around each mark, so a cron run long after
    // the moment (e.g. this feature deploying after the window already closed) can
    // never record a wrong, much-later value. reset: between 2am and 6am; 24h: the
    // 2h after 6am. Outside those windows nothing is recorded (the card then just
    // shows the running First-week count).
    const inResetWin = now >= FAEP_RESET_MS && now < FAEP_H24_MS;               // 2am → 6am
    const inH24Win   = now >= FAEP_H24_MS   && now < FAEP_H24_MS + 2 * 3600000; // 6am → 8am
    // First-week freeze: capture the new-drop total once the 7-day mark passes, on
    // the first cron run in the 12h window after it (6am → 6pm Sep 4). The card then
    // stops the running "First week" number and shows this frozen value instead.
    const inWeekWin  = now >= FAEP_WEEK_MS  && now < FAEP_WEEK_MS + 12 * 3600000;
    if (inResetWin || inH24Win || inWeekWin) {
      // Exclude secondary (merged) usernames — mirrors computeCommunityTotal client-side.
      const secondary = new Set();
      for (const [k, d] of Object.entries(data.users)) {
        for (const a of (d.linkedAccounts || [])) {
          const ak = (a.username || '').toLowerCase();
          if (ak && ak !== k) secondary.add(ak);
        }
      }
      let newDrop = 0;
      for (const [k, d] of Object.entries(data.users)) {
        if (secondary.has(k.toLowerCase())) continue;
        newDrop += (d.scores?.overall_fallenangel || 0) + (d.scores?.overall_heaven || 0);
      }
      const snap = data._faepSnap || {};
      if (inResetWin && snap.reset == null) snap.reset = newDrop;
      if (inH24Win   && snap.h24   == null) snap.h24   = newDrop;
      if (inWeekWin  && snap.week  == null) snap.week  = newDrop;
      data._faepSnap = snap;
    }
  } catch (e) { console.warn('FAEP snapshot failed:', e.message); }

  // ── APPLY THE SKIP LIST'S EVIDENCE, ONCE, PER ACCOUNT ───────────────────────
  //
  // After the whole loop rather than per fan: fans refresh three at a time, so
  // draining a shared array mid-flight would apply one fan's marks under
  // another's name. Applied before the prune below, or a handle marked this run
  // would be pruned before it was ever written.
  //
  // Alive first, then misses, so an account that somehow appears in both ends
  // up counted as a miss rather than silently cleared. It cannot appear in both
  // today (one account gets one outcome per run), but the ordering costs
  // nothing and the failure it prevents is a retirement that never happens.
  for (const k of lfmAcctAlive) markAlive(k);
  for (const f of lfmAcctFail) { markMiss(f.key, f.msg); markProbed(f.key); }
  for (const s of lfmAcctSkipped) dead.push(s);

  data.lastUpdated = new Date().toISOString();
  updateLeaderStreak(data);
  await redis.set(LB_KEY, data);

  // Where the next run starts. Ran out of budget → resume at the first user we
  // never reached, so the tail of this run is the head of the next and the
  // cut-off keeps moving round the board. Got through everyone → there is no
  // tail to make up for, so clear it and start from the top again.
  // Written AFTER the board, so a failure here can never cost a refresh.
  try {
    if (stoppedAt) await redis.set(SCROBBLE_CURSOR_KEY, stoppedAt);
    else           await redis.del(SCROBBLE_CURSOR_KEY);
  } catch (e) { console.error('scrobble cursor write failed:', e.message || e); }

  // Drop cache entries for accounts no longer on the board, so this key tracks
  // the board instead of growing forever.
  try {
    if (lfmCache) {
      const live = new Set();
      for (const e of Object.values(data.users)) {
        for (const a of (e.linkedAccounts || [{ username: e.username }])) {
          if (a.username) live.add(a.username.toLowerCase());
        }
      }
      for (const k of Object.keys(lfmCache)) if (!live.has(k)) delete lfmCache[k];
      await redis.set(LFM_CACHE_KEY, lfmCache);
      if (baseCache) { try { await redis.set(SRC_BASE_KEY, baseCache); } catch {} }
    }
  } catch (e) { console.error('lastfm cache write failed:', e.message || e); }

  // The skip list, written the same way and pruned the same way: an account
  // that has left the board stops being tracked here too, so this key follows
  // the board rather than growing forever.
  //
  // KEYED `type:handle`, MATCHING acctKey AND markMiss. The cache prune above
  // keys on the bare handle because lfmCache is keyed that way; this one must
  // NOT copy it. That difference IS the v2 bug: the marks went in under the
  // board row, the prune kept handles, and the record was deleted in the same
  // run it was written -- so `hits` never reached DEAD_AFTER and `dead: []`
  // appeared beside ten real 404s. The two prunes look like duplicated code
  // and are deliberately not the same.
  //
  // Only lastfm/librefm accounts are tracked, because only the Last.fm path
  // calls markMiss; including the others would hold the skip list open for
  // keys nothing ever writes.
  try {
    if (deadList) {
      const live = new Set();
      for (const e of Object.values(data.users)) {
        for (const a of (e.linkedAccounts || [{ type: 'lastfm', username: e.username }])) {
          if (a.username && (a.type === 'lastfm' || a.type === 'librefm')) {
            live.add(acctKeyOf(a.type, a.username));
          }
        }
      }
      for (const k of Object.keys(deadList)) if (!live.has(k)) delete deadList[k];
      await redis.set(LFM_DEAD_KEY, deadList);
    }
  } catch (e) { console.error('lastfm dead-list write failed:', e.message || e); }

  // Freeze the finalized daily/weekly board for the CURRENT period from the fresh,
  // floored board. Overwrites each run; the last run before the 2am reset (the
  // 1:58am sweep) is the one that sticks for the day, so the archived board holds
  // everyone's complete day instead of the racy post-reset snapshot (see note above).
  try { await archivePeriod(sb, 'daily', todayKey, data.currentDayLabel, data.users); }
  catch (e) { console.error('archive daily (current) failed:', e); }
  try { await archivePeriod(sb, 'weekly', thisWeekKey, data.currentWeekLabel, data.users); }
  catch (e) { console.error('archive weekly (current) failed:', e); }

  // Pristine end-of-day restore point: a full-board snapshot the display and repair
  // paths NEVER touch (repair only rewrites period 'daily'; the archive read API only
  // serves 'daily'/'weekly', so 'daily_backup' is invisible to the site). Written
  // every run, so the last pre-reset run — the 1:58am forced refresh — leaves the
  // complete, untouched day here, ready to restore from if anything downstream breaks.
  try { await archivePeriod(sb, 'daily_backup', todayKey, data.currentDayLabel, data.users); }
  catch (e) { console.error('archive daily_backup failed:', e); }

  // ── Community goal backstop ───────────────────────────────────
  // Record today's community goal server-side the moment the board crosses the
  // threshold, instead of relying on a visitor loading the home page while the
  // goal shows hit (the old client-only path, which silently missed whole days —
  // e.g. a 15k+ day with no qualifying home-page visit). The cron runs hourly
  // plus the 1:58am end-of-day sweep, so any day that hits the goal is captured.
  // Max-merged so a partial run can never lower an already-recorded day.
  let goalRecorded = null;
  try {
    const todayDDMM  = ddmm(new Date(dayFrom * 1000));
    const goalTotal  = communityGoalTotal(data.users, todayDDMM);
    if (goalTotal >= GOAL_PRIMARY) {
      const gh = (await redis.get(GOAL_HISTORY_KEY)) || { days: {} };
      gh.days = gh.days || {};
      const prevTotal = gh.days[todayKey]?.total || 0;
      const total = Math.max(goalTotal, prevTotal);
      gh.days[todayKey] = { total, primary: true, stretch: total >= GOAL_SECONDARY, recordedAt: new Date().toISOString() };
      await redis.set(GOAL_HISTORY_KEY, gh);
      goalRecorded = { day: todayKey, total, stretch: total >= GOAL_SECONDARY };
    }
  } catch (e) { console.error('community goal record failed:', e.message || e); }

  // Freeze each refreshed user's floored daily counts into the durable per-day
  // archive. Max-merged against what's already stored for the same day so a
  // partial/rate-limited run can never LOWER a day that was previously higher —
  // the same "counts only climb until reset" guarantee the leaderboard has, now
  // made durable and device-independent. Wrapped so a missing table (before the
  // one-time migration is applied) degrades to a no-op instead of failing the run.
  let dailyArchived = 0;
  // What the yesterday repair did. Reported rather than logged: a repair that
  // silently does nothing and one that was never asked to run look identical.
  let chartsfyRepair = null;
  if (sb && dailyByUser.size) {
    try {
      const ids = [...dailyByUser.keys()];
      const { data: existing, error: exErr } = await sb
        .from('user_daily_counts')
        // Include the new-release columns so the max-merge below can't LOWER a
        // value the live submit path (api/leaderboard POST) already persisted for
        // a source this server-side pull can't reproduce (extension / Musicat /
        // Stats.fm / private Last.fm). Core columns were always selected; without
        // the new-release ones here a cron run that computed 0 for them would wipe
        // a real live-persisted sawadika/click/fallenangel/heaven back to 0.
        .select('app_user_id,jump,shutdown,ddududu,ltal,go,sawadika,click,fallenangel,heaven')
        .eq('day_key', todayKey)
        .in('app_user_id', ids);
      if (exErr) throw exErr;
      const exMap = new Map((existing || []).map(r => [r.app_user_id, r]));
      const now = new Date().toISOString();
      const rows = ids.map(id => {
        const n = dailyByUser.get(id);
        const e = exMap.get(id) || {};
        return {
          app_user_id: id,
          day_key:     todayKey,
          jump:     Math.max(n.jump,     e.jump     || 0),
          shutdown: Math.max(n.shutdown, e.shutdown || 0),
          ddududu:  Math.max(n.ddududu,  e.ddududu  || 0),
          ltal:     Math.max(n.ltal,     e.ltal     || 0),
          go:       Math.max(n.go,       e.go       || 0),
          updated_at: now,
        };
      });
      const { error: upErr } = await sb
        .from('user_daily_counts')
        .upsert(rows, { onConflict: 'app_user_id,day_key' });
      if (upErr) throw upErr;
      dailyArchived = rows.length;

      // ── REPAIR YESTERDAY, for the plays Chartsfy handed us after it closed ──
      //
      // See the note at `chartsfyToday` for why this is needed at all and why
      // no scheduling change can replace it. The arithmetic:
      //
      //     stored_row  already contains Chartsfy's share AS OF ITS LAST WRITE
      //     baseline    is exactly that share, kept per (fan, day)
      //     now         is Chartsfy's share re-read, after it caught up
      //     repaired    = stored_row + (now - baseline)
      //
      // ADDED, NEVER MAX-MERGED. The fan's Chartsfy account and their extension
      // are different accounts carrying different listening, so the stored
      // total is not an upper bound on the truth and `max()` would recover
      // nothing. The delta is the only operation that is right here.
      //
      // IDEMPOTENT BY CONSTRUCTION: the baseline is advanced to `now` in the
      // same pass, so a second run in the same window computes a delta of zero.
      // That is what makes it safe to run on every slot in the window rather
      // than exactly once, which nothing here could guarantee anyway.
      //
      // A MISSING BASELINE SKIPS THE FAN — it does not treat it as zero. Absent
      // means "we never recorded what Chartsfy had contributed by then", and
      // the difference between that and zero is the fan's entire day counted
      // twice. The baseline is written for TODAY on every run below, so it is
      // present for any day this cron actually counted.
      try {
        chartsfyRepair = await repairYesterdayChartsfy(sb, chartsfyByUser, dayFrom);
      } catch (eRep) {
        console.error('chartsfy day repair failed:', eRep.message || eRep);
        chartsfyRepair = { error: String(eRep.message || eRep) };
      }
      // Today's share, for tomorrow's repair to subtract. AFTER the repair:
      // the repair reads YESTERDAY's row and this writes TODAY's, so the order
      // cannot matter for correctness — but running it second keeps a thrown
      // repair from being masked by a share write that succeeded, which is the
      // sort of thing that makes a log lie.
      try {
        await storeChartsfyBaseline(sb, chartsfyByUser, dayFrom);
      } catch (eBase) {
        console.error('chartsfy baseline write failed:', eBase.message || eBase);
      }

      // Per-scrobbler breakdown, written SEPARATELY so a missing by_source column
      // (before its migration is applied) can't fail the totals write above. Only
      // sets by_source; the counts stay whatever the main upsert just wrote.
      const bsRows = ids
        .filter(id => dailyByUser.get(id).by_source)
        .map(id => ({ app_user_id: id, day_key: todayKey, by_source: dailyByUser.get(id).by_source }));
      if (bsRows.length) {
        try {
          const { error: bsErr } = await sb
            .from('user_daily_counts')
            .upsert(bsRows, { onConflict: 'app_user_id,day_key' });
          if (bsErr) throw bsErr;
        } catch (e2) {
          console.error('user_daily_counts by_source upsert failed (column migrated yet?):', e2.message || e2);
        }
      }

      // New-release per-day counts, written SEPARATELY (same reason as by_source):
      // a run before the sawadika/click/fallenangel/heaven columns exist no-ops here
      // instead of failing the totals write above. Re-fetched live each run, so
      // today's plays fill in on the next run once the columns are present.
      const nrRows = ids.map(id => {
        const n = dailyByUser.get(id);
        return {
          app_user_id: id, day_key: todayKey,
          sawadika:    Math.max(n.sawadika    || 0, exMap.get(id)?.sawadika    || 0),
          click:       Math.max(n.click       || 0, exMap.get(id)?.click       || 0),
          fallenangel: Math.max(n.fallenangel || 0, exMap.get(id)?.fallenangel || 0),
          heaven:      Math.max(n.heaven      || 0, exMap.get(id)?.heaven      || 0),
        };
      });
      if (nrRows.length) {
        try {
          const { error: nrErr } = await sb
            .from('user_daily_counts')
            .upsert(nrRows, { onConflict: 'app_user_id,day_key' });
          if (nrErr) throw nrErr;
        } catch (e3) {
          console.error('user_daily_counts new-release upsert failed (columns migrated yet?):', e3.message || e3);
        }
      }

      // "new trick" (ROSÉ, 2026-09-17) per-day count — written in its OWN fully
      // isolated guarded block that reads its own existing value, so a run before
      // the `newtrick` column is migrated no-ops here WITHOUT disturbing any column
      // above (it is deliberately kept out of the shared select on line ~1106 for
      // exactly that reason). No plays exist until release, so this is a 0-write
      // until then; add the column with:
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS newtrick integer NOT NULL DEFAULT 0;
      try {
        const { data: ntEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,newtrick')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const ntMap = new Map((ntEx || []).map(r => [r.app_user_id, r]));
        const ntRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          newtrick: Math.max(dailyByUser.get(id).newtrick || 0, ntMap.get(id)?.newtrick || 0),
        }));
        if (ntRows.length) {
          const { error: ntErr } = await sb
            .from('user_daily_counts')
            .upsert(ntRows, { onConflict: 'app_user_id,day_key' });
          if (ntErr) throw ntErr;
        }
      } catch (eNt) {
        console.error('user_daily_counts newtrick upsert skipped (column migrated yet?):', eNt.message || eNt);
      }

      // JISOO "ADDICTED" (2026-10-30) persisted in its OWN isolated guarded
      // upsert, for the same reason newtrick has one: a missing `addicted`
      // column must not disturb any column above it. It had no column at all
      // until the 2026-11 migration, so the badges grid showed no ADDICTED row
      // from release day onward while every other count kept working.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS addicted integer NOT NULL DEFAULT 0;
      try {
        const { data: adEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,addicted')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const adMap = new Map((adEx || []).map(r => [r.app_user_id, r]));
        const adRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          addicted: Math.max(dailyByUser.get(id).addicted || 0, adMap.get(id)?.addicted || 0),
        }));
        if (adRows.length) {
          const { error: adErr } = await sb
            .from('user_daily_counts')
            .upsert(adRows, { onConflict: 'app_user_id,day_key' });
          if (adErr) throw adErr;
        }
      } catch (eAd) {
        console.error('user_daily_counts addicted upsert skipped (column migrated yet?):', eAd.message || eAd);
      }

      // JENNIE "Someone to Hold" (2026-11-06), its own isolated guarded upsert
      // for the same reason as the two above: a missing `sth` column must not
      // disturb any column beside it. Written from release day rather than
      // after someone notices a flat row — ADDICTED's column landed a week
      // late and its badge grid was empty for that week.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS sth integer NOT NULL DEFAULT 0;
      try {
        const { data: sthEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,sth')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const sthMap = new Map((sthEx || []).map(r => [r.app_user_id, r]));
        const sthRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          sth: Math.max(dailyByUser.get(id).sth || 0, sthMap.get(id)?.sth || 0),
        }));
        if (sthRows.length) {
          const { error: sthErr } = await sb
            .from('user_daily_counts')
            .upsert(sthRows, { onConflict: 'app_user_id,day_key' });
          if (sthErr) throw sthErr;
        }
      } catch (eSth) {
        console.error('user_daily_counts sth upsert skipped (column migrated yet?):', eSth.message || eSth);
      }

      // LISA "Leave With Me" (2026-11-18), its own isolated guarded upsert for
      // the same reason as the three above: a missing `lwm` column must not
      // disturb any column beside it. Shipped WITH the release rather than
      // after somebody notices a flat row — ADDICTED's column arrived a week
      // late, nothing threw because every path here is deliberately forgiving,
      // and the badges grid simply had no ADDICTED row for that week, which
      // reads exactly like nobody having streamed it.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS lwm integer NOT NULL DEFAULT 0;
      try {
        const { data: lwmEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,lwm')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const lwmMap = new Map((lwmEx || []).map(r => [r.app_user_id, r]));
        const lwmRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          lwm: Math.max(dailyByUser.get(id).lwm || 0, lwmMap.get(id)?.lwm || 0),
        }));
        if (lwmRows.length) {
          const { error: lwmErr } = await sb
            .from('user_daily_counts')
            .upsert(lwmRows, { onConflict: 'app_user_id,day_key' });
          if (lwmErr) throw lwmErr;
        }
      } catch (eLwm) {
        console.error('user_daily_counts lwm upsert skipped (column migrated yet?):', eLwm.message || eLwm);
      }

      // JENNIE "Power Trip" (2026-11-20), its own isolated guarded upsert for
      // the same reason as the four above: a missing `powertrip` column must
      // not disturb any column beside it. Shipped WITH the release, like Leave
      // With Me's and unlike ADDICTED's — that one arrived a week late and the
      // count was computed every run and silently discarded, because every
      // path here is deliberately forgiving and the guard that stops a missing
      // column taking the others down is the same guard that stops it
      // announcing itself.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS powertrip integer NOT NULL DEFAULT 0;
      try {
        const { data: ptEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,powertrip')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const ptMap = new Map((ptEx || []).map(r => [r.app_user_id, r]));
        const ptRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          powertrip: Math.max(dailyByUser.get(id).powertrip || 0, ptMap.get(id)?.powertrip || 0),
        }));
        if (ptRows.length) {
          const { error: ptErr } = await sb
            .from('user_daily_counts')
            .upsert(ptRows, { onConflict: 'app_user_id,day_key' });
          if (ptErr) throw ptErr;
        }
      } catch (ePt) {
        console.error('user_daily_counts powertrip upsert skipped (column migrated yet?):', ePt.message || ePt);
      }

      // JISOO "Sun Showers" (2026-11-20), its own isolated guarded upsert for
      // the same reason as the five above.
      //
      // SHIPPED FIVE AND A HALF HOURS LATE, which is the one thing worth
      // recording here: the song was out and no list in this file named it, so
      // every run computed nothing for it rather than computing it and
      // discarding it. That is ADDICTED's failure, not Leave With Me's, and it
      // is worse, because a discarded count can at least be back-filled from a
      // column that was already being written. The day and week figures
      // recover anyway — they are re-derived from each account's Last.fm
      // history on every run — but the all-time one only recovers because
      // adding a track to TRACKS invalidates bu_lfm_cache_v1.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS sunshowers integer NOT NULL DEFAULT 0;
      try {
        const { data: ssEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,sunshowers')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const ssMap = new Map((ssEx || []).map(r => [r.app_user_id, r]));
        const ssRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          sunshowers: Math.max(dailyByUser.get(id).sunshowers || 0, ssMap.get(id)?.sunshowers || 0),
        }));
        if (ssRows.length) {
          const { error: ssErr } = await sb
            .from('user_daily_counts')
            .upsert(ssRows, { onConflict: 'app_user_id,day_key' });
          if (ssErr) throw ssErr;
        }
      } catch (eSs) {
        console.error('user_daily_counts sunshowers upsert skipped (column migrated yet?):', eSs.message || eSs);
      }
      // LISA's Christmas Came Early (2026-12-04), its own isolated try/catch
      // for the same reason: until the migration runs this column does not
      // exist, and sharing a block with sunshowers would mean one missing
      // column discarding the other's counts too.
      //   ALTER TABLE user_daily_counts ADD COLUMN IF NOT EXISTS ccety integer NOT NULL DEFAULT 0;
      try {
        const { data: ccEx } = await sb
          .from('user_daily_counts')
          .select('app_user_id,ccety')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        const ccMap = new Map((ccEx || []).map(r => [r.app_user_id, r]));
        const ccRows = ids.map(id => ({
          app_user_id: id, day_key: todayKey,
          ccety: Math.max(dailyByUser.get(id).ccety || 0, ccMap.get(id)?.ccety || 0),
        }));
        if (ccRows.length) {
          const { error: ccErr } = await sb
            .from('user_daily_counts')
            .upsert(ccRows, { onConflict: 'app_user_id,day_key' });
          if (ccErr) throw ccErr;
        }
      } catch (eCc) {
        console.error('user_daily_counts ccety upsert skipped (column migrated yet?):', eCc.message || eCc);
      }

      // ── EVERY REMAINING TRACKED SONG, BY ASKING THE TABLE ──────────────────
      //
      // NINE SONGS REACHED THIS TABLE THROUGH NOTHING AT ALL, and they failed
      // in two different ways that look identical from the badges grid.
      // Measured 2026-12-30 over 1,162 rows and 15 days:
      //
      //   flower, solo, ttte, rockstar  — column EXISTS (the 2026-12-16
      //     migration was applied, api/user-week.js reads all four, the voting
      //     board sums them) and NO WRITER EVER SET IT. 0 plays on 0 rows,
      //     while `ccety` — migrated ten days LATER, same upsert shape — read
      //     13,705 across 135 rows in the same window. The chain of per-song
      //     blocks above simply stopped at ccety and nobody noticed, because
      //     an unwritten column and an unstreamed song both read zero.
      //   v12, cobra, tarantino, cutuoff, sweat — the five PRESS PLAY tracks,
      //     no column until 2026_12_pressplay_stream_columns.sql.
      //
      // WHY THIS IS ONE BLOCK AND NOT NINE MORE. The per-song blocks exist so
      // one unmigrated column cannot discard another song's counts, which is
      // right and is the reason none of them is being removed here. But they
      // buy that isolation at two round trips per song, and they buy it only
      // for songs somebody remembered to add — which is the failure above.
      // Filtering on the columns the table actually HAS gives the same
      // isolation per column rather than per block, at two round trips for all
      // of them, and covers the NEXT song automatically: add it to TRACKS and
      // it is written the day its column lands, with nothing here to edit.
      //
      // It deliberately covers every TRACKS id, overlapping the blocks above.
      // That is harmless — every write is a max-merge against the value just
      // read, so writing the same figure twice converges on the same number —
      // and it means this block is the general case rather than a tenth
      // special case. Folding the seven older blocks into it is a tidy-up
      // worth doing, and not on the day before a launch.
      try {
        // `*` so the keys that come back tell us which songs this table can
        // hold. Safe because nothing below spreads a stored row: each value is
        // read by key and the written row is built field by field.
        const { data: allEx, error: allExErr } = await sb
          .from('user_daily_counts')
          .select('*')
          .eq('day_key', todayKey)
          .in('app_user_id', ids);
        if (allExErr) throw allExErr;
        const allMap = new Map((allEx || []).map(r => [r.app_user_id, r]));
        // Taken from a row, never from a second hand-written list — a list is
        // what went stale here in the first place.
        //
        // NO ROWS SHOULD BE IMPOSSIBLE: the core upsert at the top of this try
        // has already written a row for every one of these ids under this same
        // day_key. So an empty read means something other than "no data yet",
        // and the one thing not to do about it is write a GUESSED column set —
        // naming a column the table lacks rejects the entire batch, which is
        // the fault this whole block exists to stop. It stands down and says
        // so instead.
        //   UNREACHABLE TODAY, AND MARKED SO RATHER THAN LEFT TO READ AS
        // LOAD-BEARING: mutating this guard away fails nothing, exactly
        // because that core upsert runs first. It is here for the day
        // something is inserted between the two.
        const sample = allEx && allEx[0] ? new Set(Object.keys(allEx[0])) : null;
        if (!sample) throw new Error(`no today row came back for ${ids.length} id(s); not guessing which columns exist`);
        const writable = TRACKS.filter(t => sample.has(t.id));
        const allRows = ids.map(id => {
          const n = dailyByUser.get(id) || {};
          const e = allMap.get(id) || {};
          const row = { app_user_id: id, day_key: todayKey };
          for (const t of writable) row[t.id] = Math.max(n[t.id] || 0, e[t.id] || 0);
          return row;
        });
        if (allRows.length) {
          const { error: allErr } = await sb
            .from('user_daily_counts')
            .upsert(allRows, { onConflict: 'app_user_id,day_key' });
          if (allErr) throw allErr;
        }
      } catch (eAll) {
        console.error('user_daily_counts all-tracks upsert skipped (columns migrated yet?):', eAll.message || eAll);
      }
    } catch (e) {
      console.error('user_daily_counts upsert failed:', e.message || e);
    }
  }

  // THE OUTAGE WAS INVISIBLE, AND THAT IS ITS OWN BUG. Every run through it
  // answered 200 with ok:true while 155 of 201 users had failed, so the
  // workflow went green for days and the first notice was a fan writing in. A
  // report that can only be read by counting the lines of a list nobody reads
  // is not a report, so the shape of the failure is named here, in the body,
  // where the workflow can act on it.
  const rateLimited = failed.filter(f => /error 29|Rate Limit/i.test(f.error || '')).length;
  // THE KEY BEING GATED LOOKS NOTHING LIKE THE KEY BEING SPENT, AND ONLY ONE
  // OF THEM WAS COUNTED. On 2026-12-01 Last.fm made their API Pro-only: every
  // method began answering HTTP 403 with error 33 ("Pro Required"). Every
  // Last.fm fan on the board went to a daily 0, and this endpoint still
  // returned ok:true while refresh-scrobbles.yml went green, because the only
  // failure shape it named was error 29. The outage was found by a fan writing
  // in, which is the same way the error-29 outage was found, for the same
  // reason: a failure mode nobody counted.
  //
  // Matched on the CODE as well as the status, because a 403 alone is also
  // what a private profile returns, and those are isolated per account rather
  // than fatal. error 33 is the whole key being switched off.
  const proRequired = failed.filter(f =>
    /error 33|Pro Required/i.test(f.error || '')).length;
  // Released on the way out so the next scheduler is not made to wait out the
  // TTL for a run that finished minutes ago. The TTL is what covers the run
  // that never gets here.
  if (haveLock) { try { await redis.del(CRON_LOCK_KEY); } catch {} }
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    ok: true, seeded, refreshed: ok, failed, unverified, dead, merged: [...removedKeys],
    dailyArchived, goalRecorded,
    // Diagnostics. lastfmCalls is the number this run actually spent, which is
    // the figure to watch: it was ~3,600 before the idle gate.
    lastfmCalls:  lfmCalls,
    rateLimited,
    // Non-zero means the API key itself is refused, not that one account is
    // unreachable. refresh-scrobbles.yml fails the run on it.
    proRequired,
    // The counting gate (CHARTSFY_ENABLED). `chartsfyGated` counts the linked
    // Chartsfy accounts this run read nothing from BY CHOICE -- not a failure,
    // and deliberately not counted as one.
    chartsfyCounting: chartsfyCountingEnabled(),
    chartsfyRepair,
    chartsfyGated,
    // The two Last.fm dedup gates, reported for the reason the Chartsfy gate's
    // state drifted in CLAUDE.md for ten days: NOTHING PRINTED IT. `.lfmDedup`
    // is empty both when a gate is shut and when there was simply nothing to
    // drop -- and while the key is Pro-refused that is every run -- so absence
    // cannot tell the two apart. Read these, never the prose.
    lfmDedupEnabled: lfmDedupEnabled(),
    sfmDedupEnabled: sfmDedupEnabled(),
    // Same account linked twice on one row (e.g. 'name' and '@name').
    duplicateAccounts,
    // Linked Last.fm/Libre.fm accounts that answered 404/403 — not there. The
    // fan's OTHER accounts were still counted (that is the point), so this is
    // a per-account notice and not a failed user. A name that stays here for
    // days is a handle worth correcting on that profile; the fan's score is
    // meanwhile no longer held hostage to it.
    deadAccounts,
    // Accounts we could not read because the KEY is refused (error 33). Listed
    // apart from deadAccounts because the Pro gate fires before the user
    // lookup, so these names are not evidenced as wrong in any way — a
    // nonexistent username gets error 33 too. Nothing here is a handle to go
    // and correct, and the list empties by itself the moment the key works.
    proRequiredAccounts: proAccounts,
    // What the Chartsfy watermark did, per account. `cold` is a bounded first
    // or stale start; `coldTruncated` is one that had to fall back to a narrow
    // window; `counted` is plays newly bucketed and `skipped` is the overlap
    // dedup working; `gapAt` is a stretch longer than the lookback whose plays
    // nothing can recover. Null when no fan on this run had Chartsfy linked --
    // which is different from a run where it was read and had nothing.
    chartsfyWindows: chartsfyWindowLog.length ? chartsfyWindowLog : null,
    lfmDedup: lfmDedupLog.length ? lfmDedupLog : null,
    // Non-campaign artist days captured from ListenBrainz and Stats.fm, for the
    // daily to-do list. Null when no fan on this run carried either source --
    // which is DIFFERENT from a run where they were read and held nothing, and
    // a `failed` entry is the one line worth acting on.
    todoArtists: todoArtistLog.length ? todoArtistLog : null,
    // Titles Last.fm answered "Track not found" for. Expected and transient on
    // a release day; a title still listed here a day later is OUR spelling
    // being wrong, and its all-time figure is reading 0 for everybody.
    missingTracks: [...lfmMissingTracks],
    startedFrom:  startAt ? users[0]?.username : null,
    stoppedAt,
    tookMs:       Date.now() - runStartedAt,
  });
}
