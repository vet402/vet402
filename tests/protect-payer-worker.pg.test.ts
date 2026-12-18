// TEST_DATABASE_URL required.
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TEST_DB = process.env.TEST_DATABASE_URL;
const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

if (!TEST_DB) {
  test("protect-payer-worker pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  describe("protect payer worker pg", async () => {
    const { getDb } = await import("@/lib/db/client");

    async function resetSchema() {
      process.env.DATABASE_URL = TEST_DB;
      const db = getDb()!;
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcome_payers_internal CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcomes CASCADE`);
      const sqlText = readFileSync(join(process.cwd(), "scripts/sql", "2026-12-18-protect-outcomes.sql"), "utf8");
      await db.execute(sql.raw(sqlText));
    }

    test("without payer hash secret no internal rows are written", async () => {
      await resetSchema();
      setEnv("VET402_PAYER_HASH_SECRET", undefined);
      const db = getDb()!;
      await db.execute(sql`
        INSERT INTO protect_outcomes (
          type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
          amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
        ) VALUES (
          'protect_outcome.v1', ${"0x" + "ff".repeat(32)}, ${"0x" + "ee".repeat(32)}, 0, 0, 'lite', 'eip155:8453',
          '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '0x1111111111111111111111111111111111111111', 'seller.example',
          '1', 'pass', '[]'::jsonb, null, null, now(), false, 'test', '0xab', '{}'
        )
      `);
      const rpc = {
        async getTransactionReceipt() {
          return {
            logs: [
              {
                topics: [
                  "0x" + "00".repeat(32),
                  "0x" + "ee".repeat(32),
                ] as [`0x${string}`, `0x${string}`],
                data: "0x" as `0x${string}`,
              },
            ],
          };
        },
        async getLogs() {
          return [];
        },
      };
      const { runProtectPayerResolveBatch } = await import("@/lib/protect/payer-worker");
      const result = await runProtectPayerResolveBatch({ rpc, latestBlock: 1n });
      assert.equal(result.skipped, true);
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const n = await db.execute(sql`SELECT count(*)::int AS n FROM protect_outcome_payers_internal`);
      assert.equal(Number(rowsOf<{ n: number }>(n)[0]?.n ?? 0), 0);
    });
  });
}