// pay-notes 設計表 11 行（ユニット）。Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pay-notes.test.ts
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { MPP_UNUSED_PREPAID_DETAIL, landedLatePrepaidAnswer, unusedPrepaidAnswer } from "@/lib/paid-check/mpp-unused-prepaid";

const RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const SECRET = "test-mpp-secret-key-32bytes!!!!!";
const TARGET = "https://api.example.com/a";
const IP = "203.0.113.11";
let serial = 0;

beforeEach(() => {
  process.env.PAID_CHECK_SOLANA_RECIPIENT = RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_MPP_PULL = "1";
  process.env.PAID_CHECK_BASE_PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
});

function prepaidDeps(unused: Map<string, "open">, used: Set<string>) {
  const landed = Math.floor(Date.now() / 1000);
  return {
    keepUnusedPrepaid: (async ({ signature }: { signature: string }) => {
      if (!used.has(signature)) unused.set(signature, "open");
      used.add(signature);
      return unused.get(signature) === "open";
    }) as never,
    mppVerifyDeps: () => ({
      secretKey: SECRET,
      expectedAmount: "2000",
      expectedRecipient: RECIPIENT,
      nowMs: () => Date.now(),
      rpc: {
        getGenesisHash: async () => "x",
        getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "finalized", slot: 1 } }),
        getTransaction: async () => ({
          slot: 1,
          blockTime: landed,
          meta: {
            err: null,
            preTokenBalances: [{ accountIndex: 0, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "5000" } }],
            postTokenBalances: [
              { accountIndex: 0, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "3000" } },
              { accountIndex: 1, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: RECIPIENT, uiTokenAmount: { amount: "2000" } },
            ],
          },
          tokenTransfers: [{ destinationIndex: 1, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "2000" }],
        }),
      } as never,
      isSignatureUsed: async (s: string) => used.has(s),
      claimSignature: async (s: string) => (used.has(s) ? false : (used.add(s), true)),
      takeUnusedPrepaid: async () => false,
      isUnusedPrepaid: async (s: string) => unused.has(s),
    }),
  };
}

async function cred(sig: string) {
  const { createHmac } = await import("node:crypto");
  const { PAID_CHECK_CHALLENGE_TTL_MS } = await import("@/lib/paid-check/config");
  const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
  const t0 = Date.now();
  const requestB64 = Buffer.from(
    JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
  ).toString("base64url");
  const expires = new Date(t0 + PAID_CHECK_CHALLENGE_TTL_MS).toISOString();
  const id = createHmac("sha256", SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  const body = {
    challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires },
    payload: { type: "signature", signature: sig },
  };
  return `Payment ${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
}

test("row1 paid/check MPP push no verdict leaves prepaid with already_paid and detail", async () => {
  const sig = `sig-paynotes-1-${++serial}`;
  const unused = new Map<string, "open">();
  const used = new Set<string>();
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handlePaidCheck(req, {
    handleCheck: (async () => new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200 })) as never,
    ...prepaidDeps(unused, used),
  });
  const body = await res.json();
  assert.equal(body.already_paid, true);
  assert.equal(body.detail, MPP_UNUSED_PREPAID_DETAIL);
  assert.equal(body.prepaid?.status, "unused");
  assert.equal(unused.has(sig), true);
});

test("row2 paid/check MPP push check throws keeps prepaid without Retry-After", async () => {
  const sig = `sig-paynotes-2-${++serial}`;
  const unused = new Map<string, "open">();
  const used = new Set<string>();
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handlePaidCheck(req, {
    handleCheck: (async () => { throw new Error("boom"); }) as never,
    ...prepaidDeps(unused, used),
  });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("Retry-After"), null);
  assert.equal((await res.json()).prepaid?.transaction, sig);
});

test("row4 not_recorded vs unknown when the prepaid table write fails", async () => {
  const verified = { signature: "sig-nr", payer: "p", amount: "2000", recipient: RECIPIENT, network: "solana:mainnet" };
  const nr = await unusedPrepaidAnswer(new NextResponse(JSON.stringify({ error: "x" }), { status: 503 }), verified, "not_recorded", {});
  assert.equal((await nr.json()).prepaid?.status, "not_used_retry_same_payment");
  const unk = await unusedPrepaidAnswer(new NextResponse(JSON.stringify({ error: "x" }), { status: 503 }), verified, "unknown", {});
  const ub = await unk.json();
  assert.equal(ub.prepaid?.refund, "on_request");
  assert.equal(ub.already_paid, true);
});

test("row4 a push whose refund row can be neither written nor read keeps the refund offer", async () => {
  const sig = `sig-paynotes-4-${++serial}`;
  let written = false;
  const down = async () => { written = true; throw new Error("db down"); };
  const base = prepaidDeps(new Map(), new Set());
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handlePaidCheck(req, {
    handleCheck: (async () => new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200 })) as never,
    ...base,
    keepUnusedPrepaid: down,
    mppVerifyDeps: () => ({ ...base.mppVerifyDeps(), isSignatureUsed: async () => { if (written) throw new Error("db down"); return false; } }),
  });
  assert.equal(res.headers.get("X-Payment-Status"), "unused_prepaid");
  const body = await res.json();
  assert.equal(body.already_paid, true);
  assert.equal(body.prepaid?.refund, "on_request");
});

test("row5 payment_landed_late push keeps unused row and names the transaction in detail", async () => {
  const sig = `sig-paynotes-5-${++serial}`;
  const unused = new Map<string, "open">();
  const used = new Set<string>();
  const deps = prepaidDeps(unused, used);
  const lateMs = Date.now() + 400_000;
  const baseVerify = deps.mppVerifyDeps();
  const lateTx = async () => ({
    slot: 1,
    blockTime: Math.floor(lateMs / 1000),
    meta: {
      err: null,
      preTokenBalances: [{ accountIndex: 0, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "5000" } }],
      postTokenBalances: [
        { accountIndex: 0, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "3000" } },
        { accountIndex: 1, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: RECIPIENT, uiTokenAmount: { amount: "2000" } },
      ],
    },
    tokenTransfers: [],
  });
  const verify = { ...baseVerify, rpc: Object.assign({}, baseVerify.rpc, { getTransaction: lateTx }) };
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handlePaidCheck(req, { handleCheck: (async () => new Response("{}", { status: 200 })) as never, ...deps, mppVerifyDeps: () => verify });
  const body = await res.json();
  assert.equal(body.error, "payment_landed_late");
  assert.match(body.detail, new RegExp(sig));
  assert.equal(unused.has(sig), true);
});

test("row6 MPP pull does not enable keepUnusedOnFailure on answerPaidMpp", () => {
  const src = readFileSync("src/lib/paid-check/handler.ts", "utf8");
  const pull = src.split("async function handleMppPull")[1]?.split("async function answerPaidMpp")[0] ?? "";
  assert.doesNotMatch(pull, /keepUnusedOnFailure:\s*true/);
  assert.match(src, /keepUnusedOnFailure:\s*true/);
});

test("row7 keyless overage unused prepaid adds already_paid and detail", async () => {
  const sig = `sig-paynotes-7-${++serial}`;
  const unused = new Map<string, "open">();
  const used = new Set<string>();
  const req = new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handleKeylessDailyOveragePayment(
    req,
    {},
    "overage:decision",
    async () => new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200 }),
    prepaidDeps(unused, used),
  );
  const body = await res.json();
  assert.equal(body.already_paid, true);
  assert.equal(body.detail, MPP_UNUSED_PREPAID_DETAIL);
});

test("row9 the public documents say what an unknown result and an unanswered payment mean", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const start = yaml.indexOf("operationId: checkX402SellerPaid");
  const op = yaml.slice(start, yaml.indexOf("\n  /api/", start)).replace(/\s+/g, " ");
  assert.match(op, /On `unknown`, send the same PAYMENT-SIGNATURE or Authorization again to read the result, and do not sign a new payment until then/);
  assert.match(op, /When an in-window MPP payment returns no check and the refund row is open, the body adds `already_paid: true`, `detail` and `prepaid`/);
  assert.match(op, /`unused_prepaid`, or `not_settled`/);
  assert.match(op, /`not_used_retry_same_payment`/);
  const listing = readFileSync("data/listings/openapi.json", "utf8");
  assert.match(listing, /do not sign a new payment until then/);
  assert.match(listing, /`unused_prepaid`, or `not_settled`/);
  const page = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  assert.match(page, /do not sign a new payment until then/);
  assert.match(page, /When the MPP refund row is open, X-Payment-Status is unused_prepaid and the body carries already_paid, detail and prepaid/);
  const listed = listing.replace(/\\n/g, " ").replace(/\\"/g, '"');
  for (const text of [op, listed, page]) {
    assert.match(text, /cannot tell whether the signature was stored/);
    assert.match(text, /When the signature is already used,.{0,80}already_used/);
  }
  for (const text of [op, listed]) {
    assert.match(text, /When an in-window MPP payment returns no check and the refund row is open/);
    assert.match(text, /Until the refund, that same Authorization header can ask about another URL for 24 hours after the challenge expires/);
    assert.match(text, /A `payment_landed_late` signature cannot fetch a check/);
    assert.match(text, /The same Authorization header cannot fetch a check on this URL or another URL/);
    assert.match(text, /cannot tell whether it was stored, the body keeps `already_paid: true`/);
    assert.match(text, /`temporarily_unavailable` with `charged: "unknown"` and no `already_paid`/);
  }
  const runbook = readFileSync("docs/INCIDENT_RUNBOOK.md", "utf8");
  assert.match(runbook, /`payment_landed_late` の行は、.*判定には交換できない/);
});

test("a used transaction that landed late gets no refund offer", async () => {
  const verified = { signature: "sig-used-late", payer: "p", amount: "2000", recipient: RECIPIENT, network: "solana:mainnet" };
  const body = await (await landedLatePrepaidAnswer(verified, "already_used", {})).json();
  assert.equal(body.error, "payment_landed_late");
  assert.equal("prepaid" in body, false);
  const kept = await (await landedLatePrepaidAnswer(verified, "recorded", {})).json();
  assert.equal(kept.prepaid.refund, "on_request");
});

test("a late landing whose refund row could not be written asks for the same header", async () => {
  const verified = { signature: "sig-late-nr", payer: "p", amount: "2000", recipient: RECIPIENT, network: "solana:mainnet" };
  const body = await (await landedLatePrepaidAnswer(verified, "not_recorded", {})).json();
  assert.equal(body.already_paid, true);
  assert.equal(body.prepaid.status, "not_used_retry_same_payment");
  assert.match(body.detail, /Do not pay again\. Send the same Authorization header again/);
  assert.match(body.detail, /sig-late-nr/);
  const unknown = await (await landedLatePrepaidAnswer(verified, "unknown", {})).json();
  assert.equal(unknown.already_paid, true);
  assert.equal(unknown.prepaid.status, "unused");
  assert.equal(unknown.prepaid.refund, "on_request");
});

test("paid/check push that runs out of time keeps the refund and does not invite a retry", async () => {
  const sig = `sig-paynotes-slow-${++serial}`;
  const unused = new Map<string, "open">();
  let at = Date.now();
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(TARGET)}`, {
    headers: { authorization: await cred(sig), "x-real-ip": IP },
  });
  const res = await handlePaidCheck(req, {
    handleCheck: (async () => {
      at += 60_000;
      return new Response(JSON.stringify({ recommendation: "ALLOW", not_in_catalog: false }), { status: 200 });
    }) as never,
    ...prepaidDeps(unused, new Set<string>()),
  }, { nowMs: () => at });
  const body = await res.json();
  assert.equal(body.error, "too_slow");
  assert.equal(body.prepaid.refund, "on_request");
  assert.equal(res.headers.get("Retry-After"), null);
  assert.equal(unused.has(sig), true);
});
