// 売り手枠。署名なしは 402 で固定の accepts。示していない host は settle しない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { getAddress } from "viem";
import { PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_PERIOD_DAYS,
  SELLER_PLAN_ROUTE,
  SELLER_PLAN_TIER_29,
  SELLER_PLAN_TIER_99,
  SELLER_PLAN_TIER_299,
  SELLER_PLAN_WELL_KNOWN_PATH,
  sellerPlanResourceUrl,
  sellerPlanTierForReceipt,
  sellerPlanWellKnownUrl,
} from "@/lib/billing/seller-plan-terms";
import { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } from "@/lib/billing/seller-plan-core";
import { handleSellerPlanHttp, resetSellerPlanSchemaReadyForTest } from "@/lib/billing/seller-plan-handler";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import type { SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { USDC, paymentRequirements } from "@/lib/x402/base-usdc";
import { RWA_PAY_TO } from "../packages/rwa/addresses";
import { headerFor, payer, signAuthorization, facilitatorFor, FakeBaseChain } from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const DAY = 86_400_000;
const HOST = "shop.example";
const OTHER = "other.example";

function req(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });
}

function payReq(host: string | null, headers: Record<string, string> = {}) {
  const path = host ? `${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}` : SELLER_PLAN_PATH;
  return req(path, headers);
}

async function sellerHeader(
  nonce: string,
  extra: { value?: string; to?: string; network?: string; validAfter?: number; validBefore?: number } = {},
) {
  const nowSec = Math.floor(T0 / 1000);
  const value = extra.value ?? SELLER_PLAN_TIER_99.amountAtomic;
  const to = getAddress(extra.to ?? PRO_USDC_PAY_TO);
  const signed = await signAuthorization({
    nonce: nonce as Hex,
    validAfter: extra.validAfter ?? nowSec - 600,
    validBefore: extra.validBefore ?? nowSec + 600,
    value,
    to,
  });
  const accepted = paymentRequirements({ amount: value, payTo: to });
  if (extra.network) accepted.network = extra.network;
  signed.payload.accepted = accepted;
  return headerFor(signed);
}

/** 証明の口の回数制限を数えない（回数制限そのものは tests/seller-plan-audit-fixes.test.ts が見る）。 */
const allowAllProofs = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

function world(mode: "settled" | "unknown_lost" | "failed" = "settled") {
  const clock = { ms: T0 };
  const store = createMemorySellerPlanStore({ now: () => clock.ms });
  // 既定の署名は 99 USDC。exact なので、host の段も 99（受取 500 USD）にそろえる（2026-12-14 監査 高3）。
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode, calls: settles, request: 0 });
  const deps = (): SellerPlanDeps => ({
    store,
    nowMs: () => clock.ms,
    verifyPayment: base.verifyPayment,
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAllProofs,
  });
  return { clock, store, deps, settles };
}

async function prove(deps: SellerPlanDeps, host: string) {
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH, { "content-type": "application/json" }), deps, { host });
  assert.equal(issued.status, 200);
  const body = await issued.json();
  const fetchImpl = async (url: string) => {
    assert.equal(url, sellerPlanWellKnownUrl(host));
    return new Response(body.token, { status: 200 });
  };
  const confirmed = await handleSellerPlanProofConfirm(
    req(SELLER_PLAN_PATH, { "content-type": "application/json" }),
    { ...deps, fetchImpl },
    { host },
  );
  assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().json()));
  return body.token as string;
}

test("seller plan tiers, payTo and network stay on the fixed values and do not change Pro", () => {
  assert.equal(SELLER_PLAN_TIER_29.amountAtomic, "29000000");
  assert.equal(SELLER_PLAN_TIER_99.amountAtomic, "99000000");
  assert.equal(SELLER_PLAN_TIER_299.amountAtomic, "299000000");
  assert.equal(sellerPlanTierForReceipt("0").tier, "29");
  assert.equal(sellerPlanTierForReceipt("499990000").tier, "29");
  assert.equal(sellerPlanTierForReceipt("500000000").tier, "99");
  assert.equal(sellerPlanTierForReceipt("4999990000").tier, "99");
  assert.equal(sellerPlanTierForReceipt("5000000000").tier, "299");
  assert.equal(PRO_USDC_PRICE_ATOMIC, "49000000");
  assert.equal(PRO_USDC_PAY_TO, RWA_PAY_TO);
  assert.equal(RWA_PAY_TO, "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986");
  assert.equal(SELLER_PLAN_PERIOD_DAYS, 30);
  assert.equal(SELLER_PLAN_WELL_KNOWN_PATH, "/.well-known/vet402-seller-plan");
});

test("unsigned seller plan request is 402 and the header matches the body", async () => {
  const { deps } = world();
  const res = await handleSellerPlan(payReq(null), deps());
  assert.equal(res.status, 402);
  const body = await res.json();
  const raw = res.headers.get("PAYMENT-REQUIRED");
  assert.ok(raw);
  const header = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  assert.equal(body.x402Version, 2);
  assert.equal(header.x402Version, 2);
  assert.deepEqual(body.accepts, header.accepts);
  assert.deepEqual(
    body.accepts.map((row: { amount: string }) => row.amount),
    ["29000000", "99000000", "299000000"],
  );
  for (const accept of body.accepts) {
    assert.equal(accept.scheme, "exact");
    assert.equal(accept.network, "eip155:8453");
    assert.equal(accept.asset.toLowerCase(), USDC.toLowerCase());
    assert.equal(accept.payTo.toLowerCase(), RWA_PAY_TO.toLowerCase());
    assert.equal(accept.amount === PRO_USDC_PRICE_ATOMIC, false);
  }
  assert.equal(body.resource.url, sellerPlanResourceUrl(null));
  assert.deepEqual(
    body.sellerPlan.tiers.map((row: { tier: string; amountAtomic: string }) => [row.tier, row.amountAtomic]),
    [
      ["29", "29000000"],
      ["99", "99000000"],
      ["299", "299000000"],
    ],
  );
  assert.equal(body.sellerPlan.receivedAtomic, undefined);
  assert.equal(body.sellerPlan.renews, false);
  assert.equal(body.sellerPlan.periodDays, 30);
});

test("an unproven host is refused before settle and is not invoiced", async () => {
  const { deps, settles } = world();
  const header = await sellerHeader(`0x${"ab".repeat(32)}`);
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), deps());
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  const body = await res.json();
  assert.equal(body.error, "host_not_proven");
  assert.equal(body.charged, false);
  assert.equal(settles.length, 0);
});

test("a proven host can pay, and the same signature does not settle or extend again", async () => {
  const { deps, settles, store } = world();
  const d = deps();
  await prove(d, HOST);
  const header = await sellerHeader(`0x${"11".repeat(32)}`);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  const bought = await first.json();
  assert.equal(first.status, 200, JSON.stringify(bought));
  assert.equal(bought.host, HOST);
  assert.equal(bought.renews, false);
  assert.equal(bought.days, 30);
  assert.equal(bought.extended, true);
  assert.equal(Date.parse(bought.period_end) - T0, 30 * DAY);
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 1);
  assert.equal(store.ledger[0]?.route, SELLER_PLAN_ROUTE);
  assert.equal(store.ledger[0]?.amountAtomic, "99000000");
  assert.equal(store.ledger[0]?.isOwnWallet, false);

  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  const replay = await again.json();
  assert.equal(again.status, 200, JSON.stringify(replay));
  assert.equal(replay.extended, false);
  assert.equal(replay.period_end, bought.period_end);
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 1);
});

test("a second signature on the same host extends the deadline by 30 days", async () => {
  const { deps } = world();
  const d = deps();
  await prove(d, HOST);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sellerHeader(`0x${"21".repeat(32)}`) }), d);
  const a = await first.json();
  const second = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": await sellerHeader(`0x${"22".repeat(32)}`) }), d);
  const b = await second.json();
  assert.equal(second.status, 200, JSON.stringify(b));
  assert.equal(b.extended, true);
  assert.equal(Date.parse(b.period_end) - Date.parse(a.period_end), 30 * DAY);
});

test("the same signature cannot be reused for a different host", async () => {
  const { deps, settles } = world();
  const d = deps();
  await prove(d, HOST);
  await prove(d, OTHER);
  const header = await sellerHeader(`0x${"31".repeat(32)}`);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(first.status, 200);
  const other = await handleSellerPlan(payReq(OTHER, { "PAYMENT-SIGNATURE": header }), d);
  const body = await other.json();
  assert.equal(other.status, 409);
  assert.equal(body.charged, false);
  assert.equal(settles.length, 1);
  assert.equal(await d.store.periodEnd(OTHER), null);
});

test("a short amount, another network, or another payTo fails before settle", async () => {
  const { deps, settles } = world();
  const d = deps();
  await prove(d, HOST);
  const nonce = `0x${"41".repeat(32)}`;
  for (const header of [
    await sellerHeader(nonce, { value: "1000" }),
    await sellerHeader(nonce, { network: "eip155:1" }),
    await sellerHeader(nonce, { to: payer.address }),
  ]) {
    const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
    assert.equal(res.status, 402);
    const body = await res.json();
    assert.equal(body.charged, false);
  }
  assert.equal(settles.length, 0);
  assert.equal(await d.store.periodEnd(HOST), null);
});

test("EIP-3009 window: standard shape validAfter 0 and validBefore now+120 is not refused as authorization_window_too_long", async () => {
  const { deps, settles } = world();
  const d = deps();
  await prove(d, HOST);
  const nowSec = Math.floor(T0 / 1000);
  const header = await sellerHeader(`0x${"61".repeat(32)}`, { validAfter: 0, validBefore: nowSec + 120 });
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.notEqual(body.error, "authorization_window_too_long");
  assert.equal(settles.length, 1);
});

test(`EIP-3009 window: validBefore beyond now + ${PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC} is valid_before_too_late`, async () => {
  const { deps, settles } = world();
  const d = deps();
  await prove(d, HOST);
  const nowSec = Math.floor(T0 / 1000);
  const header = await sellerHeader(`0x${"62".repeat(32)}`, { validAfter: 0, validBefore: nowSec + 7200 });
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  const body = await res.json();
  assert.equal(res.status, 402, JSON.stringify(body));
  assert.equal(body.error, "valid_before_too_late");
  assert.equal(settles.length, 0);
});

test("EIP-3009 window: validAfter now−10 and validBefore now+3000 passes", async () => {
  const { deps, settles } = world();
  const d = deps();
  await prove(d, HOST);
  const nowSec = Math.floor(T0 / 1000);
  const header = await sellerHeader(`0x${"63".repeat(32)}`, { validAfter: nowSec - 10, validBefore: nowSec + 3000 });
  const res = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(res.status, 200, await res.text());
  assert.equal(settles.length, 1);
});

test("a lost settle response does not settle again, and a later chain read grants once", async () => {
  const { deps, settles, store } = world("unknown_lost");
  const d = deps();
  await prove(d, HOST);
  const header = await sellerHeader(`0x${"51".repeat(32)}`);
  const lost = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(lost.status, 503);
  assert.equal((await lost.json()).charged, "unknown");
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 0);

  const retry = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(settles.length, 1);
  assert.notEqual(retry.status, 200);
  assert.equal(store.ledger.length, 0);

  const withChain = {
    ...d,
    resolver: { resolve: async () => ({ kind: "settled" as const, tx: "0xabc" }) },
  };
  const recovered = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), withChain);
  const body = await recovered.json();
  assert.equal(recovered.status, 200, JSON.stringify(body));
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 1);
  assert.equal(body.extended, true);
});

test("a proven host is quoted from the receipt, and a lower price does not settle", async () => {
  const { deps, settles, store } = world();
  const d = deps();
  await prove(d, HOST);
  const windowEnd = "2026-12-12T00:00:00.000Z";
  store.setReceipt("0", windowEnd);
  const quoted = await handleSellerPlan(payReq(HOST), d);
  assert.equal(quoted.status, 402);
  const quote = await quoted.json();
  assert.equal(quote.accepts[0].amount, "29000000");
  assert.equal(quote.sellerPlan.tier, "29");
  // 2026-12-16: 公開の応答は区分だけ。正確な受取額（atomic・USD）は載せない。
  assert.equal(quote.sellerPlan.receivedBracket, "Under $500, including nothing counted");
  assert.equal(quote.sellerPlan.receivedAtomic, undefined);
  assert.equal(quote.sellerPlan.receivedUsd, undefined);
  assert.equal(quote.sellerPlan.windowEnd, windowEnd);
  const headerRaw = quoted.headers.get("PAYMENT-REQUIRED");
  assert.ok(headerRaw);
  const header = JSON.parse(Buffer.from(headerRaw, "base64").toString("utf8"));
  assert.equal(header.accepts[0].amount, "29000000");
  assert.equal(header.sellerPlan.receivedBracket, "Under $500, including nothing counted");
  assert.equal(header.sellerPlan.receivedAtomic, undefined);
  assert.equal(header.sellerPlan.receivedUsd, undefined);

  store.setReceipt("5000000000", windowEnd);
  const paid = await handleSellerPlan(
    payReq(HOST, { "PAYMENT-SIGNATURE": await sellerHeader(`0x${"61".repeat(32)}`, { value: "99000000" }) }),
    d,
  );
  const refused = await paid.json();
  assert.equal(paid.status, 402, JSON.stringify(refused));
  assert.equal(refused.charged, false);
  assert.equal(refused.accepts[0].amount, "299000000");
  assert.equal(refused.sellerPlan.tier, "299");
  assert.equal(refused.sellerPlan.receivedBracket, "$5,000 or more");
  assert.equal(refused.sellerPlan.receivedAtomic, undefined);
  assert.doesNotMatch(JSON.stringify(refused), /5000000000|5000\.000000/);
  assert.equal(settles.length, 0);
  assert.equal(await d.store.periodEnd(HOST), null);
});

test("a settled seller plan keeps its recorded amount when the receipt later rises", async () => {
  const { deps, settles, store } = world();
  const d = deps();
  await prove(d, HOST);
  const windowEnd = "2026-12-12T00:00:00.000Z";
  store.setReceipt("0", windowEnd);
  const header = await sellerHeader(`0x${"71".repeat(32)}`, { value: SELLER_PLAN_TIER_29.amountAtomic });
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
  const bought = await first.json();
  const recorded = store.grantOf(HOST);
  assert.equal(recorded?.tier, "29");
  assert.equal(recorded?.amountAtomic, "29000000");
  assert.equal(store.ledger[0]?.amountAtomic, "29000000");

  store.setReceipt("5000000000", windowEnd);
  const again = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": header }), d);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).period_end, bought.period_end);
  assert.equal(settles.length, 1);
  const kept = store.grantOf(HOST);
  assert.equal(kept?.amountAtomic, "29000000");
  assert.equal(kept?.tier, "29");
  assert.equal(kept?.periodEnd, recorded?.periodEnd);

  const requote = await handleSellerPlan(payReq(HOST), d);
  const next = await requote.json();
  assert.equal(next.accepts[0].amount, "299000000");
  assert.equal(store.grantOf(HOST)?.amountAtomic, "29000000");
  assert.equal(store.grantOf(HOST)?.periodEnd, recorded?.periodEnd);
});

test("a host is not offered the low tier when the receipt cannot be counted", async () => {
  const { deps, store } = world();
  const d = deps();
  await prove(d, HOST);
  store.failSchema("receipt");
  const missingTable = await handleSellerPlan(payReq(HOST), d);
  assert.notEqual(missingTable.status, 402);
  assert.equal(missingTable.status, 503);
  assert.equal(JSON.stringify(await missingTable.json()).includes("29000000"), false);
  assert.equal(missingTable.headers.get("PAYMENT-REQUIRED"), null);

  const unprovenStore = world();
  unprovenStore.store.failSchema("proven");
  const missingProofTable = await handleSellerPlan(payReq(HOST), unprovenStore.deps());
  assert.notEqual(missingProofTable.status, 402);
  assert.equal(JSON.stringify(await missingProofTable.json()).includes("29000000"), false);

  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  resetSellerPlanSchemaReadyForTest();
  try {
    const noDb = await handleSellerPlanHttp(payReq(HOST));
    assert.notEqual(noDb.status, 402);
    assert.equal(noDb.status, 503);
    assert.equal(JSON.stringify(await noDb.json()).includes("29000000"), false);
    assert.equal(noDb.headers.get("PAYMENT-REQUIRED"), null);
    const catalog = await handleSellerPlanHttp(payReq(null));
    assert.equal(catalog.status, 402);
    const catalogBody = await catalog.json();
    assert.equal(catalogBody.sellerPlan.tiers.length, 3);
    assert.equal(catalogBody.sellerPlan.receivedAtomic, undefined);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});

test("a well-known token is not the host name, and another host's file does not prove this one", async () => {
  const { deps } = world();
  const d = deps();
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), d, { host: HOST });
  const body = await issued.json();
  assert.equal(issued.status, 200);
  assert.match(body.token, /^[0-9a-f]{64}$/);
  assert.equal(body.token.includes(HOST), false);
  assert.equal(body.well_known_url, sellerPlanWellKnownUrl(HOST));
  const wrong = await handleSellerPlanProofConfirm(req(SELLER_PLAN_PATH), {
    ...d,
    fetchImpl: async () => new Response(`${body.token}\n`, { status: 200 }),
  }, { host: HOST });
  assert.equal(wrong.status, 403);
  assert.equal(await d.store.proven(HOST), false);
  const elsewhere = await handleSellerPlanProofConfirm(req(SELLER_PLAN_PATH), {
    ...d,
    fetchImpl: async () => new Response(body.token, { status: 200 }),
  }, { host: OTHER });
  assert.notEqual(elsewhere.status, 200);
  assert.equal(await d.store.proven(OTHER), false);
});

test("pp10 medium: charged is true on first settle and extend, and false when the same signature is sent again", async () => {
  const { deps, settles, store } = world();
  const d = deps();
  await prove(d, HOST);
  const firstHeader = await sellerHeader(`0x${"81".repeat(32)}`);
  const first = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": firstHeader }), d);
  const firstBody = await first.json();
  assert.equal(first.status, 200, JSON.stringify(firstBody));
  assert.equal(firstBody.extended, true);
  assert.equal(firstBody.charged, true);
  assert.equal(first.headers.get("X-Payment-Status"), "settled");
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 1);

  const replay = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": firstHeader }), d);
  const replayBody = await replay.json();
  assert.equal(replay.status, 200, JSON.stringify(replayBody));
  assert.equal(replayBody.extended, false);
  assert.equal(replayBody.charged, false);
  // 2026-12-23 監査 低5: charged:false だけでは「払えていない」と読めるので、払い済みだと言う。
  assert.equal(replayBody.already_paid, true);
  assert.equal(firstBody.already_paid, false);
  assert.equal(replay.headers.get("X-Payment-Status"), "already_settled");
  assert.equal(settles.length, 1);
  assert.equal(store.ledger.length, 1);

  const extendHeader = await sellerHeader(`0x${"82".repeat(32)}`);
  const extend = await handleSellerPlan(payReq(HOST, { "PAYMENT-SIGNATURE": extendHeader }), d);
  const extendBody = await extend.json();
  assert.equal(extend.status, 200, JSON.stringify(extendBody));
  assert.equal(extendBody.extended, true);
  assert.equal(extendBody.charged, true);
  assert.equal(extend.headers.get("X-Payment-Status"), "settled");
  assert.equal(settles.length, 2);
  assert.equal(store.ledger.length, 2);
});
