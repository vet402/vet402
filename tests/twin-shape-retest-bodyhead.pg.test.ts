// ============================================================
// 2027-01-01.1: 測り直し出品の match 行でも bodyHead を読み、影なしでも ALLOW（twin-shape g2 項5）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/cur_twin \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/twin-shape-retest-bodyhead.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { BODY_HEAD_CHARS } from "@/lib/observatory/l2-check";

const TEST_DB = process.env.TEST_DATABASE_URL;
const RESOURCE = "https://example.test/v1/withdrawals-retest";
const NETWORK = "eip155:8453";
const PACKLENS_CATALOG = {
  properties: {
    output: {
      properties: {
        example: {
          type: "object",
          required: ["id", "status", "amount", "currency", "created_at"],
          properties: {
            id: { type: "string" },
            status: { type: "string" },
            amount: { type: "string" },
            currency: { type: "string" },
            created_at: { type: "string" },
          },
        },
      },
    },
  },
};
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v), "utf8").digest("hex");
const FULL_BODY = JSON.stringify({
  id: "w1",
  status: "ok",
  amount: "1",
  currency: "USDC",
  created_at: "2026-12-30T00:00:00Z",
});
const EXAMPLE_ONLY = { id: "w1", status: "ok", amount: "1", currency: "USDC", created_at: "2026-12-30T00:00:00Z" };

if (!TEST_DB) {
  test("twin-shape retest bodyHead (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("match・影なし: bodyHead で ALLOW / 欠けたキーで WARN / 500 字で WARN", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const { SELLER_RETEST_REQUEST_SOURCE } = await import("@/lib/observatory/seller-retest-requests");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const rid = "e".repeat(64);
    const catHash = sha(PACKLENS_CATALOG);
    const exHash = sha(EXAMPLE_ONLY);

    const [catalogEp] = await db
      .insert(schemaMod.x402Endpoints)
      .values({
        resourceKey: RESOURCE,
        resourceUrl: RESOURCE,
        canonicalUrl: RESOURCE,
        resourceId: rid,
        source: "cdp_bazaar",
        method: "GET",
        network: NETWORK,
        payTo: "0xabc",
        declaredSchema: PACKLENS_CATALOG,
        status: "active",
      } as never)
      .returning();

    const mkRetest = async () => {
      const [retestEp] = await db
        .insert(schemaMod.x402Endpoints)
        .values({
          resourceKey: RESOURCE,
          resourceUrl: RESOURCE,
          canonicalUrl: RESOURCE,
          resourceId: rid,
          source: SELLER_RETEST_REQUEST_SOURCE,
          method: "GET",
          network: NETWORK,
          payTo: "0xabc",
          status: "active",
        } as never)
        .returning();
      return retestEp.id as string;
    };

    const probe = async (epId: string) => {
      for (const hr of [1, 3, 5]) {
        await db.insert(schemaMod.x402L0Probes).values({
          endpointId: epId,
          probedAt: new Date(Date.now() - hr * 3_600_000),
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
    };
    await probe(catalogEp.id);

    const insertPurchase = async (retestId: string, bodyHead: string, missingKey = false) => {
      const l2 = {
        missing: [],
        declarationHash: exHash,
        responseHash: "r1",
        reason: null,
        liveOutputExample: { exampleHash: exHash },
      };
      await db.insert(schemaMod.x402L1Purchases).values({
        endpointId: retestId,
        attemptedAt: new Date(Date.now() - 2 * 3_600_000),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${missingKey ? "b" : "c"}${"0".repeat(63)}`,
        network: NETWORK,
        payTo: "0xabc",
        amountUnits: "1000",
        l2Schema: "match",
        rawResponseMeta: {
          contentType: "application/json",
          bodyHead,
          l2,
        },
      } as never);
    };

    const decideAt = new Date("2027-01-01T13:00:00.000Z");
    const decideEp = async () => {
      const loaded = await loadSellerFacts(catalogEp.id, { includeSiblingPurchases: true, decisionAt: decideAt });
      if (!loaded) throw new Error("loadSellerFacts returned null");
      return decidePayer(loaded.facts, {
        l1NotCounted: loaded.l1NotCounted,
        l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
        l1Timeline: loaded.l1Timeline,
        now: decideAt,
      });
    };

    const retestId = await mkRetest();
    await insertPurchase(retestId, FULL_BODY);
    const loaded = await loadSellerFacts(catalogEp.id, { includeSiblingPurchases: true, decisionAt: decideAt });
    assert.ok(loaded);
    const dAllow = await decideEp();
    assert.ok(dAllow);
    assert.equal(dAllow.recommendation, "ALLOW");
    assert.ok(dAllow.reason_codes.includes("l2_conform"));

    await db.execute(sql`TRUNCATE x402_l1_purchases`);
    const badBody = JSON.stringify({ id: "w1", status: "ok", amount: "1", currency: "USDC" });
    await insertPurchase(retestId, badBody, true);
    const dWarn = await decideEp();
    if (!dWarn) throw new Error("decide returned null");
    assert.equal(dWarn.recommendation, "WARN");

    await db.execute(sql`TRUNCATE x402_l1_purchases`);
    const padBody = JSON.stringify({
      id: "w1",
      status: "ok",
      amount: "1",
      currency: "USDC",
      created_at: "2026-12-30T00:00:00Z",
      pad: "x".repeat(BODY_HEAD_CHARS),
    });
    assert.ok(padBody.length >= BODY_HEAD_CHARS);
    await insertPurchase(retestId, padBody.slice(0, BODY_HEAD_CHARS));
    const dCap = await decideEp();
    if (!dCap) throw new Error("decide returned null");
    assert.equal(dCap.recommendation, "WARN");
    void catHash;
  });
}