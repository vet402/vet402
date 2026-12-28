// 2026-12-28 支払いの口の答えと後片付け（まとめ 2）: Pro・鍵なし Pro・売り手枠・カードの Checkout。
// DB と facilitator は偽物。時計は試験が進める。
// Run: env -u DATABASE_URL npx tsx --test tests/pay-bundle-2-plans.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { b64json } from "@/lib/x402/base-usdc";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { KeylessEnsureRefusedError } from "@/lib/billing/pro-keyless-directory";
import { PRO_USDC_PERIOD_DAYS, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { handleSellerPlan, type SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { SELLER_PLAN_PATH } from "@/lib/billing/seller-plan-terms";
import { SELLER_PLAN_SETTLEMENT_PENDING_MESSAGE, sellerPlanBrowserPayResultMessage } from "@/lib/billing/seller-plan-browser";
import { sweepSellerPlanOpenRows } from "@/lib/billing/seller-plan-sweep";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { NewAuthorization } from "@/lib/payments/core/store";
import { NextRequest } from "next/server";
import type { PrivateKeyAccount } from "viem/accounts";
import { freshAccount, newNonce, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { HOST, keylessWorld, proWorld, read, sellerPlanWorld, type Json } from "./helpers/receive-worlds";

setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

const SUPPORT = /support@vet402\.com/;
const signPro = async (account: PrivateKeyAccount, validFor = 120) =>
  b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + validFor }));
const signSeller = async (account: PrivateKeyAccount, validFor = 120) =>
  b64json(await signBasePayment({ amount: "29000000", account, validBefore: nowSec() + validFor }));

/** 受け取った後に付与が書けなかった答え。取ったこと・取引・次の手・連絡先を言い、支払い条件は出さない。 */
function saysPaidButNotGranted(status: number, body: Json) {
  assert.equal(status, 503, JSON.stringify(body));
  assert.equal(body.charged, true);
  assert.match(String(body.tx), /^0x[0-9a-f]{64}$/);
  assert.match(body.detail ?? "", /not (be )?charged (a second time|twice)/);
  assert.match(body.detail ?? "", SUPPORT);
  assert.equal("accepts" in body, false);
}

test("a wallet that cannot be linked to a Pro account is told that nothing was charged", async () => {
  const w = await keylessWorld();
  w.deps.directory!.ensure = async () => {
    throw new KeylessEnsureRefusedError();
  };
  const res = await w.pay(await signPro(freshAccount()));
  const body = await read(res);
  assert.equal(res.status, 400, JSON.stringify(body));
  assert.equal(body.error, "invalid_request");
  assert.equal(body.charged, false);
  assert.equal(res.headers.get("X-Payment-Status"), "refused");
  assert.equal(w.settles.length, 0);
});

test("a card checkout sees a USDC payment that is recorded and not sent yet", async () => {
  const store = createMemoryPaymentStore();
  const row: NewAuthorization = {
    network: "eip155:8453", payer: "0x" + "1".repeat(40), nonce: newNonce(), authHash: "h", payTo: "0x" + "2".repeat(40), asset: "0x" + "3".repeat(40),
    valueAtomic: "1", validAfter: 0, validBefore: nowSec() + 120, product: "pro_usdc", bindingKind: "account", bindingValue: "acct", facilitator: "cdp",
  };
  assert.equal(await store.proPaymentInFlight("acct"), false);
  assert.equal(await store.insertReceived(row), true);
  assert.equal(await store.proPaymentInFlight("acct"), true);
  assert.equal(await store.proPaymentInFlight("other"), false);
  await store.releaseReceived(row, "h", "x");
  assert.equal(await store.proPaymentInFlight("acct"), false);
});

test("the seller plan page says a payment with no result yet is being checked, and does not say it was received", () => {
  for (const body of [
    { error: "settlement_unknown", charged: "unknown" },
    { error: "seller_plan_pending", charged: "unknown" },
    { error: "settlement_unknown" },
  ]) {
    const text = sellerPlanBrowserPayResultMessage(body as never) ?? "";
    assert.doesNotMatch(text, /payment received/i, JSON.stringify(body));
    assert.match(text, /checking/i);
    assert.match(text, /do not sign again/i);
  }
  assert.equal(sellerPlanBrowserPayResultMessage({ error: "seller_plan_pending", charged: true } as never), SELLER_PLAN_SETTLEMENT_PENDING_MESSAGE);
});

for (const [name, when] of [["the write fails", "before"], ["the answer of the write is lost", "after"]] as const) {
  test(`Pro: money taken and ${name}; the answer says so, and the same signature finishes the plan`, async () => {
    const w = await proWorld();
    const real = w.store.payment.fulfillProGrant.bind(w.store.payment);
    let broken = true;
    w.store.payment.fulfillProGrant = async (...a) => {
      if (!broken) return real(...a);
      if (when === "after") await real(...a);
      throw new Error("db down");
    };
    const header = await signPro(freshAccount());
    const first = await w.pay(header);
    saysPaidButNotGranted(first.status, await read(first));
    const again = await w.pay(header);
    // 書き込みが実は済んでいた時は、再送がその結果を返す。
    if (when === "before") saysPaidButNotGranted(again.status, await read(again));
    else assert.equal(again.status, 200);
    broken = false;
    const done = await w.pay(header);
    assert.equal(done.status, 200, JSON.stringify(await read(done)));
    assert.equal(w.settles.length, 1);
  });

  test(`key-less Pro: money taken and ${name}; the answer says so, and the same signature finishes the plan`, async () => {
    const w = await keylessWorld();
    const real = w.payments.fulfillProGrant.bind(w.payments);
    let broken = true;
    w.payments.fulfillProGrant = async (...a) => {
      if (!broken) return real(...a);
      if (when === "after") await real(...a);
      throw new Error("db down");
    };
    const header = await signPro(freshAccount());
    const first = await w.pay(header);
    saysPaidButNotGranted(first.status, await read(first));
    broken = false;
    const done = await w.pay(header);
    assert.equal(done.status, 200, JSON.stringify(await read(done)));
    assert.equal(w.settles.length, 1);
  });

  test(`seller plan: money taken and ${name}; the answer says so, and the same signature finishes the plan`, async () => {
    const w = await sellerPlanWorld();
    const real = w.deps.store.grantIfNeeded.bind(w.deps.store);
    let broken = true;
    w.deps.store.grantIfNeeded = async (...a) => {
      if (!broken) return real(...a);
      if (when === "after") await real(...a);
      throw new Error("db down");
    };
    const header = await signSeller(freshAccount());
    const first = await w.pay(header);
    saysPaidButNotGranted(first.status, await read(first));
    broken = false;
    const done = await w.pay(header);
    assert.equal(done.status, 200, JSON.stringify(await read(done)));
    assert.equal(w.settles.length, 1);
  });
}

test("Pro: the store fails outside the grant; the answer is a JSON 503 with what is known about the charge", async () => {
  const w = await proWorld();
  w.store.payment.get = async () => {
    throw new Error("db down");
  };
  const res = await w.pay(await signPro(freshAccount()));
  const body = await read(res);
  assert.equal(res.status, 503);
  assert.equal(body.charged, "unknown", JSON.stringify(body));
  assert.equal(w.settles.length, 0);
});

/** 決済は済んだが付与が書けなかった売り手枠。 */
async function paidNotGranted() {
  const w = await sellerPlanWorld();
  const real = w.deps.store.grantIfNeeded.bind(w.deps.store);
  const gate = { broken: true };
  w.deps.store.grantIfNeeded = async (...a) => {
    if (gate.broken) throw new Error("db down");
    return real(...a);
  };
  const account = freshAccount();
  const header = await signSeller(account);
  await w.pay(header).catch(() => null);
  assert.equal(w.settles.length, 1);
  return { w: w as typeof w & { now: () => number }, gate, account, header };
}
const browserPay = (header: string, deps: SellerPlanDeps) =>
  handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${HOST}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": header, "x-vet402-seller-plan-browser": "1" },
    }),
    deps,
  );

for (const from of ["API", "page"] as const) {
  for (const who of ["the same wallet", "another wallet"] as const) {
    test(`seller plan (${from}): paid and not granted yet; a second signature from ${who} is not settled and the first payment finishes the plan`, async () => {
      const { w, gate, account } = await paidNotGranted();
      const second = await signSeller(who === "the same wallet" ? account : freshAccount(), 600);
      const pay = () => (from === "API" ? w.pay(second) : browserPay(second, w.deps));
      const stuck = await pay();
      const stuckBody = await read(stuck);
      assert.equal(w.settles.length, 1, "nothing new is settled while the grant cannot be written");
      assert.notEqual(stuck.status, 402);
      assert.notEqual(stuck.status, 200);
      assert.equal(stuckBody.new_signature_charged, false, JSON.stringify(stuckBody));
      gate.broken = false;
      const done = await pay();
      const body = await read(done);
      assert.equal(w.settles.length, 1);
      assert.equal(done.status, 200, JSON.stringify(body));
      assert.equal(body.new_signature_charged, false);
      assert.ok(w.deps.store.grantForHost(HOST));
      // 使わないと言った署名は、後で送り直しても使わない。
      await pay();
      assert.equal(w.settles.length, 1);
    });
  }
}

test("seller plan: two signatures at once while an earlier payment waits for its grant settle nothing new", async () => {
  const { w, gate, account } = await paidNotGranted();
  gate.broken = false;
  await Promise.all([1, 2, 3].map(async (i) => w.pay(await signSeller(i === 1 ? account : freshAccount(), 600))));
  assert.equal(w.settles.length, 1);
});

test("seller plan: the store itself takes no second open row while a settled one waits for its grant", async () => {
  const { w, gate, header } = await paidNotGranted();
  // 読みと挿入の間に、先の支払いが settled になった時と同じ。
  w.deps.store.openRowsForHost = async () => [];
  const refused = await w.pay(await signSeller(freshAccount(), 600));
  assert.equal(w.settles.length, 1, JSON.stringify(await read(refused)));
  assert.equal((await browserPay(await signSeller(freshAccount(), 600), w.deps)).status !== 200 || w.settles.length === 1, true);
  assert.equal(w.settles.length, 1);
  gate.broken = false;
  assert.equal((await w.pay(header)).status, 200);
});

for (const granted of [false, true]) test(`seller plan: an earlier payment settles after the row of a second signature is written${granted ? " and gets its plan at once" : ""}; the second one is not sent`, async () => {
  const w = await sellerPlanWorld();
  const store = w.deps.store;
  const nowSec = Math.floor(w.deps.nowMs!() / 1000);
  const quoted = await signSeller(freshAccount(), 600);
  // 前の支払い: 断られて released のまま。払い手がチェーンに出すと、後から settled になる。
  const earlier = {
    network: "eip155:8453", payer: `0x${"a1".repeat(20)}`, nonce: `0x${"b2".repeat(32)}`, authHash: "h", host: HOST, payTo: `0x${"c3".repeat(20)}`,
    valueAtomic: "29000000", tier: "29" as const, validAfter: 0, validBefore: nowSec + 600,
  };
  assert.equal(await store.insertReceived(earlier), true);
  await store.markVerified(earlier);
  assert.equal(await store.markSettling(earlier), true);
  await store.finishReleased(earlier, "insufficient_funds");
  const settle = store.markSettling.bind(store);
  let tried = 0;
  store.markSettling = async (k) => {
    if (tried++ === 0) assert.equal(await store.resolveSettled(earlier, `0x${"d4".repeat(32)}`, false), true);
    const sent = await settle(k);
    // 見回りが、この要求が前の行を読む前に付与を終える。
    if (granted && tried === 1) await store.grantIfNeeded(earlier, new Date(w.deps.nowMs!()).toISOString(), 30);
    return sent;
  };
  const res = await w.pay(quoted);
  const body = await read(res);
  assert.equal(tried, 1);
  if (granted) assert.deepEqual([res.status, body.error, body.charged, w.settles.length], [409, "seller_plan_signature_refused", false, 0], JSON.stringify(body));
  else assert.deepEqual([res.status, body.new_signature_charged, w.settles.length], [200, false, 0], JSON.stringify(body));
  const later = await read(await w.pay(quoted));
  assert.deepEqual([later.error, later.charged, "accepts" in later], ["seller_plan_signature_refused", false, false]);
  assert.equal(w.settles.length, 0, "the second signature is not used later");
});

test("seller plan: the five-minute sweep finishes a paid plan whose grant could not be written", async () => {
  const { w, gate } = await paidNotGranted();
  gate.broken = false;
  await sweepSellerPlanOpenRows({ store: w.deps.store, resolver: w.deps.resolver!, isOwnWallet: async () => false, now: w.now });
  assert.ok(await w.deps.store.grantForHost(HOST));
  assert.equal(w.settles.length, 1);
});

test("Pro: a paid row without its grant is finished by the read of the same account", async () => {
  const w = await proWorld();
  const real = w.store.payment.fulfillProGrant.bind(w.store.payment);
  w.store.payment.fulfillProGrant = async () => {
    throw new Error("db down");
  };
  await w.pay(await signPro(freshAccount())).catch(() => null);
  w.store.payment.fulfillProGrant = real;
  const [row] = await w.store.payment.listSettledUnfulfilledPro(5);
  assert.ok(row, "the sweep finds the row");
  const granted = await w.store.payment.fulfillProGrant(row!, new Date().toISOString(), PRO_USDC_PERIOD_DAYS);
  assert.equal(granted?.extended, true);
  assert.equal(w.settles.length, 1);
});

test("seller plan: answers without a result say what is known about the charge", async () => {
  const missing = Object.assign(new Error('relation "x" does not exist'), { code: "42P01" });
  const w = await sellerPlanWorld();
  const header = await signSeller(freshAccount());
  w.deps.store.receipt = async () => {
    throw missing;
  };
  const noQuote = await read(await w.pay(header));
  assert.equal(noQuote.error, "seller_plan_not_ready");
  assert.equal(noQuote.charged, false, "the row was read and nothing was sent");
  const unpaid = await read(await w.unsigned());
  assert.equal(unpaid.charged, false);
  w.deps.store.proven = async () => {
    throw missing;
  };
  const unread = await read(await w.pay(header));
  assert.equal(unread.error, "seller_plan_not_ready");
  assert.equal(unread.charged, "unknown", "the row was not read");
  assert.equal(w.settles.length, 0);
});
