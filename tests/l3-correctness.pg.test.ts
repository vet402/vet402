// Run: TEST_DATABASE_URL=... npx tsx --test tests/l3-correctness.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("l3 correctness cron (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.L3_CORRECTNESS_ENABLED = "1";

  test("writeL3CorrectnessMeta merges without dropping sibling keys", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { x402Endpoints, x402L1Purchases } = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { writeL3CorrectnessMeta } = await import("@/lib/observatory/l3/cron");

    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);

    const [ep] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: "https://l3.example/btc",
        resourceUrl: "https://l3.example/btc",
        status: "active",
        description: "BTC price",
      })
      .returning();

    const [pu] = await db
      .insert(x402L1Purchases)
      .values({
        endpointId: ep!.id,
        status: "settled",
        spentUnits: "1000",
        httpStatusPaid: 200,
        rawResponseMeta: {
          phase: "paid",
          bodyHead: '{"price":1}',
          answerCheck: { version: 2, outcome: "match" },
        },
        challenge402: { x402Version: 2, accepts: [] },
      })
      .returning();

    const payload = {
      version: 1,
      checkedAt: "2026-11-30T00:00:00.000Z",
      field: "crypto_price",
      result: "not_checked",
      reason: "sources_unavailable",
      observed: null,
      reference: null,
      diff: null,
      tolerance: null,
    };
    await writeL3CorrectnessMeta(db, pu!.id, payload);

    const raw = await db.execute(sql`
      SELECT raw_response_meta FROM x402_l1_purchases WHERE id = ${pu!.id}::uuid
    `);
    const rows = Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows;
    const meta = (rows[0] as { raw_response_meta: Record<string, unknown> }).raw_response_meta;
    assert.equal(meta.phase, "paid");
    assert.deepEqual((meta.answerCheck as Record<string, unknown>).outcome, "match");
    assert.equal((meta.l3Correctness as Record<string, unknown>).field, "crypto_price");
  });
}