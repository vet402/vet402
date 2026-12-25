// ============================================================
// 同じ resource_id の兄弟行の購入を、判定が読む（2026-12-16）。
// 買い直し（seller_retest_request）や別の取り込み口の行に付いた購入を、主行の判定が見落として
// l1_not_attempted / l1_stale の誤った WARN を出していた。読むのは pay_to と network が同じ兄弟だけ
// （EVM の pay_to は大小を区別しない）。盲検中（blind_until が先）の行は今までどおり除く。
// 2026-12-16 監査: 兄弟の購入を合わせるのは判定（decide）の L1。L2 は主行に読める配達が無いとき兄弟の match（2026-12-24）。
// facts の API と記録頁は、その行だけを読む。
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
    const mkSettled200 = async (
      endpointId: string,
      h: number,
      over: { payTo?: string; blindUntil?: Date | null; network?: string } = {},
    ) => {
      seq++;
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: over.network ?? NET,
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
      await mkSettled200(otherNet, 5, { network: "eip155:8453" });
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
    const DECLARED = {
      properties: {
        output: {
          properties: {
            example: { type: "object", required: ["result"], properties: { result: { type: "string" } } },
          },
        },
      },
    };
    const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
    const declHash = catalogDeclarationHash(DECLARED);
    const l2Meta = (l2Schema: "match" | "mismatch" | "no_declaration") => ({
      l2:
        l2Schema === "mismatch"
          ? { missing: ["result"], declarationHash: declHash, responseHash: "r1", reason: "missing_keys" }
          : l2Schema === "match"
            ? { missing: [], declarationHash: declHash, responseHash: "r2", reason: null }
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
    const mkCase = async (
      primaryL2: "match" | "mismatch" | "none",
      sibling: "match" | "no_declaration" | null,
    ) => {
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
      await probePass(p.id as string);
      const primaryTx =
        primaryL2 === "none" ? null : await mkDelivery(p.id as string, 48, primaryL2);
      let siblingTx: string | null = null;
      let siblingId: string | null = null;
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
        siblingId = sb.id as string;
        siblingTx = await mkDelivery(siblingId, 2, sibling);
      }
      return { id: p.id as string, primaryTx: primaryTx ?? "", siblingTx, siblingId };
    };
    const l2View = async ({ id, primaryTx }: { id: string; primaryTx: string }) => {
      const loaded = await loadSellerFacts(id, { includeSiblingPurchases: true });
      assert.ok(loaded);
      const d = await decidePayer(id);
      return {
        l2: loaded.facts.l2.status,
        l2PurchaseId: loaded.l2PurchaseId,
        l2Sibling: loaded.siblingEvidenceEndpointIds?.l2 ?? null,
        recommendation: d.recommendation,
        l2Codes: d.reason_codes.filter((c) => c.startsWith("l2_")),
      };
    };
    const cases = [
      { name: "主行 mismatch のみ", primary: "mismatch" as const, sibling: null, expectL2: "mismatch" },
      { name: "主行 mismatch＋兄弟 match", primary: "mismatch" as const, sibling: "match" as const, expectL2: "mismatch" },
      { name: "主行無し＋兄弟 match", primary: "none" as const, sibling: "match" as const, expectL2: "conform" },
      { name: "主行無し＋兄弟 no_declaration", primary: "none" as const, sibling: "no_declaration" as const, expectL2: "not_checked" },
      { name: "主行 conform のみ", primary: "match" as const, sibling: null, expectL2: "conform" },
    ] as const;
    for (const c of cases) {
      await t.test(`監査1 L2: ${c.name}`, async () => {
        const made = await mkCase(c.primary, c.sibling);
        const got = await l2View(made);
        assert.equal(got.l2, c.expectL2, `L2 status ${c.name}`);
        if (c.primary === "none" && c.sibling === "match") {
          assert.equal(got.l2Sibling, made.siblingId, "L2 根拠は兄弟行");
          assert.ok(made.siblingTx && String(got.l2PurchaseId).includes(made.siblingTx), "購入 id は兄弟の tx");
          assert.ok(got.l2Codes.includes("l2_conform"));
        }
        if (c.primary === "mismatch") {
          assert.equal(got.l2Sibling, null);
        }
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

    // ---- 再監査 1（中）: 兄弟の配達で、主行の「払ったのに届かなかった」を打ち消さない ----
    const buy = async (ep: string, h: number, http: number) => {
      seq++;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep,
        attemptedAt: hoursAgo(h),
        status: "settled",
        httpStatusPaid: http,
        payloadNonEmpty: true,
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: NET,
        payTo: PAY_LOWER,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
      });
      return `0x${seq.toString(16).padStart(64, "0")}`;
    };
    const paidFailureCase = async (withSibling: boolean) => {
      const r = (withSibling ? "7" : "8").repeat(64);
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      await buy(p, 100, 200); // 主行の古い配達
      await buy(p, 30, 500); // 主行の、払ったのに届かなかった 2 回
      await buy(p, 20, 500);
      let siblingId: string | null = null;
      if (withSibling) {
        siblingId = await mkEndpoint(r, "seller_retest_request");
        await buy(siblingId, 2, 200); // 兄弟（買い直し）の新しい配達
      }
      return { p, siblingId };
    };
    await t.test("再監査1: 主行 200@100h・500@30h・500@20h ＋ 兄弟 200@2h でも WARN・l1_paid_not_delivered のまま", async () => {
      const base = await paidFailureCase(false);
      const baseline = await decidePayer(base.p);
      assert.equal(baseline.recommendation, "WARN");
      assert.ok(baseline.reason_codes.includes("l1_paid_not_delivered"), `baseline=${baseline.reason_codes.join(",")}`);
      const sib = await paidFailureCase(true);
      const got = await decidePayer(sib.p);
      assert.equal(got.recommendation, "WARN", `reason_codes=${got.reason_codes.join(",")}`);
      assert.ok(got.reason_codes.includes("l1_paid_not_delivered"), `reason_codes=${got.reason_codes.join(",")}`);
    });

    // ---- 再監査 2（低）: 根拠が兄弟の購入なら、URL はその兄弟の購入の頁 ----
    await t.test("再監査2: verified_terms と L1 の根拠が兄弟の購入なら、URL は /endpoints/{兄弟id}/purchases", async () => {
      const primary = await mkEndpoint(rid("6"), "celo_discovery");
      await probePass(primary);
      const sibling = await mkEndpoint(rid("6"), "seller_retest_request");
      const tx = await buy(sibling, 3, 200);
      const d = await decidePayer(primary);
      const delivered = d.reasons.find((r) => r.code === "l1_delivered");
      assert.ok(delivered, `reason_codes=${d.reason_codes.join(",")}`);
      const purchaseRef = delivered.evidence.find((e) => e.kind === "purchase");
      assert.ok(purchaseRef, JSON.stringify(delivered.evidence));
      assert.equal(purchaseRef.id, `${NET}:${tx}`);
      assert.ok(purchaseRef.url?.endsWith(`/endpoints/${sibling}/purchases`), purchaseRef.url ?? "null");
      const l1Ev = (d as unknown as { evidence: { level?: string; url?: string }[] }).evidence.find((e) => e.level === "L1");
      assert.ok(l1Ev?.url?.endsWith(`/endpoints/${sibling}/purchases`), l1Ev?.url ?? "no L1 evidence");
    });

    // ---- 再監査 3（低）: 分類（sides）が読めないとき、兄弟の購入を主行の宣言で分類しない ----
    await t.test("再監査3: sides の読み込みに失敗したら、主行だけで読むのと同じ結果", async () => {
      const primary = await mkEndpoint(rid("5"), "celo_discovery");
      await buy(primary, 40, 500);
      const sibling = await mkEndpoint(rid("5"), "seller_retest_request");
      await buy(sibling, 3, 200);
      const ownOnly = await loadSellerFacts(primary);
      const textOf = (q: unknown): string => {
        const parts: string[] = [];
        const walk = (node: unknown, depth: number) => {
          if (node == null || depth > 8) return;
          if (typeof node === "string") return void parts.push(node);
          if (Array.isArray(node)) return void node.forEach((x) => walk(x, depth + 1));
          if (typeof node === "object") {
            const o = node as { value?: unknown; queryChunks?: unknown };
            if (Array.isArray(o.value)) parts.push(o.value.filter((v) => typeof v === "string").join(""));
            if (o.queryChunks) walk(o.queryChunks, depth + 1);
          }
        };
        walk((q as { queryChunks?: unknown }).queryChunks ?? q, 0);
        return parts.join(" ");
      };
      const original = db.execute.bind(db);
      const mocked = t.mock.method(db, "execute", (q: Parameters<typeof db.execute>[0]) => {
        if (textOf(q).includes("AS row_id")) return Promise.reject(new Error("sides read failed (test)"));
        return original(q);
      });
      try {
        const merged = await loadSellerFacts(primary, { includeSiblingPurchases: true });
        assert.ok(merged && ownOnly);
        assert.deepEqual(merged.facts.l1, ownOnly.facts.l1, "兄弟を外して主行だけの L1");
        assert.equal(merged.lastAttempt.at, ownOnly.lastAttempt.at);
      } finally {
        mocked.mock.restore();
      }
    });

    // ---- 規則（2026-12-16 監査 3 回目）: 兄弟の購入は「良い方の材料」だけ。兄弟の失敗は数えず、主行の失敗も消さない ----
    await t.test("N1: 主行は購入なし、兄弟 500@30h → 200@2h: ALLOW・l1_paid_not_delivered なし", async () => {
      const r = rid("4");
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      const sib = await mkEndpoint(r, "seller_retest_request");
      await buy(sib, 30, 500);
      await buy(sib, 2, 200);
      const got = await decidePayer(p);
      assert.equal(got.recommendation, "ALLOW", `主行=${got.reason_codes.join(",")}`);
      assert.ok(!got.reason_codes.includes("l1_paid_not_delivered"), `主行=${got.reason_codes.join(",")}`);
    });
    await t.test("M1: 主行 200@2h、兄弟 500@30h: 主行だけと同じ ALLOW", async () => {
      const r = rid("3");
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      await buy(p, 2, 200);
      const sib = await mkEndpoint(r, "seller_retest_request");
      await buy(sib, 30, 500);
      const got = await decidePayer(p);
      assert.equal(got.recommendation, "ALLOW", `主行=${got.reason_codes.join(",")}`);
    });
    await t.test("兄弟 A の失敗と兄弟 B の配達（主行は購入なし）: ALLOW（兄弟の失敗は数えない）", async () => {
      const r = rid("2");
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      const a = await mkEndpoint(r, "seller_retest_request");
      await buy(a, 30, 500);
      const b = await mkEndpoint(r, "pay_skills");
      await buy(b, 2, 200);
      const got = await decidePayer(p);
      assert.equal(got.recommendation, "ALLOW", `主行=${got.reason_codes.join(",")}`);
    });
    await t.test("P_NOT_ATTEMPTED: 主行は購入なし、兄弟 200@2h: ALLOW", async () => {
      const r = rid("1");
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      const sib = await mkEndpoint(r, "seller_retest_request");
      await buy(sib, 2, 200);
      const got = await decidePayer(p);
      assert.equal(got.recommendation, "ALLOW", `主行=${got.reason_codes.join(",")}`);
    });
    await t.test("P_STALE: 主行の配達は 40 日前（窓の外）、兄弟 200@2h: ALLOW", async () => {
      const r = rid("0");
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      await buy(p, 24 * 40, 200);
      const sib = await mkEndpoint(r, "seller_retest_request");
      await buy(sib, 2, 200);
      const got = await decidePayer(p);
      assert.equal(got.recommendation, "ALLOW", `主行=${got.reason_codes.join(",")}`);
    });
    await t.test("兄弟の失敗だけ（主行は購入なし）: 主行だけと同じ l1_not_attempted（兄弟は判定を悪くしない）", async () => {
      const r = "ab".repeat(32);
      const p = await mkEndpoint(r, "cdp_bazaar");
      await probePass(p);
      const sib = await mkEndpoint(r, "seller_retest_request");
      await buy(sib, 30, 500);
      const got = await decidePayer(p);
      assert.ok(got.reason_codes.includes("l1_not_attempted"), `主行=${got.reason_codes.join(",")}`);
      assert.ok(!got.reason_codes.includes("l1_paid_not_delivered"), `主行=${got.reason_codes.join(",")}`);
    });

    // ---- H1（高）: 兄弟の配達が多くても、主行の新しい失敗が窓の 200 行から押し出されない ----
    for (const n of [200, 500]) {
      await t.test(`H1: 主行 200@100h・500@20h ＋ 兄弟の配達 ${n} 件（20h より新しい）でも WARN・l1_paid_not_delivered`, async () => {
        const r = (n === 200 ? "c1" : "c2").repeat(32);
        const p = await mkEndpoint(r, "cdp_bazaar");
        await probePass(p);
        await buy(p, 100, 200);
        await buy(p, 20, 500);
        const sib = await mkEndpoint(r, "vet402_evm_lane");
        const rows = Array.from({ length: n }, (_, i) => {
          seq++;
          return {
            endpointId: sib,
            attemptedAt: hoursAgo(19 - (i * 18) / n),
            status: "settled",
            httpStatusPaid: 200,
            payloadNonEmpty: true,
            txHash: `0x${seq.toString(16).padStart(64, "0")}`,
            network: NET,
            payTo: PAY_LOWER,
            asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
            amountUnits: "1000",
          };
        });
        await db.insert(schema.x402L1Purchases).values(rows);
        // 主行の行の読める件数は、兄弟を読まないときと同じ。
        const { fetchL1WindowPurchaseRows } = await import("@/lib/decision/l1-window-purchases");
        const ownOnly = await fetchL1WindowPurchaseRows(db, p);
        const merged = await fetchL1WindowPurchaseRows(db, [p, sib], { siblingsDeliveredOnlyFor: p });
        assert.equal(merged.filter((x) => x.endpoint_id === p).length, ownOnly.length);
        assert.equal(merged.filter((x) => x.endpoint_id === sib).length, Math.min(n, 200));
        const got = await decidePayer(p);
        assert.equal(got.recommendation, "WARN", `主行=${got.reason_codes.join(",")}`);
        assert.ok(got.reason_codes.includes("l1_paid_not_delivered"), `主行=${got.reason_codes.join(",")}`);
      });
    }

    // 兄弟の売り手の側（確定）の失敗が主行を BLOCK にしないことは、分類の材料を直接与える unit 試験
    // （tests/decision-sibling-timeline.test.ts）で固定する。DB で確定の分類を作るには支払いの記録一式が要るため。
  });
}
