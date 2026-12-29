#!/usr/bin/env python3
"""Ask Last.fm what its play history actually carries. Read-only.

See .github/workflows/probe-lastfm-history.yml for why this exists and for
the privacy line it draws. In short: the Wrapped's artist and album charts
need per-artist and per-album counts over June -> December, Last.fm is the
only source that could supply them for the whole board, and nobody has ever
checked whether its plays carry an album at all.

FIVE REFUSALS, each because the alternative reads as an answer:

  * the key is Pro-gated          -> error 33 fires BEFORE the user lookup, so
                                     it says nothing even about whether the
                                     handle exists. Named, never folded into
                                     "no plays".
  * the handle is not given       -> this must never walk the board.
  * a window returns nothing      -> reported as "no plays in this window",
                                     which is NOT "the history is shallow":
                                     the account may simply not have been
                                     used. Only a window that returns plays
                                     proves depth.
  * the album sample is empty     -> a coverage percentage over zero plays is
                                     0/0, and printing "0%" would read as
                                     "Last.fm has no albums".
  * the response shape is unknown -> field names come from the response, not
                                     from the docs.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timedelta, timezone

# Public: hardcoded in index.html, which anyone can read.
LFM_KEY = "666b8ef2f3cc360fbc20df275fba2981"
API = "https://ws.audioscrobbler.com/2.0/"

# Which artist strings count as ours. Last.fm credits by STRING, so a release
# carries whatever the scrobbler sent -- "JENNIE, Grand Theft Auto VI" and
# "Tame Impala, JENNIE" are each their own artist to this API. Matched as a
# case-insensitive substring so a collaboration credit is caught, which is the
# "credited at all = counts" rule this repo settled on 2026-12-05.
#
# It is deliberately NOT the attribution rule: Tame Impala's own Dracula, with
# no JENNIE in the credit, does not match and must not. This is only a filter
# for what is safe to NAME in a public log.
OURS = ("blackpink", "jennie", "jisoo", "lisa", "rosé", "rose", "ros\u00e9")


def ask(params, tries=3):
    """One Last.fm call. Returns (payload, error_code, http_status)."""
    params = dict(params, api_key=LFM_KEY, format="json")
    url = API + "?" + urllib.parse.urlencode(params)
    last = None
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return json.loads(r.read().decode()), None, r.status
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")
            try:
                code = json.loads(body).get("error")
            except Exception:
                code = None
            # Error 33 is a fact about the KEY and never clears by retrying;
            # error 29 is the rate limit and does.
            if code == 33 or e.code == 403:
                return None, code, e.code
            last = (code, e.code)
            time.sleep(1.5 * (attempt + 1))
        except Exception as exc:  # noqa: BLE001 - network, DNS, timeout
            last = (None, str(exc))
            time.sleep(1.5 * (attempt + 1))
    code, status = last if last else (None, None)
    return None, code, status


def tracks_of(payload):
    """The track list, however Last.fm shaped it.

    A single-result response makes `track` an OBJECT rather than a list, which
    is the classic way a one-play window reads as a crash instead of a result.
    """
    raw = ((payload or {}).get("recenttracks") or {}).get("track")
    if raw is None:
        return []
    return raw if isinstance(raw, list) else [raw]


def total_of(payload):
    attr = ((payload or {}).get("recenttracks") or {}).get("@attr") or {}
    try:
        return int(attr.get("total"))
    except (TypeError, ValueError):
        return None


def main():
    user = (os.environ.get("LFM_USER") or "").strip()
    if not user:
        print("::error::no handle given -- this probe never walks the board")
        return 2

    starts = [w.strip() for w in (os.environ.get("LFM_WINDOWS") or "").split(",") if w.strip()]
    if not starts:
        starts = ["2026-06-01", "2026-08-01", "2026-10-01", "2026-12-01"]
    try:
        pages = max(1, min(5, int(os.environ.get("LFM_PAGES") or 2)))
    except ValueError:
        pages = 2

    print(f"HANDLE: {user}")
    print(f"WINDOWS: {', '.join(starts)}")
    print()

    # ── 1. is the key gated for THIS method? ─────────────────────────────
    # Asked first and on its own, because every other number below is
    # meaningless if the answer is no, and an empty list looks identical.
    print("=== 1. does Pro cover user.getRecentTracks? ====================")
    probe, err, status = ask({"method": "user.getRecentTracks", "user": user, "limit": 1})
    if err == 33:
        print("  PRO REQUIRED (error 33). This fires BEFORE the user lookup, so it")
        print("  says nothing about the handle -- not even whether it exists.")
        print("  NO VERDICT on albums, depth or volume.")
        return 3
    if probe is None:
        print(f"  the call failed: error={err} status={status}")
        print("  NO VERDICT -- this is our request failing, not a fact about Last.fm.")
        return 4
    print(f"  OK -- HTTP {status}, the method answers.")
    lifetime = total_of(probe)
    print(f"  plays on this account, all time: {lifetime if lifetime is not None else 'not reported'}")
    print()

    # ── 2. what is actually on a play? ───────────────────────────────────
    print("=== 2. the real field names on one play ========================")
    sample = tracks_of(probe)
    if not sample:
        print("  the account reports no plays at all, so there is no item to read.")
        print("  NO VERDICT on the response shape.")
    else:
        item = sample[0]
        print(f"  top level: {sorted(item.keys())}")
        for sub in ("artist", "album"):
            if isinstance(item.get(sub), dict):
                print(f"  {sub}: {sorted(item[sub].keys())}")
            else:
                print(f"  {sub}: NOT AN OBJECT -- {type(item.get(sub)).__name__}")
    print()

    # ── 3. how deep, and how big? ────────────────────────────────────────
    # One call per window. `@attr.total` is the window's play count without
    # paging it, which is what sizes a backfill.
    print("=== 3. depth and volume, one month per window ==================")
    print("  (a window with no plays is NOT proof of a shallow history -- the")
    print("   account may simply not have been used that month)")
    depth = []
    for s in starts:
        try:
            t0 = datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            print(f"  {s}: not a date, skipped")
            continue
        t1 = t0 + timedelta(days=31)
        payload, err, status = ask({
            "method": "user.getRecentTracks", "user": user, "limit": 1,
            "from": int(t0.timestamp()), "to": int(t1.timestamp()),
        })
        if payload is None:
            print(f"  {s}: call failed (error={err} status={status}) -- unread, not empty")
            continue
        n = total_of(payload)
        depth.append((s, n))
        if n:
            print(f"  {s}: {n} plays")
        else:
            print(f"  {s}: 0 plays -- empty window, cause unknown")
    reached = [s for s, n in depth if n]
    print()
    if reached:
        print(f"  HISTORY CONFIRMED PRESENT IN: {', '.join(reached)}")
        print(f"  BACKFILL SIZE for the windows read: {sum(n for _, n in depth if n)} plays")
    else:
        print("  every window read empty. Either this account was unused across all")
        print("  of them, or the history does not reach back. NOT distinguishable")
        print("  from here -- ask about an account that was definitely in use.")
    print()

    # ── 4. is there an album on a play, and how often? ───────────────────
    # The likely failure is present-but-blank: Last.fm keeps the field and
    # leaves `#text` empty for a scrobble whose client sent no album. So this
    # reports the percentage populated, never a yes/no.
    print(f"=== 4. album coverage, over the newest window ({pages} page(s)) ===")
    newest = starts[-1]
    t0 = datetime.strptime(newest, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    t1 = t0 + timedelta(days=31)
    plays, with_album, with_mbid, ours_n = 0, 0, 0, 0
    artists, albums = Counter(), Counter()
    truncated = False
    for p in range(1, pages + 1):
        payload, err, status = ask({
            "method": "user.getRecentTracks", "user": user, "limit": 200, "page": p,
            "from": int(t0.timestamp()), "to": int(t1.timestamp()),
        })
        if payload is None:
            print(f"  page {p}: call failed (error={err} status={status}) -- sample is short")
            truncated = True
            break
        got = [t for t in tracks_of(payload) if (t.get("@attr") or {}).get("nowplaying") != "true"]
        if not got:
            break
        for t in got:
            plays += 1
            alb = ((t.get("album") or {}).get("#text") or "").strip()
            art = ((t.get("artist") or {}).get("#text") or "").strip()
            if alb:
                with_album += 1
            if ((t.get("album") or {}).get("mbid") or "").strip():
                with_mbid += 1
            low = art.lower()
            if any(o in low for o in OURS):
                ours_n += 1
                if art:
                    artists[art] += 1
                if alb:
                    albums[alb] += 1
        if len(got) < 200:
            break
    else:
        truncated = True

    if not plays:
        print("  no plays in this window, so coverage is 0 of 0 -- NOT 0%.")
        print("  NO VERDICT on album coverage.")
    else:
        pct = round(with_album / plays * 1000) / 10
        print(f"  plays sampled: {plays}{'  (sample truncated)' if truncated else ''}")
        print(f"  carrying an album name: {with_album} ({pct}%)")
        print(f"  carrying an album mbid: {with_mbid}")
        print(f"  credited to one of ours: {ours_n}")
        if pct >= 95:
            print("  -> AN ALBUM CHART IS SOURCEABLE FROM LAST.FM.")
        elif pct >= 60:
            print("  -> PARTIAL. A chart is possible but a stated share of plays has")
            print("     no album, and that share has to be shown, not hidden.")
        else:
            print("  -> NOT SOURCEABLE from this field alone; it would need the")
            print("     Spotify catalogue join that probe-scrobbled-albums.yml measures.")
        print()
        print("  BLACKPINK-credited artist strings in the sample (public names):")
        for name, n in artists.most_common(25):
            print(f"    {n:>6}  {name}")
        print()
        print("  BLACKPINK-credited albums in the sample (public names):")
        for name, n in albums.most_common(25):
            print(f"    {n:>6}  {name}")
        print()
        print("  ONE ACCOUNT, ONE WINDOW. Album coverage is a property of the")
        print("  CLIENTS a fan scrobbles with, so it varies per fan and this")
        print("  figure does not transfer. Re-run across a few handles before")
        print("  quoting a board-wide number.")
    print()

    # ── 5. IS THERE A ONE-CALL ROUTE? ────────────────────────────────────
    # The volume above is the whole reason to ask. Paging getRecentTracks for
    # this account's window is ~900 requests; across 184 fans that is tens of
    # thousands of pages and hours of API time, against a key whose budget is
    # shared with the live site.
    #
    # user.getTopAlbums / getTopArtists return per-album and per-artist
    # PLAYCOUNTS for a period in ONE call -- which is exactly the shape the
    # Wrapped's two charts need. The catch is that `period` takes only preset
    # spans (7day, 1month, 3month, 6month, 12month, overall), NOT the arbitrary
    # from/to that getRecentTracks accepts, so the window would be Last.fm's
    # "6month" rather than our stated June -> December.
    #
    # So this prints the figures BOTH ways for the same account: the preset
    # periods, and what the paged route would cost. The comparison is the
    # result -- a preset that is close enough trades about four weeks at the
    # start of the window for a 75x cheaper backfill, and that is a decision
    # somebody has to make with both numbers in front of them.
    print("=== 5. is there a one-call route? (getTopAlbums / getTopArtists) ===")
    for method, key, label in (
        ("user.getTopArtists", "topartists", "artists"),
        ("user.getTopAlbums", "topalbums", "albums"),
    ):
        for period in ("6month", "12month"):
            payload, err, status = ask({
                "method": method, "user": user, "period": period, "limit": 8,
            })
            if payload is None:
                print(f"  {label} {period}: call failed (error={err} status={status}) -- unread")
                continue
            block = payload.get(key) or {}
            items = block.get("artist") if label == "artists" else block.get("album")
            items = items if isinstance(items, list) else ([items] if items else [])
            attr = block.get("@attr") or {}
            print(f"  {label} {period}: {attr.get('total', '?')} distinct, top {len(items)} shown")
            if items:
                print(f"    fields: {sorted(items[0].keys())}")
            for it in items:
                nm = it.get("name", "?")
                art = ((it.get("artist") or {}).get("name") or "") if label == "albums" else ""
                low = (nm + " " + art).lower()
                shown = f"{art} - {nm}" if art else nm
                if not any(o in low for o in OURS):
                    shown = "(not one of ours -- name withheld)"
                print(f"    {it.get('playcount', '?'):>8}  {shown}")
            print()
    print("  WHAT TO COMPARE. If a preset period's figures line up with the")
    print("  windowed ones above, the Wrapped costs 2 calls per fan instead of")
    print("  hundreds of pages. If they do not, the paged route is the only one")
    print("  that can honour a stated June -> December span.")
    print("  NOTE: a preset period is relative to TODAY and keeps moving, so a")
    print("  figure taken from it is not reproducible after the fact -- which is")
    print("  its own reason to store whatever it returns rather than re-asking.")
    print()

    # ── 6. THE EXACT-WINDOW ROUTE ────────────────────────────────────────
    # getTopAlbums is cheap but its `period` is relative to TODAY, and this
    # repo has already decided that each fan's window starts at the day THEY
    # linked -- "their earlier plays are not ours to count". A preset period
    # would hand a November joiner five months of pre-link listening.
    #
    # user.getWeeklyAlbumChart / getWeeklyArtistChart take `from` and `to`.
    # They are documented around Last.fm's weekly chart boundaries, so the
    # question is whether they honour an ARBITRARY range -- a six-month span
    # is not a week, and an API that silently snaps to its own chart week, or
    # returns only the most recent one, would look exactly like a correct
    # answer while describing a different span.
    #
    # So the span is asked for three ways and the COMPARISON is the result:
    # one month, six months, and a deliberately absurd single day. A real
    # range-honouring endpoint gives three clearly different totals; one that
    # snaps or ignores the range gives the same figure three times.
    print("=== 6. does getWeeklyAlbumChart honour an ARBITRARY range? =========")
    now = datetime.now(timezone.utc)
    spans = (
        ("one day",     now - timedelta(days=1),   now),
        ("one month",   now - timedelta(days=31),  now),
        ("six months",  now - timedelta(days=183), now),
    )
    seen = {}
    for label, a, b in spans:
        payload, err, status = ask({
            "method": "user.getWeeklyAlbumChart", "user": user,
            "from": int(a.timestamp()), "to": int(b.timestamp()),
        })
        if payload is None:
            print(f"  {label}: call failed (error={err} status={status}) -- unread")
            continue
        block = payload.get("weeklyalbumchart") or {}
        items = block.get("album")
        items = items if isinstance(items, list) else ([items] if items else [])
        total = 0
        for it in items:
            try:
                total += int((it.get("playcount") or 0))
            except (TypeError, ValueError):
                pass
        attr = block.get("@attr") or {}
        seen[label] = (len(items), total)
        print(f"  {label}: {len(items)} albums, {total} plays")
        print(f"    @attr echoed back: { {k: attr[k] for k in sorted(attr)} }")
        if items:
            print(f"    fields: {sorted(items[0].keys())}")
            top = items[0]
            nm = top.get("name", "?")
            art = ((top.get("artist") or {}).get("#text") or (top.get("artist") or {}).get("name") or "")
            low = (str(nm) + " " + str(art)).lower()
            shown = f"{art} - {nm}" if any(o in low for o in OURS) else "(not one of ours -- withheld)"
            print(f"    heaviest in span: {top.get('playcount', '?')}  {shown}")
    print()
    if len(seen) == 3:
        totals = [seen[k][1] for k in ("one day", "one month", "six months")]
        if totals[0] < totals[1] < totals[2]:
            print("  RANGE HONOURED: the three spans give three increasing totals, so")
            print("  an arbitrary from/to really is filtering. This is the route that")
            print("  can give EACH FAN their own link-date window in ONE call.")
        elif len(set(totals)) == 1:
            print("  RANGE IGNORED: all three spans returned the identical total, so")
            print("  the endpoint is not filtering on from/to at all. Do NOT build on")
            print("  it -- the figures would look right and describe another span.")
        else:
            print(f"  AMBIGUOUS: totals {totals} are neither increasing nor identical.")
            print("  Something is filtering, but not plainly by the range asked for.")
            print("  Settle it before building -- a partly-honoured range is the worst")
            print("  of the three, because it is the one that looks correct.")
    else:
        print("  not all three spans were read, so the comparison that settles this")
        print("  was not made. NO VERDICT.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
