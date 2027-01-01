import { test } from "node:test";
import assert from "node:assert/strict";
import { presentDecision, type DecisionResult } from "@/lib/decision/decide";
import {
  SHARED_LISTING_OTHERS_MESSAGE,
  othersForPublic,
  publicSellerFacts,
  redactSellerFactsForPublic,
} from "@/lib/decision/per-listing-settlement-public";
import {
  listingNetworksEquivalent,
  sharedListingPayeeFromScan,
  perListingSettlementReadable,
} from "@/lib/decision/shared-listing-payee";
import type { SellerFacts } from "@/lib/decision/types";
import { othersOf } from "@/lib/answer-summary/others";
import { decidePayer } from "@/lib/decision/rules";

const baseFacts = (): SellerFacts => ({
  l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null },
  l1: {
    n_delivered: 1,
    n_settled: 1,
    n_attempts: 1,
    n_inconclusive: 0,
    n_probe_error: 0,
    p50_ms: null,
    p95_ms: null,
    last_purchase_id: null,
    observed_at: null,
    last_attempt_at: null,
  },
  l2: { status: "undeclared", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: null,
  availability_30d: null,
  offer_stability: "unknown",
  payees: ["eip155:8453:0xabc"],
  settlement_30d_real: 41,
  settlement_30d_raw: 44,
  settlement_30d_test: 1,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 7,
  wash_dominated: false,
  demand_shape: {
    window_days: 30,
    distinct_payers: 7,
    settlements: 41,
    top_payer_amount_share: 0.2,
    hhi: 0.1,
    repeat_payer_share: 0.3,
    excluded_vet402_settlements: 0,
    basis: "count",
    note: "The shape of demand, not a finding of fraud.",
  },
});

test("base と eip155:8453 は同じ網", () => {
  assert.equal(listingNetworksEquivalent("base", "eip155:8453"), true);
  assert.equal(listingNetworksEquivalent("solana:mainnet", "eip155:8453"), false);
});

test("scan: 一致あり・上限・なし", () => {
  assert.equal(sharedListingPayeeFromScan(true, false), true);
  assert.equal(sharedListingPayeeFromScan(false, true), null);
  assert.equal(sharedListingPayeeFromScan(false, false), false);
});

test("readable は共有でないときだけ", () => {
  assert.equal(perListingSettlementReadable(false), true);
  assert.equal(perListingSettlementReadable(true), false);
  assert.equal(perListingSettlementReadable(null), false);
});

test("共有で公開 facts から決済欄を落とす。wash_dominated は残す", () => {
  const f = baseFacts();
  const out = redactSellerFactsForPublic(f);
  assert.equal(out.wash_dominated, false);
  assert.equal("settlement_30d_real" in out, false);
  assert.equal("demand_shape" in out, false);
  assert.deepEqual(publicSellerFacts(f, false), f);
  assert.equal("settlement_30d_real" in publicSellerFacts(f, true), false);
});

test("othersForPublic: 共有・不明では null、非共有では othersOf", () => {
  const f = baseFacts();
  assert.deepEqual(othersForPublic(f, false), othersOf(f));
  assert.equal(othersForPublic(f, true), null);
  assert.equal(othersForPublic(f, null), null);
});

test("presentDecision: 非共有の facts は 1 バイトも変わらない", () => {
  const facts = baseFacts();
  const d: DecisionResult = {
    evidence_age: null,
    subject: { type: "resource", id: "r", endpoint_id: "h", observatory_id: "o", canonical_url: "https://a.example/", method: "GET" },
    role: "payer",
    payer: null,
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    reasons: [],
    facts,
    spending_halted: false,
    not_attempted_reason: null,
    freshness: { l0: null, l1: null, l2: null },
    l1_basis: null,
    l1_result_unseen: null,
    verified_terms: null,
    catalog_pay_to: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    evidence: [],
    degraded: false,
    policy: "allow_only",
    refunds: null,
    rules_version: "test",
    registry: { status: "off", tx_hash: null },
    scoredAt: "2026-01-01T00:00:00.000Z",
    cacheExpiresAt: "2026-01-01T00:05:00.000Z",
    disclaimer: "d",
    alternatives: [],
    inputShapeHash: null,
  };
  const out = presentDecision(d, { includeScore: false });
  assert.deepEqual(out.facts, facts);
  const { catalog_pay_to: _c, ...want } = d;
  assert.equal(JSON.stringify(out), JSON.stringify(want));
  assert.equal("shared_listing_payee" in out, false);
});

test("presentDecision: 共有では決済欄を落とす", () => {
  const facts = baseFacts();
  const d: DecisionResult = {
    evidence_age: null,
    subject: { type: "resource", id: "r", endpoint_id: "h", observatory_id: "o", canonical_url: "https://a.example/", method: "GET" },
    role: "payer",
    payer: null,
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    reasons: [],
    facts,
    spending_halted: false,
    not_attempted_reason: null,
    freshness: { l0: null, l1: null, l2: null },
    l1_basis: null,
    l1_result_unseen: null,
    verified_terms: null,
    catalog_pay_to: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    evidence: [],
    degraded: false,
    policy: "allow_only",
    refunds: null,
    rules_version: "test",
    registry: { status: "off", tx_hash: null },
    scoredAt: "2026-01-01T00:00:00.000Z",
    cacheExpiresAt: "2026-01-01T00:05:00.000Z",
    disclaimer: "d",
    alternatives: [],
    inputShapeHash: null,
    shared_listing_payee: true,
  };
  const out = presentDecision(d, { includeScore: false });
  assert.equal("settlement_30d_real" in (out.facts as SellerFacts), false);
  assert.equal((out.facts as SellerFacts).wash_dominated, false);
  assert.equal("shared_listing_payee" in out, false);
  const unknown = presentDecision({ ...d, shared_listing_payee: null }, { includeScore: false });
  assert.equal("settlement_30d_real" in (unknown.facts as SellerFacts), false);
});

test("判定は共有でも変わらない（facts の数は内部のまま）", () => {
  const facts = baseFacts();
  const a = decidePayer(facts, {});
  facts.settlement_30d_real = 0;
  const b = decidePayer(facts, {});
  assert.equal(a.recommendation, b.recommendation);
  assert.deepEqual(a.reason_codes, b.reason_codes);
});

test("共有掲載の説明文", () => {
  assert.match(SHARED_LISTING_OTHERS_MESSAGE, /more than one URL with the same payTo and price/);
});
test("共有の文は summary だけが言い、組み立て用の欄は REST と MCP の答えに残らない", async () => {
  const { withoutOthers, withoutSharedListingNote } = await import("@/lib/api/check-answer-notes");
  const out = { a: 1, shared_listing_others_note: "x", others_30d: { payments: 1 } };
  assert.deepEqual(withoutOthers(out), { a: 1 });
  assert.deepEqual(withoutSharedListingNote(out), { a: 1, others_30d: { payments: 1 } });
  const { checkSellerOutput } = await import("@/lib/mcp/schemas");
  assert.equal("shared_listing_others_note" in checkSellerOutput.shape, false);
});

test("読みに失敗した時は分からない扱いで、件数だけを外し、ほかの欄は残す", async () => {
  const { readSharedListingPayee } = await import("@/lib/decision/shared-listing-payee");
  const { publicSellerFacts } = await import("@/lib/decision/per-listing-settlement-public");
  const shared = await readSharedListingPayee({ execute: async () => { throw new Error("connection reset"); } }, "00000000-0000-4000-8000-000000000099");
  assert.equal(shared, null);
  const facts = baseFacts();
  const pub = publicSellerFacts(facts, shared);
  assert.equal("settlement_30d_real" in pub, false);
  assert.equal("demand_shape" in pub, false);
  assert.equal(pub.wash_dominated, facts.wash_dominated);
  assert.deepEqual(pub.l1, facts.l1);
});

test("要約: 共有なら同じ欄に文、共有でなければ従来の文、分からない時は欄なし", async () => {
  const { othersText } = await import("@/lib/answer-summary/others");
  const { SHARED_LISTING_OTHERS_MESSAGE } = await import("@/lib/decision/per-listing-settlement-public");
  const src = (await import("node:fs")).readFileSync("src/lib/answer-summary/before-pay.ts", "utf8");
  assert.match(src, /input\.shared_listing_others_note\s*\? \{ others_30d: input\.shared_listing_others_note \}\s*: input\.others_30d\s*\? \{ others_30d: othersText\(input\.others_30d\) \}\s*: \{\}/);
  assert.equal(typeof othersText, "function");
  assert.match(SHARED_LISTING_OTHERS_MESSAGE, /same payTo and price\.$/);
});
