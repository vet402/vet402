// A-L10: delivery.failed / delivery.refunded in the public changes feed (publicPurchaseVisible).
// Run: TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test --test-concurrency=1 tests/delivery-feed-events.pg.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { publicDeliveryEventVisible } from "@/lib/observatory/delivery-feed";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("delivery feed events (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("publicDeliveryEventVisible filters delivery_failed for blind purchase", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_delisting_events CASCADE`);

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey: "deliv-ev.example/api",
        resourceUrl: "https://deliv-ev.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: `0x${"f".repeat(40)}`,
      })
      .returning();

    const [pub] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: 500,
        payloadNonEmpty: false,
        network: "eip155:8453",
        payTo: ep.payTo,
        payer: `0x${"1".repeat(40)}`,
        txHash: `0x${"a".repeat(64)}`,
        attemptedAt: new Date("2026-11-01T12:00:00Z"),
        spentUnits: "1000",
        amountUnits: "1000",
      })
      .returning();

    const [blind] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: 500,
        payloadNonEmpty: false,
        network: "eip155:8453",
        payTo: ep.payTo,
        payer: `0x${"2".repeat(40)}`,
        txHash: `0x${"b".repeat(64)}`,
        attemptedAt: new Date("2026-11-02T12:00:00Z"),
        spentUnits: "1000",
        amountUnits: "1000",
        blindUntil: new Date("2099-01-01T00:00:00Z"),
      })
      .returning();

    await db.insert(schema.x402DelistingEvents).values([
      {
        endpointId: ep.id,
        eventType: "delivery_failed",
        detectedOn: "2026-11-01",
        newValue: { purchaseId: pub!.id, attemptedAt: "2026-11-01T12:00:00Z" },
      },
      {
        endpointId: ep.id,
        eventType: "delivery_failed",
        detectedOn: "2026-11-02",
        newValue: { purchaseId: blind!.id, attemptedAt: "2026-11-02T12:00:00Z" },
      },
    ]);

    const changes = await listObservatoryChanges({ host: "deliv-ev.example", limit: 10 });
    assert.equal(changes.length, 1);
    assert.equal(changes[0]!.type, "delivery.failed");
    assert.equal((changes[0]!.after as { purchaseId?: string }).purchaseId, pub!.id);

    const vis = publicDeliveryEventVisible("e");
    assert.match(vis, /blind_until/);
  });

  test("flag on: sync writes delivery_failed when seller-side failure is confirmed", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { syncDeliveryFailedEventsForEndpoint } = await import("@/lib/observatory/delivery-events-sync");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_delisting_events CASCADE`);

      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: "sync-fail.example/api",
          resourceUrl: "https://sync-fail.example/api",
          method: "GET",
          network: "eip155:8453",
        payTo: `0x${"e".repeat(40)}`,
        priceAmount: "1000",
      })
      .returning();

      const payer = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";
      const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
      const fail = (day: string, tx: string) => ({
        endpointId: ep!.id,
        status: "settled" as const,
        httpStatusPaid: 500,
        network: "eip155:8453",
        payTo: ep!.payTo,
        payer,
        asset: usdc,
        txHash: tx,
        attemptedAt: new Date(`${day}T12:00:00Z`),
        spentUnits: "1000",
        amountUnits: "1000",
        rawResponseMeta: { phase: "paid", requestBody: "none", requestQuery: "empty" },
      });

      await db.insert(schema.x402L1Purchases).values([fail("2026-11-10", `0x${"c".repeat(64)}`), fail("2026-11-11", `0x${"d".repeat(64)}`)]);
      const { readSellerFailureDays, sellerRowColumnsSql, toRowFacts } = await import("@/lib/sellers/reader");
      const { classifySellerRow } = await import("@/lib/sellers/fix-modes");
      const days = await readSellerFailureDays(db, [ep!.id]);
      const pre = await db.execute(
        sql`SELECT pu.id::text AS id, ${sellerRowColumnsSql} FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id WHERE pu.endpoint_id = ${ep!.id}::uuid`,
      );
      const preRows = (Array.isArray(pre) ? pre : (pre as { rows: unknown[] }).rows) as Record<string, unknown>[];
      const classified = preRows.map((row) => classifySellerRow(toRowFacts(row), { sellerFailureDays: days.get(ep!.id) }));
      assert.equal(
        classified.filter((c) => c.confirmedSeller).length,
        2,
        `fixture buckets: ${classified.map((c) => c.bucket).join(",")} days=${[...(days.get(ep!.id) ?? [])].join(",")}`,
      );
      await syncDeliveryFailedEventsForEndpoint(db, ep!.id);

      const rows = await db
        .select()
        .from(schema.x402DelistingEvents)
        .where(eq(schema.x402DelistingEvents.endpointId, ep!.id));
      assert.equal(rows.filter((r) => r.eventType === "delivery_failed").length, 2);
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });

  test("delivery_refunded appears when public settled purchase shares payTo", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { syncDeliveryRefundedForTransfer } = await import("@/lib/observatory/delivery-events-sync");
      const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_delisting_events CASCADE`);

      const payTo = `0x${"9".repeat(40)}`;
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: "refund-ev.example/api",
          resourceUrl: "https://refund-ev.example/api",
          method: "GET",
          network: "eip155:8453",
          payTo,
        })
        .returning();

      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        network: "eip155:8453",
        payTo,
        payer: `0x${"4".repeat(40)}`,
        txHash: `0x${"e".repeat(64)}`,
        attemptedAt: new Date("2026-11-05T12:00:00Z"),
        spentUnits: "1000",
        amountUnits: "1000",
      });

      await syncDeliveryRefundedForTransfer(db, {
        fromAddress: payTo,
        txHash: `0x${"f".repeat(64)}`,
        logIndex: 7,
        amount: "500000",
        blockTime: new Date("2026-11-06T12:00:00Z"),
      });

      const changes = await listObservatoryChanges({ host: "refund-ev.example", limit: 5 });
      assert.equal(changes.length, 1);
      assert.equal(changes[0]!.type, "delivery.refunded");
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });
}