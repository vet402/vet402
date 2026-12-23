// P が付与まで済んだあと、使わなかった Q を再送しても settle が増えない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pro-sibling-resend-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { keylessWorld, proWorld, read } from "./helpers/receive-worlds";
import { freshAccount, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { b64json } from "@/lib/x402/base-usdc";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";

const sign = async (account: ReturnType<typeof freshAccount>, validFor = 900) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

for (const [name, make] of [
  ["Pro", proWorld],
  ["key-less Pro", keylessWorld],
] as const) {
  test(`${name}: unused signature after an earlier grant does not settle on resend`, async () => {
    const w = await make("unknown_executed");
    const account = freshAccount();
    await w.pay(await sign(account));
    w.mode.now = "settled";
    const unused = await sign(account, 900);
    await read(await w.pay(unused));
    assert.equal(w.settles.length, 1);
    await w.pay(unused);
    assert.equal(w.settles.length, 1);
  });
}