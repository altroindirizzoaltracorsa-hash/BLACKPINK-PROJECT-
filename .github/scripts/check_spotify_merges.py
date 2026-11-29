"""
Which different-recording variants has Spotify MERGED into their original?

Read-only. Answers, in one run, the question the scrobbler's exclusion rule
depends on: "don't count the remixes or live versions unless they are merged by
spotify itself" (2026-11-29). Spotify decides, not our taste — and this is how
that decision is read.

HOW A MERGE LOOKS: after Spotify folds versions into the original, EVERY track
id in the group returns the identical play_count. That is what collapse_merged()
in fetch_artist_streams.py detects for the catalog total, and what `merged_with`
records on the group side. Distinct counts mean distinct recordings.

WHY A SCRIPT AND NOT A MEMORY: a merge is a dated fact. Spotify both merges and
re-splits, and the Power Trip comment went wrong precisely because a probe taken
hours after a release was inherited as if permanent. Re-run this rather than
trust a previous answer.

  Variants are grouped by the title with BOTH a bracketed segment and a
  ' - suffix' removed. Grouping by trackKey() alone — which keeps the suffix's
  letters, so 'ddududduduremix' != 'ddududdudu' — finds NOTHING and reports a
  false all-clear. That mistake was made and caught while writing this.

Usage:  python .github/scripts/check_spotify_merges.py
Env:    none. Needs network for spotifyscraper.
"""
import re
import sys

from spotify_scraper import SpotifyClient

CRON = "api/cron-scrobbles.js"
FETCH = ".github/scripts/fetch_artist_streams.py"

# Mirrors DIFFERENT_RECORDING in api/cron-scrobbles.js.
MARK = re.compile(
    r"\b(remix(?:es|ed)?|live|ver|version|instrumental|acoustic|karaoke|"
    r"a\s*cappella|demo|reprise|sped\s*up|slowed|music\s*video|"
    r"performance\s*video|dance\s*practice|mv)\b",
    re.I,
)
# Live recordings whose title carries NO marker word — a known blind spot of
# marker matching, listed so the report can say so out loud rather than imply
# the marker list is complete.
TOUR_HINT = re.compile(r"\b(arena tour|tokyo dome|world tour|in your area|the show|concert)\b", re.I)


def norm(s):
    s = (s or "").lower()
    s = re.sub(r"\(.*?\)|\[.*?\]", "", s)
    return re.sub(r"[^a-z0-9]", "", s)


def base(s):
    """Title with a bracketed segment AND a ' - suffix' removed."""
    return norm(re.split(r"\s+[-–—]\s+", s, 1)[0])


def campaign_songs():
    src = open(CRON, encoding="utf-8").read()
    i = src.index("const TRACKS")
    blk = src[i:src.index("\n];", i)]
    out = {}
    for m in re.finditer(
        r"\{\s*id:\s*'([^']+)'\s*,\s*artist:\s*'([^']*)'\s*,\s*track:\s*'([^']*)'", blk
    ):
        out[m.group(1)] = (m.group(2), m.group(3))
    if not out:
        print("::error::parsed no TRACKS from " + CRON + " — its shape changed; fix this script")
        sys.exit(1)
    return out


def tracked_spotify():
    py = open(FETCH, encoding="utf-8").read()
    pairs = re.findall(r'\("([^"]+)",\s*"([0-9A-Za-z]{22})"\)', py)
    if not pairs:
        print("::error::parsed no (name, id) pairs from " + FETCH + " — fix this script")
        sys.exit(1)
    return pairs


def main():
    camp = campaign_songs()
    spot = tracked_spotify()
    print(f"campaign songs: {len(camp)}   tracked Spotify tracks: {len(spot)}")

    bykey = {}
    for name, sid in spot:
        bykey.setdefault(base(name), []).append((name, sid))

    todo = {}          # campaign id -> [(name, id)]
    for cid, (artist, title) in camp.items():
        group = bykey.get(base(title), [])
        if any(MARK.search(n) or TOUR_HINT.search(n) for n in (n for n, _ in group)):
            todo[cid] = group

    if not todo:
        print("\nNo campaign song has a tracked variant. Nothing can be merged.")
        return

    ids = [sid for g in todo.values() for _, sid in g]
    ids = list(dict.fromkeys(ids))
    print(f"fetching {len(ids)} play counts…\n")
    # get_tracks returns BatchItem wrappers, NOT tracks: the id comes from
    # zipping with the input and the track is item.result behind item.ok.
    # Reaching for t.play_count directly raises AttributeError — which the
    # offline dry-run could not catch, because it stubbed the client out. That
    # is the limit of a stubbed rehearsal: it proves the parsing, never the API.
    counts, failed = {}, []
    with SpotifyClient() as client:
        for tid, item in zip(ids, client.get_tracks(ids)):
            if not getattr(item, "ok", False):
                failed.append((tid, getattr(item, "error", "unknown")))
                continue
            counts[tid] = item.result.play_count
    if failed:
        # Named, not swallowed: a variant we could not read is not a variant we
        # know is unmerged, and a missing count must not read as "distinct".
        print("COULD NOT READ, so merge state is UNKNOWN for these:")
        for tid, err in failed:
            print(f"  {tid}  {err}")
        print()

    any_merged = False
    for cid, group in todo.items():
        artist, title = camp[cid]
        print("=" * 72)
        print(f"{cid}  ({artist} — {title})")
        byval = {}
        for name, sid in group:
            pc = counts.get(sid)
            kind = "main" if not (MARK.search(name) or TOUR_HINT.search(name)) else "variant"
            flag = ""
            if kind == "variant" and not MARK.search(name) and TOUR_HINT.search(name):
                flag = "   <-- live recording with NO marker word (blind spot)"
            print(f"  {kind:<8} {pc:>14,}  {name}{flag}" if pc is not None
                  else f"  {kind:<8} {'(none)':>14}  {name}{flag}")
            if pc is not None:
                byval.setdefault(pc, []).append(name)
        merged = {v: ns for v, ns in byval.items() if len(ns) > 1}
        if merged:
            any_merged = True
            for v, ns in merged.items():
                print(f"\n  MERGED BY SPOTIFY at {v:,} — these count:")
                for n in ns:
                    print(f"      {n}")
            print("\n  Add the LAST.FM spelling of each to SPOTIFY_MERGED_VARIANTS in")
            print("  api/cron-scrobbles.js and _SPOTIFY_MERGED_VARIANTS in index.html")
            print("  (both, or the two matchers disagree). audit-track-spellings.yml")
            print("  prints the spellings fans actually scrobble.")
        else:
            print("\n  No two ids share a count -> nothing merged -> none of these count.")

    print("\n" + "=" * 72)
    if not any_merged:
        print("VERDICT: nothing merged. SPOTIFY_MERGED_VARIANTS should stay empty.")
    else:
        print("VERDICT: at least one merged group above — the exclusion must let it through.")
    print("This is a DATED fact. Spotify merges and re-splits; re-run, do not inherit.")
    print("A live recording whose title has no marker word (e.g. '- ARENA TOUR OSAKA')")
    print("is flagged above: marker matching does not catch those by construction.")


if __name__ == "__main__":
    main()
