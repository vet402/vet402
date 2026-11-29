// GET /api/v1/kys の DB 試験。
// Run: createdb vt_wo20 && DATABASE_URL=postgres://localhost/vt_wo20 npm run db:push -- --force
// TEST_DATABASE_URL=postgres://localhost/vt_wo20 npx tsx --test tests/kys.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("kys (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readKysSellerRecord: counts for one host, 404 when empty", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readKysSellerRecord } = await import("@/lib/kys/reader");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, correction_log CASCADE`);

    const [epA] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "shop.example/a",
        resourceUrl: "https://shop.example/a",
        network: "eip155:8453",
        status: "active",
        priceAmount: "1000",
        firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
      })
      .returning();
    const [epOther] = await db.insert(schema.x402Endpoints).values({
      resourceKey: "other.example/x",
      resourceUrl: "https://other.example/x",
      network: "eip155:8453",
      status: "active",
      priceAmount: "1000",
    }).returning();
    // 別の host の購入（2 行・別の payTo）。shop.example の数に混ざらないこと。
    for (let i = 0; i < 2; i++) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: epOther!.id,
        status: "settled",
        httpStatusPaid: 500,
        payloadNonEmpty: false,
        txHash: "0x" + String(i + 1).repeat(64),
        attemptedAt: new Date("2026-11-16T00:00:00.000Z"),
        network: "eip155:8453",
        payTo: "0x2222222222222222222222222222222222222222",
        spentUnits: "1000",
        amountUnits: "1000",
      });
    }

    await db.insert(schema.x402L1Purchases).values({
      endpointId: epA!.id,
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: "0x" + "a".repeat(64),
      attemptedAt: new Date("2026-11-15T00:00:00.000Z"),
      network: "eip155:8453",
      payTo: "0x1111111111111111111111111111111111111111",
      spentUnits: "1000",
      amountUnits: "1000",
    });

    const rec = await readKysSellerRecord(db, "shop.example");
    assert.ok(rec);
    assert.equal(rec!.host, "shop.example");
    assert.equal(rec!.listings.total, 1);
    assert.equal(rec!.l1.all_time.attempts, 1);
    assert.equal(rec!.l1.all_time.settled, 1);
    assert.equal(rec!.l1.all_time.delivered, 1);
    assert.equal(rec!.outcomes.delivered, 1);
    assert.equal(rec!.firstSeenAt, "2026-11-01T00:00:00.000Z");
    assert.equal(JSON.stringify(rec).includes("0x2222222222222222222222222222222222222222"), false, "other host payTo stays out");
    const other = await readKysSellerRecord(db, "other.example");
    assert.equal(other!.l1.all_time.settled, 2);
    assert.equal(other!.l1.all_time.delivered, 0);

    const none = await readKysSellerRecord(db, "missing.example");
    assert.equal(none, null);
  });
}