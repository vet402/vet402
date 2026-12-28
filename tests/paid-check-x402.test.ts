// GET /api/v1/paid/check over x402 Base, CDP facilitator mocked (no network), plus
// the on-chain checks of the MPP Solana rail. These guard the money path: no answer
// without a settled payment, no charge without a record, and only this route's own
// Bazaar doc and resource reach the facilitator (2026-12-08), never the payer's.
//
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check-x402.test.ts
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { enrichPaidCheckResponse } from "@/lib/paid-check/enrich-response";
import { paidCheckDiscovery } from "@/lib/paid-check/bazaar";
import { verifyMppPushPayment } from "@/lib/paid-check/mpp-verify";
import { b64json, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import type { SolanaVerifyRpc, SolanaVerifyTransaction } from "@/lib/observatory/settlement-verify-solana";

const SELLER = "https://api.example.org/x";
const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const OTHER_OWNER = "11111111111111111111111111111112";
const MPP_SECRET = "test-mpp-secret-key-32bytes!!!!!";
const TX = "0x" + "ab".repeat(32);
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const VERDICT = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
const NO_RECORD = { canonical_url: null, not_in_catalog: true, recommendation: null };
const answer = (body: unknown) => async () =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

const ENV = ["PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "SOLANA_RPC_URL", "PAID_CHECK_PRICE_ATOMIC", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function signedPayment(extra: Record<string, unknown> = {}): Promise<BasePaymentPayload> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
  const auth = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${"22".repeat(32)}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: auth.from,
      to: auth.to,
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce as `0x${string}`,
    },
  });
  return { x402Version: 2, accepted: req, payload: { signature, authorization: auth }, ...extra } as BasePaymentPayload;
}

function facilitator(settle: () => Response) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const f = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
    calls.push({ path: u.pathname, body: JSON.parse(String(init?.body ?? "{}")) });
    return u.pathname.endsWith("/verify")
      ? new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 })
      : settle();
  });
  return { calls, restore: () => f.mock.restore() };
}

const settled = () =>
  new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: payer.address }), { status: 200 });

const paidRequest = async (payment: BasePaymentPayload) =>
  new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { "PAYMENT-SIGNATURE": b64json(payment) },
  });

test("x402: a failed settle returns 402 and no answer", async () => {
  const fx = facilitator(() => new Response(JSON.stringify({ success: false, errorReason: "insufficient_funds" }), { status: 200 }));
  try {
    const res = await handlePaidCheck(await paidRequest(await signedPayment()), { handleCheck: answer(VERDICT), recordOverage: async () => {} });
    assert.equal(res.status, 402);
    const body = await res.json();
    assert.equal(body.recommendation, undefined, "no verdict without a settled payment");
  } finally {
    fx.restore();
  }
});

test("x402: settled payment returns the answer and records one ledger row", async () => {
  const fx = facilitator(settled);
  const rows: unknown[] = [];
  try {
    const res = await handlePaidCheck(await paidRequest(await signedPayment()), {
      handleCheck: answer(VERDICT),
      recordOverage: async (r) => {
        rows.push(r);
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), VERDICT);
    assert.equal(res.headers.get("X-Payment-Status"), "settled");
    assert.equal(rows.length, 1);
  } finally {
    fx.restore();
  }
});

test("x402: settled paid route answer includes seller history when enriched", async () => {
  const fx = facilitator(settled);
  const history = {
    changes: [{ at: "2026-12-09T00:00:00.000Z", from: "fail", to: "pass", reason: "verdict_changed" }],
    window: { days: 366 },
    asOf: "2026-12-10T00:00:00.000Z",
  };
  try {
    const req = await paidRequest(await signedPayment());
    const inner = await handlePaidCheck(req, { handleCheck: answer(VERDICT), recordOverage: async () => {} });
    const res = await enrichPaidCheckResponse(inner, req, { readHistory: async () => history });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.history, history);
    assert.deepEqual({ ...body, history: undefined }, { ...VERDICT, history: undefined });
  } finally {
    fx.restore();
  }
});

test("x402: a URL with no record is not settled and not charged", async () => {
  const fx = facilitator(settled);
  try {
    const res = await handlePaidCheck(await paidRequest(await signedPayment()), {
      handleCheck: answer(NO_RECORD),
      recordOverage: async () => {
        throw new Error("must not record");
      },
    });
    assert.equal((await res.json()).charged, false);
    assert.equal(fx.calls.filter((c) => c.path.endsWith("/settle")).length, 0);
  } finally {
    fx.restore();
  }
});

test("x402: verify and settle carry this route's Bazaar doc and resource, replacing what the payer sent", async () => {
  const fx = facilitator(settled);
  try {
    const payment = await signedPayment({
      extensions: { bazaar: { info: "payer-added" } },
      resource: { url: "https://evil.example/listing", description: "payer text", serviceName: "spoof" },
    });
    const req = await paidRequest(payment);
    const res = await handlePaidCheck(req, { handleCheck: answer(VERDICT), recordOverage: async () => {} });
    assert.equal(res.status, 200);
    assert.equal(fx.calls.length, 2);
    const want = paidCheckDiscovery(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`);
    for (const c of fx.calls) {
      const sent = c.body.paymentPayload as Record<string, unknown>;
      const ext = (sent.extensions ?? {}) as Record<string, unknown>;
      assert.deepEqual(ext.bazaar, want.bazaar, `${c.path} carries the route's bazaar doc`);
      assert.deepEqual(sent.resource, want.resource, `${c.path} carries the route's resource, not the payer's`);
      const resource = sent.resource as { description?: string } | undefined;
      assert.ok(!resource?.description?.includes("RWA"), `${c.path} carries no RWA resource text`);
      const reqs = c.body.paymentRequirements as { amount: string; payTo: string };
      assert.equal(reqs.amount, "2000");
      assert.equal(reqs.payTo, BASE_PAYTO);
    }
  } finally {
    fx.restore();
  }
});

// ---- MPP on-chain checks ----

function credential(sig: string) {
  const requestB64 = Buffer.from(
    JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
  ).toString("base64url");
  const expires = new Date(Date.now() + 60_000).toISOString();
  const id = createHmac("sha256", MPP_SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  return `Payment ${Buffer.from(
    JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: sig } }),
  ).toString("base64url")}`;
}

function rpcWith(
  owner: string,
  amount: string,
  transfers: { mint: string; amount: string }[] = [{ mint: SOLANA_USDC_MINT, amount }],
  blockTime: number | null = Math.floor(Date.now() / 1000),
): SolanaVerifyRpc {
  return {
    getGenesisHash: async () => "x",
    getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "confirmed", slot: 1 } }),
    getTransaction: async () =>
      ({
        slot: 1,
        blockTime,
        meta: {
          err: null,
          preTokenBalances: [],
          postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner, uiTokenAmount: { amount } }],
        },
        tokenTransfers: transfers.map((t) => ({ destinationIndex: 1, ...t })),
      }) as SolanaVerifyTransaction,
  };
}

const mppDeps = (rpc: SolanaVerifyRpc) => {
  const claims: string[] = [];
  return {
    claims,
    deps: {
      secretKey: MPP_SECRET,
      expectedAmount: "2000",
      expectedRecipient: SOL_RECIPIENT,
      rpc,
      claimSignature: async (s: string) => {
        claims.push(s);
        return true;
      },
    },
  };
};

test("MPP: a confirmed tx that paid someone else is refused and the signature is not used up", async () => {
  const m = mppDeps(rpcWith(OTHER_OWNER, "2000"));
  const out = await verifyMppPushPayment(credential("sig-other-owner"), m.deps);
  assert.ok("error" in out);
  assert.deepEqual(m.claims, []);
});

test("MPP: a confirmed tx that paid the recipient too little is refused", async () => {
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "1999"));
  const out = await verifyMppPushPayment(credential("sig-short"), m.deps);
  assert.ok("error" in out);
});

test("MPP: a tx that paid the recipient in another token is refused", async () => {
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "2000", [{ mint: "So11111111111111111111111111111111111111112", amount: "2000" }]));
  const out = await verifyMppPushPayment(credential("sig-other-mint"), m.deps);
  assert.ok("error" in out);
});

test("MPP: the right recipient, mint and amount pass", async () => {
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "2000"));
  const out = await verifyMppPushPayment(credential("sig-good"), m.deps);
  assert.ok(!("error" in out));
});

test("MPP: a transfer made before the challenge was issued cannot buy an answer", async () => {
  const tenMinutesAgo = Math.floor(Date.now() / 1000) - 10 * 60;
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "2000", undefined, tenMinutesAgo));
  const out = await verifyMppPushPayment(credential("sig-old-transfer"), m.deps);
  assert.deepEqual(out, { error: "tx_before_challenge" });
  assert.deepEqual(m.claims, []);
});

test("MPP: a tx with no block time is refused", async () => {
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "2000", undefined, null));
  const out = await verifyMppPushPayment(credential("sig-no-time"), m.deps);
  assert.deepEqual(out, { error: "tx_before_challenge" });
});

test("x402: the same payment sent twice is settled once; the replay gets no answer and no new terms", async () => {
  // The facilitator refuses a used EIP-3009 nonce on the second settle.
  let settles = 0;
  const fx = facilitator(() => {
    settles++;
    return settles === 1
      ? settled()
      : new Response(JSON.stringify({ success: false, errorReason: "invalid_exact_evm_payload_authorization_nonce_used" }), { status: 200 });
  });
  const rows: unknown[] = [];
  try {
    const payment = await signedPayment();
    const deps = { handleCheck: answer(VERDICT), recordOverage: async (r: unknown) => void rows.push(r) };
    const first = await handlePaidCheck(await paidRequest(payment), deps);
    const second = await handlePaidCheck(await paidRequest(payment), deps);
    assert.equal(first.status, 200);
    // 2026-12-23: 支払いの芯の表が無い時だけ通る道。使用済みの nonce を「課金していない」と言わず、払い直しの条件も出さない。
    assert.equal(second.status, 202);
    const body = await second.json();
    assert.equal(body.recommendation, undefined);
    assert.equal(body.charged, "unknown");
    assert.equal(body.accepts, undefined);
    assert.equal(rows.length, 1, "one ledger row for one settled payment");
  } finally {
    fx.restore();
  }
});

test("HEAD with a payment header never reaches the facilitator", async () => {
  const fx = facilitator(settled);
  try {
    const { HEAD } = await import("@/app/api/v1/paid/check/route");
    const payment = await signedPayment();
    const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
      method: "HEAD",
      headers: { "PAYMENT-SIGNATURE": b64json(payment) },
    });
    const res = await HEAD(req);
    assert.equal(res.status, 402);
    assert.equal(fx.calls.length, 0, "no verify or settle on HEAD");
  } finally {
    fx.restore();
  }
});

test("x402: the answer failing after verify settles nothing", async () => {
  const fx = facilitator(settled);
  try {
    await assert.rejects(
      handlePaidCheck(await paidRequest(await signedPayment()), {
        handleCheck: async () => {
          throw new Error("db down");
        },
        recordOverage: async () => assert.fail("no ledger row"),
      }),
    );
    assert.equal(fx.calls.filter((c) => c.path.endsWith("/settle")).length, 0);
  } finally {
    fx.restore();
  }
});

test("MPP: the answer failing keeps a refund and takes no answer slot", async () => {
  delete process.env.PAID_CHECK_BASE_PAYTO;
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = MPP_SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  const m = mppDeps(rpcWith(SOL_RECIPIENT, "2000"));
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { Authorization: credential("sig-throw") },
  });
  const kept: { signature: string; amountAtomic: string; reason: string }[] = [];
  const res = await handlePaidCheck(req, {
    handleCheck: async () => {
      throw new Error("db down");
    },
    mppVerifyDeps: () => m.deps,
    recordOverage: async () => assert.fail("no ledger row"),
    keepUnusedPrepaid: async (row) => {
      kept.push(row);
      return true;
    },
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.charged, false);
  assert.equal(body.prepaid.refund, "on_request");
  assert.deepEqual(kept.map((k) => [k.signature, k.amountAtomic, k.reason]), [["sig-throw", "2000", "error"]]);
  assert.deepEqual(m.claims, [], "claimed only after an answer is ready");
});

test("MPP: the same signature in two requests at once is one ledger row, and both get the answer", async () => {
  delete process.env.PAID_CHECK_BASE_PAYTO;
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = MPP_SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  const used = new Set<string>();
  const deps = {
    secretKey: MPP_SECRET,
    expectedAmount: "2000",
    expectedRecipient: SOL_RECIPIENT,
    rpc: rpcWith(SOL_RECIPIENT, "2000"),
    isSignatureUsed: async (s: string) => used.has(s),
    claimSignature: async (s: string) => (used.has(s) ? false : (used.add(s), true)),
  };
  // x402_overage_payments is unique on tx (ON CONFLICT DO NOTHING), and a resend writes the same row again.
  const ledger = new Set<string>();
  const cred = credential("sig-race-1234");
  const call = () =>
    handlePaidCheck(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, { headers: { Authorization: cred } }), {
      handleCheck: answer(VERDICT),
      mppVerifyDeps: () => deps,
      recordOverage: async (r: { tx: string }) => {
        ledger.add(r.tx);
      },
    });
  const [a, b] = await Promise.all([call(), call()]);
  assert.deepEqual([a, b].map((r) => `${r.status} ${r.headers.get("X-Payment-Status")}`).sort(), ["200 already_settled", "200 settled"]);
  assert.equal(ledger.size, 1);
});

test("too slow: past the settle deadline nothing is settled or claimed", async () => {
  const fx = facilitator(settled);
  try {
    let t = 0;
    const res = await handlePaidCheck(
      await paidRequest(await signedPayment()),
      {
        handleCheck: async () => {
          t = 39_000;
          return answer(VERDICT)();
        },
        recordOverage: async () => assert.fail("no ledger row"),
      },
      { nowMs: () => t },
    );
    assert.equal(res.status, 503);
    // 2026-12-28 まとめ 2: 支払いの行を持たない経路では、取られていないと言い切らない。
    assert.equal((await res.json()).charged, "unknown");
    assert.equal(fx.calls.filter((c) => c.path.endsWith("/settle")).length, 0);
  } finally {
    fx.restore();
  }
});

test("Solana is not offered without an RPC to check payments", async () => {
  delete process.env.PAID_CHECK_BASE_PAYTO;
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = MPP_SECRET;
  delete process.env.SOLANA_RPC_URL;
  const res = await handlePaidCheck(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`));
  assert.equal(res.status, 503);
});

test("MPP: a signature already used is read on chain again, so only a credential that fits it gets the answer", async () => {
  let rpcReads = 0;
  const rpc = rpcWith(SOL_RECIPIENT, "2000");
  const counting = {
    ...rpc,
    getSignatureStatus: async (s: string) => (rpcReads++, rpc.getSignatureStatus(s)),
    getTransaction: async (s: string, o: { maxSupportedTransactionVersion: 1 }) => (rpcReads++, rpc.getTransaction(s, o)),
  } as SolanaVerifyRpc;
  const m = mppDeps(counting);
  const out = await verifyMppPushPayment(credential("sig-used-before"), { ...m.deps, isSignatureUsed: async () => true });
  assert.equal("error" in out ? out.error : out.signature, "sig-used-before");
  assert.equal(rpcReads, 2);
});

test("x402: the no-record answer with charged false carries a signature that verifies on the final body", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const sig = await import("@/lib/signing/response-signature");
  const prev = process.env.VET402_RESPONSE_SIGNING_KEY;
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  sig.resetResponseSigningCacheForTests();
  const fx = facilitator(settled);
  try {
    const req = await paidRequest(await signedPayment());
    const res = await handlePaidCheck(req, {
      // 無料の答えと同じく、署名つきで返る（signedJson）。
      handleCheck: async (r: Request) => sig.signedJson(r, NO_RECORD),
      recordOverage: async () => {
        throw new Error("must not record");
      },
    } as never);
    const body = await res.json();
    assert.equal(body.charged, false);
    const u = new globalThis.URL(req.url);
    assert.equal(sig.verifyResponseSignature(res.headers.get("Vet402-Signature"), u.pathname + u.search, body, sig.getResponseSigningJwks()), true);
  } finally {
    fx.restore();
    if (prev === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
    else process.env.VET402_RESPONSE_SIGNING_KEY = prev;
    sig.resetResponseSigningCacheForTests();
  }
});
