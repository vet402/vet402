// 2026-12-23 高1・低2・低3: 鍵なし Pro。払い終えた署名は、時間がたっても結果を返し、二重に払わせない。
// 直す前は、+70 秒の再送が 402 valid_before_too_soon・charged:false と新しい支払い条件だけを返した。
// Run: env -u DATABASE_URL npx tsx --test tests/pro-keyless-resend-1223.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { handleProKeylessRecovery } from "@/lib/billing/pro-keyless-core";
import { PRO_KEYLESS_RECOVER_PATH } from "@/lib/billing/pro-keyless-plan";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { NextRequest } from "next/server";
import type { PrivateKeyAccount } from "viem/accounts";
import { freshAccount, newNonce, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { keylessWorld, proWorld, read, type Json } from "./helpers/receive-worlds";

setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

/** 以前の公式クライアントと同じ、期限 120 秒の署名。 */
const sign = async (account: PrivateKeyAccount, validFor = 120) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

function saysDoNotPayAgain(body: Json) {
  assert.match(body.detail ?? "", /Do not pay again/);
  assert.match(body.detail ?? "", /same PAYMENT-SIGNATURE/);
  assert.deepEqual(body.key_recovery, { url: PRO_KEYLESS_RECOVER_PATH, purpose: "pro_keyless_key_recovery" });
  assert.equal("accepts" in body, false, "no new payment terms next to an unfinished payment");
}

for (const later of [70, 200, 86_400]) {
  test(`settled, answer lost: the same signature ${later} s later returns the purchase and is not charged again`, async () => {
    const w = await keylessWorld();
    const account = freshAccount();
    const header = await sign(account);
    const first = await read(await w.pay(header));
    assert.equal(first.ok, true);
    w.clock.aheadMs = later * 1000;
    const again = await w.pay(header);
    const body = await read(again);
    assert.equal(again.status, 200, JSON.stringify(body));
    assert.equal(body.period_end, first.period_end);
    assert.equal(body.extended, false);
    assert.equal(body.api_key, null);
    assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(w.settles.length, 1);
    const recovered = await read(await w.recover(account));
    assert.match(String(recovered.api_key), /^vouch_live_/);
  });

  test(`facilitator timed out after the transfer ran: the same signature ${later} s later returns the purchase`, async () => {
    const w = await keylessWorld("unknown_executed");
    const account = freshAccount();
    const header = await sign(account);
    const lost = await w.pay(header);
    assert.equal(lost.status, 503);
    const lostBody = await read(lost);
    assert.equal(lostBody.charged, "unknown");
    saysDoNotPayAgain(lostBody);
    w.clock.aheadMs = later * 1000;
    const again = await read(await w.pay(header));
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(w.settles.length, 1);
    // 期限の後は署名がチェーンで誰でも読める。鍵は、財布の新しい署名が要る recover からだけ出す。
    if (later > 120) {
      assert.equal(again.api_key, null);
      assert.ok(again.key_recovery);
      assert.match(String((await read(await w.recover(account))).api_key), /^vouch_live_/);
    } else assert.match(String(again.api_key), /^vouch_live_/);
  });
}

test("a new signature after a lost answer returns the earlier payment and is not charged", async () => {
  const w = await keylessWorld("unknown_executed");
  const account = freshAccount();
  await w.pay(await sign(account));
  w.clock.aheadMs = 130_000;
  w.mode.now = "settled";
  const second = await read(await w.pay(await sign(account, 900)));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.new_signature_charged, false);
  assert.match(String(second.api_key), /^vouch_live_/);
  assert.equal(w.settles.length, 1);
});

for (const [name, make] of [["key-less Pro", keylessWorld], ["Pro", proWorld]] as const) {
  test(`${name}: a signature that was not used is not charged when a client sends it again on its own`, async () => {
    // 前の支払いの結果を返した署名は、確認待ち（validBefore + 60 秒）の後でも二度と引かない。
    const w = await make("unknown_executed");
    const account = freshAccount();
    await w.pay(await sign(account));
    w.mode.now = "settled";
    const unused = await sign(account, 900);
    for (const later of [5, 130, 400]) {
      w.clock.aheadMs = later * 1000;
      const body = await read(await w.pay(unused));
      assert.equal(body.new_signature_charged, false, `${later} s: ${JSON.stringify(body)}`);
    }
    assert.equal(w.settles.length, 1);
    // 新しく署名すれば、30 日足せる。
    const extended = await read(await w.pay(await sign(account, 1200)));
    assert.equal(extended.extended, true, JSON.stringify(extended));
    assert.equal(w.settles.length, 2);
  });

  test(`${name}: a signature held behind an unfinished payment pays once that payment can no longer move`, async () => {
    const w = await make("unknown_lost");
    const account = freshAccount();
    await w.pay(await sign(account));
    const held = await sign(account, 900);
    assert.equal((await w.pay(held)).status, 202);
    w.clock.aheadMs = 400_000;
    w.mode.now = "settled";
    const paid = await read(await w.pay(held));
    assert.equal(paid.extended, true, JSON.stringify(paid));
    assert.equal(w.settles.length, 2);
  });
}

test("while the chain has not decided, both the same and a new signature wait without new terms", async () => {
  const w = await keylessWorld("unknown_lost");
  const account = freshAccount();
  const header = await sign(account);
  await w.pay(header);
  const same = await w.pay(header);
  assert.equal(same.status, 202);
  saysDoNotPayAgain(await read(same));
  const fresh = await w.pay(await sign(account));
  assert.equal(fresh.status, 202);
  const body = await read(fresh);
  assert.match(body.detail ?? "", /Do not pay again/);
  assert.equal("accepts" in body, false);
  assert.equal(w.settles.length, 1);
});

test("recover works before the cron: it reads the chain, grants, and prints the key once", async () => {
  const w = await keylessWorld("unknown_executed");
  const account = freshAccount();
  await w.pay(await sign(account));
  const res = await w.recover(account);
  const body = await read(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.match(String(body.api_key), /^vouch_live_/);
  assert.equal(w.payments.ledger.size, 1);
});

test("recover before the chain has decided is 202, keeps the recovery signature usable, and grants nothing", async () => {
  const w = await keylessWorld("unknown_lost");
  const account = freshAccount();
  await w.pay(await sign(account));
  const wait = await w.recover(account);
  assert.equal(wait.status, 202);
  assert.equal((await read(wait)).charged, "unknown");
  assert.equal(w.directory.used.size, 0);
  // 期限が切れてチェーンで未使用と決まれば、払われていない。
  w.clock.aheadMs = 400_000;
  assert.equal((await w.recover(account)).status, 403);
  assert.equal(w.directory.keys.size, 0);
});

test("recover accepts a device clock 2 and 9 minutes ahead or behind, refuses 11, and answers 400 to a broken date", async () => {
  for (const minutes of [2, 9, -2, -9]) {
    const w = await keylessWorld();
    const account = freshAccount();
    await w.pay(await sign(account));
    assert.equal((await w.recover(account, minutes * 60_000)).status, 200, `${minutes} min`);
  }
  const w = await keylessWorld();
  const account = freshAccount();
  await w.pay(await sign(account));
  for (const minutes of [11, -11]) {
    const res = await w.recover(account, minutes * 60_000);
    assert.equal(res.status, 401);
    assert.match((await read(res)).detail ?? "", /clock/);
  }
  const broken = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
      method: "POST",
      body: JSON.stringify({ payer: account.address, issued_at: "yesterday", nonce: newNonce(), signature: "0x00" }),
    }),
    w.deps,
  );
  assert.equal(broken.status, 400);
});

test("insufficient funds, then funds arrive: the same signature pays once; after it expires a new one does", async () => {
  const w = await keylessWorld("failed");
  const account = freshAccount();
  const header = await sign(account);
  assert.equal((await w.pay(header)).status, 402);
  w.mode.now = "settled";
  const paid = await read(await w.pay(header));
  assert.match(String(paid.api_key), /^vouch_live_/, JSON.stringify(paid));
  assert.equal(w.payments.ledger.size, 1);

  const v = await keylessWorld("failed");
  const other = freshAccount();
  await v.pay(await sign(other));
  v.clock.aheadMs = 200_000;
  v.mode.now = "settled";
  assert.match(String((await read(await v.pay(await sign(other, 900)))).api_key), /^vouch_live_/);
  assert.equal(v.payments.ledger.size, 1);
});

for (const [name, make] of [["key-less Pro", keylessWorld], ["Pro", proWorld]] as const) {
  test(`${name}: a signature someone else already sent to the chain is granted, never called "not charged"`, async () => {
    const w = await make();
    const signed = await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account: freshAccount(), validBefore: nowSec() + 600 });
    const a = (signed.payload as { authorization: { from: string; to: string; value: string; nonce: string } }).authorization;
    assert.ok(w.chain.use({ ...a, validAfter: 0, validBefore: nowSec() + 600 }).ok);
    w.chain.faults.add("latestBlock");
    const unread = await w.pay(b64json(signed));
    const waiting = await read(unread);
    assert.equal(unread.status, 202, JSON.stringify(waiting));
    assert.equal(waiting.charged, "unknown");
    assert.equal("accepts" in waiting, false);
    w.chain.faults.clear();
    const res = await w.pay(b64json(signed));
    const body = await read(res);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(w.settles.length, 0);
  });
}

test("only the signature holder gets the result: the same payer and nonce with another signature learns nothing", async () => {
  const w = await keylessWorld();
  const account = freshAccount();
  const nonce = newNonce();
  const real = await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, nonce, validBefore: nowSec() + 600 });
  assert.equal((await w.pay(b64json(real))).status, 200);
  const forged = await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account: freshAccount(), nonce, validBefore: nowSec() + 600 });
  (forged.payload as { authorization: { from: string } }).authorization.from = account.address;
  const body = await read(await w.pay(b64json({ ...forged, accepted: paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC }) })));
  assert.equal(body.error, "signature_does_not_match_from");
  assert.equal("account_id" in body, false);
  assert.equal("api_key" in body, false);
});
