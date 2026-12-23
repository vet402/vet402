// 鍵なし Pro: answered_by_other_payment の released 行は期限内でも claimAndSettle しない（鍵ありと同じ）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pro-keyless-answered-sibling-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { keylessWorld, read } from "./helpers/receive-worlds";
import { freshAccount, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { b64json, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { authorizationOfPayment } from "./helpers/pro-usdc-fakes";

const sign = async (account: ReturnType<typeof freshAccount>, validFor = 900) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

function nonceOf(header: string): string {
  const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as BasePaymentPayload;
  return authorizationOfPayment(payment).nonce.toLowerCase();
}

test("key-less Pro: answered_by_other_payment released row does not settle on resend inside validity", async () => {
  const w = await keylessWorld("unknown_executed");
  const account = freshAccount();
  const pHeader = await sign(account);
  const pNonce = nonceOf(pHeader);
  assert.equal((await w.pay(pHeader)).status, 503);
  w.mode.now = "settled";
  const qHeader = await sign(account, 900);
  const qNonce = nonceOf(qHeader);
  assert.notEqual(qNonce, pNonce);
  const qFirst = await read(await w.pay(qHeader));
  assert.equal(w.settles.length, 1);
  assert.equal(w.chain.consumed(account.address, qNonce), false, "Q nonce must stay unused on chain");
  const qRow = await w.payments.get({ network: "eip155:8453", payer: account.address.toLowerCase(), nonce: qNonce });
  assert.equal(qRow?.state, "released");
  assert.equal(qRow?.releaseReason, "answered_by_other_payment");
  assert.equal(w.settles[0]!.key.toLowerCase().includes(pNonce.slice(2)), true, "settle must use P's nonce");
  const origSibling = w.payments.proSettledSibling.bind(w.payments);
  w.payments.proSettledSibling = async () => null;
  try {
    await w.pay(qHeader);
  } finally {
    w.payments.proSettledSibling = origSibling;
  }
  assert.equal(w.settles.length, 1, "Q resend must not settle again");
  const pGrant = await read(await w.pay(pHeader));
  assert.equal(pGrant.ok, true);
  const pTx = String(pGrant.tx ?? "");
  assert.match(pTx, /^0x/);
  assert.equal(String(qFirst.tx ?? ""), pTx, "Q should carry P's tx");
});