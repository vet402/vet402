// P が付与まで済んだあと、使わなかった Q を再送しても settle が増えない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pro-sibling-resend-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { keylessWorld, proWorld, read } from "./helpers/receive-worlds";
import { freshAccount, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { b64json } from "@/lib/x402/base-usdc";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import type { BasePaymentPayload } from "@/lib/x402/base-usdc";
import { authorizationOfPayment } from "./helpers/pro-usdc-fakes";

const sign = async (account: ReturnType<typeof freshAccount>, validFor = 900) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

function nonceOf(header: string): string {
  const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as BasePaymentPayload;
  return authorizationOfPayment(payment).nonce.toLowerCase();
}

async function assertSiblingResend(name: string, make: typeof proWorld | typeof keylessWorld) {
  const w = await make("unknown_executed");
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
  assert.equal(w.chain.consumed(account.address, qNonce), false, `${name}: Q nonce must stay unused on chain`);
  await w.pay(qHeader);
  assert.equal(w.settles.length, 1, `${name}: Q resend must not settle again`);
  const pGrant = await read(await w.pay(pHeader));
  assert.equal(pGrant.ok, true, `${name}: P must be granted ${JSON.stringify(pGrant)}`);
  const pTx = String(pGrant.tx ?? "");
  assert.match(pTx, /^0x/);
  assert.equal(String(qFirst.tx ?? ""), pTx, `${name}: Q should carry P's tx`);
  assert.equal(w.settles[0]!.key.toLowerCase().includes(pNonce.slice(2)), true);
}

for (const [name, make] of [
  ["Pro", proWorld],
  ["key-less Pro", keylessWorld],
] as const) {
  test(`${name}: unused signature after an earlier grant does not settle on resend`, async () => {
    await assertSiblingResend(name, make);
  });
}