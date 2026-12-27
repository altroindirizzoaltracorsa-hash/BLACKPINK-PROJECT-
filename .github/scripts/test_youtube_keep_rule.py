#!/usr/bin/env python3
"""The keep rule: once a video is tracked, it is never abandoned.

REPORTED 2026-12-27: JISOO's ADDICTED and its dance performance video had
vanished from the board. Both were in youtube_videos with the right kind, and
both had simply stopped being read -- ADDICTED's last reading was 28 November,
29 days after release.

The catalog keeps a video when `views >= min OR published within fresh_days`,
so anything under the 50M floor is tracked for its first 30 days and then
dropped. The board drops it 7 days later as stale and nothing reports it.

Its own file, separate from test_snapshot_youtube.py, because THAT HARNESS IS
RED (it drives a second reading 23.5h on and the script declines to re-read
under 26h) and has been before this change -- verified by stashing. A new
check added inside a suite that dies before reaching it asserts nothing, which
is the failure this repo keeps recording.
"""
import os
import sys
import types
import json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# snapshot_youtube imports httpx at module load and reads env at import time.
httpx_stub = types.ModuleType("httpx")
httpx_stub.get = lambda *a, **k: None
httpx_stub.request = lambda *a, **k: None
sys.modules["httpx"] = httpx_stub
os.environ.update({"ADMIN_KEY": "k", "MIN_VIEWS": "50000000", "FRESH_DAYS": "30"})

import snapshot_youtube as S  # noqa: E402

FAILS = []


def check(cond, msg, got=""):
    print(("ok   " if cond else "FAIL ") + msg + ("" if cond else f"  -> {got}"))
    if not cond:
        FAILS.append(msg)


from datetime import datetime, timezone, timedelta  # noqa: E402

now = datetime.now(timezone.utc)
def ago(days):
    return (now - timedelta(days=days)).isoformat().replace("+00:00", "Z")


BIG = {"id": "big", "title": "APT.", "kind": "mv", "views": 2_800_000_000,
       "publishedAt": ago(800)}
# The reported case, to the figures: under the floor, past the fresh window,
# already in youtube_videos.
ADDICTED = {"id": "add", "title": "JISOO - ADDICTED (Official MV)", "kind": "mv",
            "views": 37_639_037, "publishedAt": ago(58)}
ADD_PERF = {"id": "adp", "title": "JISOO - 'ADDICTED' DANCE PERFORMANCE VIDEO",
            "kind": "performance", "views": 13_685_162, "publishedAt": ago(45)}
# Under the floor and brand new: kept by the fresh window, as before.
NEW = {"id": "new", "title": "a brand new single", "kind": "mv",
       "views": 1_000_000, "publishedAt": ago(3)}
# Under the floor, old, and never recorded: still NOT kept. Lowering the floor
# is a separate decision and this rule must not quietly make it.
STRANGER = {"id": "str", "title": "JISOO - Your Love Special Video",
            "kind": "other", "views": 28_000_000, "publishedAt": ago(400)}

ALL = [BIG, ADDICTED, ADD_PERF, NEW, STRANGER]
ids = lambda rows: sorted(v["id"] for v in rows)

# 1. THE BUG. With nothing tracked, the two ADDICTED videos fall out -- which
# is exactly what production was doing every day.
check(ids(S.keep_videos(ALL, set())) == ["big", "new"],
      "with nothing tracked, an old sub-floor video is dropped (the reported bug)",
      ids(S.keep_videos(ALL, set())))

# 2. THE FIX. Tracked, so kept, however far under the floor.
kept = ids(S.keep_videos(ALL, {"add", "adp"}))
check(kept == ["add", "adp", "big", "new"], "a tracked video is kept below the floor", kept)

# 3. AND THE FLOOR STILL GOVERNS WHAT IS NEW. A video nobody ever recorded does
# not walk in because this rule exists -- otherwise "once tracked" quietly
# becomes "no floor at all", which is a different decision with a real cost.
check("str" not in kept, "an untracked sub-floor video is still not admitted", kept)

# 4. The fresh window is untouched: a new release under the floor is kept on
# its own merits, not because it happens to be tracked already.
check("new" in ids(S.keep_videos([NEW], set())), "a fresh sub-floor release is still kept")

# 5. A MISSING publishedAt MUST NOT COUNT AS FRESH. YouTube omits it rarely,
# and reading absence as "published just now" would hold every stranger in the
# catalogue for ever -- the quiet version of removing the floor.
no_date = {"id": "nod", "title": "no date", "kind": "mv", "views": 1_000, "publishedAt": None}
check(ids(S.keep_videos([no_date], set())) == [],
      "a video with no publish date is not treated as fresh",
      ids(S.keep_videos([no_date], set())))

# 6. A MALFORMED publishedAt likewise, rather than throwing and taking the
# whole snapshot down with it.
bad = {"id": "bad", "title": "bad date", "kind": "mv", "views": 1_000, "publishedAt": "yesterday"}
try:
    out = ids(S.keep_videos([bad], set()))
    check(out == [], "a malformed publish date is not fresh and does not throw", out)
except Exception as e:  # noqa: BLE001
    check(False, "a malformed publish date is not fresh and does not throw", repr(e))

# 7. Views missing reads as 0, not as "keep": a stats call that came back
# without statistics must not admit the whole catalogue.
noview = {"id": "nov", "title": "no views", "kind": "mv", "views": None,
          "publishedAt": ago(400)}
check(ids(S.keep_videos([noview], set())) == [],
      "a video with no view count is not kept")

print("\n" + (f"FAILURES: {len(FAILS)}" if FAILS else "All correct."))
sys.exit(1 if FAILS else 0)
