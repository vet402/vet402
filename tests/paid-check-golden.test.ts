// 2026-12-10 D1 B2/B3: GET /api/v1/paid/check over x402 Base — the answers that must not change.
//
// tests/fixtures/paid-check-golden.json was recorded by running this file with PAID_CHECK_GOLDEN_RECORD=1 against
// the handler of origin/main (df7a9c6b), before the payment core was added. Every case here must give the same
// status, the same body and the same header set (only RateLimit-Reset, a clock value, is blanked) with and without
// the payment core's store.
// 2026-12-12: resource.description is the paid/check sentence. The fixture was re-recorded for that sentence
// and the PAYMENT-REQUIRED header that carries it. Status, accepts, and the rest of each body stay as recorded.
//
// 2026-12-23: the 502 facilitator_unavailable body gained `detail` (the next step). Only that one key was added to the
// fixture, by hand. error, charged, status and headers stay as recorded, and a client that reads those keys sees no change.
//
// 2026-12-23: the Bazaar output example inside the 402 got a date that agrees with its own age text, and
// days_since_last_delivery, a key live answers carry. The fixture was re-recorded, and only output.example.evidence_age changed.
//
// 2026-12-28: signature_mismatch gained `detail` in the body (the next step), by hand. PAYMENT-REQUIRED stays as recorded.
//
// 2026-12-29: resource.description, serviceName and tags got the words buyers search for. The fixture was re-recorded, and
// only those three and the PAYMENT-REQUIRED header that carries them changed. too_slow_retry stays as recorded.
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check-golden.test.ts
import { after, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { b64json, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import type { SettleOutcome } from "@/lib/x402/cdp-facilitator";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";

// 支払元は鍵の財布（コード無し）。外の RPC を呼ばない。
setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

const FIXTURE = join(process.cwd(), "tests/fixtures/paid-check-golden.json");
const RECORD = process.env.PAID_CHECK_GOLDEN_RECORD === "1";
const SELLER = "https://api.example.org/x";
const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const TX = "0x" + "ab".repeat(32);
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const other = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const VERDICT = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
const NO_RECORD = { canonical_url: null, not_in_catalog: true, recommendation: null };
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

const ENV = ["PROXY_HEADER_SOURCE", "PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "SOLANA_RPC_URL", "PAID_CHECK_PRICE_ATOMIC", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
let saved: Record<string, string | undefined> = {};
function setEnv(): void {
  for (const k of ENV) delete process.env[k];
  // 場面ごとに別の IP（x-forwarded-for）で、回数制限の残り回数（RateLimit-Remaining）を前の場面に左右させない。
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
}
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  setEnv();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function signed(nonceByte: string, signer = payer, amount = "2000"): Promise<BasePaymentPayload> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const req = paymentRequirements({ amount, payTo: BASE_PAYTO });
  const auth = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${nonceByte.repeat(32)}`,
  };
  const signature = await signer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: { ...auth, from: auth.from, to: auth.to, value: 2000n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce as `0x${string}` },
  });
  return { x402Version: 2, accepted: req, payload: { signature, authorization: auth } } as BasePaymentPayload;
}

let currentIp = "10.0.0.1";
const paidRequest = (header?: string) =>
  new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { "x-forwarded-for": currentIp, ...(header ? { "PAYMENT-SIGNATURE": header } : {}) },
  });
const answer = (body: unknown, status = 200) => async () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const settledOutcome = (bazaarStatus?: string): SettleOutcome => ({
  kind: "settled",
  result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address },
  ...(bazaarStatus ? { bazaarStatus } : {}),
});
const valid = async () => ({ isValid: true, payer: payer.address });

type Case = { name: string; run: (extra: Partial<PaidCheckHandlerDeps>) => Promise<Response> };

const CASES: Case[] = [
  { name: "unsigned_402", run: (x) => handlePaidCheck(paidRequest(), { ...x }) },
  { name: "parse_shape", run: (x) => handlePaidCheck(paidRequest(b64json({})), { ...x }) },
  {
    name: "parse_wrong_amount",
    run: async (x) => handlePaidCheck(paidRequest(b64json(await signed("31", payer, "999"))), { ...x }),
  },
  {
    name: "signature_mismatch",
    run: async (x) => handlePaidCheck(paidRequest(b64json(await signed("32", other))), { ...x, verifyPayment: async () => assert.fail("no verify") }),
  },
  {
    name: "verify_invalid",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("33"))), { ...x, verifyPayment: async () => ({ isValid: false, invalidReason: "insufficient_funds" }) }),
  },
  {
    name: "facilitator_unconfigured",
    run: async (x) => {
      delete process.env.CDP_API_KEY_ID;
      return handlePaidCheck(paidRequest(b64json(await signed("34"))), { ...x });
    },
  },
  {
    name: "facilitator_unavailable",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("35"))), {
        ...x,
        verifyPayment: async () => {
          throw new Error("facilitator down");
        },
      }),
  },
  {
    name: "answer_not_200",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("36"))), { ...x, verifyPayment: valid, handleCheck: answer({ error: "invalid_url" }, 400), settlePayment: async () => assert.fail("no settle") }),
  },
  {
    name: "answer_no_record",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("37"))), { ...x, verifyPayment: valid, handleCheck: answer(NO_RECORD), settlePayment: async () => assert.fail("no settle") }),
  },
  {
    name: "too_slow_retry",
    run: async (x) => {
      let t = 0;
      return handlePaidCheck(
        paidRequest(b64json(await signed("38"))),
        {
          ...x,
          verifyPayment: valid,
          handleCheck: async () => {
            t = 39_000;
            return answer(VERDICT)();
          },
          settlePayment: async () => assert.fail("no settle"),
        },
        { nowMs: () => t },
      );
    },
  },
  {
    name: "settled_with_bazaar",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("39"))), { ...x, verifyPayment: valid, handleCheck: answer(VERDICT), settlePayment: async () => settledOutcome("listed"), recordOverage: async () => {} }),
  },
  {
    name: "settled_no_bazaar",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("3a"))), { ...x, verifyPayment: valid, handleCheck: answer(VERDICT), settlePayment: async () => settledOutcome(), recordOverage: async () => {} }),
  },
  {
    name: "settle_unknown",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("3b"))), {
        ...x,
        verifyPayment: valid,
        handleCheck: answer(VERDICT),
        settlePayment: async () => ({ kind: "unknown", detail: "status 500" }),
        recordOverage: async () => assert.fail("no ledger row on unknown"),
      }),
  },
  {
    name: "settle_failed_allowlisted",
    run: async (x) =>
      handlePaidCheck(paidRequest(b64json(await signed("3c"))), {
        ...x,
        verifyPayment: valid,
        handleCheck: answer(VERDICT),
        settlePayment: async () => ({ kind: "failed", result: { success: false, errorReason: "insufficient_funds", transaction: "" } }),
        recordOverage: async () => assert.fail("no ledger row on failure"),
      }),
  },
];

type Snapshot = { status: number; body: unknown; headers: Record<string, string> };

async function snapshot(res: Response): Promise<Snapshot> {
  const headers: Record<string, string> = {};
  for (const [k, v] of res.headers.entries()) headers[k] = k === "ratelimit-reset" ? "<clock>" : v;
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body, headers: Object.fromEntries(Object.entries(headers).sort(([a], [b]) => a.localeCompare(b))) };
}

/** The store-backed path: a fresh in-memory payment store per case (the same rules as the Postgres triggers). */
async function coreExtra(): Promise<Partial<PaidCheckHandlerDeps>> {
  const { createMemoryPaymentStore } = await import("@/lib/payments/core/store-memory");
  return { paymentStore: createMemoryPaymentStore() } as Partial<PaidCheckHandlerDeps>;
}

if (RECORD) {
  test("record the origin/main answers", async () => {
    const out: Record<string, Snapshot> = {};
    for (const [i, c] of CASES.entries()) {
      setEnv();
      currentIp = `10.0.${i}.1`;
      out[c.name] = await snapshot(await c.run({}));
    }
    writeFileSync(FIXTURE, JSON.stringify(out, null, 2) + "\n");
  });
} else {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, Snapshot>;

  test("the fixture holds the 14 unchanged answers", () => {
    assert.equal(Object.keys(fixture).length, 14);
    assert.deepEqual(Object.keys(fixture).sort(), CASES.map((c) => c.name).sort());
  });

  for (const [i, c] of CASES.entries()) {
    test(`unchanged without a store (legacy path): ${c.name}`, async () => {
      currentIp = `10.0.${i}.2`;
      const got = await snapshot(await c.run({ paymentStore: null } as Partial<PaidCheckHandlerDeps>));
      // 2026-12-28 まとめ 2: 行を持たない旧経路は、同じ署名の別の要求が送っていないと言い切れない。ほかの欄は同じ。
      const want = c.name === "too_slow_retry" ? { ...fixture[c.name]!, body: { error: "too_slow_retry", charged: "unknown" } } : fixture[c.name];
      assert.deepEqual(got, want);
    });
    test(`unchanged with the payment core: ${c.name}`, async () => {
      currentIp = `10.0.${i}.3`;
      assert.deepEqual(await snapshot(await c.run(await coreExtra())), fixture[c.name]);
    });
  }
}
