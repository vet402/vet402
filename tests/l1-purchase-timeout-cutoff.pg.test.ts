// ============================================================
// 時間予算で打ち切ったとき: 途中の in_flight は壊さず、窓内の二重購入を防ぐ。
// Run: TEST_DATABASE_URL=postgres:///vet402_test_l1_cutoff \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-purchase-timeout-cutoff.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 purchase timeout cutoff (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.OBSERVATORY_L1_ENABLED = "true";
  process.env.OBSERVATORY_WALLET_PRIVATE_KEY = "0x" + "11".repeat(32);

  test("購入デッドライン 0 では候補に触れず、既存 in_flight はそのまま", async () => {
    const { sql, eq } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { x402Endpoints, x402L1Purchases, x402L0Probes } = await import("@/lib/db/schema");
    const { runL1Batch, L1_BATCH_BUDGET_MS } = await import("@/lib/observatory/l1-runner");
    const { L1_CRON_MAX_DURATION_MS } = await import("@/lib/observatory/l1-timing");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_l0_probes, x402_endpoints CASCADE`);

    const [ep] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: "cutoff.example/path",
        resourceUrl: "https://cutoff.example/path",
        method: "GET",
        status: "active",
        network: "eip155:8453",
        priceAmount: "1000",
        priceAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: "0x" + "22".repeat(20),
        source: "cdp_bazaar",
        lastSeenAt: new Date(),
        rawAccepts: [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", payTo: "0x" + "22".repeat(20), amount: "1000" }],
      })
      .returning();

    await db.insert(x402L0Probes).values({ endpointId: ep!.id, method: "GET", verdict: "pass", probedAt: new Date() });

    const [inFlight] = await db
      .insert(x402L1Purchases)
      .values({
        endpointId: ep!.id,
        status: "in_flight",
        network: "eip155:8453",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: "0x" + "22".repeat(20),
        amountUnits: "1000",
        spentUnits: "0",
        payer: "0x" + "33".repeat(20),
        httpStatusPaid: null,
        payloadNonEmpty: false,
      })
      .returning();

    let tick = 0;
    const summary = await runL1Batch({
      limit: 5,
      now: () => {
        tick++;
        return tick === 1 ? 0 : L1_CRON_MAX_DURATION_MS;
      },
      batchBudgetMs: L1_BATCH_BUDGET_MS,
      fetchImpl: async () => {
        throw new Error("fetch must not run when purchase budget is zero");
      },
    });

    assert.equal(summary.stoppedForDeadline, true);
    assert.equal(summary.attempted, 0);

    const row = await db.select().from(x402L1Purchases).where(eq(x402L1Purchases.id, inFlight!.id)).limit(1);
    assert.equal(row[0]?.status, "in_flight");

    const attemptCount = await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases WHERE endpoint_id = ${ep!.id}::uuid`);
    const raw = Array.isArray(attemptCount) ? attemptCount[0] : (attemptCount as { rows?: Record<string, unknown>[] }).rows?.[0];
    assert.equal(Number(raw?.n), 1, "二重に購入行を書かない");
  });
}