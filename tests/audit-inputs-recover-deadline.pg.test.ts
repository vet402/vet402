import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("recover-late deadline (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const CHAIN = "eip155:8453";
  const PAY_TO = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
  const PAYER = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";

  async function seedBaseRecoverRow() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases CASCADE`);
    const endpointId = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id: endpointId,
      resourceKey: `GET https://audit-recover.example/r`,
      resourceUrl: "https://audit-recover.example/r",
      method: "GET",
      payTo: PAY_TO,
      network: CHAIN,
      status: "active",
      lastSeenAt: new Date(),
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settle_failed",
      network: CHAIN,
      payTo: PAY_TO,
      payer: PAYER,
      amountUnits: "1000",
      spentUnits: "1000",
      txHash: null,
      authNonce: `0x${"ab".repeat(32)}`,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      l2Schema: "no_declaration",
      attemptedAt: new Date(Date.now() - 7 * 24 * 3600 * 1000),
      rawResponseMeta: { phase: "paid" },
    });
  }

  test("締切を過ぎた回は Base の直読みを走らせない", async () => {
    const { recoverLateSettlements } = await import("@/lib/settlements/recover-late");
    await seedBaseRecoverRow();
    let baseCalls = 0;
    await recoverLateSettlements({
      lanes: ["base"],
      readTransfers: async () => {
        baseCalls++;
        return [];
      },
      deadlineAt: Date.now() - 1,
    });
    assert.equal(baseCalls, 0);
  });

  test("締切に余裕がある回は Base の直読みが呼ばれる", async () => {
    const { recoverLateSettlements } = await import("@/lib/settlements/recover-late");
    await seedBaseRecoverRow();
    let baseCalls = 0;
    await recoverLateSettlements({
      lanes: ["base"],
      readTransfers: async () => {
        baseCalls++;
        return [];
      },
      deadlineAt: Date.now() + 120_000,
    });
    assert.ok(baseCalls >= 1);
  });

  test("締切を過ぎた回は Celo の直読みを走らせない（late-settlement-celo と同じ）", async () => {
    const { recoverLateSettlements } = await import("@/lib/settlements/recover-late");
    let celoCalls = 0;
    const result = await recoverLateSettlements({
      lanes: ["base", "celo"],
      readTransfers: async (req) => {
        if (req.network === "eip155:42220") celoCalls++;
        return [];
      },
      readNonces: async () => [],
      deadlineAt: Date.now() - 1,
    });
    assert.equal(celoCalls, 0);
    assert.equal(result.chainRowsReadCelo, 0);
  });
}