import { test } from "node:test";
import assert from "node:assert/strict";
import { SELLER_RECEIPT_HEADER_MAX, sellerResponseHeadersOf } from "@/lib/observatory/seller-retest";

test("売り手の支払いのヘッダーを保存する（Goldsky の funding と balance）", () => {
  const h = new Headers({ "x-goldsky-x402-funding": "credit", "x-goldsky-x402-balance": "3890", "x-other": "no" });
  assert.deepEqual(sellerResponseHeadersOf(h), { "x-goldsky-x402-balance": "3890", "x-goldsky-x402-funding": "credit" });
  assert.equal(sellerResponseHeadersOf(new Headers({ "x-other": "no" })), null);
});

test("署名入りの領収書は切らずに置く。上限を超えたら長さだけを残す", () => {
  const fits = "a".repeat(SELLER_RECEIPT_HEADER_MAX);
  assert.deepEqual(sellerResponseHeadersOf(new Headers({ "Payment-Receipt": fits, "X-Paxiom-Receipt": "b.c" })), {
    "payment-receipt": fits,
    "x-paxiom-receipt": "b.c",
  });
  assert.deepEqual(sellerResponseHeadersOf(new Headers({ "Payment-Receipt": `${fits}a` })), {
    "payment-receipt:omitted_length": String(SELLER_RECEIPT_HEADER_MAX + 1),
  });
  assert.equal(sellerResponseHeadersOf(new Headers({ "Payment-Receipt": "" })), null);
});
