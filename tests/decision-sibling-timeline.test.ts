// ============================================================
// 判定が兄弟行の購入を読むとき（2026-12-16）、兄弟の購入は「良い方の材料」だけ（siblingDeliveriesOnly）:
// 兄弟の配達は数えるが、兄弟の失敗（売り手の側（確定）を含む）は数えない。主行の失敗を打ち消す区切り（cut）は
// 主行の配達だけ。ここでは売り手の側（確定）の分類を sellerView で与え、本番と同じ材料
// （siblingDeliveriesOnly → l1TimelineOf → decidePayer）で判定する。
// DB の経路（loadSellerFacts → decide）は tests/decision-sibling-purchases.pg.test.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleSellerFacts,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1TimelineOf,
  rowViewOf,
  siblingDeliveriesOnly,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";

const NOW = new Date("2026-12-16T00:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const pass = (h: number): ProbeInput => ({ probedAt: hoursAgo(h), verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" });
const PROBES_OK = [pass(1), pass(3)];
const SIB = "ffffffff-ffff-4fff-bfff-ffffffffffff";

let seq = 0;
const row = (h: number, over: Partial<PurchaseInput> = {}): PurchaseInput => ({
  attemptedAt: hoursAgo(h),
  status: "settled",
  latencyMs: 300,
  httpStatusPaid: 200,
  payloadNonEmpty: true,
  l2Schema: "no_declaration",
  txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
  network: "eip155:8453",
  l2Detail: null,
  requestMeta: {},
  ...over,
});
const sibling = (p: PurchaseInput): PurchaseInput => ({ ...p, siblingListing: true, endpointId: SIB });
/** /sellers が売り手の側（確定）に置いた、お金の動いた未配達の行。 */
const sellerSide500 = (h: number): PurchaseInput => {
  const p = row(h, { httpStatusPaid: 500 });
  const v = rowViewOf(p, { method: "GET", declaredSchema: null }, NOW.getTime());
  return { ...p, sellerView: { ...v, bucket: "seller", modeKey: "server_error_paid", held: null, money: "moved", delivered: false } };
};

function decideOf(raw: PurchaseInput[]) {
  const purchases = siblingDeliveriesOnly(raw, { method: "GET", declaredSchema: null }, NOW.getTime());
  const sorted = [...purchases].sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1));
  const input: SellerFactsInput = {
    probes: PROBES_OK,
    purchases: sorted,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: ["eip155:8453:0xb"],
    declaredSchema: null,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: sorted[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: null,
    lastDeliveredAt: null,
  };
  const l1Timeline = l1TimelineOf(input, NOW.getTime());
  const facts = assembleSellerFacts(input, { l1Timeline });
  return decidePayer(facts, {
    l1NotCounted: l1NotCountedOf(input, NOW.getTime()),
    l0UnverifiedCause: l0UnverifiedCauseOf(input.probes),
    l1Timeline,
    now: NOW,
  });
}

test("対照: 主行の売り手の側（確定）の失敗 2 回は BLOCK（この試験の材料が BLOCK を作れること）", () => {
  const d = decideOf([sellerSide500(120), sellerSide500(72)]);
  assert.equal(d.recommendation, "BLOCK", d.reason_codes.join(","));
});

test("兄弟の売り手の側（確定）の失敗が 2 回あっても、主行は BLOCK にならない（兄弟の失敗は数えない）", () => {
  const d = decideOf([sibling(sellerSide500(120)), sibling(sellerSide500(72))]);
  assert.notEqual(d.recommendation, "BLOCK", d.reason_codes.join(","));
  assert.ok(!d.reason_codes.includes("l1_paid_not_delivered"), d.reason_codes.join(","));
});

test("兄弟の売り手の側（確定）の失敗 2 回＋主行の配達: 主行だけの判定と同じ", () => {
  const own = decideOf([row(2)]);
  const d = decideOf([sibling(sellerSide500(120)), sibling(sellerSide500(72)), row(2)]);
  assert.equal(d.recommendation, own.recommendation, `兄弟あり=${d.reason_codes.join(",")} 主行だけ=${own.reason_codes.join(",")}`);
  assert.deepEqual(d.reason_codes, own.reason_codes);
});

test("主行の売り手の側（確定）の失敗 2 回は、兄弟の後の配達では消えず BLOCK のまま", () => {
  const d = decideOf([sellerSide500(120), sellerSide500(72), sibling(row(2))]);
  assert.equal(d.recommendation, "BLOCK", d.reason_codes.join(","));
});

test("siblingDeliveriesOnly: 主行の行は全部、兄弟の行は配達だけを残す", () => {
  const ownFail = row(10, { httpStatusPaid: 500 });
  const sibFail = sibling(row(9, { httpStatusPaid: 500 }));
  const sibOk = sibling(row(8));
  const kept = siblingDeliveriesOnly([ownFail, sibFail, sibOk], { method: "GET", declaredSchema: null }, NOW.getTime());
  assert.deepEqual(kept, [ownFail, sibOk]);
});
