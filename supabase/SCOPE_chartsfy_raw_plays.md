# SCOPE — persisting raw Chartsfy plays

**Status: BUILT 2026-12-28.** `supabase/chartsfy_scrobbles.sql` +
`storeChartsfyRawPlays()` in `api/cron-scrobbles.js`, test
`test_chartsfy_raw_store.mjs`. Decision 3 went with option (b), the ordinal.
This file is kept as the reasoning behind the shape, not as an open question.

**Deadline: live before 1 January 2027, or 2027 has the hole 2026 has.**

## The problem, in one paragraph

`countCfyByTrack` in `api/cron-scrobbles.js` increments one counter per `TRACKS`
id and **discards the play**. `cfyTrackIdFor` returns null for anything not in
that list and the tally loop does `if (!id) continue`. So a Chartsfy fan's Pink
Venom play, album cut or member credit is read, unmatched and thrown away.
`extension_scrobbles` is the only raw-play table in the project and only
`api/ingest-scrobble.js` writes it. **An artist or album chart for a Chartsfy
fan therefore has no source**, and no backfill can repair it — Chartsfy's import
measured about five days deep, so every play before such a table exists is gone.

What it buys: 2027 artist and album charts for Chartsfy fans instead of nothing.
Nothing else. It does not recover 2026 and it does not improve any campaign
figure, which are already exact.

## The seven decisions

### 1. Resolve at READ time, not write time

**Recommendation: store the raw strings. Do not store a resolved `track_id` as
the only identity.**

This project has already got this wrong once, expensively.
`api/ingest-scrobble.js` decides a `track_id` **at ingest**, so every extension
play that arrived before a song had a matcher entry was filed under the generic
`solo_<member>` bucket. When four targets were promoted on 2026-12-16 that came
to **10,962 plays across four songs** needing a one-off `UPDATE`, and CLAUDE.md
now carries "run the preview the day the matcher entry lands" as a standing step
*because* of it.

Storing `artist`, `track`, `played_at` as given means a later `also:` entry, a
casing fix or a new release repairs history for free. The cost is doing the
title join whenever a chart is drawn — acceptable, since these charts are drawn
once a year.

A resolved id may be stored **as a recomputable cache column**, never as the
row's only identity, and it must be nullable: an untracked play is the whole
point of the table.

### 2. Store BEFORE the dedup

**Recommendation: insert what Chartsfy returned; dedup at read time.**

`dropExtensionTwins()` runs before the tally today, deliberately — the comment
at `cron-scrobbles.js:1414` explains the lag works in our favour, because
Chartsfy is ~33 minutes behind and the dedup looks backwards at a settled side.
That is right for counting.

It is wrong for a raw store. The tolerance is **knowingly** imperfect: measured
2026-12-27 under the skipper, 15s matches 30 of 33 twins and the tail runs
between 45s and 90s, so ~9% of duplicates survive. Baking today's tolerance into
permanent rows makes that unfixable; storing raw keeps it a read-time question
that a better tolerance can revisit.

Trade-off to accept explicitly: a combined chart must then dedup across the two
sources at read time, and it will be reading a denser candidate pool than the
probe measures (see decision 4).

### 3. Idempotence needs its own key — `seen` CANNOT serve, and there is a real tension here

**This is the decision with no clean answer. It should be settled before any
insert, not after.**

`CFY_OVERLAP_MS` is **3 hours**, so every run deliberately re-reads three hours
behind its watermark. Rows will be offered to the table repeatedly.

The counting path handles this with `seen`, a map of `${iso}|${trackId}` → **a
count**. Two properties make it useless for a raw table:

- It is keyed on the **resolved track id**, and the loop skips plays with no id.
  **Untracked plays get no dedup key at all** — precisely the population this
  table exists to hold.
- It is pruned at `floorMs` (`CFY_MAX_LOOKBACK_H` = 50h), so it is a short-term
  window, not a permanent ledger.

So the table needs its own constraint. And the obvious one is not safe. The
`seen` map holds a **count** rather than testing existence for a documented
reason (`cron-scrobbles.js:1451`): the first version deduped on existence and
"silently threw away a real play whenever two shared a timestamp and a track.
Not hypothetical: Last.fm stamps are second-granular, an import or a re-scrobble
can put two on the same second, and the §7 fixture feeds exactly that."
(`test_chartsfy_cron.mjs` §7 — not `test_chartsfy_dedup.mjs` §7, which is about
untracked and malformed plays.)

A `unique (app_user_id, chartsfy_username, played_at, artist, track)` with
`on conflict do nothing` reproduces that exact bug permanently: two genuine
plays in the same second collapse to one.

Three ways out, to be chosen deliberately:

- **(a) Accept the collapse.** Simple, and loses real plays at a rate nobody has
  measured. Not recommended without measuring it first — the §7 fixture exists
  because it is not rare.
- **(b) Add a per-(timestamp, track) ordinal column** and make it part of the
  key. Correct, and requires the writer to count occurrences within the batch
  exactly as the tally loop already does — so the logic exists and can be
  mirrored.
- **(c) No unique constraint; dedup the batch against what is already stored for
  the overlap span** before inserting. Closest to how `seen` works today, and
  puts correctness in application code rather than in the schema.

**(b) is the recommendation**, because it keeps the guarantee in Postgres where
a future writer cannot forget it.

### 4. One table or two

**Recommendation: a separate `chartsfy_scrobbles` table.**

`extension_scrobbles` has nearly the right shape — `app_user_id`, `artist`,
`title`, `spotify_account`, `listened_at`, `created_at` — but `track_id` is
**`text not null`**, and decision 1 requires it nullable. Relaxing that touches
the one raw-play path that is proven and carrying 246,359 rows.

A separate table also keeps the two sources' different identity columns honest:
the extension knows a `spotify_account`, Chartsfy knows a `chartsfy_username`,
and CLAUDE.md records that **no column joins them and only the fan knows** which
feeds which. One table with a `source` column would invite a query that pretends
otherwise.

Cost: a combined chart is a union of two queries rather than one.

### 5. Volume and cost — not a constraint

| | |
|---|---|
| owner's test account | 223 plays / 24h |
| linked Chartsfy accounts | 8 |
| of those, returning 0 plays in the post-flip windows | 5 (plus `yana` at 1) |
| `extension_scrobbles` today | 246,359 rows since 2026-08-09 (~2,000/day) |

Realistically low hundreds of rows a day, against an existing table carrying ten
times that. The rows are five short columns. Supabase's free tier is not in
play, and CLAUDE.md already records storage at **0.001%** of the Upstash
allowance for the Redis side. **Volume is not a reason to decline this.**

### 6. RLS and the `service_role` grant — copy `extension_scrobbles.sql` exactly

Not a detail: `chartsfy_tokens.sql` configured RLS exactly as intended and
**never granted `service_role`**, which bypasses RLS but **not table grants**.
The whole read path would have been refused by Postgres on a table that looked
correctly locked down, and it would have worked or not depending on the project.

`supabase/extension_scrobbles.sql` lines 38–71 is the model and carries the
reasoning: the re-runnable `drop policy` / `create policy` pair inside one
transaction (plain `create policy` has no `IF NOT EXISTS`, so a second apply
stops there and **the grants below it never run**), then explicit grants.

`test_sql_grants.mjs` already exists and caught the `chartsfy_tokens` miss.
It must cover the new table before the migration is applied.

### 7. The privacy surface changes, and the rule has to move with it

The repository is **public**, so Actions logs are public. Today every probe
reading fan data prints **aggregates only** — counts, percentages,
second-offsets — and `/api/chartsfy-auth?overlap=1&titles=1`, which prints a
fan's actual listening, sits behind its own flag for that reason.

Counters are aggregates. A raw-play table is a per-fan listening log at rest.
Before it exists, write down what any future probe may print from it — the
default being counts and dates, never a title joined to a fan — and extend the
existing admin gate rather than adding a new read path.

## What this does NOT do

- **No 2026 recovery.** Chartsfy's import is ~5 days deep.
- **No change to any campaign figure.** Those come from the 24 `TRACKS` counters
  and are already exact.
- **No help for the Last.fm ↔ extension double count**, which is dormant and
  unfixed; `dropExtensionTwins()` covers Chartsfy ↔ extension only. Buying
  Last.fm Pro wakes it.

## Open question for the owner

Decision 3 is the only one that cannot be settled from the code. (b) costs a
little writer complexity and keeps the guarantee in the schema; (a) is simplest
and loses an unmeasured number of real plays. Everything else above has a
recommendation that follows from evidence already in the repository.
