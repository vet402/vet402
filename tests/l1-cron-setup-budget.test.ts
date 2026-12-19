// ============================================================
// L1 cron の壁時計・準備後の購入デッドライン（2026-12-19・504 対策）。
// Run: env -u DATABASE_URL npx tsx --test tests/l1-cron-setup-budget.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  L1_BATCH_BUDGET_MS,
  l1ConservativeWorstPurchaseMs,
  l1CronWallRemainingMs,
  l1PurchaseDeadlineMs,
  l1ShouldSkipOptionalSetup,
  worstCasePurchaseMs,
} from "@/lib/observatory/l1-runner";
import {
  L1_CELO_PAID_TIMEOUT_MS,
  L1_CRON_MAX_DURATION_MS,
  L1_REQUEST_TIMEOUT_MS,
  L1_XRPL_PAID_TIMEOUT_MS,
} from "@/lib/observatory/l1-timing";

test("cron の残りは 0 未満にならない", () => {
  assert.equal(l1CronWallRemainingMs(0, L1_CRON_MAX_DURATION_MS, L1_CRON_MAX_DURATION_MS), 0);
  assert.equal(l1CronWallRemainingMs(0, 50_000, L1_CRON_MAX_DURATION_MS), L1_CRON_MAX_DURATION_MS - 50_000);
});

test("準備後の購入デッドラインは batch 上限と cron 残りの小さい方から最悪 1 件を引く", () => {
  const worst = l1ConservativeWorstPurchaseMs(L1_REQUEST_TIMEOUT_MS, L1_CELO_PAID_TIMEOUT_MS, L1_XRPL_PAID_TIMEOUT_MS);
  assert.equal(worst, worstCasePurchaseMs(L1_REQUEST_TIMEOUT_MS, L1_CELO_PAID_TIMEOUT_MS));
  const atStart = l1PurchaseDeadlineMs({
    runStartedAtMs: 1_000,
    nowMs: 1_000,
    cronMaxMs: L1_CRON_MAX_DURATION_MS,
    batchBudgetMs: L1_BATCH_BUDGET_MS,
    conservativeWorstMs: worst,
  });
  assert.equal(atStart, L1_BATCH_BUDGET_MS);
  const lateSetup = l1PurchaseDeadlineMs({
    runStartedAtMs: 0,
    nowMs: 100_000,
    cronMaxMs: L1_CRON_MAX_DURATION_MS,
    batchBudgetMs: L1_BATCH_BUDGET_MS,
    conservativeWorstMs: worst,
  });
  assert.equal(lateSetup, L1_CRON_MAX_DURATION_MS - 100_000 - worst);
});

test("cron 残りが最悪 1 件以下なら任意の準備をスキップする", () => {
  const worst = l1ConservativeWorstPurchaseMs(L1_REQUEST_TIMEOUT_MS, L1_CELO_PAID_TIMEOUT_MS, L1_XRPL_PAID_TIMEOUT_MS);
  const skipAt = L1_CRON_MAX_DURATION_MS - worst;
  assert.equal(
    l1ShouldSkipOptionalSetup({ runStartedAtMs: 0, nowMs: skipAt, cronMaxMs: L1_CRON_MAX_DURATION_MS, conservativeWorstMs: worst }),
    true,
  );
  assert.equal(
    l1ShouldSkipOptionalSetup({
      runStartedAtMs: 0,
      nowMs: skipAt - 1,
      cronMaxMs: L1_CRON_MAX_DURATION_MS,
      conservativeWorstMs: worst,
    }),
    false,
  );
});

test("index402TargetsSql は eligible_hosts の CTE を使う（相関副問い合わせを避ける）", async () => {
  const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const dialect = new PgDialect();
  const b = l1TargetsSqlBuilders({
    limit: 1,
    laneExclusions: [],
    firstPurchasesSelectable: true,
    censusFirstSelectable: true,
  });
  const indexSql = dialect.sqlToQuery(b.index402TargetsSql(5)).sql.replace(/\s+/g, " ");
  assert.match(indexSql, /index402_eligible_hosts/);
  assert.match(indexSql, /index402_listing_counts/);
  assert.doesNotMatch(indexSql, /SELECT count\(\*\)::int FROM x402_endpoints i402.*= e\./);
});

test("l1-purchase の maxDuration と購入上限の積は cron 上限の内側", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-purchase/route.ts"), "utf8");
  const declared = /export const maxDuration = (\d+)/.exec(route);
  assert.ok(declared);
  assert.equal(Number(declared[1]) * 1_000, L1_CRON_MAX_DURATION_MS);
  const worst = l1ConservativeWorstPurchaseMs(L1_REQUEST_TIMEOUT_MS, L1_CELO_PAID_TIMEOUT_MS, L1_XRPL_PAID_TIMEOUT_MS);
  assert.ok(L1_BATCH_BUDGET_MS + worst <= L1_CRON_MAX_DURATION_MS);
});