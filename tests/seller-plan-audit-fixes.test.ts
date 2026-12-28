// 売り手枠の独立監査（2026-12-14）の高3・中3・低の直しを固定する。
// 高1 settle の結果が失われた後の新しい署名は settle しない。cron の読み直しで枠と台帳が付く。
// 高2 released の後に第三者がチェーンに出した認可は、再送でも cron でも枠になる。
// 高3/低10 署名の額は 402 で示した額と完全一致だけ。行の段と額は食い違わない。
// 中5 /proof の連打で持ち主のトークンを消せない。口には回数制限（429）。
// 中6 目録に無い host は払う前に断る。低8 数えられない受取は 503 seller_plan_not_ready。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { getAddress } from "viem";

import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_TIER_29,
  SELLER_PLAN_TIER_99,
  SELLER_PLAN_TIER_299,
  sellerPlanWellKnownUrl,
} from "@/lib/billing/seller-plan-terms";
import {
  SELLER_PLAN_NOT_LISTED_DETAIL,
  SELLER_PLAN_PROOF_LIMIT,
  handleSellerPlan,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  type SellerPlanDeps,
} from "@/lib/billing/seller-plan-core";
import { handleSellerPlanHttp } from "@/lib/billing/seller-plan-handler";
import { createMemorySellerPlanStore, type MemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { handleSellerPlanOpenCron } from "@/app/api/cron/seller-plan-open-rows/route";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { FakeBaseChain, facilitatorFor, headerFor, payer, signAuthorization, type SettleMode } from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const DAY = 86_400_000;
const HOST = "shop.example";
const N1 = `0x${"11".repeat(32)}`;
const N2 = `0x${"22".repeat(32)}`;
const N3 = `0x${"33".repeat(32)}`;
const N4 = `0x${"44".repeat(32)}`;

const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

function post(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });
}
const payReq = (host: string, headers: Record<string, string> = {}) => post(`${SELLER_PLAN_PATH}?host=${host}`, headers);

async function sig(nonce: string, value: string, validBefore = T0 / 1000 + 600) {
  const to = getAddress(PRO_USDC_PAY_TO);
  const s = await signAuthorization({ nonce: nonce as Hex, validAfter: T0 / 1000 - 600, validBefore, value, to });
  s.payload.accepted = paymentRequirements({ amount: value, payTo: to });
  return headerFor(s);
}

function world(modes: SettleMode[], opts: { resolver?: boolean; listedHosts?: string[] } = {}) {
  const clock = { ms: T0 };
  const store = createMemorySellerPlanStore({ now: () => clock.ms, listedHosts: opts.listedHosts });
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const settles: { key: string; request: number }[] = [];
  let i = 0;
  let verifies = 0;
  const f = facilitatorFor(chain, { mode: () => modes[Math.min(i++, modes.length - 1)]!, calls: settles, request: 0 });
  const resolver = createProUsdcChainResolver(chain);
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => clock.ms,
    verifyPayment: (async (...args: Parameters<NonNullable<SellerPlanDeps["verifyPayment"]>>) => {
      verifies++;
      return (f.verifyPayment as unknown as NonNullable<SellerPlanDeps["verifyPayment"]>)(...args);
    }) as SellerPlanDeps["verifyPayment"],
    settlePayment: f.settlePayment as unknown as SellerPlanDeps["settlePayment"],
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: opts.resolver ? resolver : null,
    rateLimit: allowAll,
  };
  return { clock, store, chain, settles, deps, resolver, verifies: () => verifies };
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

async function runCron(w: ReturnType<typeof world>) {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "seller-plan-open-rows-test";
  try {
    const res = await handleSellerPlanOpenCron(
      new NextRequest("https://vet402.com/api/cron/seller-plan-open-rows", {
        headers: { authorization: "Bearer seller-plan-open-rows-test" },
      }),
      {
        store: w.store,
        resolver: w.resolver,
        isOwnWallet: async () => false,
        acquireLease: async () => ({ acquired: true, release: async () => {} }),
        now: () => w.clock.ms,
      },
    );
    return { status: res.status, body: (await res.json()) as Record<string, number | boolean> };
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
}

function grantOf(store: MemorySellerPlanStore) {
  return store.grantOf(HOST);
}

test("高1: after a lost settle that ran, a new signature is refused and not settled; the cron grants the first one once", async () => {
  const w = world(["unknown_executed", "settled"]);
  await prove(w.deps);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const firstBody = await first.json();
  assert.equal(first.status, 503);
  assert.equal(firstBody.error, "settlement_unknown");
  assert.match(firstBody.detail, /same PAYMENT-SIGNATURE/);

  const second = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const secondBody = await second.json();
  assert.equal(second.status, 409, JSON.stringify(secondBody));
  assert.equal(secondBody.error, "seller_plan_payment_open");
  assert.equal(secondBody.charged, false);
  assert.equal(w.settles.length, 1);
  assert.equal(w.chain.consumed(payer.address, N2), false);
  assert.equal(grantOf(w.store), null);

  const cron = await runCron(w);
  assert.equal(cron.status, 200, JSON.stringify(cron.body));
  assert.equal(cron.body.settled, 1);
  assert.equal(cron.body.granted, 1);
  assert.equal(w.store.ledger.length, 1);
  assert.equal(w.store.ledger[0]!.amountAtomic, SELLER_PLAN_TIER_29.amountAtomic);
  assert.equal(grantOf(w.store)?.periodEnd, new Date(T0 + 30 * DAY).toISOString());

  const again = await runCron(w);
  assert.equal(again.body.granted, 0);
  assert.equal(grantOf(w.store)?.periodEnd, new Date(T0 + 30 * DAY).toISOString());

  // 終わった後は新しい署名で延ばせる。
  const third = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N3, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  assert.equal(third.status, 200, JSON.stringify(await third.clone().json()));
  assert.equal(w.store.ledger.length, 2);
  assert.equal(grantOf(w.store)?.periodEnd, new Date(T0 + 60 * DAY).toISOString());
});

test("高1: with a chain reader, the new signature reads the earlier one, grants it, and is not settled", async () => {
  const w = world(["unknown_executed", "settled"], { resolver: true });
  await prove(w.deps);
  await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const second = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const body = await second.json();
  assert.equal(second.status, 200, JSON.stringify(body));
  assert.equal(body.new_signature_charged, false);
  assert.equal(w.settles.length, 1);
  assert.equal(w.chain.consumed(payer.address, N2), false);
  assert.equal(w.store.ledger.length, 1);
  assert.equal(grantOf(w.store)?.periodEnd, new Date(T0 + 30 * DAY).toISOString());
});

test("高1: a lost settle that never ran stops blocking once the chain says it can no longer move", async () => {
  const w = world(["unknown_lost", "settled"], { resolver: true });
  await prove(w.deps);
  await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const held = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic, T0 / 1000 + 3000) }), w.deps);
  assert.equal(held.status, 409);
  w.clock.ms = T0 + 15 * 60 * 1000;
  const after = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic, T0 / 1000 + 3000) }), w.deps);
  assert.equal(after.status, 409);
  assert.equal((await after.json()).error, "seller_plan_signature_refused");
  const paid = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N3, SELLER_PLAN_TIER_29.amountAtomic, T0 / 1000 + 3000) }), w.deps);
  assert.equal(paid.status, 200, JSON.stringify(await paid.clone().json()));
  assert.equal(w.chain.consumed(payer.address, N1), false);
  assert.equal(w.store.ledger.length, 1);
});

test("高2: released, then a third party lands the authorization: the same signature gets the plan", async () => {
  const w = world(["failed", "settled"], { resolver: true });
  await prove(w.deps);
  const h = await sig(N1, SELLER_PLAN_TIER_29.amountAtomic);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": h }), w.deps);
  assert.equal(first.status, 402);
  const auth = JSON.parse(Buffer.from(h, "base64").toString("utf8")).payload.authorization;
  assert.equal(w.chain.use(auth).ok, true);
  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": h }), w.deps);
  const body = await again.json();
  assert.equal(again.status, 200, JSON.stringify(body));
  assert.notEqual(body.charged, false);
  assert.equal(w.store.ledger.length, 1);
  assert.equal(w.settles.length, 1);
});

test("高2: released, then a third party lands it, and nobody resends: the cron grants it", async () => {
  const w = world(["failed"], { resolver: true });
  await prove(w.deps);
  const h = await sig(N1, SELLER_PLAN_TIER_29.amountAtomic);
  await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": h }), w.deps);
  // 期限内の released は、新しい署名を止める。
  const blocked = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  assert.equal(blocked.status, 409);
  const auth = JSON.parse(Buffer.from(h, "base64").toString("utf8")).payload.authorization;
  assert.equal(w.chain.use(auth).ok, true);
  const cron = await runCron(w);
  assert.equal(cron.body.settled, 1, JSON.stringify(cron.body));
  assert.equal(grantOf(w.store)?.tier, "29");
  assert.equal(w.store.ledger.length, 1);
});

test("高3: a 29 host refuses 99 and 299 signatures before verify and settle", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  for (const [nonce, amount] of [
    [N1, SELLER_PLAN_TIER_99.amountAtomic],
    [N2, SELLER_PLAN_TIER_299.amountAtomic],
  ] as const) {
    const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce, amount) }), w.deps);
    const body = await res.json();
    assert.equal(res.status, 402);
    assert.equal(body.charged, false);
    assert.equal(body.error, "amount_is_not_the_quote");
    assert.equal(body.accepts[0].amount, SELLER_PLAN_TIER_29.amountAtomic);
  }
  assert.equal(w.verifies(), 0);
  assert.equal(w.settles.length, 0);
  assert.equal(grantOf(w.store), null);
});

test("高3/低10: when the tier drops after the 402, the old amount is refused and the new one leaves a matching row", async () => {
  const w = world(["settled"]);
  await prove(w.deps);
  w.store.setReceipt("600000000", "2026-12-12T00:00:00.000Z");
  const quoted = await (await handleSellerPlan(payReq(HOST), w.deps)).json();
  assert.equal(quoted.accepts[0].amount, SELLER_PLAN_TIER_99.amountAtomic);
  w.store.setReceipt("400000000", "2026-12-12T00:00:00.000Z");
  const old = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_99.amountAtomic) }), w.deps);
  const oldBody = await old.json();
  assert.equal(old.status, 402);
  assert.equal(oldBody.accepts[0].amount, SELLER_PLAN_TIER_29.amountAtomic);
  assert.equal(w.settles.length, 0);
  const paid = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  assert.equal(paid.status, 200);
  const row = await w.store.get({ network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: N2 });
  assert.equal(row?.tier, "29");
  assert.equal(row?.valueAtomic, SELLER_PLAN_TIER_29.amountAtomic);
  assert.deepEqual(
    { tier: grantOf(w.store)?.tier, amount: grantOf(w.store)?.amountAtomic },
    { tier: "29", amount: SELLER_PLAN_TIER_29.amountAtomic },
  );
  // 段が上がった後の古い額（低い額）も断る（今までどおり）。
  w.store.setReceipt("6000000000", "2026-12-12T00:00:00.000Z");
  const low = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N3, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  assert.equal(low.status, 402);
  assert.equal((await low.json()).error, "amount_below_tier");
});

test("中5: issuing more tokens does not cancel the owner's token", async () => {
  const w = world(["settled"]);
  const owner = await (await handleSellerPlanProof(post("/p"), w.deps, { host: HOST })).json();
  for (let i = 0; i < 20; i++) {
    const other = await handleSellerPlanProof(post("/p"), w.deps, { host: HOST });
    assert.equal(other.status, 200);
  }
  const res = await handleSellerPlanProofConfirm(
    post("/c"),
    {
      ...w.deps,
      fetchImpl: async (url: string) => {
        assert.equal(url, sellerPlanWellKnownUrl(HOST));
        return new Response(owner.token as string, { status: 200 });
      },
    },
    { host: HOST },
  );
  assert.equal(res.status, 200);
  assert.equal(await w.store.proven(HOST), true);
});

test("中5: the proof and confirm calls are rate limited per caller with 429", async () => {
  const w = world(["settled"]);
  const deps: SellerPlanDeps = { ...w.deps, rateLimit: undefined };
  const ip = { "x-real-ip": "203.0.113.77" };
  const savedTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const statuses: number[] = [];
    for (let i = 0; i < SELLER_PLAN_PROOF_LIMIT + 1; i++) {
      statuses.push((await handleSellerPlanProof(post("/p", ip), deps, { host: `h${i}.example` })).status);
    }
    assert.deepEqual(statuses, [...Array(SELLER_PLAN_PROOF_LIMIT).fill(200), 429]);
    let fetches = 0;
    const confirmDeps: SellerPlanDeps = {
      ...deps,
      fetchImpl: async () => {
        fetches++;
        return new Response("x", { status: 404 });
      },
    };
    const confirms: number[] = [];
    for (let i = 0; i < SELLER_PLAN_PROOF_LIMIT + 1; i++) {
      confirms.push((await handleSellerPlanProofConfirm(post("/c", ip), confirmDeps, { host: HOST })).status);
    }
    assert.deepEqual(confirms, [...Array(SELLER_PLAN_PROOF_LIMIT).fill(403), 429]);
    assert.equal(fetches, SELLER_PLAN_PROOF_LIMIT);
  } finally {
    if (savedTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = savedTrust;
  }
});

test("中6: a host that is not in the catalog is refused before the quote, verify, and settle", async () => {
  const w = world(["settled"], { listedHosts: ["listed.example"] });
  await prove(w.deps);
  const quote = await handleSellerPlan(payReq(HOST), w.deps);
  assert.equal(quote.status, 404);
  assert.equal(quote.headers.get("PAYMENT-REQUIRED"), null);
  const paid = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  const body = await paid.json();
  assert.equal(paid.status, 404);
  assert.deepEqual(body, { error: "host_not_listed", charged: false, detail: SELLER_PLAN_NOT_LISTED_DETAIL });
  assert.equal(w.verifies(), 0);
  assert.equal(w.settles.length, 0);
});

test("低8: a receipt that is not a whole number, not a number, or a bad cast is 503 seller_plan_not_ready", async () => {
  for (const make of [
    () => ({ receivedAtomic: "12.5", windowEnd: "2026-12-12T00:00:00.000Z" }),
    () => ({ receivedAtomic: "abc", windowEnd: "2026-12-12T00:00:00.000Z" }),
    () => {
      throw Object.assign(new Error('invalid input syntax for type numeric: "x"'), { code: "22P02" });
    },
  ]) {
    const w = world(["settled"]);
    await prove(w.deps);
    w.store.receipt = async () => make();
    const variants: Record<string, string>[] = [{}, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }];
    for (const headers of variants) {
      const res = await handleSellerPlanHttp(payReq(HOST, headers), w.deps);
      assert.equal(res.status, 503);
      // 行は読めて、何も送っていない（2026-12-28 まとめ 2 で charged を足した）。
      assert.deepEqual(await res.json(), { error: "seller_plan_not_ready", charged: false });
    }
    assert.equal(w.settles.length, 0);
  }
});

test("再監査: two different signatures for the same host at the same time settle once; the other is 409", async () => {
  const w = world(["slow_settled"]);
  await prove(w.deps);
  // verify を遅らせ、2 本とも「開いた行なし」を読んだ後で行を入れに来る形にする。
  const verify = w.deps.verifyPayment!;
  const deps: SellerPlanDeps = {
    ...w.deps,
    verifyPayment: async (...args) => {
      await new Promise((r) => setTimeout(r, 50));
      return verify(...args);
    },
  };
  const hA = await sig(N1, SELLER_PLAN_TIER_29.amountAtomic);
  const hB = await sig(N2, SELLER_PLAN_TIER_29.amountAtomic);
  const [a, b] = await Promise.all([
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hA }), deps),
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hB }), deps),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const refused = a.status === 409 ? a : b;
  assert.equal((await refused.json()).error, "seller_plan_payment_open");
  assert.equal(w.settles.length, 1);
  assert.equal(w.verifies(), 1);
  assert.equal(w.store.ledger.length, 1);
});

test("新3: the 409 says when to sign again, and an unread pending row is closed after valid_before + 60 s", async () => {
  const w = world(["unknown_lost", "settled"], { resolver: true });
  await prove(w.deps);
  const validBefore = T0 / 1000 + 600;
  await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic, validBefore) }), w.deps);
  // チェーンが読めない間は、cron も新しい署名も行を閉じない。
  w.chain.faults.add("authorizationStateAt");
  w.chain.faults.add("authorizationLogs");
  const late = T0 / 1000 + 3000;
  const held = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic, late) }), w.deps);
  const body = await held.json();
  assert.equal(held.status, 409);
  assert.equal(body.retry_after_sec, validBefore + 60 - T0 / 1000);
  assert.equal(body.earlier_payment, undefined);
  assert.match(body.detail, /not finished yet/);
  assert.equal(held.headers.get("Retry-After"), String(validBefore + 60 - T0 / 1000));
  assert.equal(body.retry_at, new Date((validBefore + 60) * 1000).toISOString());
  w.clock.ms = (validBefore + 61) * 1000;
  const unread = await runCron(w);
  assert.equal(unread.body.failed, 0);
  const row = () => w.store.get({ network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: N1 });
  assert.equal((await row())?.state, "pending");
  // 読めない間の 409 は 1 分後を示す。
  const stillHeld = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N2, SELLER_PLAN_TIER_29.amountAtomic, late) }), w.deps);
  assert.equal(stillHeld.status, 409);
  assert.equal((await stillHeld.json()).retry_after_sec, 60);
  // 読めるようになると、cron が valid_before + 60 秒の後の行を failed で閉じ、新しい署名が通る。
  w.chain.faults.clear();
  const closed = await runCron(w);
  assert.equal(closed.body.failed, 1, JSON.stringify(closed.body));
  assert.equal((await row())?.state, "failed");
  const ok = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N3, SELLER_PLAN_TIER_29.amountAtomic, late) }), w.deps);
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  assert.equal(w.store.ledger.length, 1);
});

// 2026-12-23: 確認中（settle をまだ送っていない）の行は、断られるとすぐ閉じる。約 16 分後ではなく 1 分後にもう一度見るよう言う。
test("a payment still being checked asks for another look in a minute, and never says it is closed by then", async () => {
  const w = world(["settled"], { resolver: true });
  await prove(w.deps);
  const signed = await sig(N1, SELLER_PLAN_TIER_29.amountAtomic);
  const other = await sig(N2, SELLER_PLAN_TIER_29.amountAtomic);
  const third = await sig(N3, SELLER_PLAN_TIER_29.amountAtomic);
  const fourth = await sig(N4, SELLER_PLAN_TIER_29.amountAtomic);
  let release!: (v: { isValid: false; invalidReason: string }) => void;
  let entered!: () => void;
  const inVerify = new Promise<void>((r) => (entered = r));
  const checking: SellerPlanDeps = {
    ...w.deps,
    verifyPayment: (async () => {
      entered();
      return new Promise((r) => (release = r));
    }) as unknown as SellerPlanDeps["verifyPayment"],
  };
  const first = handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": signed }), checking);
  await inVerify;
  const key = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: N1 };
  assert.equal((await w.store.get(key))?.state, "verifying");
  const look = async (header: string) => {
    const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), w.deps);
    return { status: res.status, retryAfter: res.headers.get("Retry-After"), body: (await res.json()) as Record<string, unknown> };
  };
  const held = await look(other);
  assert.equal(held.status, 409);
  assert.equal(held.body.error, "seller_plan_payment_open");
  assert.equal(held.body.charged, false);
  assert.equal(held.body.earlier_payment, "checking");
  assert.equal(held.body.retry_after_sec, 60);
  assert.equal(held.retryAfter, "60");
  assert.equal(held.body.retry_at, new Date(T0 + 60_000).toISOString());
  assert.match(String(held.body.detail), /still being checked/);
  assert.match(String(held.body.detail), /send that same PAYMENT-SIGNATURE again to read its result/);
  assert.match(String(held.body.detail), /This signature will not be charged/);
  assert.doesNotMatch(String(held.body.detail), /not finished yet/);
  // 1 分後でもまだ確認中なら、また止める。支払いは送られない。
  w.clock.ms = T0 + 61_000;
  const again = await look(third);
  assert.deepEqual([again.status, again.body.earlier_payment, again.body.retry_after_sec], [409, "checking", 60]);
  assert.equal(w.settles.length, 0);
  // 確認で断られると行は閉じ、次の署名が通る。引かれるのは 1 回。
  release({ isValid: false, invalidReason: "insufficient_funds" });
  assert.equal((await first).status, 402);
  assert.equal((await w.store.get(key))?.state, "failed");
  const paid = await look(fourth);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(w.settles.length, 1);
});

test("新4: a released row still inside valid_before blocks new signatures, even two at the same time", async () => {
  const w = world(["failed", "slow_settled"], { resolver: true });
  await prove(w.deps);
  const released = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(N1, SELLER_PLAN_TIER_29.amountAtomic) }), w.deps);
  assert.equal(released.status, 402);
  const hA = await sig(N2, SELLER_PLAN_TIER_29.amountAtomic);
  const hB = await sig(N3, SELLER_PLAN_TIER_29.amountAtomic);
  const [a, b] = await Promise.all([
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hA }), w.deps),
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hB }), w.deps),
  ]);
  assert.deepEqual([a.status, b.status], [409, 409]);
  const body = await a.json();
  assert.equal(body.retry_at, new Date((T0 / 1000 + 600) * 1000).toISOString());
  assert.equal(w.settles.length, 1);
  assert.equal(w.verifies(), 1);
});
