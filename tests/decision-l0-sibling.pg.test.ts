// ============================================================
// L0 兄弟（2026-12-24.2）: loadSellerFacts / decide / check / 記録ページカードの一致。
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/decision-l0-sibling.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision l0 sibling (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";

  test("L0 兄弟: check・decision・記録カードが同じ判定", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { NextRequest } = await import("next/server");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { L0_SIBLING_PROBE_RULES_ROW } = await import("@/lib/decision/rules-version");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const NET = "eip155:8453";
    const PAY = "0x" + "a".repeat(40);
    const RK = "l0sib.example/api/prices";
    const URL = `https://${RK}`;
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

    const mkEp = async (source: string, method: string | null) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: RK,
          resourceUrl: URL,
          canonicalUrl: URL,
          resourceId: `rid-${source}`,
          source,
          network: NET,
          method,
          payTo: PAY,
          status: "active",
        })
        .returning();
      return ep.id as string;
    };
    const probePass = async (ep: string) => {
      for (const hr of [1, 3]) {
        await db.insert(schema.x402L0Probes).values({
          endpointId: ep,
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
    };
    let primary = "";
    let sibling = "";

    await t.test("自分 L0 無し・兄弟 pass → ALLOW と l0_sibling_reading_note", async () => {
      primary = await mkEp("seller_retest_request", null);
      sibling = await mkEp("cdp_bazaar", "GET");
      await probePass(sibling);
      await db.insert(schema.x402L1Purchases).values({
        endpointId: primary,
        attemptedAt: hoursAgo(2),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "c".repeat(64),
        network: NET,
        payTo: PAY,
        asset: "0x833589fcd6eDb6E08f4c7C32D4f71b54bdA02913",
        amountUnits: "1000",
        l2Schema: "match",
      });

      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
      assert.ok(loaded);
      assert.equal(loaded.l0FromSibling, true);
      assert.equal(loaded.facts.l0.status, "pass");

      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: primary, operatorBlacklist: false, skipScore: true });
      assert.ok(d);
      assert.equal(d.recommendation, "ALLOW");
      assert.ok(d.l0_sibling_reading_note);
      assert.ok(Date.parse(L0_SIBLING_PROBE_RULES_ROW.effectiveAtUtc) <= Date.now() || d.rules_version >= "2026-12-24.2");

      const checkRes = await handleCheck(
        new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}&endpoint=${primary}`, {
          headers: { "x-real-ip": "203.0.113.50" },
        }),
        { ...mcpDeps(), captureUsageNetwork: () => {} },
        { allowEndpointPin: true },
      );
      assert.equal(checkRes.status, 200);
      const checkBody = (await checkRes.json()) as { recommendation: string; reason_codes: string[]; l0_sibling_reading_note: string | null };
      assert.equal(checkBody.recommendation, d.recommendation);
      assert.deepEqual(checkBody.reason_codes, d.reason_codes);
      assert.equal(checkBody.l0_sibling_reading_note, d.l0_sibling_reading_note);

      const card = await readRecordPageCheck(URL, { observatoryId: primary, timeoutMs: 30_000 });
      assert.ok(card);
      assert.equal(card.recommendation, d.recommendation);
      assert.deepEqual(card.reason_codes, d.reason_codes);
    });

    await t.test("pay_to 違いの兄弟 L0 は使わない", async () => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
      primary = await mkEp("seller_retest_request", "GET");
      const otherPaySib = await mkEp("other_pay", "GET");
      await db
        .update(schema.x402Endpoints)
        .set({ payTo: "0x" + "b".repeat(40) })
        .where(sql`id = ${otherPaySib}::uuid`);
      await probePass(otherPaySib);
      await db.insert(schema.x402L1Purchases).values({
        endpointId: primary,
        attemptedAt: hoursAgo(2),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "d".repeat(64),
        network: NET,
        payTo: PAY,
        asset: "0x833589fcd6eDb6E08f4c7C32D4f71b54bdA02913",
        amountUnits: "1000",
        l2Schema: "match",
      });
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
      assert.ok(loaded);
      assert.notEqual(loaded.l0FromSibling, true);
      assert.equal(loaded.facts.l0.status, "unverified");
    });
  });
}