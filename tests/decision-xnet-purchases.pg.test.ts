// ============================================================
// 別チェーンの掲載に記録された購入（2026-12-25.1・briefs/xnet-purchase.design.md の表）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/decision-xnet-purchases.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision xnet purchases (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("cross-network purchase rows", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const CELO = "eip155:42220";
    const BASE = "eip155:8453";
    const PAY = "0x20faaca5f980e29639a0fcc6dca6988e18ed333b";
    const OTHER_PAY = "0x" + "b".repeat(40);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    let seq = 0;

    const mkEndpoint = async (
      resourceId: string,
      source: string,
      over: { payTo?: string | null; network?: string | null; resourceId?: string | null } = {},
    ) => {
      seq++;
      const rid = over.resourceId === undefined ? resourceId : over.resourceId;
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `xnet-${resourceId.slice(0, 6)}.example/api`,
          resourceUrl: `https://xnet-${resourceId.slice(0, 6)}.example/api`,
          canonicalUrl: `https://xnet-${resourceId.slice(0, 6)}.example/api`,
          resourceId: rid,
          source,
          network: over.network === undefined ? CELO : over.network,
          method: "POST",
          payTo: over.payTo === undefined ? PAY : over.payTo,
          status: "active",
        })
        .returning();
      return ep.id as string;
    };

    const mkSettled200 = async (
      endpointId: string,
      h: number,
      over: { network?: string; payTo?: string; blindUntil?: Date | null; httpStatusPaid?: number } = {},
    ) => {
      seq++;
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: over.httpStatusPaid ?? 200,
        payloadNonEmpty: true,
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: over.network ?? CELO,
        payTo: over.payTo ?? PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
        blindUntil: over.blindUntil ?? null,
      });
    };

    const probePass = async (ep: string) => {
      for (const hr of [1, 3, 5]) {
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

    const rid = (c: string) => c.repeat(64);
    const siblingOpts = { includeSiblingPurchases: true as const };
    const decidePayer = async (id: string) => {
      invalidateDecisionCache();
      const d = await decide({
        role: "payer",
        observatoryId: id,
        operatorBlacklist: false,
        skipScore: true,
      });
      assert.ok(d);
      return d;
    };
    const l1Snapshot = (loaded: Awaited<ReturnType<typeof loadSellerFacts>> & object) => ({
      lastAttempt: loaded.lastAttempt,
      lastSigned: loaded.l1Timeline?.last_signed_attempt_at ?? null,
      l1: loaded.facts.l1,
    });

    await t.test("Celo 0件: Base 掲載下の Celo・同 payTo・届いた → L1 に数える", async () => {
      const celo = await mkEndpoint(rid("1"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("1"), "vet402_evm_lane", { network: BASE });
      await probePass(celo);
      await mkSettled200(base, 4, { network: CELO });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 1);
      const d = await decidePayer(celo);
      assert.ok(!d.reason_codes.includes("l1_not_attempted"));
    });

    await t.test("Celo 0件: Base 下に Base の購入だけ → 数えない", async () => {
      const celo = await mkEndpoint(rid("2"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("2"), "vet402_evm_lane", { network: BASE });
      await mkSettled200(base, 4, { network: BASE });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
    });

    await t.test("Celo 0件: Base 下に Celo・別 payTo → 数えない", async () => {
      const celo = await mkEndpoint(rid("3"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("3"), "vet402_evm_lane", { network: BASE });
      await mkSettled200(base, 4, { network: CELO, payTo: OTHER_PAY });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
    });

    await t.test("Celo 0件: Base 下に Celo・届かなかった → 数えない", async () => {
      const celo = await mkEndpoint(rid("4"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("4"), "vet402_evm_lane", { network: BASE });
      await mkSettled200(base, 4, { network: CELO, httpStatusPaid: 500 });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
    });

    await t.test("Celo に届いたあり + Base 下の古い Celo 届いた → 両方数え、L2 は自分優先", async () => {
      const DECLARED = { properties: { output: { properties: { example: { type: "object", properties: { id: { type: "string" } } } } } } };
      const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
      const declHash = catalogDeclarationHash(DECLARED);
      const l2Meta = () => ({
        l2: { missing: [], declarationHash: declHash, responseHash: "r-own", reason: null },
        contentType: "application/json",
      });
      const celo = await mkEndpoint(rid("5"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("5"), "vet402_evm_lane", { network: BASE });
      await db.update(schema.x402Endpoints).set({ declaredSchema: DECLARED }).where(sql`id = ${celo}::uuid`);
      const ownTx = `0x${"5a".repeat(32)}`;
      const newerOtherTx = `0x${"5b".repeat(32)}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: celo,
        attemptedAt: hoursAgo(10),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema: "match",
        rawResponseMeta: l2Meta(),
        txHash: ownTx,
        network: CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      await db.insert(schema.x402L1Purchases).values({
        endpointId: base,
        attemptedAt: hoursAgo(3),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema: "mismatch",
        rawResponseMeta: {
          l2: { missing: ["id"], declarationHash: declHash, responseHash: "r-other", reason: "missing_keys" },
          contentType: "application/json",
        },
        txHash: newerOtherTx,
        network: CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 2);
      assert.equal(loaded.l2PurchaseId, `${CELO}:${ownTx}`, "L2 は自分の行を読む（別掲載の新しい配達ではない）");
      assert.equal(loaded.siblingEvidenceEndpointIds?.l2 ?? null, null);
      assert.equal(loaded.facts.l2.status, "conform");
    });

    await t.test("Celo 最新が失敗 + Base 下 Celo 届いた → 自分の失敗は残る", async () => {
      const celo = await mkEndpoint(rid("6"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("6"), "vet402_evm_lane", { network: BASE });
      const failAt = hoursAgo(2);
      await db.insert(schema.x402L1Purchases).values({
        endpointId: celo,
        attemptedAt: failAt,
        status: "settled",
        httpStatusPaid: 500,
        payloadNonEmpty: true,
        txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
        network: CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      await mkSettled200(base, 6, { network: CELO });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 2);
      assert.equal(loaded.lastAttempt.status, "settled");
      assert.equal(loaded.lastAttempt.at, failAt.toISOString(), "最新試行は 2 時間前の自分の失敗");
    });

    await t.test("Base: Celo 掲載下の Base 購入 → 数える（対称）", async () => {
      const celo = await mkEndpoint(rid("7"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("7"), "vet402_evm_lane", { network: BASE });
      await mkSettled200(celo, 5, { network: BASE });
      const loaded = await loadSellerFacts(base, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 1);
    });

    await t.test("resource_id 無し → 自分だけ", async () => {
      const a = await mkEndpoint(rid("8"), "celo_discovery", { resourceId: null, network: CELO });
      const b = await mkEndpoint(rid("8"), "vet402_evm_lane", { resourceId: null, network: BASE });
      await mkSettled200(b, 3, { network: CELO });
      const loaded = await loadSellerFacts(a, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
    });

    await t.test("盲検中の行 → 見せない", async () => {
      const celo = await mkEndpoint(rid("9"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("9"), "vet402_evm_lane", { network: BASE });
      await mkSettled200(base, 3, { network: CELO, blindUntil: new Date(Date.now() + 86_400_000) });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
    });

    await t.test("根拠 URL は購入が記録されている掲載を指す", async () => {
      const celo = await mkEndpoint(rid("a"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("a"), "vet402_evm_lane", { network: BASE });
      await probePass(celo);
      await mkSettled200(base, 4, { network: CELO });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded?.verifiedTerms);
      assert.equal(loaded.siblingEvidenceEndpointIds?.verifiedTerms, base);
    });

    await t.test("届いた1件だけと、それより新しい届かなかった失敗があっても L1 の区切りは同じ", async () => {
      const celo = await mkEndpoint(rid("b"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("b"), "vet402_evm_lane", { network: BASE });
      await probePass(celo);
      await mkSettled200(base, 8, { network: CELO });
      const beforeLoaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(beforeLoaded);
      const beforeDecide = await decidePayer(celo);
      const before = { snap: l1Snapshot(beforeLoaded), l1_basis: beforeDecide.l1_basis };
      await mkSettled200(base, 2, { network: CELO, httpStatusPaid: 500 });
      const afterLoaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(afterLoaded);
      const afterDecide = await decidePayer(celo);
      assert.deepEqual(l1Snapshot(afterLoaded), before.snap);
      assert.deepEqual(afterDecide.l1_basis, before.l1_basis);
    });

    await t.test("届かなかった購入だけ → l1_not_attempted", async () => {
      const celo = await mkEndpoint(rid("d"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("d"), "vet402_evm_lane", { network: BASE });
      await probePass(celo);
      await mkSettled200(base, 3, { network: CELO, httpStatusPaid: 500 });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0);
      const d = await decidePayer(celo);
      assert.ok(d.reason_codes.includes("l1_not_attempted"));
    });

    await t.test("同チェーン兄弟の窓外配達だけ: L2 根拠の掲載 id は兄弟行", async () => {
      const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
      const DECLARED = { properties: { output: { properties: { example: { type: "object", properties: { id: { type: "string" } } } } } } };
      const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
      const declHash = catalogDeclarationHash(DECLARED);
      const l2Meta = () => ({
        l2: { missing: [], declarationHash: declHash, responseHash: "r-sib", reason: null },
        contentType: "application/json",
      });
      const celo = await mkEndpoint(rid("f"), "celo_discovery", { network: CELO });
      const sibling = await mkEndpoint(rid("f"), "seller_retest_request", { network: CELO });
      await db.update(schema.x402Endpoints).set({ declaredSchema: DECLARED }).where(sql`id = ${celo}::uuid`);
      const sibTx = `0x${"f1".repeat(32)}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: sibling,
        attemptedAt: daysAgo(50),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema: "match",
        rawResponseMeta: l2Meta(),
        txHash: sibTx,
        network: CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0, "窓外の届いただけなら L1 窓には数えない");
      assert.equal(loaded.l2PurchaseId, `${CELO}:${sibTx}`);
      assert.equal(loaded.siblingEvidenceEndpointIds?.l2, sibling);
    });

    await t.test("L2 窓の外: 古い届いた Celo と新しい届いた Base では Celo だけ読む", async () => {
      const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
      const DECLARED = { properties: { output: { properties: { example: { type: "object", properties: { id: { type: "string" } } } } } } };
      const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
      const declHash = catalogDeclarationHash(DECLARED);
      const l2Meta = (missing: string[]) => ({
        l2: { missing, declarationHash: declHash, responseHash: "r", reason: missing.length ? "missing_keys" : null },
        contentType: "application/json",
      });
      const celo = await mkEndpoint(rid("e"), "celo_discovery", { network: CELO });
      const base = await mkEndpoint(rid("e"), "vet402_evm_lane", { network: BASE });
      await db.update(schema.x402Endpoints).set({ declaredSchema: DECLARED }).where(sql`id = ${celo}::uuid`);
      await db.update(schema.x402Endpoints).set({ declaredSchema: DECLARED }).where(sql`id = ${base}::uuid`);
      const celoTx = `0x${"c1".repeat(32)}`;
      const baseTx = `0x${"b1".repeat(32)}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: base,
        attemptedAt: daysAgo(45),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema: "match",
        rawResponseMeta: l2Meta([]),
        txHash: celoTx,
        network: CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      await db.insert(schema.x402L1Purchases).values({
        endpointId: base,
        attemptedAt: daysAgo(5),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        l2Schema: "mismatch",
        rawResponseMeta: l2Meta(["id"]),
        txHash: baseTx,
        network: BASE,
        payTo: PAY,
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        amountUnits: "1000",
      });
      const loaded = await loadSellerFacts(celo, siblingOpts);
      assert.ok(loaded);
      assert.equal(loaded.facts.l1.n_settled, 0, "窓内にこの掲載の届いたは無い");
      assert.equal(loaded.facts.l2.status, "conform", "別チェーンの古い Celo 届いたを窓の外から読む");
      assert.equal(loaded.l2PurchaseId, `${CELO}:${celoTx}`);
    });
  });
}