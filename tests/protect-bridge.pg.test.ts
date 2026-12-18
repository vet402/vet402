// TEST_DATABASE_URL required.
// /opt/homebrew/opt/postgresql@17/bin/psql for local scratch DB.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("protect-bridge pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = TEST_DB;
  describe("protect-bridge pg", async () => {
    const { getDb } = await import("@/lib/db/client");

    function psqlFile(name: string) {
      const text = readFileSync(join(process.cwd(), "scripts/sql", name), "utf8");
      return getDb()!.execute(sql.raw(text));
    }

    test("outcomes idempotency replays 200", async () => {
      const db = getDb()!;
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcome_payers_internal CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS funnel_events CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcomes CASCADE`);
      await psqlFile("2026-12-18-protect-outcomes.sql");
      const { insertProtectOutcome } = await import("@/lib/protect/outcomes-store");
      const report = {
        type: "protect_outcome.v1" as const,
        idempotencyKey: "0x" + "11".repeat(32),
        paymentInfoHash: "0x" + "22".repeat(32),
        itemIndex: null,
        batchId: 0,
        lane: "lite" as const,
        chain: "eip155:8453",
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        receiver: "0x1111111111111111111111111111111111111111",
        origin: "seller.example",
        amount: "1000",
        verdict: "pass" as const,
        reasonCodes: [] as string[],
        captureTxHash: null,
        voidTxHash: null,
        decidedAt: new Date().toISOString(),
        affiliated: false,
        keyId: "test",
        signature: "0x" + "ab".repeat(64),
      };
      const a = await insertProtectOutcome(report);
      const b = await insertProtectOutcome(report);
      assert.equal(a.ok && a.replay, false);
      assert.equal(b.ok && b.replay, true);
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const n = await db.execute(sql`SELECT count(*)::int AS n FROM protect_outcomes`);
      const count = Number(rowsOf<{ n: number }>(n)[0]?.n ?? 0);
      assert.equal(count, 1);
    });
  });
}