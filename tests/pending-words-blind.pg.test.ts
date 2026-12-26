// pending-words: 盲検中の確認待ち行は evidence_age に出ない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("pending-words blind (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("盲検中の settle_claimed は awaiting_confirmation に数えない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "pending-blind.example/api",
        resourceUrl: "https://pending-blind.example/api",
        canonicalUrl: "https://pending-blind.example/api",
        resourceId: "p".repeat(64),
        source: "test",
        network: "eip155:8453",
        method: "GET",
        payTo: "0x" + "1".repeat(40),
        status: "active",
      })
      .returning();

    for (const hr of [1, 3, 5]) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: ep.id,
        probedAt: hoursAgo(hr),
        verdict: "pass",
        method: "GET",
        dialect: "x402v2",
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: true,
        priceConsistent: true,
        metadataConsistent: true,
      } as never);
    }

    const future = new Date(Date.now() + 7 * 86_400_000);
    await db.insert(schema.x402L1Purchases).values({
      endpointId: ep.id,
      status: "settle_claimed",
      attemptedAt: new Date(),
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: "0x" + "a".repeat(64),
      network: "eip155:8453",
      blindUntil: future,
      rawResponseMeta: { phase: "paid", status: 200 },
    } as never);

    invalidateDecisionCache();
    const loaded = await loadSellerFacts(ep.id);
    assert.ok(loaded);
    const decision = await decide({ role: "payer", observatoryId: ep.id, operatorBlacklist: false, skipScore: true });
    assert.ok(decision);
    assert.equal(loaded.l1Timeline?.awaiting_confirmation_in_window ?? 0, 0);
    assert.equal(decision.evidence_age?.awaiting_confirmation ?? 0, 0);
    assert.doesNotMatch(decision.evidence_age?.text ?? "", /awaiting confirmation on chain/);
  });
}