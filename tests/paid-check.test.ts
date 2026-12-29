// GET /api/v1/paid/check — MPP Solana + x402 Base (2026-11-30).
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check.test.ts
// DB: TEST_DATABASE_URL npx tsx --test tests/paid-check.pg.test.ts
import { test, beforeEach, afterEach } from "node:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET } from "../src/app/api/v1/paid/check/route";
import { handleCheck } from "@/lib/api/check-handler";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { verifyMppChallengeId, buildMppSolanaChallenge } from "@/lib/paid-check/mpp-challenge";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { X402_NETWORK, paymentRequirements } from "@/lib/x402/base-usdc";
import type { SolanaVerifyRpc, SolanaVerifyTransaction } from "@/lib/observatory/settlement-verify-solana";

const SELLER = "https://api.example.org/x";
const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const MPP_SECRET = "test-mpp-secret-key-32bytes!!!!!";
const TX_SIG = "5".repeat(88);
const NOW = new Date("2026-11-30T00:00:00.000Z");

const call = (qs = `?url=${encodeURIComponent(SELLER)}`, headers: Record<string, string> = {}) =>
  GET(new NextRequest(`https://vet402.com/api/v1/paid/check${qs}`, { headers }));

function fakeDeps(found: boolean) {
  return {
    now: () => NOW,
    resolve: (async () =>
      found
        ? { resource: { observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: SELLER, method: "GET" }, endpoints: [] }
        : { resource: null, endpoints: [] }) as never,
    decide: (async () => null) as never,
    l1Purchases: async () => [],
    sellerPage: {} as never,
    hostExtras: async () => ({}) as never,
  } as never;
}

// Stand-in for handleCheck on a listed seller: a 200 verdict with the free route's own headers.
const VERDICT_BODY = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW", reason_codes: ["l1_delivered"] };
const verdictCheck = async () =>
  new Response(JSON.stringify(VERDICT_BODY), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "vet402-signature": "v=1; alg=ed25519; keyid=test; sig=abc",
      "x-vet402-license": "CC-BY-4.0",
    },
  });

let envSnapshot: Record<string, string | undefined> = {};

beforeEach(() => {
  envSnapshot = {
    PAID_CHECK_BASE_PAYTO: process.env.PAID_CHECK_BASE_PAYTO,
    PAID_CHECK_SOLANA_RECIPIENT: process.env.PAID_CHECK_SOLANA_RECIPIENT,
    MPP_SECRET_KEY: process.env.MPP_SECRET_KEY,
    PAID_CHECK_PRICE_ATOMIC: process.env.PAID_CHECK_PRICE_ATOMIC,
    CDP_API_KEY_ID: process.env.CDP_API_KEY_ID,
    CDP_API_KEY_SECRET: process.env.CDP_API_KEY_SECRET,
  };
  delete process.env.PAID_CHECK_BASE_PAYTO;
  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  delete process.env.PAID_CHECK_PRICE_ATOMIC;
  delete process.env.CDP_API_KEY_ID;
  delete process.env.CDP_API_KEY_SECRET;
});

afterEach(() => {
  for (const [k, v] of Object.entries(envSnapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function withSolana() {
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = MPP_SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
}

function withBase() {
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
}

function withBoth() {
  withSolana();
  withBase();
}

test("unconfigured → 503 without 402", async () => {
  const res = await call();
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, "paid_check_not_configured");
  assert.equal(res.headers.get("WWW-Authenticate"), null);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
});

test("402 rails match env: Solana only, Base only, both — amount 2000, Solana header first", async () => {
  withSolana();
  let res = await call();
  assert.equal(res.status, 402);
  assert.ok(res.headers.get("WWW-Authenticate")?.includes('method="solana"'));
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  const ww = res.headers.get("WWW-Authenticate")!;
  const reqJson = JSON.parse(Buffer.from(ww.match(/request="([^"]+)"/)![1], "base64url").toString("utf8"));
  assert.equal(reqJson.amount, "2000");
  assert.equal(reqJson.recipient, SOL_RECIPIENT);

  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  withBase();
  res = await call();
  assert.equal(res.status, 402);
  assert.equal(res.headers.get("WWW-Authenticate"), null);
  const body = await res.json();
  assert.equal(body.accepts[0].amount, "2000");
  assert.equal(body.accepts[0].payTo, BASE_PAYTO);
  assert.equal(body.accepts[0].network, X402_NETWORK);
  assert.ok(body.extensions?.bazaar, "402 carries the Bazaar discovery doc (2026-12-08)");

  withBoth();
  res = await call();
  assert.equal(res.status, 402);
  assert.ok(res.headers.get("WWW-Authenticate"));
  const body2 = await res.json();
  assert.equal(body2.accepts[0].amount, "2000");
  const expose = res.headers.get("Access-Control-Expose-Headers") ?? "";
  assert.ok(expose.includes("WWW-Authenticate"));
  assert.ok(expose.includes("PAYMENT-REQUIRED"));
});

test("402 carries this route's Bazaar doc and resource metadata, and the same terms (2026-12-08)", async () => {
  withBase();
  const res = await call();
  const body = await res.json();
  assert.deepEqual(body.accepts, [paymentRequirements({ amount: "2000", payTo: BASE_PAYTO })]);
  assert.equal(body.extensions.bazaar.info.input.method, "GET");
  assert.ok("url" in body.extensions.bazaar.info.input.queryParams);
  assert.equal(body.resource.serviceName, "vet402 seller reputation check");
  assert.ok(!body.resource.description.includes("RWA"));
});

test("MPP: tampered id, expiry, amount, recipient, mint, double spend → 402", async () => {
  withSolana();
  const amount = "2000";
  const built = await buildMppSolanaChallenge({ recipient: SOL_RECIPIENT, secretKey: MPP_SECRET }, amount, NOW.getTime());

  const badIdCred = () => {
    const c = { ...built, id: "bad" };
    return `Payment ${Buffer.from(JSON.stringify({ challenge: { ...c, request: built.requestB64, realm: "vet402.com", method: "solana", intent: "charge" }, payload: { type: "signature", signature: TX_SIG } })).toString("base64url")}`;
  };

  const fakeRpc: SolanaVerifyRpc = {
    getGenesisHash: async () => "x",
    getSignatureStatus: async () => ({
      contextSlot: 1,
      value: { err: null, confirmationStatus: "confirmed", slot: 1 },
    }),
    getTransaction: async () =>
      ({
        slot: 1,
        blockTime: Math.floor(NOW.getTime() / 1000),
        meta: {
          err: null,
          preTokenBalances: [],
          postTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } },
          ],
        },
        tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
      }) as SolanaVerifyTransaction,
  };

  const claimed = new Set<string>();
  const handlerDeps = {
    handleCheck,
    mppVerifyDeps: () => ({
      secretKey: MPP_SECRET,
      expectedAmount: amount,
      expectedRecipient: SOL_RECIPIENT,
      rpc: fakeRpc,
      nowMs: () => NOW.getTime(),
      isSignatureUsed: async (sig: string) => claimed.has(sig),
      claimSignature: async (sig: string) => {
        if (claimed.has(sig)) return false;
        claimed.add(sig);
        return true;
      },
    }),
  };

  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { Authorization: badIdCred() },
  });
  let res = await handlePaidCheck(req, handlerDeps);
  assert.equal(res.status, 402);

  const expired = await buildMppSolanaChallenge({ recipient: SOL_RECIPIENT, secretKey: MPP_SECRET }, amount, NOW.getTime() - 8 * 60_000);
  const expCred = `Payment ${Buffer.from(
    JSON.stringify({
      challenge: {
        id: expired.id,
        realm: "vet402.com",
        method: "solana",
        intent: "charge",
        request: expired.requestB64,
        expires: expired.expires,
      },
      payload: { type: "signature", signature: TX_SIG },
    }),
  ).toString("base64url")}`;
  res = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: expCred },
    }),
    { ...handlerDeps, mppVerifyDeps: () => ({ ...handlerDeps.mppVerifyDeps(), nowMs: () => NOW.getTime() }) },
  );
  // 2026-12-23: 額も宛先も合い、着地だけが期限より後。お金は届いているので、402 と支払い条件では断らない。
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "payment_landed_late");
  assert.equal(res.headers.get("WWW-Authenticate"), null);

  const goodCred = (signature: string, requestOverride?: object) => {
    const reqObj = requestOverride ?? {
      amount: "2000",
      currency: SOLANA_USDC_MINT,
      recipient: SOL_RECIPIENT,
      methodDetails: { supportedModes: ["push"] },
    };
    const requestB64 = Buffer.from(JSON.stringify(reqObj)).toString("base64url");
    const expires = new Date(NOW.getTime() + 60_000).toISOString();
    const id = createChallengeId(requestB64, expires);
    return `Payment ${Buffer.from(
      JSON.stringify({
        challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires },
        payload: { type: "signature", signature },
      }),
    ).toString("base64url")}`;
  };

  function createChallengeId(requestB64: string, expires: string) {
        return createHmac("sha256", MPP_SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  }

  for (const [label, override] of [
    ["amount", { amount: "1999", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }],
    ["recipient", { amount: "2000", currency: SOLANA_USDC_MINT, recipient: "11111111111111111111111111111112", methodDetails: { supportedModes: ["push"] } }],
    ["mint", { amount: "2000", currency: "So11111111111111111111111111111111111111112", recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }],
  ] as const) {
    res = await handlePaidCheck(
      new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
        headers: { Authorization: goodCred(`sig-${label}`, override) },
      }),
      handlerDeps,
    );
    assert.equal(res.status, 402, label);
  }

  claimed.clear();
  const sig = TX_SIG;
  res = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: goodCred(sig) },
    }),
    { ...handlerDeps, handleCheck: verdictCheck },
  );
  assert.equal(res.status, 200);
  res = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: goodCred(sig) },
    }),
    { ...handlerDeps, handleCheck: verdictCheck },
  );
  // 2026-12-23: 払った本人が答えを取り損ねないように、同じ問いの答えをもう一度返す（tests/mpp-replay-1223.test.ts）。
  assert.equal(res.status, 200, "the same signature returns the same question's answer");
  assert.equal(res.headers.get("X-Payment-Status"), "already_settled");
});

test("paid body deepEqual to /api/v1/check with same deps", async () => {
  withSolana();
  const free = await verdictCheck();
  const freeBody = await free.json();

  const fakeRpc: SolanaVerifyRpc = {
    getGenesisHash: async () => "x",
    getSignatureStatus: async () => ({
      contextSlot: 1,
      value: { err: null, confirmationStatus: "confirmed", slot: 1 },
    }),
    getTransaction: async () =>
      ({
        slot: 1,
        blockTime: Math.floor(NOW.getTime() / 1000),
        meta: {
          err: null,
          preTokenBalances: [],
          postTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } },
          ],
        },
        tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
      }) as SolanaVerifyTransaction,
  };

  const requestB64 = Buffer.from(
    JSON.stringify({
      amount: "2000",
      currency: SOLANA_USDC_MINT,
      recipient: SOL_RECIPIENT,
      methodDetails: { supportedModes: ["push"] },
    }),
  ).toString("base64url");
  const expires = new Date(NOW.getTime() + 60_000).toISOString();
  const id = verifyMppChallengeId(MPP_SECRET, "", "", "", "", "", "")
    ? ""
    : (() => {
                return createHmac("sha256", MPP_SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
      })();

  const cred = `Payment ${Buffer.from(
    JSON.stringify({
      challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires },
      payload: { type: "signature", signature: TX_SIG },
    }),
  ).toString("base64url")}`;

  const res = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: cred },
    }),
    {
      handleCheck: verdictCheck,
      recordOverage: async () => {},
      mppVerifyDeps: () => ({
        secretKey: MPP_SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc: fakeRpc,
        nowMs: () => NOW.getTime(),
        claimSignature: async () => true,
      }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "settled");
  for (const [k, v] of free.headers) {
    if (k === "content-length" || k === "cache-control") continue;
    assert.equal(res.headers.get(k), v, `header ${k} kept from the free route`);
  }
  const paidBody = await res.json();
  assert.deepEqual(paidBody, freeBody);
  assert.notEqual(freeBody.not_in_catalog, true);

  // A URL with no record: same "no verdict" body, charged:false, signature never used up.
  let claimedNone = false;
  const none = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: cred },
    }),
    {
      handleCheck: async (r) => handleCheck(r, fakeDeps(false)),
      mppVerifyDeps: () => ({
        secretKey: MPP_SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc: fakeRpc,
        nowMs: () => NOW.getTime(),
        claimSignature: async () => {
          claimedNone = true;
          return true;
        },
      }),
      recordOverage: async () => {
        throw new Error("must not record a payment for a no-record answer");
      },
    },
  );
  const noneBody = await none.json();
  assert.equal(noneBody.not_in_catalog, true);
  assert.equal(noneBody.charged, false);
  assert.equal(claimedNone, false, "the payment is still unused");
});

test("non-200 answer: no x402 settle; MPP signature not used up on 404", async () => {
  withSolana();
  let claimed404 = false;
  const fakeRpc: SolanaVerifyRpc = {
    getGenesisHash: async () => "x",
    getSignatureStatus: async () => ({
      contextSlot: 1,
      value: { err: null, confirmationStatus: "confirmed", slot: 1 },
    }),
    getTransaction: async () =>
      ({
        slot: 1,
        blockTime: Math.floor(NOW.getTime() / 1000),
        meta: {
          err: null,
          preTokenBalances: [],
          postTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } },
          ],
        },
        tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
      }) as SolanaVerifyTransaction,
  };

  const requestB64 = Buffer.from(
    JSON.stringify({
      amount: "2000",
      currency: SOLANA_USDC_MINT,
      recipient: SOL_RECIPIENT,
      methodDetails: { supportedModes: ["push"] },
    }),
  ).toString("base64url");
  const expires = new Date(NOW.getTime() + 60_000).toISOString();
  const id = createHmac("sha256", MPP_SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  const cred = `Payment ${Buffer.from(
    JSON.stringify({
      challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires },
      payload: { type: "signature", signature: TX_SIG },
    }),
  ).toString("base64url")}`;

  const settleCalls: unknown[] = [];
  const res = await handlePaidCheck(
    new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      headers: { Authorization: cred },
    }),
    {
      handleCheck: async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } }),
      mppVerifyDeps: () => ({
        secretKey: MPP_SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc: fakeRpc,
        nowMs: () => NOW.getTime(),
        claimSignature: async () => {
          claimed404 = true;
          return true;
        },
      }),
      settlePayment: async (...args) => {
        settleCalls.push(args);
        return { kind: "settled", result: { success: true, transaction: "0x" + "ab".repeat(32) } };
      },
    },
  );
  assert.equal(res.status, 404);
  assert.equal((await res.json()).charged, false);
  assert.equal(settleCalls.length, 0);
  assert.equal(claimed404, false);
});

test("payer address is not passed into handleCheck deps", () => {
  const src = readFileSync("src/lib/paid-check/handler.ts", "utf8") as string;
  const checkBlock = src.slice(src.indexOf("const checkDeps"), src.indexOf("if (hasX402"));
  assert.ok(checkBlock.includes("mcpDeps()"));
  assert.equal(/payer/i.test(checkBlock), false);
});

test("paymentRequirements() default unchanged for RWA", () => {
  const r = paymentRequirements();
  assert.equal(r.amount, "10000");
  assert.ok(r.payTo);
});

test("free /api/v1/check route unchanged", () => {
  const route = readFileSync("src/app/api/v1/check/route.ts", "utf8") as string;
  assert.ok(route.includes("handleKeylessCheckRoute"));
  assert.equal(route.includes("paid"), false);
});