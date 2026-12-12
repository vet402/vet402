// 直近30日の読み取りが、分析と同じ列（errorReason・HTTP・detail/reason）で区分する。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_slb1 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-lost-sales.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { DELIVERED_RECEIPT_NOTE, LOST_SALE_FIX } from "@/lib/sellers/lost-sales";

const TEST_DB = process.env.TEST_DATABASE_URL;
const CDP =
  'Facilitator settle failed: {"errorMessage":"A valid payment method is required to complete this transaction.","errorLink":"https://docs.cdp.coinbase.com/errors"}';

if (!TEST_DB) {
  test("seller lost sales (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("ホストの全網: 売り手側の形だけ数え、402 と未署名の 5xx と理由の無い行は数えない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readSellerLostSales } = await import("@/lib/sellers/lost-sales-read");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const mk = async (key: string, network: string) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: key, resourceUrl: `https://${key}`, network, method: "GET", status: "active", priceAmount: "1000" })
        .returning();
      return ep.id;
    };
    const buy = (
      endpointId: string,
      row: {
        status: string;
        http?: number | null;
        at?: Date;
        network?: string | null;
        nonce?: string | null;
        spent?: string;
        payload?: boolean | null;
        settlement?: Record<string, unknown> | null;
        meta?: Record<string, unknown> | null;
      },
    ) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: row.status,
        httpStatusPaid: row.http ?? null,
        attemptedAt: row.at ?? recent,
        network: row.network ?? null,
        authNonce: row.nonce ?? null,
        spentUnits: row.spent ?? "0",
        payloadNonEmpty: row.payload ?? null,
        rawSettlement: row.settlement ?? null,
        rawResponseMeta: row.meta ?? null,
      });

    const fee = await mk("lost30.example/fee", "eip155:4217");
    const five = await mk("lost30.example/five", "eip155:8453");
    const oldFive = await mk("lost30.example/old", "eip155:8453");
    const unsigned = await mk("lost30.example/unsigned", "eip155:4663");
    const four = await mk("lost30.example/four", "eip155:8453");
    const hedera = await mk("lost30.example/hbar", "hedera:mainnet");
    const stellar = await mk("lost30.example/xlm", "stellar:pubnet");
    const price = await mk("lost30.example/price", "eip155:8453");
    const cdp = await mk("lost30.example/cdp", "eip155:8453");
    const delivered = await mk("lost30.example/body", "eip155:8453");
    const deliveredUnread = await mk("lost30.example/body-unread", "eip155:8453");
    const deliveredPaid = await mk("lost30.example/body-paid", "eip155:8453");
    const deliveredNoCount = await mk("lost30.example/body-nocount", "eip155:8453");
    const emptyBody = await mk("lost30.example/empty", "eip155:8453");
    const sol = await mk("lost30.example/sol", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");

    await buy(fee, {
      status: "no_eligible_accept",
      network: "eip155:4217",
      meta: { protocol: "mpp", detail: "fee_payer_absent", phase: "select" },
    });
    await buy(five, { status: "settle_failed", http: 503, network: "eip155:8453", nonce: "nonce-1", spent: "1000" });
    await buy(oldFive, { status: "settle_failed", http: 500, at: old, network: "eip155:8453", nonce: "nonce-old", spent: "1000" });
    await buy(unsigned, { status: "settle_failed", http: 500, network: "eip155:4663", nonce: null, spent: "0" });
    await buy(four, {
      status: "settle_failed",
      http: 402,
      network: "eip155:8453",
      nonce: "nonce-402",
      spent: "1000",
      meta: { requestBody: "pay_skills_example" },
    });
    await buy(hedera, { status: "no_eligible_accept", meta: { reason: "asset_unsupported", phase: "select" } });
    await buy(stellar, { status: "no_eligible_accept", meta: { reason: "asset_unsupported", phase: "select" } });
    await buy(price, {
      status: "price_mismatch",
      meta: { declaredAmount: "1000", challengeAccepts: [{ amount: "2000", payTo: "0xabc" }] },
    });
    await buy(cdp, {
      status: "settle_failed",
      http: 402,
      network: "eip155:8453",
      nonce: "nonce-cdp",
      spent: "1000",
      settlement: { success: false, errorReason: CDP },
    });
    await buy(delivered, {
      status: "delivered_no_receipt",
      http: 200,
      network: "eip155:8453",
      nonce: "nonce-del",
      spent: "1000",
      payload: true,
      meta: { lateChainRead: { exactTransfers: 0, decided: true } },
    });
    await buy(deliveredUnread, {
      status: "delivered_no_receipt",
      http: 200,
      network: "eip155:8453",
      nonce: "nonce-unread",
      spent: "1000",
      payload: true,
    });
    await buy(deliveredPaid, {
      status: "delivered_no_receipt",
      http: 200,
      network: "eip155:8453",
      nonce: "nonce-paid",
      spent: "1000",
      payload: true,
      meta: { lateChainRead: { exactTransfers: 2, decided: true } },
    });
    await buy(deliveredNoCount, {
      status: "delivered_no_receipt",
      http: 200,
      network: "eip155:8453",
      nonce: "nonce-nocount",
      spent: "1000",
      payload: true,
      meta: { lateChainRead: { decided: true, by: "authorization_state" } },
    });
    await buy(emptyBody, {
      status: "delivered_no_receipt",
      http: 200,
      network: "eip155:8453",
      nonce: "nonce-empty",
      spent: "1000",
      payload: false,
    });
    await buy(sol, {
      status: "delivered_no_receipt",
      http: 200,
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      nonce: "nonce-sol-1",
      spent: "1000",
      payload: true,
      meta: { lateChainRead: { exactTransfers: 0, decided: false, zeroReads: 1, tries: 1 } },
    });
    await buy(sol, {
      status: "delivered_no_receipt",
      http: 200,
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      nonce: "nonce-sol-2",
      spent: "1000",
      payload: true,
      meta: { lateChainRead: { exactTransfers: 0, decided: false, zeroReads: 1, tries: 1 } },
    });

    const got = await readSellerLostSales(db, "lost30.example");
    assert.equal(got.ok, true);
    if (!got.ok) return;
    const byKind = Object.fromEntries(got.categories.map((c) => [c.kind, c]));
    assert.deepEqual(Object.keys(byKind).sort(), [
      "cdp_settle_rejected",
      "fee_payer_absent",
      "hedera_asset_unsupported",
      "paid_5xx",
      "price_mismatch",
    ]);
    assert.equal(byKind.paid_5xx?.count, 1);
    assert.equal(byKind.paid_5xx?.fix, LOST_SALE_FIX.paid_5xx);
    assert.equal(byKind.fee_payer_absent?.listings[0]?.resourceKey, "lost30.example/fee");
    assert.equal(byKind.hedera_asset_unsupported?.fix, LOST_SALE_FIX.hedera_asset_unsupported);
    assert.equal(byKind.cdp_settle_rejected?.count, 1);
    assert.equal(got.notCounted.length, 1);
    assert.equal(got.notCounted[0]?.count, 6);
    assert.equal(got.notCounted[0]?.note, DELIVERED_RECEIPT_NOTE);
    assert.equal("fix" in (got.notCounted[0] ?? {}), false);
    assert.equal(got.notCounted[0]?.listings.find((l) => l.resourceKey === "lost30.example/sol")?.count, 2);
    assert.equal(got.notCounted[0]?.listings.some((l) => l.resourceKey === "lost30.example/empty"), false);
    assert.equal(byKind.price_mismatch?.count, 1);
    assert.match(byKind.fee_payer_absent?.latest.attemptedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });
}
