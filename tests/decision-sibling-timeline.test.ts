// ============================================================
// 判定が兄弟行の購入を読むとき（2026-12-16）、「払ったのに届かなかった」を打ち消す区切り（cut）は
// 出品の行（endpoint_id）ごと。ある行の失敗を消せるのは同じ行の後の配達だけで、行をまたいで消さない。
// ここでは売り手の側（確定）の分類を sellerView で与え、本番と同じ材料（l1TimelineOf → decidePayer）で判定する。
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

function decideOf(purchases: PurchaseInput[]) {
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

test("対照: 兄弟の売り手の側（確定）の失敗 2 回で、後の配達が無ければ主行の判定も BLOCK", () => {
  const d = decideOf([sibling(sellerSide500(120)), sibling(sellerSide500(72))]);
  assert.equal(d.recommendation, "BLOCK", d.reason_codes.join(","));
});

test("N1: 兄弟の売り手の側（確定）の失敗は、同じ兄弟の後の配達で消え、主行は BLOCK にならない（兄弟だけの判定と同じ）", () => {
  const rows = [sellerSide500(120), sellerSide500(72), row(2)];
  const asSibling = decideOf(rows.map(sibling));
  const asOwn = decideOf(rows);
  assert.notEqual(asSibling.recommendation, "BLOCK", asSibling.reason_codes.join(","));
  assert.equal(asSibling.recommendation, asOwn.recommendation, `兄弟=${asSibling.reason_codes.join(",")} 自分=${asOwn.reason_codes.join(",")}`);
  assert.ok(!asSibling.reason_codes.includes("l1_paid_not_delivered"), asSibling.reason_codes.join(","));
});

test("N1: 行をまたいで消さない — 主行の売り手の側（確定）の失敗 2 回は、兄弟の後の配達では消えず BLOCK のまま", () => {
  const d = decideOf([sellerSide500(120), sellerSide500(72), sibling(row(2))]);
  assert.equal(d.recommendation, "BLOCK", d.reason_codes.join(","));
});

test("N1: 別の兄弟どうしでも消さない — 兄弟 A の失敗は兄弟 B の配達では消えない", () => {
  const other = (p: PurchaseInput): PurchaseInput => ({ ...p, siblingListing: true, endpointId: "eeeeeeee-eeee-4eee-beee-eeeeeeeeeeee" });
  const d = decideOf([sibling(sellerSide500(120)), sibling(sellerSide500(72)), other(row(2))]);
  assert.equal(d.recommendation, "BLOCK", d.reason_codes.join(","));
});
