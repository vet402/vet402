// 2026-12-23 高1・低2・低3: 鍵なし Pro。払い終えた署名は、時間がたっても結果を返し、二重に払わせない。
// 直す前は、+70 秒の再送が 402 valid_before_too_soon・charged:false と新しい支払い条件だけを返した。
// Run: env -u DATABASE_URL npx tsx --test tests/pro-keyless-resend-1223.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { handleProKeylessRecovery } from "@/lib/billing/pro-keyless-core";
import { PRO_KEYLESS_RECOVER_PATH, PRO_KEYLESS_RECOVERY_PURPOSE, proKeylessRecoveryMessage } from "@/lib/billing/pro-keyless-plan";
import { hashApiKey } from "@/lib/db/api-keys";
import { authHash, authorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { NextRequest } from "next/server";
import { decodeFunctionData, encodeFunctionData, parseAbi, parseSignature, serializeSignature, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { freshAccount, newNonce, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { keylessWorld, proWorld, read, sellerPlanWorld, type Json, type ReceiveWorld } from "./helpers/receive-worlds";

const TRANSFER_WITH_AUTHORIZATION = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

/** 以前の公式クライアントと同じ、期限 120 秒の署名。 */
const sign = async (account: PrivateKeyAccount, validFor = 120) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));

function saysHowToGetTheKey(body: Json) {
  const r = body.key_recovery as { url: string; purpose: string; method: string; message: string };
  assert.equal(r.url, PRO_KEYLESS_RECOVER_PATH);
  assert.equal(r.purpose, "pro_keyless_key_recovery");
  assert.equal(r.method, "POST");
  assert.match(r.message, /^vet402\.com pro keyless key recovery\n/);
}

/** 鍵も内部の id も出ていない答え。 */
function printsNoSecret(body: Json) {
  assert.equal(body.api_key ?? null, null, JSON.stringify(body));
  assert.equal("account_id" in body || "key_id" in body, false, JSON.stringify(body));
  assert.equal(JSON.stringify(body).includes("vouch_live_"), false);
}

function saysDoNotPayAgain(body: Json) {
  assert.match(body.detail ?? "", /Do not pay again/);
  assert.match(body.detail ?? "", /same PAYMENT-SIGNATURE/);
  saysHowToGetTheKey(body);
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
    // 送った後の署名はチェーンで誰でも読める。鍵は、財布の新しい署名が要る recover からだけ出す。
    printsNoSecret(again);
    saysHowToGetTheKey(again);
    assert.match(String((await read(await w.recover(account))).api_key), /^vouch_live_/);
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
  printsNoSecret(second);
  saysHowToGetTheKey(second);
  assert.equal(w.settles.length, 1);
  assert.match(String((await read(await w.recover(account))).api_key), /^vouch_live_/);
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

/** vet402 が知らない間に、誰かがチェーンに出した支払い。 */
async function sentElsewhere(w: ReceiveWorld, amount: string) {
  const signed = await signBasePayment({ amount, account: freshAccount(), validBefore: nowSec() + 600 });
  const a = (signed.payload as { authorization: { from: string; to: string; value: string; nonce: string } }).authorization;
  assert.ok(w.chain.use({ ...a, validAfter: 0, validBefore: nowSec() + 600 }).ok);
  return b64json(signed);
}

test("key-less Pro: a payment someone else already sent to the chain goes to the wallet that paid, without a key", async () => {
  const w = await keylessWorld();
  const header = await sentElsewhere(w, PRO_USDC_PRICE_ATOMIC);
  w.chain.faults.add("latestBlock");
  const unread = await w.pay(header);
  const waiting = await read(unread);
  assert.equal(unread.status, 202, JSON.stringify(waiting));
  assert.equal(waiting.charged, "unknown");
  assert.equal("accepts" in waiting, false);
  w.chain.faults.clear();
  const res = await w.pay(header);
  const body = await read(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  printsNoSecret(body);
  assert.equal(w.settles.length, 0);
});

/** verifying の状態がまだ無い DB（移行の前）。verify が通ってから行を入れる道。 */
async function sellerPlanWorldBeforeVerifying() {
  const w = await sellerPlanWorld();
  w.deps.store.canWriteVerifying = async () => false;
  return w;
}

for (const [name, make] of [["Pro", proWorld], ["seller plan", sellerPlanWorld], ["seller plan without the verifying state", sellerPlanWorldBeforeVerifying]] as const) {
  test(`${name}: a payment vet402 has no record of is not given to whoever shows it, and is never called "not charged"`, async () => {
    // 公開の取引から誰でもヘッダを組み直せる。口座や host の持ち主と、払った人が同じだとは言えない（独立点検 低4）。
    const w = await make();
    const price = ((await read(await w.unsigned())).accepts as { amount: string }[])[0]!.amount;
    const header = await sentElsewhere(w, price);
    for (const later of [0, 30, 700, 90_000]) {
      w.clock.aheadMs = later * 1000;
      const res = await w.pay(header);
      const body = await read(res);
      if (later > 540 && name !== "seller plan") {
        // 期限の後は、この口に記録が無く、期限切れの署名として断る。
        assert.equal(res.status, 402);
        continue;
      }
      assert.equal(res.status, 409, `${later} s: ${JSON.stringify(body)}`);
      assert.equal(body.error, "payment_already_used");
      assert.equal(body.charged, "unknown");
      assert.match(body.detail ?? "", /support@vet402\.com/);
      assert.equal("accepts" in body || "period_end" in body, false);
    }
    assert.equal(w.settles.length, 0);
  });
}

for (const [name, make] of [["key-less Pro", keylessWorld], ["Pro", proWorld], ["seller plan", sellerPlanWorld]] as const) {
  test(`${name}: after a settle refused for funds, the advice is the signature that is accepted`, async () => {
    const w = await make("failed");
    const price = ((await read(await w.unsigned())).accepts as { amount: string }[])[0]!.amount;
    const account = freshAccount();
    const signFor = async (validFor: number) => b64json(await signBasePayment({ amount: price, account, validBefore: nowSec() + validFor }));
    const header = await signFor(600);
    const refused = await w.pay(header);
    const body = await read(refused);
    assert.equal(refused.status, 402);
    assert.equal(body.charged, false);
    const samePays = name !== "seller plan";
    assert.match(body.detail ?? "", samePays ? /send this same PAYMENT-SIGNATURE again before \d{4}-\S+, or sign again after \d{4}-/ : /sign again after \d{4}-/);
    assert.match(body.detail ?? "", /Until then a new signature is not accepted/);
    // 案内のとおり: 期限の前の新しい署名は受けない。同じ署名は、Pro と鍵なし Pro では払え、売り手枠では使わない。
    w.mode.now = "settled";
    assert.ok([202, 409].includes((await w.pay(await signFor(900))).status));
    const paid = await read(await w.pay(header));
    assert.equal(paid.ok, samePays ? true : undefined, JSON.stringify(paid));
    assert.equal(w.settles.length, samePays ? 2 : 1);
    if (!samePays) assert.match(paid.detail ?? "", /sign again after \d{4}-/);

    // 案内のとおり: 期限の後は、新しい署名で払える。
    const v = await make("failed");
    const again = freshAccount();
    const first = b64json(await signBasePayment({ amount: price, account: again, validBefore: nowSec() + 600 }));
    const until = Date.parse(/sign again after (\S+Z)\./.exec((await read(await v.pay(first))).detail ?? "")![1]!);
    v.mode.now = "settled";
    const next = b64json(await signBasePayment({ amount: price, account: again, validBefore: nowSec() + 1500 }));
    // 案内の時刻の 5 秒前はまだ受けず、1 秒後は受ける。Pro の 2 つでは、期限の 55 秒後と 61 秒後（独立点検 2 回目 低2）。
    const validBefore = (JSON.parse(Buffer.from(first, "base64").toString("utf8")) as { payload: { authorization: { validBefore: string } } }).payload.authorization.validBefore;
    assert.equal(until / 1000 - Number(validBefore), samePays ? 60 : 0);
    v.clock.aheadMs = until - 5_000 - Date.now();
    const early = await v.pay(next);
    assert.equal(early.status, samePays ? 202 : 409, JSON.stringify(await read(early)));
    if (samePays) {
      // 期限の前の 202 も、同じ時刻を言う。
      const u = await make("failed");
      const held = await u.pay(first);
      assert.equal(held.status, 402);
      const live = await read(await u.pay(next));
      assert.equal(live.error, "previous_authorization_live");
      assert.ok(live.detail?.includes(`with a new signature after ${new Date(until).toISOString()}.`), live.detail);
    }
    v.clock.aheadMs = until + 1_000 - Date.now();
    if (samePays) {
      const after = await read(await v.pay(next));
      assert.equal(after.ok, true, JSON.stringify(after));
    } else {
      const refusedAgain = await read(await v.pay(next));
      assert.equal(refusedAgain.error, "seller_plan_signature_refused", JSON.stringify(refusedAgain));
      assert.equal(refusedAgain.charged, false);
      assert.equal(v.settles.length, 1);
      const paidLater = await read(await v.pay(await signFor(1800)));
      assert.equal(paidLater.ok, true, JSON.stringify(paidLater));
      assert.equal(v.settles.length, 2);
    }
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

// ---- 独立点検 高1・中1（2026-12-23）: 公開の取引から組み直したヘッダ ----

/** チェーンの calldata に載る値（transferWithAuthorization の引数）だけから、支払いのヘッダを作り直す。 */
function rebuiltFromCalldata(header: string): string {
  const sent = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    payload: { signature: Hex; authorization: Record<"from" | "to" | "value" | "validAfter" | "validBefore" | "nonce", string> };
  };
  const a = sent.payload.authorization;
  const { r, s, yParity } = parseSignature(sent.payload.signature);
  const calldata = encodeFunctionData({
    abi: TRANSFER_WITH_AUTHORIZATION,
    args: [a.from as Hex, a.to as Hex, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce as Hex, yParity + 27, r, s],
  });
  const [from, to, value, validAfter, validBefore, nonce, v, r2, s2] = decodeFunctionData({ abi: TRANSFER_WITH_AUTHORIZATION, data: calldata }).args;
  return b64json({
    x402Version: 2,
    accepted: paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC }),
    payload: {
      signature: serializeSignature({ r: r2, s: s2, yParity: v - 27 }),
      authorization: { from, to, value: String(value), validAfter: String(validAfter), validBefore: String(validBefore), nonce },
    },
  });
}

for (const mode of ["settled", "unknown_executed"] as const) {
  test(`${mode}: a header rebuilt from the public transaction never gets the key, before or after it expires`, async () => {
    for (const later of [0, 5, 50, 70, 300, 800, 895, 905, 86_400]) {
      const w = await keylessWorld(mode);
      const account = freshAccount();
      const header = await sign(account, 900);
      const own = await read(await w.pay(header));
      const thief = rebuiltFromCalldata(header);
      w.clock.aheadMs = later * 1000;
      const [one, two] = await Promise.all([w.pay(thief), w.pay(thief)]);
      for (const res of [one!, two!]) {
        assert.equal(res.status, 200, `${later} s`);
        printsNoSecret(await read(res));
      }
      assert.equal(w.settles.length, 1);
      // 払った本人の鍵は、自分の要求の答えか、財布の署名で必ず届く。
      if (mode === "settled") assert.match(String(own.api_key), /^vouch_live_/);
      assert.match(String((await read(await w.recover(account))).api_key), /^vouch_live_/);
    }
  });
}

test("a rebuilt header that arrives while the payer's settle is still open waits, and only the payer's answer carries the key", async () => {
  const w = await keylessWorld();
  const account = freshAccount();
  const header = await sign(account, 900);
  let thiefDuring: Response | null = null;
  const settle = w.deps.settlePayment!;
  w.deps.settlePayment = async (...args) => {
    const result = await settle(...args); // ここでチェーンに出た
    thiefDuring = await w.pay(rebuiltFromCalldata(header));
    return result;
  };
  const own = await read(await w.pay(header));
  assert.equal(thiefDuring!.status, 202);
  printsNoSecret(await read(thiefDuring!));
  assert.match(String(own.api_key), /^vouch_live_/);
  assert.equal(w.settles.length, 1);
});

test("a transaction that reached the chain and reverted leaves nothing for a rebuilt header to settle", async () => {
  // 失敗した取引も calldata は公開で、nonce は使われていない。この口は settle を送り直さず、他人は最初の settle 役になれない。
  const w = await keylessWorld("unknown_lost");
  const account = freshAccount();
  const header = await sign(account, 900);
  await w.pay(header);
  w.mode.now = "settled";
  for (const later of [1, 30, 300, 800]) {
    w.clock.aheadMs = later * 1000;
    const res = await w.pay(rebuiltFromCalldata(header));
    assert.equal(res.status, 202);
    printsNoSecret(await read(res));
  }
  assert.equal(w.settles.length, 1);
  assert.equal(w.directory.keys.size, 0);
});

test("a payment made with an API key is not answered at the key-less entrance", async () => {
  const w = await keylessWorld();
  const account = freshAccount();
  const header = await sign(account, 900);
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } }).payload.authorization;
  const { accountId } = await w.directory.ensure(account.address.toLowerCase());
  for (const [apiKeyId, bindingValue] of [["bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", accountId], [null, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]] as const) {
    const v = await keylessWorld();
    v.directory.wallets.set(account.address.toLowerCase(), accountId);
    await v.payments.insertReceived({
      ...authorizationKey("eip155:8453", auth),
      authHash: authHash(auth),
      payTo: auth.to.toLowerCase(),
      asset: paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC }).asset.toLowerCase(),
      valueAtomic: auth.value,
      validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
      product: "pro_usdc",
      bindingKind: "account",
      bindingValue,
      apiKeyId,
    });
    for (const later of [0, 20 * 86_400]) {
      v.clock.aheadMs = later * 1000;
      const res = await v.pay(header);
      const body = await read(res);
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(body.error, "payment_already_used");
      printsNoSecret(body);
      assert.equal("period_end" in body, false);
      assert.match(body.detail ?? "", /Do not pay again/);
    }
    assert.equal(v.settles.length, 0);
  }
});

// ---- 鍵の取り戻し（recover）: 払った本人の道が端から端まで通り、公開の物では作れない ----

test("the answer to a resend is enough to build the recovery message, and the recovered key is the only working one", async () => {
  const w = await keylessWorld("unknown_executed");
  const account = freshAccount();
  const header = await sign(account);
  const lost = await read(await w.pay(header));
  const r = lost.key_recovery as { url: string; method: string; message: string; body: string[] };
  const issued_at = new Date().toISOString();
  const nonce = newNonce();
  const message = r.message
    .replace(/<paying wallet[^>]*>/, account.address.toLowerCase())
    .replace(/<current time[^>]*>/, issued_at)
    .replace(/<0x and[^>]*>/, nonce);
  assert.equal(message.includes("<"), false);
  const fields: Record<string, string> = { payer: account.address, issued_at, nonce, signature: await account.signMessage({ message }) };
  assert.deepEqual(r.body, Object.keys(fields));
  const res = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${r.url}`, { method: r.method, body: JSON.stringify(fields) }),
    w.deps,
  );
  const body = await read(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  const [keys] = [...w.directory.keys.values()];
  assert.equal(keys!.length, 1);
  assert.equal(keys![0]!.hash, hashApiKey(String(body.api_key)));
});

test("a wallet whose keys were all revoked still recovers a working key", async () => {
  const w = await keylessWorld();
  const account = freshAccount();
  await w.pay(await sign(account));
  for (const list of w.directory.keys.values()) for (const k of list) k.revoked = true;
  const res = await w.recover(account);
  assert.equal(res.status, 200);
  assert.match(String((await read(res)).api_key), /^vouch_live_/);
});

test("nothing public recovers a key: the payment signature, another purpose, another wallet, another time, or a used message", async () => {
  const w = await keylessWorld();
  const account = freshAccount();
  const header = await sign(account);
  const own = await read(await w.pay(header));
  const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { signature: Hex; authorization: { nonce: string } } };
  const post = async (over: Partial<Record<"payer" | "issued_at" | "nonce" | "signature", string>>, sign: (message: string) => Promise<string>) => {
    const f = { payer: account.address as string, issued_at: new Date().toISOString(), nonce: newNonce() as string, ...over };
    const signature = over.signature ?? (await sign(proKeylessRecoveryMessage({ payer: f.payer, issuedAt: f.issued_at, nonce: f.nonce })));
    return handleProKeylessRecovery(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, { method: "POST", body: JSON.stringify({ ...f, signature }) }),
      w.deps,
    );
  };
  const bySelf = (message: string) => account.signMessage({ message });
  const other = freshAccount();
  const refused: [string, Response][] = [
    ["the payment signature", await post({ nonce: payment.payload.authorization.nonce, signature: payment.payload.signature }, bySelf)],
    ["another wallet", await post({}, (m) => other.signMessage({ message: m }))],
    ["another purpose", await post({}, (m) => account.signMessage({ message: m.replace(PRO_KEYLESS_RECOVERY_PURPOSE, "sign_in") }))],
    ["another time", await post({}, (m) => account.signMessage({ message: m.replace(/issued_at: .*/, "issued_at: 2026-01-01T00:00:00.000Z") }))],
    ["another nonce", await post({}, (m) => account.signMessage({ message: m.replace(/nonce: .*/, `nonce: ${newNonce()}`) }))],
  ];
  for (const [name, res] of refused) {
    assert.equal(res.status, 401, name);
    printsNoSecret(await read(res));
  }
  const [keys] = [...w.directory.keys.values()];
  assert.equal(keys![0]!.hash, hashApiKey(String(own.api_key)), "the payer's key still works");

  const once = { issued_at: new Date().toISOString(), nonce: newNonce() as string };
  assert.equal((await post(once, bySelf)).status, 200);
  assert.equal((await post(once, bySelf)).status, 409);
});
