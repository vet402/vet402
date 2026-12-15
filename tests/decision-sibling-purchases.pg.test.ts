// ============================================================
// 同じ resource_id の兄弟行の購入を、判定が読む（2026-12-16）。
// 買い直し（seller_retest_request）や別の取り込み口の行に付いた購入を、主行の判定が見落として
// l1_not_attempted / l1_stale の誤った WARN を出していた。読むのは pay_to と network が同じ兄弟だけ
// （EVM の pay_to は大小を区別しない）。盲検中（blind_until が先）の行は今までどおり除く。
// 2026-12-16 監査: 兄弟の購入を合わせるのは判定（decide）の L1 だけ。L2 は主行自身の配達だけで読む
// （兄弟の l2_schema は兄弟の宣言で測ったもの）。facts の API と記録頁は、その行だけを読む。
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
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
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
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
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
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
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
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 2);

      seq++;
      const [lone] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: "lone.example/api", resourceUrl: "https://lone.example/api", source: "cdp_bazaar", network: NET, method: "GET", payTo: PAY_LOWER })
        .returning();
      await mkSettled200(lone.id as string, 3);
      const l = await loadSellerFacts(lone.id as string, { includeSiblingPurchases: true });
      assert.ok(l);
      assert.equal(l.facts.l1.n_settled, 1);
    });

    // ---- 監査 1（高）: L2 は主行自身の配達だけで読む ----
    const DECLARED = { properties: { output: { properties: { example: { required: ["result"], properties: { result: {} } } } } } };
    const l2Meta = (l2Schema: "match" | "mismatch" | "no_declaration") => ({
      l2:
        l2Schema === "mismatch"
          ? { missing: ["result"], declarationHash: "aa", responseHash: "r1", reason: "missing_required" }
          : l2Schema === "match"
            ? { missing: [], declarationHash: "bb", responseHash: "r2", reason: null }
            : { missing: [], declarationHash: null, responseHash: "r3", reason: null },
      contentType: "application/json",
    });
    let ridSeq = 0;
    const mkDelivery = async (endpointId: string, h: number, l2Schema: "match" | "mismatch" | "no_declaration") => {
      seq++;
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema,
        rawResponseMeta: l2Meta(l2Schema),
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: NET,
        payTo: PAY_LOWER,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      return `0x${seq.toString(16).padStart(64, "0")}`;
    };
    /** 主行（宣言あり）と、宣言の無い買い直しの兄弟。sibling が null なら兄弟の行を作らない（主行だけの基準）。 */
    const mkCase = async (primaryL2: "match" | "mismatch", sibling: "match" | "no_declaration" | null) => {
      ridSeq++;
      const r = `${ridSeq.toString(16).padStart(2, "0")}`.repeat(32);
      seq++;
      const [p] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `l2sib${ridSeq}.example/api`,
          resourceUrl: `https://l2sib${ridSeq}.example/api`,
          canonicalUrl: `https://l2sib${ridSeq}.example/api`,
          resourceId: r,
          source: "celo_discovery",
          network: NET,
          method: "GET",
          payTo: PAY_LOWER,
          status: "active",
          declaredSchema: DECLARED,
        })
        .returning();
      const primaryTx = await mkDelivery(p.id as string, 48, primaryL2);
      if (sibling) {
        const [sb] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: `l2sib${ridSeq}.example/api`,
            resourceUrl: `https://l2sib${ridSeq}.example/api`,
            canonicalUrl: `https://l2sib${ridSeq}.example/api`,
            resourceId: r,
            source: "seller_retest_request",
            network: NET,
            method: "GET",
            payTo: PAY_CHECKSUM,
            status: "active",
          })
          .returning();
        await mkDelivery(sb.id as string, 2, sibling);
      }
      return { id: p.id as string, primaryTx };
    };
    const l2View = async ({ id, primaryTx }: { id: string; primaryTx: string }) => {
      const loaded = await loadSellerFacts(id, { includeSiblingPurchases: true });
      assert.ok(loaded);
      const d = await decidePayer(id);
      return {
        l2: loaded.facts.l2.status,
        l2FromPrimary: loaded.l2PurchaseId === `${NET}:${primaryTx}`,
        recommendation: d.recommendation,
        l2Codes: d.reason_codes.filter((c) => c.startsWith("l2_")),
      };
    };
    const cases = [
      { name: "主行 mismatch のみ", primary: "mismatch", sibling: null },
      { name: "主行 mismatch＋兄弟 match", primary: "mismatch", sibling: "match" },
      { name: "主行 mismatch＋兄弟 no_declaration", primary: "mismatch", sibling: "no_declaration" },
      { name: "主行 conform のみ", primary: "match", sibling: null },
      { name: "主行 conform＋兄弟 no_declaration", primary: "match", sibling: "no_declaration" },
    ] as const;
    for (const c of cases) {
      await t.test(`監査1 L2: ${c.name} は主行だけの L2 と同じ判定`, async () => {
        const baseline = await l2View(await mkCase(c.primary, null));
        const got = await l2View(await mkCase(c.primary, c.sibling));
        assert.equal(baseline.l2, c.primary === "match" ? "conform" : "mismatch", "基準の L2");
        assert.equal(got.l2FromPrimary, true, "L2 の購入 ID は主行の配達");
        assert.deepEqual(got, baseline);
      });
    }

    // ---- 監査 3（低）: 兄弟が上限（50）を超えても、最新の購入がある行は落ちない ----
    await t.test("監査3: 兄弟が 50 行を超えても、id 順で最後の購入のある兄弟を読む", async () => {
      const primary = await mkEndpoint(rid("9"), "celo_discovery");
      for (let i = 0; i < 55; i++) await mkEndpoint(rid("9"), `filler_${i}`);
      const [last] = await db
        .insert(schema.x402Endpoints)
        .values({
          id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
          resourceKey: `sib-${rid("9").slice(0, 6)}.example/api`,
          resourceUrl: `https://sib-${rid("9").slice(0, 6)}.example/api`,
          resourceId: rid("9"),
          source: "seller_retest_request",
          network: NET,
          method: "POST",
          payTo: PAY_LOWER,
          status: "active",
        })
        .returning();
      await mkSettled200(last.id as string, 3);
      const loaded = await loadSellerFacts(primary, { includeSiblingPurchases: true });
      assert.equal(loaded?.facts.l1.n_settled, 1);
    });

    // ---- 監査 2（中）: facts の API・記録頁はその行だけ。合算は判定だけ ----
    await t.test("監査2: 既定の loadSellerFacts（facts API・トップの例）はその行だけを読み、記録頁と数が合う", async () => {
      const { readRecordSides } = await import("@/lib/sellers/reader");
      const primary = await mkEndpoint(rid("f"), "celo_discovery");
      const sibling = await mkEndpoint(rid("f"), "seller_retest_request");
      await mkSettled200(sibling, 6);
      await mkSettled200(sibling, 30);
      for (const id of [primary, sibling]) {
        const own = await loadSellerFacts(id);
        assert.ok(own);
        const sides = await readRecordSides(db, id);
        assert.equal(own.facts.l1.n_settled, sides.rows.size, `facts と記録頁の数（${id === primary ? "主行" : "兄弟"}）`);
      }
      const merged = await loadSellerFacts(primary, { includeSiblingPurchases: true });
      assert.equal(merged?.facts.l1.n_settled, 2, "判定だけが兄弟を合わせる");
    });
  });
}
