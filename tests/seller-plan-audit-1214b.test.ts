// 売り手枠の独立監査（2026-12-14 2 回目）の中A・中B・低C・低D・低E を固定する。
// 中A 払う前の関門（listed）は、届ける側（seller-plan-retest-waitlist）と同じ式・同じ上限を使う。式の中身は pg 試験が確かめる。
// 中B 別の払い手の released 行は新しい署名を止めない。同じ払い手の新しい nonce は止める。同じ host の settle は同時に 1 本。
// 低C・低D 画面の文と実装（期間ごとに 1 回・1 回の実行で先頭に取る host の数）が一致する。
// 低E 払いの口に回数制限。連打は 429、1 回目は通る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_29 } from "@/lib/billing/seller-plan-terms";
import {
  SELLER_PLAN_PAY_LIMIT,
  SELLER_PLAN_PAY_WINDOW_MS,
  handleSellerPlan,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  type SellerPlanDeps,
} from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { SELLER_PLAN_PRIORITY_SLOTS_PER_RUN, pendingSellerRetestRequests } from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { SellerPlanArticle } from "@/app/sellers/plan/page";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { FakeBaseChain, facilitatorFor, headerFor, signAuthorization, type SettleMode } from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const HOST = "shop.example";
const nonce = (b: string) => `0x${b.repeat(32)}` as Hex;
const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

function post(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });
}
const payReq = (host: string, headers: Record<string, string> = {}) => post(`${SELLER_PLAN_PATH}?host=${host}`, headers);

async function sig(n: Hex, account?: PrivateKeyAccount) {
  const to = getAddress(PRO_USDC_PAY_TO);
  const value = SELLER_PLAN_TIER_29.amountAtomic;
  const s = await signAuthorization({ nonce: n, validAfter: T0 / 1000 - 600, validBefore: T0 / 1000 + 600, value, to, account });
  s.payload.accepted = paymentRequirements({ amount: value, payTo: to });
  return headerFor(s);
}

function world(modes: SettleMode[]) {
  const clock = { ms: T0 };
  const store = createMemorySellerPlanStore({ now: () => clock.ms });
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const settles: { key: string; request: number }[] = [];
  let i = 0;
  const f = facilitatorFor(chain, { mode: () => modes[Math.min(i++, modes.length - 1)]!, calls: settles, request: 0, slowMs: 200 });
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => clock.ms,
    verifyPayment: f.verifyPayment as unknown as SellerPlanDeps["verifyPayment"],
    settlePayment: f.settlePayment as unknown as SellerPlanDeps["settlePayment"],
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: createProUsdcChainResolver(chain),
    rateLimit: allowAll,
  };
  return { store, chain, settles, deps };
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

test("中A: listed() and the delivery side share one predicate and one ceiling (no second copy of the rule)", () => {
  const pg = readFileSync(join(process.cwd(), "src/lib/billing/seller-plan-pg.ts"), "utf8");
  const waitlist = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-retest-waitlist.ts"), "utf8");
  const runner = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(pg, /WHERE \$\{sellerPlanBuyableListingWhere\(host, MAX_PER_PURCHASE_UNITS\)\}/);
  assert.match(waitlist, /WHERE \$\{sellerPlanBuyableListingWhere\(host, maxUnits\)\}/);
  assert.match(runner, /sellerPlanWaitlistRetestRequests\(db, sellerPlanHosts, handSellerCatalog, MAX_PER_PURCHASE_UNITS,/);
  // 条件は 1 か所だけに書く。
  assert.equal((pg + waitlist).match(/upper\(e\.method\) = 'GET'/g)?.length, 1);
  assert.doesNotMatch(pg, /x402_endpoints e\s+WHERE e\.status/);
});

test("中B: another wallet's released row does not block the owner; the same wallet's new nonce is still held", async () => {
  const w = world(["failed", "settled"]);
  await prove(w.deps);
  const stranger = privateKeyToAccount(generatePrivateKey());
  const refused = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("a1"), stranger) }), w.deps);
  assert.equal(refused.status, 402);
  assert.equal((await refused.json()).charged, false);

  const owner = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("a2")) }), w.deps);
  assert.equal(owner.status, 200, JSON.stringify(await owner.clone().json()));
  assert.equal(w.settles.length, 2);
  assert.equal(w.store.ledger.length, 1);

  const sameWallet = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("a3"), stranger) }), w.deps);
  const body = await sameWallet.json();
  assert.equal(sameWallet.status, 409);
  assert.equal(body.error, "seller_plan_payment_open");
  assert.equal(body.charged, false);
  assert.equal(w.settles.length, 2);
});

test("中B: with another wallet's released row, two new signatures from two wallets at once settle at most once", async () => {
  const w = world(["failed", "slow_settled"]);
  await prove(w.deps);
  const stranger = privateKeyToAccount(generatePrivateKey());
  const second = privateKeyToAccount(generatePrivateKey());
  assert.equal((await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sig(nonce("b1"), stranger) }), w.deps)).status, 402);
  const hA = await sig(nonce("b2"));
  const hB = await sig(nonce("b3"), second);
  const [a, b] = await Promise.all([
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hA }), w.deps),
    handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": hB }), w.deps),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(w.settles.length, 2, "one refused settle for the stranger, one settle for the two racing signatures");
  assert.equal(w.store.ledger.length, 1);
});

test("低C・低D: the plan page says what the queue does, with the same number the queue uses", () => {
  const html = renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: HOST }))
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ");
  assert.match(
    html,
    new RegExp(
      `A re-measure request for that host is taken ahead of other re-measure requests, one request per host in each run, for at most ${SELLER_PLAN_PRIORITY_SLOTS_PER_RUN} plan hosts in each run\\. Requests past that are not taken ahead and keep their usual place\\.`,
    ),
  );
  assert.match(html, /Once per plan period, a request for that host sent through the free re-measure form on this page, by anyone, goes into the re-measure queue/);
  assert.doesNotMatch(html, /taken ahead of other re-measure requests\.\s/);

  // 実装: 枠の host が SELLER_PLAN_PRIORITY_SLOTS_PER_RUN + 1 あると、先頭に来るのはその数まで。同じ host の 2 件目は先頭に来ない。
  const req = (id: string, host: string): SellerRetestRequest => ({
    id,
    requestedOn: "2026-12-12",
    sellerDomain: host,
    url: `https://${host}/x`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1234567890abcdef1234567890abcdef12345678",
    expiresOn: "2026-12-31",
    amountUnits: "1000",
    requestedBy: "seller",
  });
  const planHosts = Array.from({ length: SELLER_PLAN_PRIORITY_SLOTS_PER_RUN + 1 }, (_, i) => `plan${i}.example`);
  const catalog = [req("other", "other.example"), req("dup", "plan0.example"), ...planHosts.map((h) => req(h, h))];
  const order = pendingSellerRetestRequests(catalog, new Set(), "2026-12-12", new Set(), 100, new Set(planHosts));
  const ahead = order.slice(0, SELLER_PLAN_PRIORITY_SLOTS_PER_RUN).map((r) => r.sellerDomain);
  assert.equal(new Set(ahead).size, SELLER_PLAN_PRIORITY_SLOTS_PER_RUN);
  assert.ok(ahead.every((h) => planHosts.includes(h)));
  assert.equal(order[SELLER_PLAN_PRIORITY_SLOTS_PER_RUN]?.id, "other");

  // 実装: フォームの申し込みの依頼 id は host と枠の期間の終わりで決まる（期間ごとに 1 回）。
  const waitlist = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-retest-waitlist.ts"), "utf8");
  assert.match(waitlist, /const id = `\$\{SELLER_PLAN_WAITLIST_REQUEST_PREFIX\}\$\{host\}:\$\{row\.period_key\}`;/);
});

test("低E: the pay call is rate limited per caller; the first payment passes and a burst gets 429 before settle", async () => {
  const savedSource = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "vercel";
  try {
    const w = world(["settled"]);
    await prove(w.deps);
    const deps: SellerPlanDeps = { ...w.deps, rateLimit: undefined };
    const first = await handleSellerPlan(payReq(HOST, { "x-vercel-forwarded-for": "203.0.113.91", "PAYMENT-SIGNATURE": await sig(nonce("c1")) }), deps);
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    assert.equal(w.settles.length, 1);

    const ip = { "x-vercel-forwarded-for": "203.0.113.92" };
    const statuses: number[] = [];
    for (let i = 0; i < SELLER_PLAN_PAY_LIMIT + 1; i++) statuses.push((await handleSellerPlan(payReq(HOST, ip), deps)).status);
    assert.deepEqual(statuses, [...Array(SELLER_PLAN_PAY_LIMIT).fill(402), 429]);
    const limited = await handleSellerPlan(payReq(HOST, { ...ip, "PAYMENT-SIGNATURE": await sig(nonce("c2")) }), deps);
    const body = await limited.json();
    assert.equal(limited.status, 429);
    assert.deepEqual(body, { error: "rate_limited", charged: false });
    const retryAfter = Number(limited.headers.get("Retry-After"));
    assert.ok(retryAfter > 0 && retryAfter <= SELLER_PLAN_PAY_WINDOW_MS / 1000);
    assert.equal(w.settles.length, 1);

    const openapi = readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8");
    assert.match(openapi, new RegExp(`limited to ${SELLER_PLAN_PAY_LIMIT} a minute per caller`));
  } finally {
    if (savedSource === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = savedSource;
  }
});
