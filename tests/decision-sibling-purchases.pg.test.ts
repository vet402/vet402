// ============================================================
// 同じ resource_id の兄弟行の購入を、判定が読む（2026-12-16）。
// 買い直し（seller_retest_request）や別の取り込み口の行に付いた購入を、主行の判定が見落として
// l1_not_attempted / l1_stale の誤った WARN を出していた。読むのは pay_to と network が同じ兄弟だけ
// （EVM の pay_to は大小を区別しない）。盲検中（blind_until が先）の行は今までどおり除く。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/decision-sibling-purchases.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision sibling purchases (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("loadSellerFacts / decide: 同じ pay_to・network の兄弟行の購入を数え、違う兄弟と盲検は数えない", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const NET = "eip155:42220";
    const PAY_LOWER = "0x20faaca5f980e29639a0fcc6dca6988e18ed333b";
    const PAY_CHECKSUM = "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B";
    const OTHER_PAY = "0x" + "b".repeat(40);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    let seq = 0;

    const mkEndpoint = async (resourceId: string, source: string, over: { payTo?: string | null; network?: string | null } = {}) => {
      seq++;
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `sib-${resourceId.slice(0, 6)}.example/api`,
          resourceUrl: `https://sib-${resourceId.slice(0, 6)}.example/api`,
          canonicalUrl: `https://sib-${resourceId.slice(0, 6)}.example/api`,
          resourceId,
          source,
          network: over.network === undefined ? NET : over.network,
          method: "POST",
          payTo: over.payTo === undefined ? PAY_LOWER : over.payTo,
          status: "active",
        })
        .returning();
      return ep.id as string;
    };
    const mkSettled200 = async (endpointId: string, h: number, over: { payTo?: string; blindUntil?: Date | null } = {}) => {
      seq++;
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: NET,
        payTo: over.payTo ?? PAY_LOWER,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
        blindUntil: over.blindUntil ?? null,
      });
    };
    const rid = (c: string) => c.repeat(64);
    const decidePayer = async (id: string) => {
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true });
      assert.ok(d);
      return d;
    };

    await t.test("基準1: 主行に購入が無く、兄弟（同じ pay_to は大小違い・同じ network）に settled 200 → l1_not_attempted にならない", async () => {
      const primary = await mkEndpoint(rid("a"), "celo_discovery");
      const sibling = await mkEndpoint(rid("a"), "seller_retest_request", { payTo: PAY_CHECKSUM });
      await mkSettled200(sibling, 6, { payTo: PAY_CHECKSUM });
      const d = await decidePayer(primary);
      assert.ok(!d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
      assert.ok(!d.reason_codes.includes("l1_stale"), `reason_codes=${d.reason_codes.join(",")}`);
      const loaded = await loadSellerFacts(primary);
      assert.ok(loaded);
      assert.equal(loaded.endpoint.id, primary, "主行の id のまま答える");
      assert.equal(loaded.facts.l1.n_settled, 1, "兄弟の settled を数える");
      assert.ok(loaded.lastAttempt.at, "最後の試行も兄弟から読む");
      assert.ok(loaded.verifiedTerms, "確かめた条件も兄弟の配達から読む");
    });

    await t.test("基準2: pay_to が違う兄弟・network が違う兄弟の購入は数えない", async () => {
      const primary = await mkEndpoint(rid("c"), "celo_discovery");
      const otherSeller = await mkEndpoint(rid("c"), "pay_skills", { payTo: OTHER_PAY });
      await mkSettled200(otherSeller, 6, { payTo: OTHER_PAY });
      const otherNet = await mkEndpoint(rid("c"), "vet402_evm_lane", { network: "eip155:8453" });
      await mkSettled200(otherNet, 5);
      const loaded = await loadSellerFacts(primary);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_attempts, 0);
      assert.equal(loaded.lastAttempt.at, null);
      assert.equal(loaded.verifiedTerms, null);
      const d = await decidePayer(primary);
      assert.ok(d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
    });

    await t.test("基準3: 兄弟の盲検中（blind_until が先）の行は今までどおり除く", async () => {
      const primary = await mkEndpoint(rid("d"), "celo_discovery");
      const sibling = await mkEndpoint(rid("d"), "seller_retest_request");
      await mkSettled200(sibling, 6, { blindUntil: new Date(Date.now() + 7 * 86_400_000) });
      const loaded = await loadSellerFacts(primary);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_attempts, 0);
      assert.equal(loaded.lastAttempt.at, null);
      const d = await decidePayer(primary);
      assert.ok(d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
    });

    await t.test("主行と兄弟の両方に購入があれば合わせて数える・resource_id が無い行は自分だけ", async () => {
      const primary = await mkEndpoint(rid("e"), "cdp_bazaar");
      const sibling = await mkEndpoint(rid("e"), "seller_retest_request");
      await mkSettled200(primary, 10);
      await mkSettled200(sibling, 4);
      const loaded = await loadSellerFacts(primary);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 2);

      seq++;
      const [lone] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: "lone.example/api", resourceUrl: "https://lone.example/api", source: "cdp_bazaar", network: NET, method: "GET", payTo: PAY_LOWER })
        .returning();
      await mkSettled200(lone.id as string, 3);
      const l = await loadSellerFacts(lone.id as string);
      assert.ok(l);
      assert.equal(l.facts.l1.n_settled, 1);
    });
  });
}
