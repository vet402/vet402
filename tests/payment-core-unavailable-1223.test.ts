// 2026-12-23: 本番 DB があるのに芯の表が無い時、有料チェック・find・鍵なし・Pro は 503 で止まり、確認役へ行かない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/payment-core-unavailable-1223.test.ts
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { handleProUsdc } from "@/lib/billing/pro-usdc-handler";
import { __setDbForTests } from "@/lib/db/client";
import { setPaymentCoreStoreModeForTest } from "@/lib/paid-check/route-store";
import { b64json } from "@/lib/x402/base-usdc";
import { CDP_TEST_SECRET, signBasePayment } from "./helpers/receive-payment-signers";

const PAY_TO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";

beforeEach(() => {
  process.env.PAID_CHECK_BASE_PAYTO = PAY_TO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  process.env.KEYLESS_DAILY_X402 = "1";
  setPaymentCoreStoreModeForTest("schema_missing");
});

afterEach(() => setPaymentCoreStoreModeForTest(null));

async function body(res: Response) {
  return (await res.json()) as Record<string, unknown>;
}

test("paid check with a signature returns read_failed as temporarily_unavailable", async () => {
  setPaymentCoreStoreModeForTest("read_failed");
  const sig = b64json(await signBasePayment({ amount: "2000", payTo: PAY_TO }));
  const check = await handlePaidCheck(
    new NextRequest("https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example", { headers: { "PAYMENT-SIGNATURE": sig } }),
    { handleCheck: async () => Response.json({ recommendation: "ALLOW" }) as never },
  );
  const b = await body(check);
  assert.equal(check.status, 503);
  assert.equal(b.error, "temporarily_unavailable");
  assert.equal(b.charged, "unknown");
});

test("paid check and find return 503 payment_core_not_ready without payment terms", async () => {
  let verifyCalled = 0;
  const verify = async () => (verifyCalled++, { isValid: true }) as never;
  const sig = b64json(await signBasePayment({ amount: "2000", payTo: PAY_TO }));
  const check = await handlePaidCheck(
    new NextRequest("https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example", { headers: { "PAYMENT-SIGNATURE": sig } }),
    { verifyPayment: verify, handleCheck: async () => Response.json({ recommendation: "ALLOW" }) as never },
  );
  const find = await handlePaidFind(
    new NextRequest("https://vet402.com/api/v1/paid/find?q=x", { headers: { "PAYMENT-SIGNATURE": sig } }),
    { verifyPayment: verify, handleFind: async () => Response.json({ hits: [] }) as never },
  );
  for (const res of [check, find]) {
    const b = await body(res);
    assert.equal(res.status, 503, JSON.stringify(b));
    assert.equal(b.error, "payment_core_not_ready");
    assert.equal(b.charged, "unknown");
    assert.match(String(b.detail ?? ""), /Do not pay again/);
    assert.equal(b.accepts, undefined);
    assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  }
  assert.equal(verifyCalled, 0);
});

test("keyless overage x402 returns 503 before verify when core tables are missing", async () => {
  let verifyCalled = 0;
  const res = await handleKeylessDailyOveragePayment(
    new NextRequest("https://vet402.com/api/v1/decision?url=https%3A%2F%2Fshop.example", {
      headers: { "PAYMENT-SIGNATURE": b64json(await signBasePayment({ amount: "2000", payTo: PAY_TO })) },
    }),
    {},
    "overage:decision",
    async () => Response.json({ recommendation: "ALLOW" }),
    { verifyPayment: async () => (verifyCalled++, { isValid: true }) as never },
  );
  const b = await body(res);
  assert.equal(res.status, 503);
  assert.equal(b.error, "payment_core_not_ready");
  assert.equal(b.charged, "unknown");
  assert.equal(verifyCalled, 0);
});

test("keyless overage MPP still verifies and records when core tables are missing", async () => {
  const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
  process.env.PAID_CHECK_SOLANA_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  process.env.MPP_SECRET_KEY = "test-mpp-secret-key-32bytes!!!!!";
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  let chainReads = 0;
  let overageRecords = 0;
  const signature = "sig-mpp-core-unavail-test";
  const requestB64 = Buffer.from(
    JSON.stringify({
      amount: "2000",
      currency: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      recipient: process.env.PAID_CHECK_SOLANA_RECIPIENT,
      methodDetails: { supportedModes: ["push", "pull"] },
    }),
  ).toString("base64url");
  const expires = new Date(Date.now() + 60_000).toISOString();
  const id = createHmac("sha256", process.env.MPP_SECRET_KEY!)
    .update(["vet402.com", "solana", "charge", requestB64, expires].join("|"))
    .digest("base64url");
  const authorization = `Payment ${Buffer.from(
    JSON.stringify({
      challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires },
      payload: { type: "signature", signature },
    }),
  ).toString("base64url")}`;
  const res = await handleKeylessDailyOveragePayment(
    new NextRequest("https://vet402.com/api/v1/decision?url=https%3A%2F%2Fshop.example", {
      headers: { authorization },
    }),
    {},
    "overage:decision",
    async () => Response.json({ recommendation: "ALLOW" }),
    {
      mppVerifyDeps: () => ({
        secretKey: process.env.MPP_SECRET_KEY!,
        expectedAmount: "2000",
        expectedRecipient: process.env.PAID_CHECK_SOLANA_RECIPIENT!,
        rpc: {
          getGenesisHash: async () => "x",
          getSignatureStatus: async () => ({
            contextSlot: 1,
            value: { err: null, confirmationStatus: "finalized", slot: 1 },
          }),
          getTransaction: async () => {
            chainReads++;
            return {
              slot: 1,
              blockTime: Math.floor(Date.now() / 1000),
              meta: {
                err: null,
                preTokenBalances: [],
                postTokenBalances: [
                  {
                    accountIndex: 1,
                    mint: SOLANA_USDC_MINT,
                    owner: process.env.PAID_CHECK_SOLANA_RECIPIENT,
                    uiTokenAmount: { amount: "2000" },
                  },
                ],
              },
              tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
              transaction: { message: {} },
            };
          },
        } as never,
        isSignatureUsed: async () => false,
        claimSignature: async () => true,
      }),
      recordOverage: async () => {
        overageRecords++;
      },
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "settled");
  const b = await body(res);
  assert.notEqual(b.error, "payment_core_not_ready");
  assert.ok(chainReads > 0, "MPP on-chain verification must run");
  assert.equal(overageRecords, 1, "recordOveragePayment must run for a settled MPP overage");
});

test("Pro with a signature returns 503 pro_usdc_not_ready when schema is missing", async () => {
  __setDbForTests({});
  try {
    const res = await handleProUsdc(
      new NextRequest("https://vet402.com/api/v1/billing/pro-usdc", {
        headers: { "PAYMENT-SIGNATURE": "e30", authorization: "Bearer x" },
      }),
      {
        authenticate: async () => ({ ok: true, ctx: { ownerId: "o1", apiKeyId: "k1" } }) as never,
        schemaReady: async () => false,
        paymentStore: async () => null,
        loadAccount: async () => ({ id: "o1", plan: "free", stripeSubscriptionId: null, proUntil: null }) as never,
      },
    );
    const b = await body(res);
    assert.equal(res.status, 503);
    assert.equal(b.error, "pro_usdc_not_ready");
    assert.equal(b.charged, "unknown");
    assert.match(String(b.detail ?? ""), /Do not pay again/);
  } finally {
    __setDbForTests(null);
  }
});