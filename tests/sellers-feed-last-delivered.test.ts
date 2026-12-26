// sellers.json の last_delivered_{network,pay_to,tx}_30d は、last_delivered_at_30d と同じ 1 件の購入の値だけを出す（2026-12-26）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { lastDeliveredPurchaseOf } from "@/lib/delivery/sellers-feed";

const row = (o: Record<string, unknown>) => ({
  attempted_at: "2026-12-20 01:02:03.456789+00",
  status: "settled",
  http_status_paid: 200,
  payload_non_empty: true,
  purchase_network: "eip155:42220",
  pay_to: "0xPaid",
  tx_hash: "0xTx",
  ...o,
});
const AT = "2026-12-20T01:02:03.456Z";
const NONE = { last_delivered_network_30d: null, last_delivered_pay_to_30d: null, last_delivered_tx_30d: null };
const HIT = { last_delivered_network_30d: "eip155:42220", last_delivered_pay_to_30d: "0xPaid", last_delivered_tx_30d: "0xTx" };

test("the three values come from the purchase at last_delivered_at", () => {
  assert.deepEqual(lastDeliveredPurchaseOf([row({ attempted_at: "2026-12-19 00:00:00+00", tx_hash: "0xOld" }), row({})], AT), HIT);
});

test("a newer purchase that did not deliver never lends its transaction", () => {
  const failed = row({ http_status_paid: 500, tx_hash: "0xFailed" });
  assert.deepEqual(lastDeliveredPurchaseOf([failed, row({})], AT), HIT);
  assert.deepEqual(lastDeliveredPurchaseOf([failed], AT), NONE);
  assert.deepEqual(lastDeliveredPurchaseOf([failed], null), NONE);
});

test("no delivery, another time, or a missing value gives three nulls, never a mix", () => {
  assert.deepEqual(lastDeliveredPurchaseOf([], AT), NONE);
  assert.deepEqual(lastDeliveredPurchaseOf([row({})], null), NONE);
  assert.deepEqual(lastDeliveredPurchaseOf([row({ attempted_at: "2026-12-19 00:00:00+00" })], AT), NONE);
  for (const k of ["purchase_network", "pay_to", "tx_hash"]) {
    assert.deepEqual(lastDeliveredPurchaseOf([row({ [k]: null })], AT), NONE, k);
  }
});

test("a purchase at that time with a missing value gives three nulls, and no other purchase fills in", () => {
  assert.deepEqual(lastDeliveredPurchaseOf([row({ pay_to: "0xA", tx_hash: null }), row({ pay_to: "0xB", tx_hash: "0xB" })], AT), NONE);
});
