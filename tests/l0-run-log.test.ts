// 2026-11-30 (TEN_OUT_OF_TEN A-L1 R1): each L0 run leaves one countable log line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { l0RunLogDetail } from "@/lib/observatory/l0-coverage7d";

const summary = {
  probed: 812,
  pass: 500,
  fail: 200,
  unverified: 112,
  skippedRecent: 3,
  skippedBusy: 1,
  priorityAbandoned: 0,
  normalAbandoned: 9,
  itemErrors: 2,
  capped: [] as string[],
};

test("l0RunLogDetail is one line of key=value counts and nothing else", () => {
  const line = l0RunLogDetail({ tier: "coverage", limit: 4500, durationMs: 271_034.6, summary });
  assert.equal(
    line,
    "tier=coverage limit=4500 durationMs=271035 probed=812 pass=500 fail=200 unverified=112 skippedRecent=3 skippedBusy=1 priorityAbandoned=0 normalAbandoned=9 itemErrors=2 capped=none",
  );
  assert.ok(!line.includes("\n"));
  assert.ok(!/https?:/.test(line));
});

test("capped stages are listed, negative durations clamp to 0", () => {
  const line = l0RunLogDetail({ tier: "c2", limit: 1500, durationMs: -5, summary: { ...summary, capped: ["priority_select", "candidate_select"] } });
  assert.match(line, /durationMs=0 /);
  assert.match(line, /capped=priority_select,candidate_select$/);
});

test("both L0 cron routes log the run", () => {
  for (const path of ["src/app/api/cron/l0-coverage/route.ts", "src/app/api/cron/l0-probe/route.ts"]) {
    const src = readFileSync(path, "utf8");
    assert.match(src, /logServerInfoSafe\(\s*"cron\.l0-run",\s*l0RunLogDetail\(/, path);
  }
});
