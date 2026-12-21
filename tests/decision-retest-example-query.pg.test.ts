// ============================================================
// クエリ付きの売り手測り直しの購入を、宣言した例と一致するときだけ元の出品の判定へ数える
// （2026-12-21）。旗 off では今の resource_id 一致だけ。例のクエリ経路は配達も失敗も読む。
// 同じ resource_id の兄弟は今までどおり配達だけ。盲検は publicPurchaseVisible で除く。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_retestgrade_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/decision-retest-example-query.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision retest example query (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("loadSellerFacts / decide: declared example query on a seller retest reaches the listing only under the flag", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { canonicalUrl, resourceId } = await import("@/lib/ids/canonical");
    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const NET = "eip155:8453";
    const PAY = "0x52ab53912d37759b2ad364f22dd06b16714b6c06";
    const PAY_CHECKSUM = "0x52Ab53912D37759B2ad364f22dD06B16714b6C06";
    const OTHER_PAY = "0x" + "b".repeat(40);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    let seq = 0;
    const FLAG = "DECISION_RETEST_EXAMPLE_QUERY";
    const prevFlag = process.env[FLAG];
    const listingUrl = (host: string) => `https://${host}/report`;
    const retestUrl = (host: string, q = "symbol=ETH") => `https://${host}/report?${q}`;

    const mkListing = async (
      host: string,
      over: { payTo?: string; declaredInput?: unknown; url?: string } = {},
    ) => {
      seq++;
      const url = over.url ?? listingUrl(host);
      const canon = canonicalUrl(url);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: normalizeResourceKey(url),
          resourceUrl: url,
          canonicalUrl: canon?.url ?? url,
          resourceId: resourceId("GET", url),
          source: "cdp_bazaar",
          network: NET,
          method: "GET",
          payTo: over.payTo ?? PAY,
          status: "active",
          declaredInput: over.declaredInput ?? { query: "declared", body: "empty", queryParams: { symbol: "ETH" } },
        })
        .returning();
      return ep.id as string;
    };
    const mkRetest = async (host: string, over: { payTo?: string; url?: string } = {}) => {
      seq++;
      const url = over.url ?? retestUrl(host);
      const canon = canonicalUrl(url);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: normalizeResourceKey(url),
          resourceUrl: url,
          canonicalUrl: canon?.url ?? url,
          resourceId: resourceId("GET", url),
          source: "seller_retest_request",
          network: NET,
          method: "GET",
          payTo: over.payTo ?? PAY_CHECKSUM,
          status: "active",
        })
        .returning();
      return ep.id as string;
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
    const buy = async (ep: string, h: number, http: number, over: { payTo?: string; blindUntil?: Date | null } = {}) => {
      seq++;
      const tx = `0x${seq.toString(16).padStart(64, "0")}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: http,
        payloadNonEmpty: true,
        txHash: tx,
        network: NET,
        payTo: over.payTo ?? PAY,
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        amountUnits: "50000",
        blindUntil: over.blindUntil ?? null,
      });
      return tx;
    };
    const decidePayer = async (id: string) => {
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true });
      assert.ok(d);
      return d;
    };
    const withFlag = async (on: boolean, fn: () => Promise<void>) => {
      if (on) process.env[FLAG] = "true";
      else delete process.env[FLAG];
      try {
        await fn();
      } finally {
        if (prevFlag === undefined) delete process.env[FLAG];
        else process.env[FLAG] = prevFlag;
      }
    };

    await t.test("旗 off: 宣言した例のクエリの配達があっても、出品の判定は1バイトも変わらない", async () => {
      await withFlag(false, async () => {
        const listing = await mkListing("off.example");
        await probePass(listing);
        await buy(listing, 24 * 40, 200);
        const before = await decidePayer(listing);
        const retest = await mkRetest("off.example");
        await buy(retest, 2, 200);
        const after = await decidePayer(listing);
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.ok(loaded);
        assert.equal(loaded.facts.l1.n_attempts, 0, "旗 off では依頼の配達を数えない");
        assert.deepEqual(
          { recommendation: after.recommendation, reason_codes: after.reason_codes, evidence: after.evidence },
          { recommendation: before.recommendation, reason_codes: before.reason_codes, evidence: before.evidence },
        );
        assert.ok(after.reason_codes.includes("l1_stale"), `reason_codes=${after.reason_codes.join(",")}`);
      });
    });

    await t.test("一致する: 旗 on で例のクエリの配達が出品の l1_stale を外す", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("match.example");
        await probePass(listing);
        await buy(listing, 24 * 40, 200);
        const retest = await mkRetest("match.example");
        const tx = await buy(retest, 2, 200);
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.ok(loaded);
        assert.equal(loaded.facts.l1.n_settled, 1, "窓の中の依頼の配達を数える");
        const d = await decidePayer(listing);
        assert.ok(!d.reason_codes.includes("l1_stale"), `reason_codes=${d.reason_codes.join(",")}`);
        const delivered = d.reasons.find((r) => r.code === "l1_delivered");
        assert.ok(delivered, `reason_codes=${d.reason_codes.join(",")}`);
        const purchaseRef = delivered.evidence.find((e) => e.kind === "purchase");
        assert.ok(purchaseRef?.url?.includes(`/endpoints/${retest}/purchases`), purchaseRef?.url ?? "no purchase url");
        const l1Ev = (d as unknown as { evidence: { level?: string; url?: string }[] }).evidence.find((e) => e.level === "L1");
        assert.ok(l1Ev?.url?.includes(`/endpoints/${retest}/purchases`), l1Ev?.url ?? "no L1 evidence");
        assert.equal(purchaseRef?.id, `${NET}:${tx}`);
      });
    });

    await t.test("値が違う: 依頼のクエリが宣言例と違えば数えない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("diff.example");
        await probePass(listing);
        const retest = await mkRetest("diff.example", { url: retestUrl("diff.example", "symbol=BTC") });
        await buy(retest, 2, 200);
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
        const d = await decidePayer(listing);
        assert.ok(d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
      });
    });

    await t.test("宣言が無い: queryParams が保存されていなければ数えない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("nodecl.example", { declaredInput: { query: "declared", body: "empty" } });
        await probePass(listing);
        const retest = await mkRetest("nodecl.example");
        await buy(retest, 2, 200);
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
      });
    });

    await t.test("購入行の pay_to が違う: 依頼 endpoint は一致しても数えない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("prowpay.example");
        await probePass(listing);
        const retest = await mkRetest("prowpay.example");
        await buy(retest, 2, 500, { payTo: OTHER_PAY });
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
        const d = await decidePayer(listing);
        assert.ok(!d.reason_codes.includes("l1_paid_not_delivered"), `reason_codes=${d.reason_codes.join(",")}`);
      });
    });

    await t.test("購入行に pay_to が無い: 数えない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("nopayrow.example");
        await probePass(listing);
        const retest = await mkRetest("nopayrow.example");
        seq++;
        const tx = `0x${seq.toString(16).padStart(64, "0")}`;
        await db.insert(schema.x402L1Purchases).values({
          endpointId: retest,
          attemptedAt: hoursAgo(2),
          status: "settled",
          httpStatusPaid: 200,
          payloadNonEmpty: true,
          txHash: tx,
          network: NET,
          payTo: null,
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          amountUnits: "50000",
        });
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
      });
    });

    await t.test("method の大小: 出品 get と依頼 GET で例のクエリを数える", async () => {
      await withFlag(true, async () => {
        seq++;
        const url = listingUrl("methodcase.example");
        const canon = canonicalUrl(url);
        const [listing] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: normalizeResourceKey(url),
            resourceUrl: url,
            canonicalUrl: canon?.url ?? url,
            resourceId: resourceId("GET", url),
            source: "cdp_bazaar",
            network: NET,
            method: "get",
            payTo: PAY,
            status: "active",
            declaredInput: { query: "declared", body: "empty", queryParams: { symbol: "ETH" } },
          })
          .returning();
        await probePass(listing.id as string);
        const retest = await mkRetest("methodcase.example");
        await buy(retest, 2, 200);
        const loaded = await loadSellerFacts(listing.id as string, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_settled, 1);
      });
    });

    await t.test("pay_to が違う: 依頼の pay_to が出品と違えば数えない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("pay.example");
        await probePass(listing);
        const retest = await mkRetest("pay.example", { payTo: OTHER_PAY });
        await buy(retest, 2, 200, { payTo: OTHER_PAY });
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
      });
    });

    await t.test("伏せた購入: 盲検中の依頼の配達は公開の判定に出ない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("blind.example");
        await probePass(listing);
        const retest = await mkRetest("blind.example");
        await buy(retest, 2, 200, { blindUntil: new Date(Date.now() + 7 * 86_400_000) });
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loaded?.facts.l1.n_attempts, 0);
        const d = await decidePayer(listing);
        assert.ok(d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
      });
    });

    await t.test("同じ resource_id・URL が一致する依頼の失敗は旗 on でも旗 off と同じ判定", async () => {
      await withFlag(true, async () => {
        const url = "https://ex.example/q?chain=eth";
        const listing = await mkListing("ridmatch.example", {
          url,
          declaredInput: { query: "declared", body: "empty", queryParams: { chain: "eth" } },
        });
        await probePass(listing);
        const onBefore = await decidePayer(listing);
        const canon = canonicalUrl(url);
        const rid = resourceId("GET", url);
        const [retest] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: normalizeResourceKey(url),
            resourceUrl: url,
            canonicalUrl: canon?.url ?? url,
            resourceId: rid,
            source: "seller_retest_request",
            network: NET,
            method: "GET",
            payTo: PAY_CHECKSUM,
            status: "active",
          })
          .returning();
        await buy(retest.id as string, 2, 500);
        const loadedOn = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.equal(loadedOn?.facts.l1.n_attempts, 0, "例クエリ経路に同じ resource_id は入れない");
        const onAfter = await decidePayer(listing);
        assert.ok(!onAfter.reason_codes.includes("l1_paid_not_delivered"), `reason_codes=${onAfter.reason_codes.join(",")}`);
        assert.deepEqual(
          { recommendation: onAfter.recommendation, reason_codes: onAfter.reason_codes, evidence: onAfter.evidence },
          { recommendation: onBefore.recommendation, reason_codes: onBefore.reason_codes, evidence: onBefore.evidence },
        );
      });
      await withFlag(false, async () => {
        const url = "https://ex2.example/q?chain=eth";
        const listing = await mkListing("ridmatch-off.example", {
          url,
          declaredInput: { query: "declared", body: "empty", queryParams: { chain: "eth" } },
        });
        await probePass(listing);
        const offBefore = await decidePayer(listing);
        const canon = canonicalUrl(url);
        const rid = resourceId("GET", url);
        const [retest] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: normalizeResourceKey(url),
            resourceUrl: url,
            canonicalUrl: canon?.url ?? url,
            resourceId: rid,
            source: "seller_retest_request",
            network: NET,
            method: "GET",
            payTo: PAY_CHECKSUM,
            status: "active",
          })
          .returning();
        await buy(retest.id as string, 2, 500);
        const offAfter = await decidePayer(listing);
        assert.deepEqual(
          { recommendation: offAfter.recommendation, reason_codes: offAfter.reason_codes },
          { recommendation: offBefore.recommendation, reason_codes: offBefore.reason_codes },
        );
      });
    });

    await t.test("失敗の届き方: 例のクエリの売り手側の失敗は出品に届く。同じ resource_id の兄弟の失敗は今までどおり届かない", async () => {
      await withFlag(true, async () => {
        const listing = await mkListing("fail.example");
        await probePass(listing);
        const retest = await mkRetest("fail.example");
        await buy(retest, 2, 500);
        const loaded = await loadSellerFacts(listing, { includeSiblingPurchases: true });
        assert.ok(loaded);
        assert.equal(loaded.facts.l1.n_attempts, 1, "例のクエリの失敗を数える");
        const d = await decidePayer(listing);
        assert.ok(!d.reason_codes.includes("l1_not_attempted"), `reason_codes=${d.reason_codes.join(",")}`);
        assert.ok(d.reason_codes.includes("l1_paid_not_delivered"), `reason_codes=${d.reason_codes.join(",")}`);

        const sameRidListing = await mkListing("same.example", { url: "https://same.example/convert" });
        await probePass(sameRidListing);
        const sameRidRetestUrl = "https://same.example/convert";
        const [same] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: normalizeResourceKey(sameRidRetestUrl),
            resourceUrl: sameRidRetestUrl,
            canonicalUrl: canonicalUrl(sameRidRetestUrl)?.url ?? sameRidRetestUrl,
            resourceId: resourceId("GET", sameRidRetestUrl),
            source: "seller_retest_request",
            network: NET,
            method: "GET",
            payTo: PAY,
            status: "active",
          })
          .returning();
        await buy(same.id as string, 2, 500);
        const sameLoaded = await loadSellerFacts(sameRidListing, { includeSiblingPurchases: true });
        assert.equal(sameLoaded?.facts.l1.n_attempts, 0, "同じ resource_id の兄弟の失敗は数えない");
        const sameD = await decidePayer(sameRidListing);
        assert.ok(sameD.reason_codes.includes("l1_not_attempted"), `reason_codes=${sameD.reason_codes.join(",")}`);
      });
    });

    // 51 件目の一致する失敗が届く pg 試験は置かない。
    // 候補 SQL は s.resource_key = 出品の resource_key かつ s.source = seller_retest_request。
    // schema.ts 819 行: uniqueIndex("x402_endpoints_key_source_unique").on(t.resourceKey, t.source)
    // 同じ resource_key かつ同じ source の行は 1 つしか作れないので、1 出品の候補は高々 1 件。
    await t.test("resource_key と source の一意制約で、1 出品に seller_retest_request 候補は 2 件作れない", async () => {
      const listing = await mkListing("uniq.example");
      await mkRetest("uniq.example");
      await assert.rejects(() => mkRetest("uniq.example"));
      void listing;
    });
  });
}
