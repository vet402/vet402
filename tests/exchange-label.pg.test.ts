// 2026-12-26 exchange-label: 記録頁の印読み（盲検・交換・unavailable・鍵の一致）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SELLER_REQ_ID = "kristo-2026-12-06-signal";
const EXCHANGE_REQ_ID = "exchange-2026-12-26-legible-check-seller-history";

if (!TEST_DB) {
  test("exchange-label pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readRecordPageRetestLabels: seller, exchange, blind, and matching recordRowKey", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const { readRecordPageRetestLabels } = await import("@/lib/observatory/record-page-retest-labels");
    const { recordRowKey } = await import("@/lib/sellers/board");
    const db = getDb()!;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "exchange-label.pg.example/api",
        resourceUrl: "https://exchange-label.pg.example/api",
        canonicalUrl: "https://exchange-label.pg.example/api",
        resourceId: "exchange-label-pg-ep",
        source: "test",
        network: "eip155:8453",
        method: "GET",
        payTo: "0x" + "a".repeat(40),
        status: "active",
      })
      .returning();
    const endpointId = ep.id as string;
    const visibleSeller = new Date("2026-12-26T10:00:00Z");
    const visibleExchange = new Date("2026-12-26T10:05:00Z");
    const blindAt = new Date("2026-12-26T11:00:00Z");
    const undelivered = new Date("2026-12-26T12:00:00Z");
    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId,
        attemptedAt: visibleSeller,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        rawResponseMeta: { sellerRequestId: SELLER_REQ_ID },
      },
      {
        endpointId,
        attemptedAt: visibleExchange,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        rawResponseMeta: { sellerRequestId: EXCHANGE_REQ_ID },
      },
      {
        endpointId,
        attemptedAt: blindAt,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        blindUntil: new Date(Date.now() + 7 * 24 * 3_600_000),
        rawResponseMeta: { sellerRequestId: EXCHANGE_REQ_ID },
      },
      {
        endpointId,
        attemptedAt: undelivered,
        status: "settled",
        httpStatusPaid: 500,
        payloadNonEmpty: false,
        txHash: "0x" + "e".repeat(64),
        rawResponseMeta: { sellerRequestId: EXCHANGE_REQ_ID },
      },
    ]);
    const labels = await readRecordPageRetestLabels(db, endpointId);
    assert.equal(labels.get(recordRowKey(visibleSeller, "settled", null)), "seller");
    assert.equal(labels.get(recordRowKey(visibleExchange, "settled", null)), "exchange");
    assert.equal(labels.get(recordRowKey(blindAt, "settled", null)), undefined);
    assert.equal(labels.get(recordRowKey(undelivered, "settled", "0x" + "e".repeat(64))), "exchange");
    await db.delete(schema.x402L1Purchases).where(eq(schema.x402L1Purchases.endpointId, endpointId));
    await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, endpointId));
  });

  test("readRecordPageData: label keys match rendered purchase rows on a host with seller catalog rows", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const { readRecordPageData } = await import("@/lib/observatory/record-page-cached-reads");
    const { recordRowKey } = await import("@/lib/sellers/board");
    const db = getDb()!;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "kristo-intelligence-api.onrender.com/api/v1/signal",
        resourceUrl: "https://kristo-intelligence-api.onrender.com/api/v1/signal",
        canonicalUrl: "https://kristo-intelligence-api.onrender.com/api/v1/signal",
        resourceId: "exchange-label-kristo-ep",
        source: "test",
        network: "eip155:8453",
        method: "GET",
        payTo: "0x" + "f".repeat(40),
        status: "active",
      })
      .returning();
    const endpointId = ep.id as string;
    const attemptedAt = new Date("2026-12-26T15:00:00Z");
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      attemptedAt,
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      rawResponseMeta: { sellerRequestId: SELLER_REQ_ID },
    });
    const data = await readRecordPageData(endpointId);
    assert.ok(data);
    assert.equal(data!.retestLabels.state, "ok");
    if (data!.retestLabels.state !== "ok") return;
    const p = data!.detail.purchases.find((row) => row.attemptedAt?.getTime() === attemptedAt.getTime());
    assert.ok(p);
    const key = recordRowKey(p!.attemptedAt, p!.status, p!.txHash);
    assert.equal(data!.retestLabels.labels.get(key), "seller");

    await db.delete(schema.x402L1Purchases).where(eq(schema.x402L1Purchases.endpointId, endpointId));
    await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, endpointId));
  });

  test("readRecordPageData: host without catalog rows keeps label state none", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const { readRecordPageData } = await import("@/lib/observatory/record-page-cached-reads");
    const db = getDb()!;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "no-retest-host.example/ping",
        resourceUrl: "https://no-retest-host.example/ping",
        canonicalUrl: "https://no-retest-host.example/ping",
        resourceId: "exchange-label-none",
        source: "test",
        network: "eip155:8453",
        method: "GET",
        payTo: "0x" + "9".repeat(40),
        status: "active",
      })
      .returning();
    const data = await readRecordPageData(ep.id as string);
    assert.ok(data);
    assert.equal(data!.retestLabels.state, "none");
    await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, ep.id as string));
  });
}