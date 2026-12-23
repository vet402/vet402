// paid_check: 払ったあとに確定しない穴（pending は解決役が無いと unknown、released は着金を見ずに 402）。
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check-chain-resolve.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { b64json, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import type { SettleOutcome } from "@/lib/x402/cdp-facilitator";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import type { PaymentState } from "@/lib/payments/core/machine";

const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const SELLER = "https://api.example.org/x";
const VERDICT = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
const TX = `0x${"cd".repeat(32)}`;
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

const settledOnChain: ChainResolver = { resolve: async () => ({ kind: "settled", tx: TX }) };

async function header(nonceByte: string): Promise<string> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const auth = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: String(now - 60n),
    validBefore: String(now + 120n),
    nonce: `0x${nonceByte.repeat(32)}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: auth.from,
      to: auth.to,
      value: 2000n,
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce as `0x${string}`,
    },
  });
  return b64json({
    x402Version: 2,
    accepted: paymentRequirements({ amount: "2000", payTo: BASE_PAYTO }),
    payload: { signature, authorization: auth },
  } as BasePaymentPayload);
}

const req = (hdr: string) =>
  new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { "PAYMENT-SIGNATURE": hdr },
  });
const answer = async () => new Response(JSON.stringify(VERDICT), { status: 200, headers: { "content-type": "application/json" } });

function cdp(settle: () => Promise<SettleOutcome>): { deps: PaidCheckHandlerDeps } {
  return {
    deps: {
      handleCheck: answer,
      verifyPayment: async () => ({ isValid: true }),
      settlePayment: settle,
      ownWalletContext: null,
    },
  };
}

test("pending resend with a chain resolver settles instead of staying unknown", async () => {
  const hdr = await header("a1");
  const store = createMemoryPaymentStore();
  const deps = cdp(async () => ({ kind: "unknown", detail: "status 500" })).deps;
  const first = await handlePaidCheck(req(hdr), { ...deps, paymentStore: store });
  assert.equal(first.headers.get("X-Payment-Status"), "unknown");
  assert.equal([...store.rows.values()][0]?.state, "pending");
  const again = await handlePaidCheck(req(hdr), { ...deps, paymentStore: store, paymentResolver: settledOnChain });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await again.json(), VERDICT);
  assert.equal([...store.rows.values()][0]?.state, "settled");
  assert.equal([...store.rows.values()][0]?.tx, TX);
});

test("released resend reads the chain before 402 and returns the answer when the payment landed", async () => {
  const hdr = await header("a2");
  const store = createMemoryPaymentStore();
  const deps = cdp(async () => ({ kind: "failed", result: { success: false, errorReason: "insufficient_funds", transaction: "" } })).deps;
  const first = await handlePaidCheck(req(hdr), { ...deps, paymentStore: store });
  assert.equal(first.status, 402);
  assert.equal([...store.rows.values()][0]?.state, "released");
  const again = await handlePaidCheck(req(hdr), { ...deps, paymentStore: store, paymentResolver: settledOnChain });
  assert.notEqual(again.status, 402);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await again.json(), VERDICT);
  assert.equal([...store.rows.values()][0]?.state, "settled");
  assert.equal([...store.rows.values()][0]?.tx, TX);
});

test("the paid_check route passes the same USDC window resolver", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/v1/paid/check/route.ts"), "utf8");
  assert.match(src, /createPaidCheckChainResolver\(\)/);
  assert.match(src, /paymentResolver:\s*createPaidCheckChainResolver\(\)/);
});

test("paid_check cron resolves paid_check rows and leaves Pro rows alone", async () => {
  const { sweepPaidCheckOpenRows } = await import("@/lib/paid-check/open-sweep");
  const store = createMemoryPaymentStore();
  const hdr = await header("a3");
  const deps = cdp(async () => ({ kind: "unknown", detail: "status 500" })).deps;
  await handlePaidCheck(req(hdr), { ...deps, paymentStore: store });
  const paid = [...store.rows.values()][0]!;
  assert.equal(paid.product, "paid_check");
  assert.equal(paid.state, "pending");
  const proNonce = `0x${"b3".repeat(32)}`;
  const proPayer = payer.address.toLowerCase();
  store.rows.set(`eip155:8453:${proPayer}:${proNonce}`, {
    network: "eip155:8453",
    payer: proPayer,
    nonce: proNonce,
    authHash: `0x${"11".repeat(32)}`,
    payTo: BASE_PAYTO,
    asset: USDC,
    valueAtomic: "2000",
    validAfter: 1,
    validBefore: 9_999_999_999,
    rail: "x402_exact",
    product: "pro_usdc",
    facilitator: "cdp",
    bindingKind: "account",
    bindingValue: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    apiKeyId: null,
    origin: "request",
    state: "pending" as PaymentState,
    settleCalls: 1,
    unresolvedCalls: 1,
    firstSent: true,
    leaseToken: null,
    leaseUntil: null,
    tx: null,
    evidence: null,
    paymentResponse: null,
    failureReason: null,
    releaseReason: null,
    lastError: "settle_unknown",
    fulfilledAt: null,
  });
  const summary = await sweepPaidCheckOpenRows({
    store,
    resolver: settledOnChain,
    ledgerFor: async () => ({ rail: "x402", payer: payer.address, route: "/api/v1/paid/check", isOwnWallet: false }),
  });
  assert.equal(summary.settled, 1);
  assert.equal([...store.rows.values()].find((r) => r.nonce === paid.nonce)?.state, "settled");
  assert.equal([...store.rows.values()].find((r) => r.nonce === proNonce)?.state, "pending");
  assert.equal(store.grants.size, 0);
  const listed = await store.listPaidCheckRowsToResolve(10);
  assert.equal(listed.some((r) => r.product === "pro_usdc"), false);
  const src = readFileSync(join(process.cwd(), "src/lib/paid-check/open-sweep.ts"), "utf8");
  assert.match(src, /listPaidCheckRowsToResolve/);
  assert.doesNotMatch(src, /fulfillProGrant/);
  assert.doesNotMatch(src, /listProRowsToResolve/);
});

test("the cron stops starting rows when its time is short, and the next run reads the rest", async () => {
  // 1 行 15 秒 × 8 行は maxDuration 60 秒を超える。途中で切られると、読んだ結果も cron の答えも残らない。
  const { sweepPaidCheckOpenRows } = await import("@/lib/paid-check/open-sweep");
  let clock = Date.now();
  const store = createMemoryPaymentStore({ now: () => clock });
  for (let i = 0; i < 8; i++) {
    await store.insertReceived({
      network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: `0x${(i + 1).toString(16).padStart(64, "0")}`, authHash: `0x${"22".repeat(32)}`,
      payTo: BASE_PAYTO, asset: USDC, valueAtomic: "2000", validAfter: 1, validBefore: 2, product: "paid_check", bindingKind: "target",
      bindingValue: "GET https://vet402.com/api/v1/paid/check?url=x",
    });
  }
  const run = () => {
    const from = clock;
    return sweepPaidCheckOpenRows({
      store,
      nowMs: () => clock,
      resolver: { resolve: async (a) => { clock += 15_000; return { kind: "settled", tx: `0x${a.nonce.slice(2)}` }; } },
      ledgerFor: async () => ({ rail: "x402", payer: payer.address, route: "paid:check", isOwnWallet: false }),
    }).then((r) => ({ ...r, took: clock - from }));
  };
  const first = await run();
  assert.ok(first.took < 57_000, `${first.took} ms`);
  assert.equal(first.examined + first.left, 8);
  assert.equal(first.settled, first.examined);
  let total = first.settled;
  for (let i = 0; i < 5 && total < 8; i++) total += (await run()).settled;
  assert.equal(total, 8);
});
