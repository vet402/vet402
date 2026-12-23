// 確認役が使用済みと言って received に入った行は、チェーンが読めない再送で settle しない（鍵あり・鍵なし）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pro-used-nonce-chain-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTHORIZATION_USED_BEFORE_RECORDED } from "@/lib/x402/next-step";
import { PRO_USDC_NETWORK, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { authHash, authorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { freshAccount, signBasePayment, nowSec } from "./helpers/receive-payment-signers";
import { keylessWorld, proWorld, read } from "./helpers/receive-worlds";

async function usedNonceKeyless() {
  const w = await keylessWorld();
  const account = freshAccount();
  const header = b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + 900 }));
  const baseVerify = w.deps.verifyPayment!;
  w.deps.verifyPayment = (async () => ({
    isValid: false,
    invalidReason: "invalid_exact_evm_payload_authorization_nonce",
  })) as typeof baseVerify;
  w.chain.faults.add("authorizationLogs");
  const first = await read(await w.pay(header));
  assert.equal(first.error, "pro_grant_pending", JSON.stringify(first));
  assert.equal(w.settles.length, 0);
  const again = await read(await w.pay(header));
  assert.equal(again.error, "payment_already_used", JSON.stringify(again));
  assert.equal(again.charged, "unknown");
  assert.equal(w.settles.length, 0);
}

test("key-less Pro: a received used-nonce row does not settle when the chain cannot be read", usedNonceKeyless);

test("Pro with API key: a received used-nonce row does not settle when the chain cannot be read", async () => {
  const w = await proWorld();
  const account = freshAccount();
  const signed = await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + 900 });
  const auth = (signed.payload as { authorization: Eip3009Authorization }).authorization;
  const key = authorizationKey(PRO_USDC_NETWORK, auth);
  const terms = paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC });
  const accountId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  await w.store.payment.insertReceived({
    ...key,
    authHash: authHash(auth),
    payTo: terms.payTo.toLowerCase(),
    asset: terms.asset.toLowerCase(),
    valueAtomic: PRO_USDC_PRICE_ATOMIC,
    validAfter: Number(auth.validAfter),
    validBefore: Number(auth.validBefore),
    product: "pro_usdc",
    bindingKind: "account",
    bindingValue: accountId,
    apiKeyId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    releaseReason: AUTHORIZATION_USED_BEFORE_RECORDED,
  });
  w.chain.faults.add("authorizationLogs");
  const header = b64json({ ...signed, accepted: terms });
  const res = await read(await w.pay(header));
  assert.equal(res.error, "payment_already_used", JSON.stringify(res));
  assert.equal(res.charged, "unknown");
  assert.equal(w.settles.length, 0);
});