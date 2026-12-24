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

    const reset = () => db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const patch = (ep: string, v: Record<string, unknown>) =>
      db.update(schema.x402Endpoints).set(v as never).where(sql`id = ${ep}::uuid`);
    const buy = (ep: string) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId: ep,
        attemptedAt: hoursAgo(2),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "e".repeat(64),
        network: NET,
        payTo: PAY,
        asset: "0x833589fcd6eDb6E08f4c7C32D4f71b54bdA02913",
        amountUnits: "1000",
        l2Schema: "match",
      });
    const probe = (ep: string, hr: number, verdict: "pass" | "fail", offered?: string) =>
      db.insert(schema.x402L0Probes).values({
        endpointId: ep,
        probedAt: hoursAgo(hr),
        verdict,
        method: "GET",
        dialect: verdict === "pass" ? "x402v2" : null,
        httpStatus: verdict === "pass" ? 402 : 500,
        has402Challenge: verdict === "pass",
        acceptsValid: verdict === "pass",
        priceConsistent: true,
        metadataConsistent: true,
        rawResponseMeta: offered ? { offered: [{ payTo: offered, network: NET }] } : null,
      } as never);
    const load = (ep: string) => loadSellerFacts(ep, { includeSiblingPurchases: true });

    await t.test("method 違い・network 違いの兄弟 L0 は使わない", async () => {
      for (const diff of [{ method: "POST" }, { network: "eip155:137" }]) {
        await reset();
        const own = await mkEp("seller_retest_request", "GET");
        const sib = await mkEp("cdp_bazaar", "GET");
        await patch(sib, diff);
        await probePass(sib);
        await buy(own);
        const l = await load(own);
        assert.equal(l?.l0FromSibling, false, JSON.stringify(diff));
        assert.equal(l?.facts.l0.status, "unverified", JSON.stringify(diff));
      }
    });

    await t.test("兄弟が 2 件なら最新のプローブを持つ方。最新が連続 fail なら ALLOW にしない", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const good = await mkEp("cdp_bazaar", "GET");
      const bad = await mkEp("other_catalog", "GET");
      await probe(good, 5, "pass");
      await probe(good, 7, "pass");
      await probe(bad, 1, "fail");
      await probe(bad, 3, "fail");
      await buy(own);
      const l = await load(own);
      assert.equal(l?.l0SiblingEndpointId, bad);
      assert.notEqual(l?.facts.l0.status, "pass");
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: own, operatorBlacklist: false, skipScore: true });
      assert.notEqual(d?.recommendation, "ALLOW");
    });

    await t.test("自分の L0 が 30 日より古い 1 件だけでも、兄弟を使わない", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const sib = await mkEp("cdp_bazaar", "GET");
      await probePass(sib);
      await probe(own, 24 * 40, "pass");
      await buy(own);
      const l = await load(own);
      assert.equal(l?.l0FromSibling, false);
      assert.equal(l?.facts.l0.status, "unverified");
      assert.equal(l?.l0UnverifiedCause, "no_recent_probe", "測ったことはある、と出す");
    });

    await t.test("この出品で買っていなければ兄弟の L0 を使わない（allow_without_l1 でも ALLOW にしない）", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const sib = await mkEp("cdp_bazaar", "GET");
      await probePass(sib);
      await buy(sib);
      const l = await load(own);
      assert.equal(l?.l0FromSibling, false);
      invalidateDecisionCache();
      const d = await decide({
        role: "payer",
        observatoryId: own,
        operatorBlacklist: false,
        skipScore: true,
        allowWithoutL1: true,
      });
      assert.equal(d?.recommendation, "WARN");
      assert.ok(d?.reason_codes.includes("l0_unverified"));
    });

    await t.test("includeSiblingPurchases 無しでは兄弟の L0 を読まない", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const sib = await mkEp("cdp_bazaar", "GET");
      await probePass(sib);
      await buy(own);
      const l = await loadSellerFacts(own, { includeSiblingPurchases: false });
      assert.equal(l?.l0FromSibling, false);
      assert.equal(l?.facts.l0.status, "unverified");
    });

    await t.test("窓の外だけプローブがある兄弟では ALLOW にしない", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const sib = await mkEp("cdp_bazaar", "GET");
      await probe(sib, 24 * 40, "pass");
      await probe(sib, 24 * 42, "pass");
      await buy(own);
      const l = await load(own);
      assert.equal(l?.l0FromSibling, true);
      assert.equal(l?.facts.l0.status, "unverified");
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: own, operatorBlacklist: false, skipScore: true });
      assert.notEqual(d?.recommendation, "ALLOW");
    });

    await t.test("同じ probed_at なら id の降順で先の行（ここでは pass）の兄弟 endpoint を選ぶ", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const passEp = await mkEp("cdp_bazaar", "GET");
      const failEp = await mkEp("other_catalog", "GET");
      const same = hoursAgo(1);
      const insProbe = (ep: string, verdict: "pass" | "fail") =>
        db.insert(schema.x402L0Probes).values({
          // id は乱数なので、同じ時刻の並び（id の降順）を試験で固定する。
          id: verdict === "pass" ? "ffffffff-ffff-4fff-bfff-ffffffffffff" : "00000000-0000-4000-8000-000000000001",
          endpointId: ep,
          probedAt: same,
          verdict,
          method: "GET",
          dialect: verdict === "pass" ? "x402v2" : null,
          httpStatus: verdict === "pass" ? 402 : 500,
          has402Challenge: verdict === "pass",
          acceptsValid: verdict === "pass",
          priceConsistent: true,
          metadataConsistent: true,
        } as never);
      await insProbe(failEp, "fail");
      await insProbe(passEp, "pass");
      await buy(own);
      const l = await load(own);
      assert.equal(l?.l0SiblingEndpointId, passEp);
      assert.equal(l?.facts.l0.status, "pass");
    });

    await t.test("兄弟のプローブで payTo が変わっていれば、その合図も引き継ぐ", async () => {
      await reset();
      const own = await mkEp("seller_retest_request", "GET");
      const sib = await mkEp("cdp_bazaar", "GET");
      await probe(sib, 1, "pass", "0x" + "f".repeat(40));
      await probe(sib, 3, "pass", PAY);
      await buy(own);
      const l = await load(own);
      assert.equal(l?.l0FromSibling, true);
      assert.equal(l?.paytoChange?.unverified, true);
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: own, operatorBlacklist: false, skipScore: true });
      assert.notEqual(d?.recommendation, "ALLOW");
    });
  });
}