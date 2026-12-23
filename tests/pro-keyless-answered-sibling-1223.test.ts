// 鍵なし Pro: answered_by_other_payment の released 行は期限内でも claimAndSettle しない（鍵ありと同じ）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pro-keyless-answered-sibling-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { keylessWorld, read } from "./helpers/receive-worlds";
import { freshAccount, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { b64json } from "@/lib/x402/base-usdc";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";

const sign = async (account: ReturnType<typeof freshAccount>, validFor = 900) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

test("key-less Pro: answered_by_other_payment released row does not settle on resend inside validity", async () => {
  const w = await keylessWorld("unknown_executed");
  const account = freshAccount();
  assert.equal((await w.pay(await sign(account))).status, 503);
  w.mode.now = "settled";
  const unused = await sign(account, 900);
  const first = await read(await w.pay(unused));
  assert.equal(w.settles.length, 1);
  const again = await read(await w.pay(unused));
  assert.equal(w.settles.length, 1);
  assert.equal(String(again.tx ?? ""), String(first.tx ?? ""));
});