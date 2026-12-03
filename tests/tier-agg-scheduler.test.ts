import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tierAggSchedulerEnabled } from "@/lib/observatory/tier-agg-scheduler";
import { aggTierConfig } from "@/lib/observatory/agg-tier-config";

test("tierAggSchedulerEnabled and aggTierConfig are the budget sources", () => {
  assert.equal(tierAggSchedulerEnabled({}), false);
  assert.equal(tierAggSchedulerEnabled({ L1_AGG_SCHEDULER: "0" }), false);
  assert.equal(tierAggSchedulerEnabled({ L1_AGG_SCHEDULER: "1" }), true);
  const c = aggTierConfig({
    L1_AGG_DAILY_CAP_USDC: "2",
    L1_AGG_MAX_PRICE_PER_CALL_USDC: "0.1",
    L1_AGG_TARGET_INTERVAL_H: "24",
    AGG_TIER_TOP_N: "3",
  });
  assert.equal(c.dailyCapUsdc, 2);
  assert.equal(c.topN, 3);
});

test("flag off in env plans nothing via runL1Batch (no duplicate planner in cron)", () => {
  const route = readFileSync("src/app/api/cron/l1-purchase/route.ts", "utf8");
  assert.equal(route.includes("planTierAggPurchases"), false);
  assert.equal(route.includes("tierAggSchedulerEnabled"), false);
  const runner = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.ok(runner.includes("tierAggActive("));
  assert.ok(runner.includes("TIER_AGG_SELECTION"));
  assert.equal(runner.includes("tier_agg_lane_cap"), true);
  assert.equal(runner.includes("planTierAggPurchases"), false, "production path must not use a second planner");
});

test("with the scheduler flag off or settings at 0, tier_agg does not add candidates", () => {
  const runner = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.match(runner, /const tierAggConfig = onlyEndpointId \? null : tierAggActive\(\)/);
  assert.match(runner, /if \(tierAggConfig\) \{/);
  assert.doesNotMatch(runner, /tierAggActive\(\)[\s\S]{0,40}tierAggHead = rowsOf/);
});