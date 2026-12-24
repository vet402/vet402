# L0 throughput: what one run can do, and why coverage sits near 28% (2026-11-30)

Scope: TEN_OUT_OF_TEN A-L1 R1. Measure the cause before changing what is shown.
No schedule, limit or rule is changed by this note. Labels: [measured] was read at the
time given, [derived] is computed from code constants, [inference] is a reading of both.

## 1. Runs per day and job failures [measured]

Vercel request records for `/api/cron/l0-coverage` and `/api/cron/l0-probe`, 2026-11-23
to 2026-11-30 (`vercel logs requests --since 7d`, read 2026-11-30 00:35 UTC):

| route | caller | UTC times | runs in 7 days | HTTP 200 |
|---|---|---|---|---|
| l0-coverage | vercel-cron | 00:30 02:30 06:30 14:30 18:30 22:30 | 42 (+2 manual) | 44 of 44 |
| l0-probe (c1) | vercel-cron | 10:30 | 7 | 7 of 7 |
| l0-probe (c2) | launchd (`kizuna-c2-probe/1`) | 04:40 13:40 16:40 22:40 | 28 | 28 of 28 |

So 11 scheduled runs a day, and no run failed at the HTTP level. The response body holds
the per-run counts, and the body is not kept in the logs, so the per-run probed count,
pass/fail split and abandon count could not be read back. This change adds one log line
per run (`cron.l0-run`, see section 5) so the next version of this note can count them.

## 2. What a run can do [derived]

Constants in `src/lib/observatory/l0-coverage7d.ts`:

| constraint | value |
|---|---|
| function limit (`maxDuration`) | 300 s |
| lanes (`L0_CRON_CONCURRENCY`) | 40 |
| same registered domain | 1 at a time, 1 s between starts |
| one request, body included | 10.5 s, then abandoned (no row written) |
| one row's DB work (lease, select, insert, release) | 1.5 s budget |
| worst-case lane hold | 12 s |
| list size per run | 4,500 (c1, coverage), 1,500 (c2) |

Normal-lane window after the fixed stages: 240 s for a coverage run (candidate select budget
45 s), 155 s for a c1 or c2 run (drain 50 s, priority select 10 s, priority stage 55 s come
first; their candidate select budget stays 15 s). With every request holding its lane for
the full 12 s:

| run | slots per lane | starts per run |
|---|---|---|
| coverage | 20 | 800 |
| c1 / c2 | 12 | 480 |

Worst-case daily total: 6 x 800 + 5 x 480 = 7,200 starts, plus up to 50 priority probes
in each of the 5 full runs. The 4,500 list limit only binds when most requests answer fast.

## 3. What actually lands [measured]

`https://vet402.com/api/v1/observatory/state`, read 2026-11-30 00:36 UTC:

| field | value |
|---|---|
| active endpoints | 202,299 |
| latest L0 within 24 h | 7,153 |
| latest L0 within 1 to 7 days | 50,085 |
| measured in the last 7 days | 57,238 (28.3%) |
| never probed | 76,741 |
| latest L0 age, p50 / p90 | 245.9 h / 1,118 h |

## 4. Reading [inference]

- 7,153 endpoints in the last 24 h is about 650 per run over 11 runs. That is close to the
  worst-case bound of section 2 (7,680 a day), and far under the 4,500 list limit. The
  runs are bound by lane time, not by the list size: many requests hold a lane near the
  10.5 s limit (slow or silent endpoints), and the 300 s function ends before the list
  is used up.
- At about 8,200 distinct endpoints a day, one pass over 202,299 active endpoints takes
  about 25 days. A 30-minute cycle over everything would need about 9.7 million probes
  a day, over 1,000 times today's rate. No tuning of this job reaches that. This is why
  A-L1 R2 splits the work into tiers (`tier_agg` 30 min, `tier_active` 24 h,
  `tier_rest` 7 days) instead of speeding up one queue.
- Ways to raise the rate, each to be measured before it is adopted: a shorter request
  limit for endpoints that timed out last time, more lanes (watching outbound limits and
  DB connections), more runs a day, or a long-running worker outside the 300 s limit.

## 5. The new per-run line

Both routes now log, after a run returns:

```
[vouch] cron.l0-run: tier=coverage limit=4500 durationMs=... probed=... pass=... fail=... unverified=... skippedRecent=... skippedBusy=... priorityAbandoned=... normalAbandoned=... itemErrors=... capped=none
```

Counts only, no URL or endpoint id. To count a week:
`vercel logs runtime --since 7d --query 'cron.l0-run' --json`.

## Not measured here

- Per-run probed count, abandon rate and duration (until the log line has a week of data).
- Outbound rate limits hit at the seller side, and DB connection waits. The runner does not
  record them separately today.
