// ============================================================
// 2027-01-01.1: 兄弟購入の目録 shadow（twin-shape）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  assembleSellerFacts,
  l1NotCountedOf,
  l1TimelineOf,
  l0UnverifiedCauseOf,
  sellerFactsFallbackOpts,
  shouldReloadSellerFactsWithoutSiblings,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import {
  attachCatalogSiblingL2ToDetail,
  bodyHeadCompleteJson,
  catalogSiblingL2Shadow,
  catalogSiblingShadowMatchForCatalog,
} from "@/lib/observatory/catalog-sibling-l2";
import { BODY_HEAD_CHARS, catalogDeclarationHash } from "@/lib/observatory/l2-check";

const NOW = new Date("2027-01-06T13:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v), "utf8").digest("hex");

/** packlens withdrawals 型: 目録に必須 5 キー。 */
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
const PACKLENS_BODY = JSON.stringify({
  id: "w1",
  status: "ok",
  amount: "1",
  currency: "USDC",
  created_at: "2026-12-30T00:00:00Z",
});
const EXAMPLE_ONLY = { id: "w1", status: "ok", amount: "1", currency: "USDC", created_at: "2026-12-30T00:00:00Z" };
const SIB = "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa";

const passProbe = { probedAt: hoursAgo(1), verdict: "pass" as const, dialect: "v2" as const, failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" };

function exampleQuerySiblingPurchase(over: Partial<PurchaseInput> = {}): PurchaseInput {
  return { ...siblingPurchase(), siblingListing: true, exampleQuerySibling: true, ...over };
}

function siblingPurchase(over: Partial<PurchaseInput> = {}): PurchaseInput {
  const exHash = sha(EXAMPLE_ONLY);
  const catHash = sha(PACKLENS_CATALOG);
  return {
    attemptedAt: hoursAgo(2),
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: "match",
    txHash: "0xabc",
    network: "eip155:8453",
    payTo: "0xabc",
    contentType: "application/json",
    siblingListing: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r1",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
    ...over,
  };
}

function decide(sib: PurchaseInput, over: Partial<SellerFactsInput> = {}) {
  const input: SellerFactsInput = {
    probes: [passProbe],
    purchases: [sib],
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: PACKLENS_CATALOG,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: sib.attemptedAt,
    lastSignedAttemptAt: sib.attemptedAt,
    lastDeliveredAt: sib.attemptedAt,
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
    ...over,
  };
  const l1Timeline = l1TimelineOf(input, NOW.getTime());
  const facts = assembleSellerFacts(input, { l1Timeline });
  const d = decidePayer(facts, { l1NotCounted: l1NotCountedOf(input, NOW.getTime()), l0UnverifiedCause: l0UnverifiedCauseOf(input.probes), l1Timeline, now: NOW });
  return { d, facts };
}

test("packlens 形: 見本 match + catalogSibling match → ALLOW・l2_conform", () => {
  const { d, facts } = decide(siblingPurchase());
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
});

test("必須キーが 1 つ欠ける shadow mismatch → WARN", () => {
  const catHash = sha(PACKLENS_CATALOG);
  const sib = siblingPurchase({
    l2Detail: {
      ...siblingPurchase().l2Detail!,
      catalogSibling: { declarationHash: catHash, status: "mismatch", reason: "missing_keys", missing: ["created_at"] },
    },
  });
  const { d, facts } = decide(sib);
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("宣言ハッシュが買った後に変わった → WARN", () => {
  const sib = siblingPurchase({
    l2Detail: {
      ...siblingPurchase().l2Detail!,
      catalogSibling: { declarationHash: "0".repeat(64), status: "match", reason: null, missing: [] },
    },
  });
  const { d } = decide(sib);
  assert.equal(d.recommendation, "WARN");
});

test("切れた bodyHead だけでは読み直さない", () => {
  const head = '{"id":"w1"';
  assert.equal(bodyHeadCompleteJson(head), null);
  const base = siblingPurchase();
  const { catalogSibling: _drop, ...l2NoShadow } = base.l2Detail!;
  const sib = siblingPurchase({ bodyHead: head, l2Detail: l2NoShadow });
  const { d } = decide(sib);
  assert.equal(d.recommendation, "WARN");
});

test("完全な bodyHead の読み直しで ALLOW", () => {
  const sib = siblingPurchase({
    bodyHead: PACKLENS_BODY,
    l2Detail: {
      missing: [],
      declarationHash: sha(EXAMPLE_ONLY),
      responseHash: "r1",
      reason: null,
      liveOutputExample: { exampleHash: sha(EXAMPLE_ONLY) },
    },
  });
  const { d, facts } = decide(sib);
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
});

test("自身に届いた行があるとき兄弟を読まない", () => {
  const own: PurchaseInput = {
    ...siblingPurchase(),
    attemptedAt: hoursAgo(1),
    siblingListing: false,
    endpointId: undefined,
    l2Schema: "not_checked",
    httpStatusPaid: 202,
    asyncResultDelivered: true,
  };
  const sib = siblingPurchase();
  const input: SellerFactsInput = {
    probes: [passProbe],
    purchases: [own, sib],
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: PACKLENS_CATALOG,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: own.attemptedAt,
    lastSignedAttemptAt: own.attemptedAt,
    lastDeliveredAt: own.attemptedAt,
    catalogSiblingShadowEnabled: true,
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
  };
  const out: { l2FromSibling?: boolean } = {};
  assembleSellerFacts(input, { l1Timeline: l1TimelineOf(input, NOW.getTime()), out });
  assert.notEqual(out.l2FromSibling, true);
});

test("catalogSiblingL2Shadow は必須キーのある目録だけ記録する", () => {
  const shadow = catalogSiblingL2Shadow(PACKLENS_CATALOG, PACKLENS_BODY, "application/json", null);
  assert.equal(shadow?.status, "match");
  assert.equal(shadow?.declarationHash, catalogDeclarationHash(PACKLENS_CATALOG));
  assert.equal(catalogSiblingL2Shadow({ properties: { input: {} } }, "{}", "application/json", null), null);
});

test("catalogSiblingShadowMatchForCatalog: ハッシュ一致の match のみ true", () => {
  const catHash = catalogDeclarationHash(PACKLENS_CATALOG);
  assert.equal(
    catalogSiblingShadowMatchForCatalog(PACKLENS_CATALOG, { catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] } }, { shadowEnabled: true }),
    true,
  );
  assert.equal(
    catalogSiblingShadowMatchForCatalog(PACKLENS_CATALOG, { catalogSibling: { declarationHash: catHash, status: "mismatch", reason: "missing_keys", missing: ["x"] } }, { shadowEnabled: true }),
    false,
  );
});

test("sides が読めない再読込は兄弟を外し decisionAt は残す", () => {
  const decisionAt = new Date("2027-01-02T06:30:00.000Z");
  const next = sellerFactsFallbackOpts({ includeSiblingPurchases: true, decisionAt });
  assert.equal(next.includeSiblingPurchases, false);
  assert.equal(next.decisionAt, decisionAt);
});

test("目録の読み取りが失敗しても detail が返り、catalogSibling は not_checked", async () => {
  const db = { execute: async () => { throw new Error("neon timeout"); } };
  const out = await attachCatalogSiblingL2ToDetail(
    db as never,
    "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa",
    PACKLENS_BODY,
    "application/json",
    null,
    { declarationHash: "abc", status: "match", responseHash: "r", missing: [] },
    { declaredSchema: null, liveOutputExample: EXAMPLE_ONLY, liveOutputSchema: null },
  );
  assert.equal(out?.declarationHash, "abc");
  assert.deepEqual(out?.catalogSibling, {
    declarationHash: null,
    status: "not_checked",
    reason: "catalog_read_failed",
    missing: [],
  });
});

test("必須キー created_at が無い本文は shadow mismatch で ALLOW にしない", () => {
  const body = JSON.stringify({ id: "w1", status: "ok", amount: "1", currency: "USDC" });
  const shadow = catalogSiblingL2Shadow(PACKLENS_CATALOG, body, "application/json", null);
  assert.equal(shadow?.status, "mismatch");
  assert.ok(shadow?.missing.includes("created_at"));
  const catHash = catalogDeclarationHash(PACKLENS_CATALOG);
  const sib = siblingPurchase({
    l2Detail: {
      ...siblingPurchase().l2Detail!,
      catalogSibling: {
        declarationHash: catHash!,
        status: shadow!.status,
        reason: shadow!.reason,
        missing: shadow!.missing,
      },
    },
  });
  const { d } = decide(sib);
  assert.equal(d.recommendation, "WARN");
});

test("上限以上の完全 JSON は bodyHead から ALLOW にしない", () => {
  const body = JSON.stringify({
    id: "w1",
    status: "ok",
    amount: "1",
    currency: "USDC",
    created_at: "2026-12-30T00:00:00Z",
    pad: "x".repeat(BODY_HEAD_CHARS),
  });
  assert.ok(body.length >= BODY_HEAD_CHARS);
  assert.equal(JSON.parse(body).id, "w1");
  assert.equal(bodyHeadCompleteJson(body), null);
  const base = siblingPurchase();
  const { catalogSibling: _drop, ...l2NoShadow } = base.l2Detail!;
  const { d } = decide(siblingPurchase({ bodyHead: body, l2Detail: l2NoShadow }));
  assert.equal(d.recommendation, "WARN");
});

test("body_over_cap の影は match にしない", () => {
  const shadow = catalogSiblingL2Shadow(PACKLENS_CATALOG, PACKLENS_BODY, "application/json", "body_over_cap");
  assert.notEqual(shadow?.status, "match");
});

test("例クエリ兄弟: shadow match → ALLOW（2027-01-02.1 以降）", () => {
  const { d, facts } = decide(exampleQuerySiblingPurchase());
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
});

test("例クエリ兄弟: shadow mismatch → WARN", () => {
  const catHash = catalogDeclarationHash(PACKLENS_CATALOG);
  const sib = exampleQuerySiblingPurchase({
    l2Detail: {
      ...exampleQuerySiblingPurchase().l2Detail!,
      catalogSibling: { declarationHash: catHash, status: "mismatch", reason: "missing_keys", missing: ["created_at"] },
    },
  });
  const { d } = decide(sib);
  assert.equal(d.recommendation, "WARN");
});

test("照合に失敗した記録は、完全な bodyHead があっても支えにしない", () => {
  for (const catalogSibling of [
    { declarationHash: null, status: "not_checked", reason: "catalog_read_failed" as const, missing: [] },
    { declarationHash: catalogDeclarationHash(PACKLENS_CATALOG), status: "not_checked", reason: null, missing: [] },
  ]) {
    const { d } = decide(siblingPurchase({ bodyHead: PACKLENS_BODY, l2Detail: { ...siblingPurchase().l2Detail!, catalogSibling } }));
    assert.equal(d.recommendation, "WARN");
    assert.equal(d.reason_codes.includes("l2_conform"), false);
  }
});

test("見本は stale mismatch の置き換え候補に入らない", () => {
  const exHash = sha(EXAMPLE_ONLY);
  const own: PurchaseInput = {
    attemptedAt: hoursAgo(10),
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: "mismatch",
    txHash: "0xown",
    network: "eip155:8453",
    l2Detail: { missing: [], declarationHash: exHash, responseHash: "r-own", reason: null, liveOutputExample: null },
  };
  const binarySibling: PurchaseInput = {
    attemptedAt: hoursAgo(5),
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: "match",
    txHash: "0xsib",
    network: "eip155:8453",
    siblingListing: true,
    endpointId: SIB,
    l2Detail: { missing: [], declarationHash: exHash, responseHash: "r-sib", reason: null, binary: true } as unknown as PurchaseInput["l2Detail"],
  };
  const exampleSibling: PurchaseInput = {
    ...siblingPurchase({ attemptedAt: hoursAgo(1) }),
    exampleQuerySibling: true,
    endpointId: "22222222-2222-4222-8222-222222222222",
    l2Detail: { ...siblingPurchase().l2Detail!, catalogSibling: undefined },
  };
  const baseInput: Partial<SellerFactsInput> = {
    purchases: [own, binarySibling],
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  };
  const withExample: Partial<SellerFactsInput> = { ...baseInput, purchases: [own, binarySibling, exampleSibling] };
  const run = (over: Partial<SellerFactsInput>) => {
    const input: SellerFactsInput = {
      probes: [passProbe],
      purchases: over.purchases ?? [],
      settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
      payees: [],
      declaredSchema: PACKLENS_CATALOG,
      method: "GET",
      declaredInput: null,
      lastAttemptAt: own.attemptedAt,
      lastSignedAttemptAt: own.attemptedAt,
      lastDeliveredAt: own.attemptedAt,
      catalogSiblingShadowEnabled: true,
      exampleQuerySiblingL2Enabled: true,
      siblingDeclaredSchemaByEndpointId: { [SIB]: null },
      listingNetwork: "eip155:8453",
      listingPayTo: "0xabc",
      ...over,
    };
    const l1Timeline = l1TimelineOf(input, NOW.getTime());
    const facts = assembleSellerFacts(input, { l1Timeline });
    const d = decidePayer(facts, { l1NotCounted: l1NotCountedOf(input, NOW.getTime()), l0UnverifiedCause: l0UnverifiedCauseOf(input.probes), l1Timeline, now: NOW });
    return { d, facts };
  };
  const without = run(baseInput);
  const withEx = run(withExample);
  assert.deepEqual(
    { rec: withEx.d.recommendation, l2: withEx.facts.l2.status },
    { rec: without.d.recommendation, l2: without.facts.l2.status },
  );
});

test("sides が落ち続けても、読み直しは兄弟を外した1回で止まる", () => {
  const src = readFileSync("src/lib/decision/seller-facts.ts", "utf8");
  assert.match(src, /if \(shouldReloadSellerFactsWithoutSiblings\(sides, purchaseEndpointIds\.length\)\) \{\s*return loadSellerFacts\(endpointUuid, sellerFactsFallbackOpts\(opts\)\);/);
  assert.equal(shouldReloadSellerFactsWithoutSiblings(null, 2), true);
  assert.equal(shouldReloadSellerFactsWithoutSiblings(null, 1), false);
  assert.equal(shouldReloadSellerFactsWithoutSiblings({}, 2), false);
});
