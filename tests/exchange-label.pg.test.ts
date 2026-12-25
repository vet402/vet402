// 2026-12-26 exchange-label: 記録頁の印読み（盲検中は出さない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SELLER_REQ_ID = "kristo-2026-12-06-signal";

if (!TEST_DB) {
  test("exchange-label pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readRecordPageRetestLabels skips blind rows and labels a seller retest purchase", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const { readRecordPageRetestLabels } = await import("@/lib/observatory/record-page-retest-labels");
    const { sellerRetestLabelSentence } = await import("@/lib/observatory/seller-retest-public");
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
    const visibleAt = new Date("2026-12-26T10:00:00Z");
    const blindAt = new Date("2026-12-26T11:00:00Z");
    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId,
        attemptedAt: visibleAt,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        rawResponseMeta: { sellerRequestId: SELLER_REQ_ID },
      },
      {
        endpointId,
        attemptedAt: blindAt,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        blindUntil: new Date(Date.now() + 7 * 24 * 3_600_000),
        rawResponseMeta: { sellerRequestId: SELLER_REQ_ID },
      },
    ]);
    const labels = await readRecordPageRetestLabels(db, endpointId);
    assert.equal(labels.get(recordRowKey(visibleAt, "settled", null)), "seller");
    assert.equal(labels.get(recordRowKey(blindAt, "settled", null)), undefined);
    assert.equal(
      sellerRetestLabelSentence("seller"),
      "The seller asked vet402 to make this purchase. It does not change the verdict rules.",
    );
    await db.delete(schema.x402L1Purchases).where(eq(schema.x402L1Purchases.endpointId, endpointId));
    await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, endpointId));
  });
}