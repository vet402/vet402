// 2026-12-12: the overview first-call panel was gated on trust_events.
// A keyed decision draws monthly quota through consumeRateLimit (owner_usage)
// and does not insert trust_events. The panel follows that quota count.
// The leaderboard empty state must name the rows fetchLeaderboard actually returns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { consumeRateLimit } from "@/lib/api/rate-limit";
import { isProduction } from "@/lib/config/env";
import { dashboardCallSurface } from "@/lib/dashboard/call-surface";
import { getDb } from "@/lib/db/client";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("one keyed quota draw selects live usage without a database", async () => {
  assert.equal(getDb(), null, "this test must not open a database");
  assert.equal(isProduction(), false, "the no-database quota path is the in-memory counter");
  assert.equal(dashboardCallSurface({ monthlyQuotaUsed: 0, recordedQuota: 0 }), "first-call");
  const id = `eval1211-${process.pid}-${Date.now()}`;
  const drawn = await consumeRateLimit(id, "free", 1);
  assert.equal(drawn.allowed, true);
  assert.equal(drawn.usage, 1);
  assert.equal(
    dashboardCallSurface({ monthlyQuotaUsed: drawn.usage, recordedQuota: drawn.usage }),
    "live-usage",
  );
});

test("dashboard overview switches on the quota count, not trust_events", () => {
  const page = read("src/app/dashboard/page.tsx");
  assert.match(page, /dashboardCallSurface\(/);
  assert.match(page, /monthlyQuotaUsed: data\.usage\.count/);
  assert.doesNotMatch(page, /totalQueries === 0/);
  assert.doesNotMatch(page, /replaced by your live usage/);
  assert.match(page, /surface === "first-call"/);
  assert.match(page, /surface === "live-usage"/);
  assert.match(page, /draws one unit/);
  assert.match(page, /A keyed decision is not in this count/);
  assert.doesNotMatch(page, /All-time API queries/);
  const decision = read("src/app/api/v1/resources/[resourceId]/decision/route.ts");
  assert.match(decision, /authorizeDecisionRequest\(request\)/);
  const data = read("src/lib/dashboard/data.ts");
  assert.match(data, /from\(ownerUsage\)/);
  assert.match(data, /count: usage/);
});

test("leaderboard empty copy names the rows the query actually returns", () => {
  const query = read("src/lib/db/leaderboard.ts");
  const page = read("src/app/leaderboard/page.tsx");
  assert.match(query, /payee_score/);
  assert.match(query, /l1_delivered/);
  assert.match(query, /LEADERBOARD_WINDOW_DAYS/);
  assert.match(page, /LEADERBOARD_WINDOW_DAYS/);
  assert.match(page, /No verdicts are in the current window yet/);
  assert.match(page, /never be padded with fabricated agents/);
  assert.match(page, /score lookup/);
  assert.match(page, /operator benchmark/);
  assert.match(page, /keyed decision does not add a row/);
  assert.match(page, /Payee scores/);
  assert.match(page, /delivered benchmark set/);
  assert.doesNotMatch(page, /keyed calls happen/);
  assert.doesNotMatch(page, /real keyed calls/);
});
