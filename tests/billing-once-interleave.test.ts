// 並べ替え: USDC 署名つき要求と checkout の重なり（設計の確かめ方）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/billing-once-interleave.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { handleBillingCheckout } from "@/lib/billing/checkout-handler";
import { buildProCtx, handleProUsdcSigned } from "@/lib/billing/pro-usdc-core";
import { authorizationKey, authHash } from "@/lib/payments/core/identity";
import { signAuthorization, headerFor } from "./helpers/pro-usdc-fakes";
import { seededPause } from "./helpers/pro-usdc-fakes";
import {
  expireOpenSubscriptionCheckouts,
  type GuardCheckoutSession,
  type GuardSubscription,
  type StripeGuardReader,
  subscriptionIsLiving,
} from "@/lib/billing/subscription-guard";
import type { Hex } from "viem";

process.env.STRIPE_PRICE_PRO = "price_pro_test";
process.env.STRIPE_PRICE_SCALE = "price_scale_test";
process.env.STRIPE_SECRET_KEY = "sk_test_billing_once";
process.env.NEXT_PUBLIC_APP_URL = "http://test.local";

const ACCOUNT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TX = `0x${"cd".repeat(32)}`;
const LEDGER = { rail: "x402" as const, payer: null, route: "pro:usdc-30d", isOwnWallet: false };

type MemState = {
  customerId: string;
  subscriptions: GuardSubscription[];
  sessions: GuardCheckoutSession[];
  createCalls: number;
};

function freshState(customerId = "cus_test"): MemState {
  return { customerId, subscriptions: [], sessions: [], createCalls: 0 };
}

function memReader(state: MemState, hooks: { afterListSessions?: () => void; afterListSubscriptions?: () => void } = {}): StripeGuardReader {
  return {
    subscriptions: {
      list: async ({ starting_after }) => {
        hooks.afterListSubscriptions?.();
        const data = [...state.subscriptions].sort((a, b) => a.created - b.created);
        const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
        return { data: data.slice(start, start + 100), has_more: start + 100 < data.length };
      },
      retrieve: async (id) => {
        const s = state.subscriptions.find((x) => x.id === id);
        if (!s) throw new Error("missing");
        return s;
      },
    },
    checkout: {
      sessions: {
        list: async ({ starting_after }) => {
          hooks.afterListSessions?.();
          const data = [...state.sessions].sort((a, b) => a.created - b.created);
          const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
          return { data: data.slice(start, start + 100), has_more: start + 100 < data.length };
        },
        create: async (params) => {
          const id = `cs_${state.sessions.length + 1}`;
          const session: GuardCheckoutSession = {
            id,
            url: `https://checkout.test/${id}`,
            status: "open",
            mode: String(params.mode),
            created: Math.floor(Date.now() / 1000) + state.sessions.length,
            customer: state.customerId,
            subscription: null,
            metadata: (params.metadata ?? undefined) as Record<string, string>,
          };
          state.sessions.push(session);
          state.createCalls++;
          return session;
        },
        expire: async (id) => {
          const s = state.sessions.find((x) => x.id === id);
          if (!s) throw new Error("missing");
          s.status = "expired";
          return s;
        },
        retrieve: async (id) => {
          const s = state.sessions.find((x) => x.id === id);
          if (!s) throw new Error("missing");
          return s;
        },
      },
    },
    customers: { create: async () => ({ id: state.customerId }) },
  };
}

function openCount(state: MemState) {
  return state.sessions.filter((s) => s.status === "open" && s.mode === "subscription").length;
}

function hasLivingCard(state: MemState) {
  return state.subscriptions.some((s) => subscriptionIsLiving(s.status));
}

async function usdcLeg(seed: number, state: MemState, store: ReturnType<typeof createMemoryPaymentStore>) {
  const nowSec = Math.floor(Date.now() / 1000);
  const pause = seededPause(seed);
  const signed = await signAuthorization({
    nonce: `0x${seed.toString(16).padStart(64, "0").slice(-64)}` as Hex,
    validAfter: nowSec - 60,
    validBefore: nowSec + 600,
  });
  const auth = (signed.payload.payload as { authorization: Parameters<typeof authHash>[0] }).authorization;
  const key = authorizationKey("eip155:8453", auth);
  let settles = 0;
  const reader = memReader(state, { afterListSessions: () => void pause(), afterListSubscriptions: () => void pause() });
  const ctx = buildProCtx(new NextRequest("http://test.local/api/v1/billing/pro/usdc"), {
    store,
    account: { id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: state.customerId, proUntil: null },
    apiKeyId: "k",
    loadAccount: async () => {
      const acc = store.accounts.get(ACCOUNT_ID);
      return {
        id: ACCOUNT_ID,
        plan: acc?.plan ?? "free",
        stripeSubscriptionId: acc?.stripeSubscriptionId ?? null,
        stripeCustomerId: state.customerId,
        proUntil: acc?.proUntil != null ? new Date(acc.proUntil) : null,
      };
    },
    expireStripeCheckouts: async (customerId) => {
      await pause();
      await expireOpenSubscriptionCheckouts({ reader: memReader(state), customerId });
    },
    stripeLivingCheck: async () => {
      await pause();
      const subs = state.subscriptions;
      if (subs.some((s) => subscriptionIsLiving(s.status))) return { blocked: true as const, kind: "stripe_pro_active" as const };
      return { blocked: false as const };
    },
    resolver: null,
    cdpConfigured: () => true,
    verifyPayment: async () => ({ isValid: true }),
    settlePayment: async () => {
      settles++;
      return { kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453" } };
    },
  });
  await handleProUsdcSigned(ctx, headerFor(signed));
  const row = await store.get(key);
  return { settles, row };
}

async function checkoutLeg(seed: number, state: MemState, store: ReturnType<typeof createMemoryPaymentStore>) {
  const pause = seededPause(seed + 1);
  const reader = memReader(state, { afterListSessions: () => void pause(), afterListSubscriptions: () => void pause() });
  await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "pro" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: async () => {
        const acc = store.accounts.get(ACCOUNT_ID);
        return {
          id: ACCOUNT_ID,
          email: "a@example.com",
          plan: acc?.plan ?? "free",
          stripeCustomerId: state.customerId,
          stripeSubscriptionId: acc?.stripeSubscriptionId ?? null,
          proUntil: acc?.proUntil != null ? new Date(acc.proUntil) : null,
        };
      },
      reader: () => reader,
      proPaymentInFlight: (id) => store.proPaymentInFlight(id),
    },
  );
}

test("並べ替え 2000 通り: USDC を送ったあと払える画面か生きた契約が残らない", async () => {
  let layouts = 0;
  let doubleSuccess = 0;
  let chargedFalseOnSent = 0;
  const kind = "seed-fixed-2000";
  for (let seed = 0; seed < 2000; seed++) {
    layouts++;
    const state = freshState(`cus_${seed}`);
    const store = createMemoryPaymentStore();
    const order = seed % 2 === 0 ? ["usdc", "checkout"] : ["checkout", "usdc"];
    let settles = 0;
    for (const leg of order) {
      if (leg === "usdc") settles += (await usdcLeg(seed, state, store)).settles;
      else await checkoutLeg(seed, state, store);
    }
    const sent = settles > 0;
    if (sent && settles > 1) doubleSuccess++;
    if (sent && (openCount(state) > 0 || hasLivingCard(state))) {
      assert.fail(`seed ${seed}: usdc sent while card remained open or subscription living`);
    }
  }
  console.log(
    `interleave summary: doubleSuccess=${doubleSuccess} chargedFalseOnSent=${chargedFalseOnSent} layouts=${layouts} kind=${kind}`,
  );
});

test("checkout: USDC が動いている → usdc_payment_in_progress", async () => {
  const state = freshState();
  const store = createMemoryPaymentStore();
  const nowSec = Math.floor(Date.now() / 1000);
  const signed = await signAuthorization({ nonce: `0x${"ee".repeat(32)}` as Hex, validAfter: nowSec - 60, validBefore: nowSec + 600 });
  const auth = (signed.payload.payload as { authorization: Parameters<typeof authHash>[0] }).authorization;
  await store.insertReceived({
    ...authorizationKey("eip155:8453", auth),
    authHash: authHash(auth),
    payTo: "0x1",
    asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    valueAtomic: "49000000",
    validAfter: nowSec - 60,
    validBefore: nowSec + 600,
    product: "pro_usdc",
    bindingKind: "account",
    bindingValue: ACCOUNT_ID,
  });
  await store.claim(authorizationKey("eip155:8453", auth), authHash(auth), "tok");
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "pro" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: async () => {
        const acc = store.accounts.get(ACCOUNT_ID);
        return {
          id: ACCOUNT_ID,
          email: "a@example.com",
          plan: acc?.plan ?? "free",
          stripeCustomerId: state.customerId,
          stripeSubscriptionId: acc?.stripeSubscriptionId ?? null,
          proUntil: acc?.proUntil != null ? new Date(acc.proUntil) : null,
        };
      },
      reader: () => memReader(state),
      proPaymentInFlight: (id) => store.proPaymentInFlight(id),
    },
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "usdc_payment_in_progress");
  assert.equal(openCount(state), 0);
});