// ============================================================
// purchaseOne の支払い後の分類。status と settled だけを決める。
// 入口: classifyPaidPurchaseResponse。fetch も DB もここでは走らない。
// ============================================================
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyPaidPurchaseResponse, type PaidPurchaseClassInput } from "@/lib/observatory/l1/classify-response";

const EVM_TX = `0x${"ab".repeat(32)}`;
const XRPL_TX = "ab".repeat(32);

function side(error: unknown): "vet402" | "seller_or_path" {
  return error === "ours" ? "vet402" : "seller_or_path";
}

function input(overrides: Partial<PaidPurchaseClassInput> = {}): PaidPurchaseClassInput {
  return {
    paid: { status: 200 },
    settlement: null,
    isSolana: false,
    isXrpl: false,
    isStellar: false,
    isHedera: false,
    isArcGateway: false,
    paidErrorRaw: null,
    transportFailureSide: side,
    ...overrides,
  };
}

test("200 で受領証が無ければ delivered_no_receipt であり settle_claimed ではない", () => {
  const row = classifyPaidPurchaseResponse(input());
  assert.equal(row.status, "delivered_no_receipt");
  assert.equal(row.settled, false);
  assert.equal(row.transportSide, null);
  assert.equal("amount" in row, false);
  assert.equal("payTo" in row, false);
  assert.equal("network" in row, false);
});

test("形の通った EVM の請求は settle_claimed。settled はオンチェーン確認ではない", () => {
  const row = classifyPaidPurchaseResponse(
    input({
      paid: { status: 200 },
      settlement: { success: true, transaction: EVM_TX },
    }),
  );
  assert.equal(row.status, "settle_claimed");
  assert.equal(row.settled, true);
  assert.equal(row.claimedAndWellFormed, true);
});

test("請求したが識別子が形を外れていれば unverifiable であり delivered_no_receipt に潰さない", () => {
  const row = classifyPaidPurchaseResponse(
    input({
      settlement: { success: true, transaction: "not-a-tx" },
    }),
  );
  assert.equal(row.status, "settle_claimed_unverifiable");
  assert.equal(row.settled, false);
  assert.equal(row.claimedSettlement, true);
  assert.equal(row.settlementTxWellFormed, false);
});

test("402 でも形の通った請求は settle_claimed のまま", () => {
  const row = classifyPaidPurchaseResponse(
    input({
      paid: { status: 402 },
      settlement: { success: true, transaction: EVM_TX },
    }),
  );
  assert.equal(row.status, "settle_claimed");
  assert.equal(row.settled, true);
});

test("応答が無ければ settle_failed で、帰属は渡した関数の戻り", () => {
  const ours = classifyPaidPurchaseResponse(input({ paid: null, paidErrorRaw: "ours" }));
  const seller = classifyPaidPurchaseResponse(input({ paid: null, paidErrorRaw: "other" }));
  assert.equal(ours.status, "settle_failed");
  assert.equal(ours.settled, false);
  assert.equal(ours.transportSide, "vet402");
  assert.equal(seller.transportSide, "seller_or_path");
});

test("応答があるときは transportFailureSide を呼ばない", () => {
  let calls = 0;
  const row = classifyPaidPurchaseResponse(
    input({
      transportFailureSide: () => {
        calls += 1;
        return "vet402";
      },
    }),
  );
  assert.equal(calls, 0);
  assert.equal(row.transportSide, null);
  assert.equal(row.status, "delivered_no_receipt");
});

test("Solana では EVM 形のハッシュを通さない", () => {
  const row = classifyPaidPurchaseResponse(
    input({
      isSolana: true,
      settlement: { success: true, transaction: EVM_TX },
    }),
  );
  assert.equal(row.status, "settle_claimed_unverifiable");
  assert.equal(row.settled, false);
});

test("XRPL では 0x の無い 64 桁を通す", () => {
  const row = classifyPaidPurchaseResponse(
    input({
      isXrpl: true,
      settlement: { success: true, transaction: XRPL_TX },
    }),
  );
  assert.equal(row.status, "settle_claimed");
  assert.equal(row.settled, true);
  assert.equal(row.settlementTxWellFormed, true);
});

test("Gateway は形の通った請求でも settled を true にしない", () => {
  const claimed = classifyPaidPurchaseResponse(
    input({
      isArcGateway: true,
      paid: { status: 200 },
      settlement: { success: true, transaction: EVM_TX },
    }),
  );
  assert.equal(claimed.status, "settle_claimed");
  assert.equal(claimed.settled, false);
  const refused = classifyPaidPurchaseResponse(
    input({
      isArcGateway: true,
      paid: { status: 500 },
      settlement: { success: true, transaction: EVM_TX },
    }),
  );
  assert.equal(refused.status, "settle_failed");
  assert.equal(refused.settled, false);
  const missing = classifyPaidPurchaseResponse(input({ isArcGateway: true, paid: null, paidErrorRaw: "ours" }));
  assert.equal(missing.status, "settle_failed");
  assert.equal(missing.settled, false);
  assert.equal(missing.transportSide, "vet402");
});
