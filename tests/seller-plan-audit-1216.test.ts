// 売り手枠の差分監査（2026-12-16）の N1・N2 を固定する。
// N1 払い済みの署名の再送は、host が目録から外れていても既存の行の結果を返す（404「Nothing was charged」にしない）。
//    新しい署名で目録に無い host は、これまでどおり 404。
// N2 回数制限に当たった既存の署名の再送に charged:false と言わない。結果待ちの 202 には Retry-After がある。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { getAddress } from "viem";

import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { SELLER_PLAN_NETWORK, SELLER_PLAN_PATH, SELLER_PLAN_TIER_29 } from "@/lib/billing/seller-plan-terms";
import { authHash, authorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import {
  handleSellerPlan,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  type SellerPlanDeps,
} from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { FakeBaseChain, facilitatorFor, headerFor, signAuthorization, type SettleMode } from "./helpers/pro-usdc-fakes";

// 支払元は鍵の財布（コード無し）。外の RPC を呼ばない。
setPayerCodeReaderForTest(async () => undefined);
after(() => setPayerCodeReaderForTest(null));

const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const HOST = "shop.example";
const nonce = (b: string) => `0x${b.repeat(32)}` as Hex;
const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });
const denyAll = async (_key: string, limit: number) => ({ allowed: false, limit, remaining: 0, resetAt: 0, retryAfter: 17 });

function post(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });
}
const payReq = (host: string, headers: Record<string, string> = {}) => post(`${SELLER_PLAN_PATH}?host=${host}`, headers);

async function sig(n: Hex) {
  const to = getAddress(PRO_USDC_PAY_TO);
  const value = SELLER_PLAN_TIER_29.amountAtomic;
  const s = await signAuthorization({ nonce: n, validAfter: T0 / 1000 - 600, validBefore: T0 / 1000 + 600, value, to });
  s.payload.accepted = paymentRequirements({ amount: value, payTo: to });
  return headerFor(s);
}

function world(modes: SettleMode[]) {
  const clock = { ms: T0 };
  const store = createMemorySellerPlanStore({ now: () => clock.ms });
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const settles: { key: string; request: number }[] = [];
  let i = 0;
  const f = facilitatorFor(chain, { mode: () => modes[Math.min(i++, modes.length - 1)]!, calls: settles, request: 0 });
  const listed = { now: true };
  const deps: SellerPlanDeps = {
    // 目録から外れる（listed が後から false になる）ことを表す。ほかは同じ memory store。
    store: { ...store, listed: async () => listed.now },
    nowMs: () => clock.ms,
    verifyPayment: f.verifyPayment as unknown as SellerPlanDeps["verifyPayment"],
    settlePayment: f.settlePayment as unknown as SellerPlanDeps["settlePayment"],
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: createProUsdcChainResolver(chain),
    rateLimit: allowAll,
  };
  return { store, chain, settles, deps, listed, clock };
}

async function prove(deps: SellerPlanDeps, host = HOST) {
  const issued = await (await handleSellerPlanProof(post("/p"), deps, { host })).json();
  const ok = await handleSellerPlanProofConfirm(
    post("/c"),
    { ...deps, fetchImpl: async () => new Response(issued.token as string, { status: 200 }) },
    { host },
  );
  assert.equal(ok.status, 200);
}

test("N1: a paid signature sent again after the host left the catalog returns the existing result, not 404", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("d1"));
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
  assert.equal(w.settles.length, 1);

  w.listed.now = false;
  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  const body = (await again.json()) as Record<string, unknown>;
  assert.notEqual(again.status, 404, JSON.stringify(body));
  assert.equal(again.status, 200, JSON.stringify(body));
  assert.notEqual(body.error, "host_not_listed");
  assert.doesNotMatch(JSON.stringify(body), /Nothing was charged/);
  assert.equal(body.extended, false);
  assert.equal(w.settles.length, 1);
});

test("N1: a received row that was never settled is not settled for a host that left the catalog", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("d6"));
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } })
    .payload.authorization;
  assert.equal(
    await w.store.insertReceived({
      ...authorizationKey(SELLER_PLAN_NETWORK, auth),
      authHash: authHash(auth),
      host: HOST,
      payTo: auth.to.toLowerCase(),
      valueAtomic: auth.value,
      tier: "29",
      validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
    }),
    true,
  );
  assert.equal(await w.store.markVerified(authorizationKey(SELLER_PLAN_NETWORK, auth)), true);
  w.listed.now = false;
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 404, JSON.stringify(body));
  assert.equal(body.charged, false);
  assert.equal(w.settles.length, 0);
});

test("N1: a new signature for a host that is not in the catalog is still 404 before settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  w.listed.now = false;
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("d2")) }), w.deps);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 404, JSON.stringify(body));
  assert.equal(body.error, "host_not_listed");
  assert.equal(body.charged, false);
  // 壊れた署名でも、目録に無い host に値段（402）を見せない。
  const broken = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": "bm90LWpzb24=" }), w.deps);
  assert.equal(broken.status, 404);
  const noSig = await handleSellerPlan(payReq(HOST), w.deps);
  assert.equal(noSig.status, 404);
  assert.equal(w.settles.length, 0);
});

test("N2: a rate limited resend of a paid signature does not say charged false; a new signature still does", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("d3"));
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(first.status, 200);

  const limitedDeps: SellerPlanDeps = { ...w.deps, rateLimit: denyAll };
  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), limitedDeps);
  const body = (await again.json()) as Record<string, unknown>;
  assert.equal(again.status, 429);
  assert.equal(again.headers.get("Retry-After"), "17");
  assert.equal(body.error, "rate_limited");
  assert.equal(body.charged, true, JSON.stringify(body));

  const fresh = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("d4")) }), limitedDeps);
  assert.equal(fresh.status, 429);
  assert.deepEqual(await fresh.json(), { error: "rate_limited", charged: false });
  assert.equal(w.settles.length, 1);
});

test("N2: an unresolved signature sent again is 202 with Retry-After, and a rate limited resend of it says charged unknown", async () => {
  const w = world(["unknown_lost"]);
  await prove(w.deps);
  const header = await sig(nonce("d5"));
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(first.status, 503, JSON.stringify(await first.clone().json()));

  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(again.status, 202, JSON.stringify(await again.clone().json()));
  assert.equal(again.headers.get("Retry-After"), "2");

  const limited = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), { ...w.deps, rateLimit: denyAll });
  const body = (await limited.json()) as Record<string, unknown>;
  assert.equal(limited.status, 429);
  assert.equal(body.charged, "unknown", JSON.stringify(body));
});

// H1（2026-12-16 再監査）: 期限まで 60 秒を切った再送でも、受けた署名は既存の行の結果を返す。
// 新しい署名で期限の近いものは今までどおり断る。偽の署名では既存の行の結果も settle も渡さない。
const NEAR_EXPIRY_MS = T0 + 570_000; // sig() の validBefore は T0 + 600 秒。残り 30 秒。

async function sigWith(n: Hex, opts: { validBefore: number }) {
  const to = getAddress(PRO_USDC_PAY_TO);
  const value = SELLER_PLAN_TIER_29.amountAtomic;
  const s = await signAuthorization({ nonce: n, validAfter: T0 / 1000 - 600, validBefore: opts.validBefore, value, to });
  s.payload.accepted = paymentRequirements({ amount: value, payTo: to });
  return headerFor(s);
}

for (const listedNow of [true, false]) {
  const where = listedNow ? "listed" : "unlisted";
  test(`H1: a settled signature sent again with under 60 seconds left returns its result (${where})`, async () => {
    const w = world(["settled"]);
    await prove(w.deps);
    const header = await sig(nonce("e1"));
    const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
    assert.equal(first.status, 200);
    w.clock.ms = NEAR_EXPIRY_MS;
    w.listed.now = listedNow;
    const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
    const body = (await again.json()) as Record<string, unknown>;
    assert.equal(again.status, 200, JSON.stringify(body));
    assert.equal(body.charged, false);
    assert.equal(body.extended, false);
    assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(w.settles.length, 1);
  });

  test(`H1: a pending signature sent again with under 60 seconds left is 202, not charged false (${where})`, async () => {
    const w = world(["unknown_lost"]);
    await prove(w.deps);
    const header = await sig(nonce("e2"));
    const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
    assert.equal(first.status, 503);
    w.clock.ms = NEAR_EXPIRY_MS;
    w.listed.now = listedNow;
    const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
    const body = (await again.json()) as Record<string, unknown>;
    assert.equal(again.status, 202, JSON.stringify(body));
    assert.equal(body.charged, "unknown");
    assert.equal(again.headers.get("Retry-After"), "2");
    assert.equal(w.settles.length, 1);
  });
}

test("H1: a new signature with under 60 seconds left is still refused before settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sigWith(nonce("e3"), { validBefore: T0 / 1000 + 30 });
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 402, JSON.stringify(body));
  assert.equal(body.error, "valid_before_too_soon");
  assert.equal(body.charged, false);
  w.listed.now = false;
  const unlisted = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(unlisted.status, 404);
  assert.equal(w.settles.length, 0);
});

test("H1: a received row that was never settled is not settled by a resend with under 60 seconds left", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("e4"));
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } })
    .payload.authorization;
  await w.store.insertReceived({
    ...authorizationKey(SELLER_PLAN_NETWORK, auth),
    authHash: authHash(auth),
    host: HOST,
    payTo: auth.to.toLowerCase(),
    valueAtomic: auth.value,
    tier: "29",
    validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
    });
  assert.equal(await w.store.markVerified(authorizationKey(SELLER_PLAN_NETWORK, auth)), true);
  w.clock.ms = NEAR_EXPIRY_MS;
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 402, JSON.stringify(body));
  assert.equal(body.charged, false);
  assert.equal(w.settles.length, 0);
});

test("H1: a forged signature naming a paid from and nonce gets neither the result nor a settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("e5"));
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
  assert.equal(first.status, 200);
  const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { signature: string } };
  const sigHex = decoded.payload.signature;
  decoded.payload.signature = `${sigHex.slice(0, -4)}${sigHex.slice(-4) === "0000" ? "1111" : "0000"}`;
  const forged = Buffer.from(JSON.stringify(decoded)).toString("base64");
  for (const ms of [T0, NEAR_EXPIRY_MS]) {
    w.clock.ms = ms;
    for (const listedNow of [true, false]) {
      w.listed.now = listedNow;
      const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": forged }), w.deps);
      const body = (await res.json()) as Record<string, unknown>;
      assert.notEqual(res.status, 200, JSON.stringify(body));
      assert.equal(body.tx, undefined);
      assert.equal(res.headers.get("PAYMENT-RESPONSE"), null);
    }
  }
  const limited = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": forged }), { ...w.deps, rateLimit: denyAll });
  assert.deepEqual(await limited.json(), { error: "rate_limited", charged: false });
  assert.equal(w.settles.length, 1);
});

// L3（2026-12-16 再監査）: 不正な形の value は決まった文の 400 で、内部の例外文をどの断りにも出さない。
// L4（同）: 行を読む store が落ちていたら、settle せずに 503・Retry-After・charged "unknown"。
const INTERNAL_TEXT = /paymentRequirements|must be a positive integer string|Error:|at [A-Za-z]/;

function withValue(header: string, value: unknown): string {
  const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: { value: unknown } } };
  decoded.payload.authorization.value = value;
  return Buffer.from(JSON.stringify(decoded)).toString("base64");
}

test("L3: a malformed authorization value is a fixed 400 with charged false, and no internal error text", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("f1"));
  for (const listedNow of [true, false]) {
    w.listed.now = listedNow;
    for (const value of ["0x1ba8140", 29000000, "-29000000", "29000000.5", "029000000", ""]) {
      const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, value) }), w.deps);
      const text = await res.text();
      assert.equal(res.status, 400, `${JSON.stringify(value)} ${text}`);
      const body = JSON.parse(text) as Record<string, unknown>;
      assert.equal(body.error, "authorization_value_invalid");
      assert.equal(body.charged, false);
      assert.doesNotMatch(text, INTERNAL_TEXT);
    }
  }
  assert.equal(w.settles.length, 0);
});

test("L3: a received row resent with its value in hex is a fixed 400, not an internal error in a 402", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("f2"));
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } })
    .payload.authorization;
  await w.store.insertReceived({
    ...authorizationKey(SELLER_PLAN_NETWORK, auth),
    authHash: authHash(auth),
    host: HOST,
    payTo: auth.to.toLowerCase(),
    valueAtomic: auth.value,
    tier: "29",
    validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
    });
  assert.equal(await w.store.markVerified(authorizationKey(SELLER_PLAN_NETWORK, auth)), true);
  const hex = `0x${BigInt(auth.value).toString(16)}`;
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, hex) }), w.deps);
  const text = await res.text();
  assert.equal(res.status, 400, text);
  assert.doesNotMatch(text, INTERNAL_TEXT);
  // 受けたが settle 前の行は、払われていないとは言えない（④ で charged:false から "unknown" に）。
  assert.equal((JSON.parse(text) as Record<string, unknown>).charged, "unknown");
  assert.equal(w.settles.length, 0);
});

test("L4: when the row store cannot be read, a new, a resent, and a forged signature all get 503 charged unknown without settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const paid = await sig(nonce("f3"));
  assert.equal((await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": paid }), w.deps)).status, 200);
  const decoded = JSON.parse(Buffer.from(paid, "base64").toString("utf8")) as { payload: { signature: string } };
  const s = decoded.payload.signature;
  decoded.payload.signature = `${s.slice(0, -4)}${s.slice(-4) === "0000" ? "1111" : "0000"}`;
  const forged = Buffer.from(JSON.stringify(decoded)).toString("base64");

  const broken: SellerPlanDeps = {
    ...w.deps,
    store: { ...w.deps.store, get: async () => { throw new Error("connection terminated unexpectedly"); } },
  };
  const cases: [string, string][] = [
    ["new", await sig(nonce("f4"))],
    ["resent", paid],
    ["forged", forged],
  ];
  for (const listedNow of [true, false]) {
    w.listed.now = listedNow;
    for (const [name, header] of cases) {
      const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), broken);
      const text = await res.text();
      assert.equal(res.status, 503, `${name} ${text}`);
      assert.equal(res.headers.get("Retry-After"), "2", name);
      const body = JSON.parse(text) as Record<string, unknown>;
      assert.equal(body.charged, "unknown", name);
      assert.doesNotMatch(text, /connection terminated/);
    }
  }
  assert.equal(w.settles.length, 1);
});

// ④（2026-12-16 再監査）: 不正な value の 400 でも、charged は既存の行の実際の値にする（払い済みに false と言わない）。
async function insertReceivedFor(store: ReturnType<typeof createMemorySellerPlanStore>, header: string) {
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } })
    .payload.authorization;
  await store.insertReceived({
    ...authorizationKey(SELLER_PLAN_NETWORK, auth),
    authHash: authHash(auth),
    host: HOST,
    payTo: auth.to.toLowerCase(),
    valueAtomic: auth.value,
    tier: "29",
    validAfter: Number(auth.validAfter),
    validBefore: Number(auth.validBefore),
  });
  await store.markVerified(authorizationKey(SELLER_PLAN_NETWORK, auth));
  return auth;
}

test("④: a paid authorization resent with its value in hex is 400 with charged true, and no settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("b1"));
  assert.equal((await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps)).status, 200);
  const hex = `0x${BigInt(SELLER_PLAN_TIER_29.amountAtomic).toString(16)}`;
  for (const listedNow of [true, false]) {
    w.listed.now = listedNow;
    for (const value of [hex, Number(SELLER_PLAN_TIER_29.amountAtomic)]) {
      const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, value) }), w.deps);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(body.error, "authorization_value_invalid");
      assert.equal(body.charged, true, `${JSON.stringify(value)} ${JSON.stringify(body)}`);
    }
  }
  const limited = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, hex) }), { ...w.deps, rateLimit: denyAll });
  assert.equal(limited.status, 429);
  assert.equal(((await limited.json()) as Record<string, unknown>).charged, true);
  assert.equal(w.settles.length, 1);
});

test("④: an unresolved row resent with a hex value is 400 charged unknown; no row is charged false; unreadable is unknown", async () => {
  const w = world(["unknown_lost"]);
  await prove(w.deps);
  const header = await sig(nonce("b2"));
  assert.equal((await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps)).status, 503);
  const hex = `0x${BigInt(SELLER_PLAN_TIER_29.amountAtomic).toString(16)}`;
  const pending = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, hex) }), w.deps);
  assert.equal(pending.status, 400);
  assert.equal(((await pending.json()) as Record<string, unknown>).charged, "unknown");

  // 受けたが settle 前の行も結果待ちと同じく "unknown"（チェーンを読まずには払われていないと言えない）。
  // host ごとに開いた行は 1 つなので、別の world で作る。
  const w2 = world(["settled"]);
  await prove(w2.deps);
  const received = await sig(nonce("b3"));
  await insertReceivedFor(w2.store, received);
  assert.equal((await w2.store.get(authorizationKey(SELLER_PLAN_NETWORK, (JSON.parse(Buffer.from(received, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } }).payload.authorization)))?.state, "received");
  const r = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(received, hex) }), w2.deps);
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as Record<string, unknown>).charged, "unknown");
  assert.equal(w2.settles.length, 0);

  const none = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(await sig(nonce("b4")), hex) }), w.deps);
  assert.equal(none.status, 400);
  assert.equal(((await none.json()) as Record<string, unknown>).charged, false);

  const broken: SellerPlanDeps = {
    ...w.deps,
    store: { ...w.deps.store, get: async () => { throw new Error("connection terminated unexpectedly"); } },
  };
  const unreadable = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": withValue(header, hex) }), broken);
  const ub = await unreadable.text();
  assert.equal(unreadable.status, 400);
  assert.equal((JSON.parse(ub) as Record<string, unknown>).charged, "unknown");
  assert.doesNotMatch(ub, /connection terminated/);
  assert.equal(w.settles.length, 1);
});

test("④: a forged signature on a paid from and nonce with a hex value does not read charged true", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  const header = await sig(nonce("b5"));
  assert.equal((await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps)).status, 200);
  const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { signature: string; authorization: { value: unknown } } };
  const s = decoded.payload.signature;
  decoded.payload.signature = `${s.slice(0, -4)}${s.slice(-4) === "0000" ? "1111" : "0000"}`;
  decoded.payload.authorization.value = `0x${BigInt(SELLER_PLAN_TIER_29.amountAtomic).toString(16)}`;
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(decoded)).toString("base64") }), w.deps);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 400);
  assert.notEqual(body.charged, true);
  assert.equal(body.tx, undefined);
  assert.equal(w.settles.length, 1);
});
