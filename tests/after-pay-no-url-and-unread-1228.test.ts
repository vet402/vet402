// url を渡さない問い・額を読めない問いの文と、after-pay だけの印がほかの読み手に漏れない事。
/* eslint-disable @typescript-eslint/no-explicit-any -- 網ごとの RPC の答えを真似る偽物 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { go, evm, xr, st, acc, list, SELLER, STRANGER, BASE, HASH, XRPL_TX } from "./helpers/after-pay-fake-chains";
import { readPaymentOnChain, classifyPaymentNetwork } from "@/lib/payment-proof/chain";
const E = "0x60a3e35cc4ba33e8699b11cfa08cb3788595954c";
test("url なしは、どの照合の結果でも this listing と言わない", async () => {
  const past = async () => [{ endpoint_id: "00000000-0000-4000-8000-000000000001", pay_to: SELLER, settled_payments: 1, last_settled_at: null }];
  const pay = { url: null, readers: evm(8453, [{ to: SELLER, amt: 7000 }]) };
  for (const [want, r] of [
    ["mismatch", { ...pay, byTx: acc(BASE, STRANGER, null) }],
    ["mismatch", { ...pay, byTx: acc("eip155:137", SELLER, null) }],
    ["past_payee_match", { ...pay, byTx: acc(BASE, STRANGER, null), x: { pastPayees: past } }],
    ["no_declaration", { ...pay, byTx: [list([])] }],
    ["payee_match_asset_unverified", { url: null, readers: evm(8453, [{ asset: E, to: SELLER, amt: 7000 }]) }],
    ["match", pay],
  ] as any) {
    const o = await go(r);
    assert.equal(o.payee.status, want);
    assert.doesNotMatch(o.summary.answer, /this listing/);
    assert.match(o.summary.next, /^Do not pay again\. First see whether 0x[0-9a-f]{40} is your wallet\. If it is not, [^.]+\. Check that payee\.listing\.url is the URL you paid, or ask again with url\. /);
  }
});
test("XRPL: 通貨名の無い受取額も「読めなかった」", async () => {
  const o = await go({ net: "xrpl:0", tx: XRPL_TX, rows: acc("xrpl:0", "rSeller", null), readers: xr({ value: "3" }) });
  assert.match(o.summary.answer, /could not read the amount of the payment/);
});
test("ほかの読み手の答えに after-pay だけの印を足さない", async () => {
  const n = classifyPaymentNetwork("stellar:pubnet") as any;
  const m = await readPaymentOnChain(
    n.network,
    HASH,
    null,
    st([
      { to: "G1", amt: "1" },
      { to: "G1", amt: "2" },
    ]) as any,
  );
  assert.deepEqual(Object.keys(m).sort(), ["amount", "asset", "block", "from", "state", "to"]);
});
