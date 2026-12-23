// 2026-12-23 高4・中1・低4・低7: 人が署名する3つの口（売り手枠・Pro・鍵なし Pro）。
// 署名は公式クライアント（@x402/evm ExactEvmScheme）が作る。財布の画面を読む時間と、端末の時計のずれを、サーバーの時計で動かす。
// Run: env -u DATABASE_URL npx tsx --test tests/plan-signature-window-1223.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { freshAccount, nowSec, signBasePayment } from "./helpers/receive-payment-signers";
import { keylessWorld, proWorld, read, sellerPlanWorld, type ReceiveWorld } from "./helpers/receive-worlds";
import { authorizationIn, standardPaymentSignature } from "./helpers/x402-standard-client";

setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

const DOORS: [string, () => Promise<ReceiveWorld>][] = [
  ["seller plan", () => sellerPlanWorld()],
  ["Pro", () => proWorld()],
  ["key-less Pro", () => keylessWorld()],
];

for (const [name, make] of DOORS) {
  // 正の数 = 財布の画面を読んだ秒、または端末の時計が遅れている秒。負の数 = 端末の時計が進んでいる秒。
  for (const seconds of [5, 90, 300, 840, -120, -600]) {
    test(`${name}: a standard client signature that is ${seconds} s old by the server clock settles once`, async () => {
      const w = await make();
      const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
      w.clock.aheadMs = seconds * 1000;
      const res = await w.pay(header);
      assert.equal(res.status, 200, JSON.stringify(await read(res)));
      assert.equal(w.settles.length, 1);
    });
  }

  test(`${name}: too little time left is refused before settle, and the answer says to sign again and set the clock`, async () => {
    const w = await make();
    const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
    w.clock.aheadMs = (Number(authorizationIn(header).validBefore) - nowSec() - 20) * 1000;
    const res = await w.pay(header);
    const body = await read(res);
    assert.equal(res.status, 402);
    assert.equal(body.error, "valid_before_too_soon");
    assert.equal(body.charged, false);
    assert.match(body.detail ?? "", /Sign again/);
    assert.match(body.detail ?? "", /clock/);
    assert.equal(w.settles.length, 0);
  });

  test(`${name}: a contract wallet is told that only an EOA can pay, a wrong key is told to sign with the from wallet`, async () => {
    const w = await make();
    const terms = JSON.parse(Buffer.from((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
    const amount = terms.accepts[0].amount as string;
    assert.match(terms.resource.description, /externally owned account \(EOA\)/);
    const payer = freshAccount();
    const signed = await signBasePayment({ amount, account: freshAccount(), validBefore: nowSec() + 600 });
    (signed.payload as { authorization: { from: string } }).authorization.from = payer.address;
    const header = b64json({ ...signed, accepted: { ...paymentRequirements({ amount }) } });

    setPayerCodeReaderForTest(async () => "0x6080604052");
    const contract = await read(await w.pay(header));
    assert.equal(contract.error, "contract_wallet_not_supported");
    assert.match(contract.detail ?? "", /contract wallet/);
    assert.match(contract.detail ?? "", /EIP-7702/);

    // 7702 の委任とコードの無い財布は、普通の財布。コードが読めない時も「契約の財布」とは言わない。
    for (const code of [async () => `0xef0100${"11".repeat(20)}` as `0x${string}`, async () => undefined, async () => Promise.reject(new Error("rpc"))]) {
      setPayerCodeReaderForTest(code);
      const eoa = await read(await w.pay(header));
      assert.equal(eoa.error, "signature_does_not_match_from");
      assert.match(eoa.detail ?? "", /wallet named in from/);
    }
    setPayerCodeReaderForTest(async () => undefined);
    assert.equal(w.settles.length, 0);
  });

  test(`${name}: an address in capital hex is the same address`, async () => {
    const w = await make();
    const account = freshAccount();
    const terms = JSON.parse(Buffer.from((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
    const signed = await signBasePayment({ amount: terms.accepts[0].amount, account, validBefore: nowSec() + 600 });
    const auth = (signed.payload as { authorization: { from: string; to: string } }).authorization;
    const upper = (x: string) => `0x${x.slice(2).toUpperCase()}`;
    auth.from = upper(auth.from);
    auth.to = upper(auth.to);
    const res = await w.pay(b64json(signed));
    assert.equal(res.status, 200, JSON.stringify(await read(res)));
    // 同じ署名をもう一度送っても、同じ支払いとして読む。
    assert.equal((await w.pay(b64json(signed))).status, 200);
    assert.equal(w.settles.length, 1);
  });

  test(`${name}: an empty wallet is told to add funds`, async () => {
    const w = await make();
    w.mode.now = "failed";
    const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
    const body = await read(await w.pay(header));
    assert.equal(body.error, "insufficient_funds");
    assert.equal(body.charged, false);
    assert.match(body.detail ?? "", /Add funds/);
  });
}
