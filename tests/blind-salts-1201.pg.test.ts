// GET /api/v1/observatory/blind/salts: no salt before blind_until passes.
// Run: TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test tests/blind-salts-1201.pg.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("blind salts API (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const HOST = "blindsalts1201.example";
  const PAYER = "0x000000000000000000000000000000000000f101";
  const TX = `0x${"f2".repeat(32)}`;
  const DAY = "2026-12-20";

  test("salts route returns salt only after blind_until passes", async () => {
    const postgres = (await import("postgres")).default;
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { sql } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    const { __setDbForTests } = await import("@/lib/db/client");
    const { readBlindSaltsForDay } = await import("@/lib/observatory/blind-salts");
    const { GET } = await import("@/app/api/v1/observatory/blind/salts/route");
    const { NextRequest } = await import("next/server");

    const client = postgres(TEST_DB, { max: 1, connect_timeout: 5, onnotice: () => {} });
    const db = drizzle(client, { schema });
    __setDbForTests(db);

    const future = new Date(Date.now() + 7 * 86_400_000);
    const past = new Date(Date.now() - 7 * 86_400_000);

    await db.execute(sql`
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_until timestamptz NULL;
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_salt text NULL;
    `);
    await db.execute(sql`
      DELETE FROM x402_l1_purchases WHERE lower(tx_hash) = ${TX}
    `);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key LIKE ${`${HOST}/%`}`);

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${HOST}/api`,
        resourceUrl: `https://${HOST}/api`,
        network: "eip155:8453",
        method: "GET",
        status: "active",
        priceAmount: "1000",
      })
      .returning();

    await db.insert(schema.x402L1Purchases).values({
      endpointId: ep.id,
      status: "settled",
      network: "eip155:8453",
      payTo: "0x000000000000000000000000000000000000e101",
      amountUnits: "1000",
      spentUnits: "1000",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      asset: "USDC",
      payer: PAYER,
      txHash: TX,
      authNonce: "0xsaltsnonce",
      blindUntil: future,
      blindSalt: "test-salt-future",
      attemptedAt: new Date(`${DAY}T12:00:00.000Z`),
    });

    const whileHidden = await readBlindSaltsForDay(db, DAY, past);
    assert.equal(whileHidden.items.length, 0);

    await db.execute(sql`UPDATE x402_l1_purchases SET blind_until = ${past.toISOString()}::timestamptz WHERE lower(tx_hash) = ${TX}`);
    const afterRetire = await readBlindSaltsForDay(db, DAY, past);
    assert.equal(afterRetire.items.length, 1);
    assert.equal(afterRetire.items[0]!.blind_salt, "test-salt-future");

    const res = await GET(new NextRequest(`http://localhost/api/v1/observatory/blind/salts?day=${DAY}`));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items: { blind_salt: string }[] };
    assert.equal(body.items.length, 1);

    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE lower(tx_hash) = ${TX}`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${ep.id}`);
    await client.end({ timeout: 5 });
    __setDbForTests(null);
  });
}