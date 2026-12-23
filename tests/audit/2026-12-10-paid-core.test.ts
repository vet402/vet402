// audit: D1-D6
// 2026-12-10 D1 設計書 §1 の Base 有料チェックの所見 D1〜D6 の再現。各所見について、旧経路（main と同じ・paymentStore: null）で
// 所見がそのまま起きることと、芯（メモリの store。Postgres と同じ規則）で消えることを並べて固定する。
// tests/audit-2026-12-10-paid-core.test.ts から読み込まれ、npm test で回る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { b64json, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import type { SettleOutcome } from "@/lib/x402/cdp-facilitator";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { resolveOpenRows } from "@/lib/payments/core/resolve";

const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const SELLER = "https://api.example.org/x";
const VERDICT = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
const TX = `0x${"ab".repeat(32)}`;
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
process.env.CDP_API_KEY_ID = "test-key-id";
process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
delete process.env.PAID_CHECK_PRICE_ATOMIC;

async function header(nonceByte: string): Promise<string> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const auth = { from: payer.address, to: BASE_PAYTO as `0x${string}`, value: "2000", validAfter: String(now - 60n), validBefore: String(now + 120n), nonce: `0x${nonceByte.repeat(32)}` };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: { from: auth.from, to: auth.to, value: 2000n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce as `0x${string}` },
  });
  return b64json({ x402Version: 2, accepted: paymentRequirements({ amount: "2000", payTo: BASE_PAYTO }), payload: { signature, authorization: auth } } as BasePaymentPayload);
}
const req = (hdr: string) => new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, { headers: { "PAYMENT-SIGNATURE": hdr } });
const answer = async () => new Response(JSON.stringify(VERDICT), { status: 200, headers: { "content-type": "application/json" } });
const settled: SettleOutcome = { kind: "settled", result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } };

/** CDP の verify: 一度 settle された認可は使用済みと答える（本番の CDP と同じ）。 */
function cdp(settle: () => Promise<SettleOutcome>) {
  let used = false;
  let settles = 0;
  return {
    get settles() {
      return settles;
    },
    deps: {
      handleCheck: answer,
      verifyPayment: async () => (used ? { isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" } : { isValid: true }),
      settlePayment: async () => {
        settles++;
        const o = await settle();
        if (o.kind === "settled") used = true;
        return o;
      },
      ownWalletContext: null,
    } satisfies PaidCheckHandlerDeps,
  };
}

// audit: D1 — settle の結果が分からないと、200＋unknown＋ログだけで記録が無い
test("audit D1: an unknown settle leaves no record on the old path; the core keeps a pending row", async () => {
  const hdr = await header("d1");
  const ledger: unknown[] = [];
  const old = cdp(async () => ({ kind: "unknown", detail: "status 500" }));
  const r1 = await handlePaidCheck(req(hdr), { ...old.deps, paymentStore: null, recordOverage: async (x) => void ledger.push(x) });
  assert.equal(r1.headers.get("X-Payment-Status"), "unknown");
  assert.equal(ledger.length, 0, "old path: nothing recorded");

  const store = createMemoryPaymentStore();
  const core = cdp(async () => ({ kind: "unknown", detail: "status 500" }));
  const r2 = await handlePaidCheck(req(hdr), { ...core.deps, paymentStore: store });
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get("X-Payment-Status"), "unknown", "same answer as main");
  const row = [...store.rows.values()][0];
  assert.equal(row.state, "pending");
  assert.equal(row.unresolvedCalls, 1);
});

// audit: D2 — settle の後に応答が失われると、同じヘッダの再送は 402 charged:false で答えが無い
test("audit D2: the lost answer cannot be fetched again on the old path; the core returns it as already_settled", async () => {
  const hdr = await header("d2");
  const old = cdp(async () => settled);
  await handlePaidCheck(req(hdr), { ...old.deps, paymentStore: null, recordOverage: async () => {} });
  const oldAgain = await handlePaidCheck(req(hdr), { ...old.deps, paymentStore: null, recordOverage: async () => {} });
  assert.equal(oldAgain.status, 402, "old path: paid, but the resend gets 402");
  assert.equal((await oldAgain.json()).charged, false);

  const store = createMemoryPaymentStore();
  const core = cdp(async () => settled);
  await handlePaidCheck(req(hdr), { ...core.deps, paymentStore: store });
  const again = await handlePaidCheck(req(hdr), { ...core.deps, paymentStore: store });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await again.json(), VERDICT);
  assert.equal(core.settles, 1);
  assert.equal(store.ledger.size, 1);
});

// audit: D3 — 台帳の挿入の失敗を握りつぶす（settled の記録が無いまま）
test("audit D3: a failed ledger insert is swallowed on the old path; the core keeps the row open and the sweep records it once", async () => {
  const hdr = await header("d3");
  let clock = Date.now();
  const store = createMemoryPaymentStore({ now: () => clock });
  store.failLedgerTimes = 1;
  const core = cdp(async () => settled);
  const res = await handlePaidCheck(req(hdr), { ...core.deps, paymentStore: store });
  assert.equal(res.headers.get("X-Payment-Status"), "settled", "Base keeps the main answer");
  const row = [...store.rows.values()][0];
  assert.notEqual(row.state, "settled", "no settled row without its ledger row");
  assert.equal(store.ledger.size, 0);
  // リースが切れた後、チェーンの答え（payTo へ払われた）で解決すると、台帳つきで 1 回だけ settled になる。
  clock += 63_000;
  const open = [...store.rows.values()].map((r) => ({ ...r, leaseActive: false }));
  await resolveOpenRows(store, open, { resolve: async () => ({ kind: "settled", tx: TX }) }, () => ({ rail: "x402", payer: payer.address, route: "paid-check", isOwnWallet: false }));
  assert.equal([...store.rows.values()][0].state, "settled");
  assert.equal(store.ledger.size, 1);
});

// audit: D4 — 台帳の一意が tx で、1 つの tx に入った 2 つ目の認可が欠ける（Postgres の形は tests/ledger-payment-key.pg.test.ts）
test("audit D4: two authorizations settled in one tx give two ledger rows (keyed by payment_key, not tx)", async () => {
  const store = createMemoryPaymentStore();
  const core1 = cdp(async () => settled);
  const core2 = cdp(async () => settled); // 同じ tx
  await handlePaidCheck(req(await header("d4")), { ...core1.deps, paymentStore: store });
  await handlePaidCheck(req(await header("d5")), { ...core2.deps, paymentStore: store });
  assert.equal(store.ledger.size, 2);
  assert.deepEqual([...store.ledger.values()].map((l) => l.tx), [TX, TX]);
});

// audit: D5 — success:false・tx なしを、理由を問わず 402 charged:false にする（放送後の例外でも）
test("audit D5: a success:false whose reason is not a pre-broadcast word is never called unpaid: the old path answers 202 unknown without new terms; the core answers 200 unknown", async () => {
  const hdr = await header("d6");
  const reason = "Error: transaction receipt wait timed out after broadcast";
  const fail = async (): Promise<SettleOutcome> => ({ kind: "failed", result: { success: false, errorReason: reason, transaction: "" } });
  const old = await handlePaidCheck(req(hdr), { ...cdp(fail).deps, paymentStore: null, recordOverage: async () => {} });
  // 2026-12-23: 旧経路もここを 402 charged:false と言っていた（この監査が見つけた誤り）。今は不明と言い、払い直しの条件を出さない。
  const said = await old.json();
  assert.equal(old.status, 202, JSON.stringify(said));
  assert.equal(said.charged, "unknown");
  assert.equal("accepts" in said, false);
  assert.equal(old.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal("recommendation" in said, false, "the answer is not handed over for a payment that may have failed");

  const store = createMemoryPaymentStore();
  const res = await handlePaidCheck(req(hdr), { ...cdp(fail).deps, paymentStore: store });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "unknown");
  assert.equal([...store.rows.values()][0].state, "pending");
  // 許可リストの語（放送前）は今と同じ 402 charged:false
  const store2 = createMemoryPaymentStore();
  const pre = await handlePaidCheck(req(await header("d7")), {
    ...cdp(async () => ({ kind: "failed", result: { success: false, errorReason: "insufficient_funds", transaction: "" } })).deps,
    paymentStore: store2,
  });
  assert.equal(pre.status, 402);
  assert.equal((await pre.json()).error, "insufficient_funds");
  assert.equal([...store2.rows.values()][0].state, "released");
});

// audit: D6 — 同じヘッダの同時 2 本が両方 verify を通り、settle を 2 回呼ぶ
test("audit D6: two requests at once settle twice on the old path; the core settles once", async () => {
  const hdr = await header("d8");
  const slow = async (): Promise<SettleOutcome> => {
    await new Promise((r) => setTimeout(r, 30));
    return settled;
  };
  // 旧経路: verify は 2 本とも settle 前に通る
  let oldSettles = 0;
  const oldDeps = {
    handleCheck: answer,
    verifyPayment: async () => ({ isValid: true }),
    settlePayment: async () => {
      oldSettles++;
      return slow();
    },
    paymentStore: null,
    recordOverage: async () => {},
  } satisfies PaidCheckHandlerDeps;
  await Promise.all([handlePaidCheck(req(hdr), oldDeps), handlePaidCheck(req(hdr), oldDeps)]);
  assert.equal(oldSettles, 2, "old path: two settles for one authorization");

  const store = createMemoryPaymentStore();
  let settles = 0;
  const deps = {
    handleCheck: answer,
    verifyPayment: async () => ({ isValid: true }),
    settlePayment: async () => {
      settles++;
      return slow();
    },
    paymentStore: store,
    ownWalletContext: null,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 20))),
  } satisfies PaidCheckHandlerDeps;
  const [a, b] = await Promise.all([handlePaidCheck(req(hdr), deps), handlePaidCheck(req(hdr), deps)]);
  assert.equal(settles, 1);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual([a.headers.get("X-Payment-Status"), b.headers.get("X-Payment-Status")].sort(), ["already_settled", "settled"]);
  assert.equal(store.ledger.size, 1);
});
