// TEST_DATABASE_URL required.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("protect resource scope pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = TEST_DB;
  describe("protect resource scope pg", async () => {
    const { getDb, __setDbForTests } = await import("@/lib/db/client");

    function psqlFile(name: string) {
      const text = readFileSync(join(process.cwd(), "scripts/sql", name), "utf8");
      return getDb()!.execute(sql.raw(text));
    }

    test("loadProtectOutcomesForResourceKey scopes by origin resource_key", async () => {
      const db = getDb()!;
      __setDbForTests(db);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcome_payers_internal CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcomes CASCADE`);
      await psqlFile("2026-12-18-protect-outcomes.sql");
      const base = {
        type: "protect_outcome.v1",
        item_index: 0,
        batch_id: 0,
        lane: "lite",
        chain: "eip155:8453",
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        receiver: "0x1111111111111111111111111111111111111111",
        amount: "1000",
        verdict: "fail",
        reason_codes: JSON.stringify([]),
        capture_tx_hash: null,
        void_tx_hash: null,
        decided_at: new Date().toISOString(),
        affiliated: false,
        key_id: "test",
        signature: "0x" + "ab".repeat(64),
        body_jcs: "{}",
      };
      await db.execute(sql`
        INSERT INTO protect_outcomes (
          type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
          amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
        ) VALUES
        (${base.type}, ${"0x" + "11".repeat(32)}, ${"0x" + "22".repeat(32)}, ${base.item_index}, ${base.batch_id}, ${base.lane},
         ${base.chain}, ${base.token}, ${base.receiver}, ${"seller.example/a"}, ${base.amount}, ${base.verdict}, ${base.reason_codes}::jsonb,
         ${base.capture_tx_hash}, ${base.void_tx_hash}, ${base.decided_at}::timestamptz, ${base.affiliated}, ${base.key_id}, ${base.signature}, ${base.body_jcs}),
        (${base.type}, ${"0x" + "33".repeat(32)}, ${"0x" + "44".repeat(32)}, ${base.item_index}, ${base.batch_id}, ${base.lane},
         ${base.chain}, ${base.token}, ${base.receiver}, ${"seller.example/b"}, ${base.amount}, ${base.verdict}, ${base.reason_codes}::jsonb,
         ${base.capture_tx_hash}, ${base.void_tx_hash}, ${base.decided_at}::timestamptz, ${base.affiliated}, ${base.key_id}, ${base.signature}, ${base.body_jcs})
      `);
      const { loadProtectOutcomesForResourceKey } = await import("@/lib/protect/outcomes-read");
      const a = await loadProtectOutcomesForResourceKey(db, "seller.example/a");
      const b = await loadProtectOutcomesForResourceKey(db, "seller.example/b");
      assert.equal(a.length, 1);
      assert.equal(b.length, 1);
      assert.equal(a[0]!.origin, "seller.example/a");
      assert.equal(b[0]!.origin, "seller.example/b");
    });
  });
}