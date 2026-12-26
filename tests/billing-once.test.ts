// billing-once: Stripe の写しで設計表の行を確かめる。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/billing-once.test.ts
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest, NextResponse } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import {
  buildProCtx,
  handleProUsdcSigned,
  proStripeExpireAndGate,
  type ProCoreDeps,
} from "@/lib/billing/pro-usdc-core";
import { handleProKeyless, type ProKeylessDeps } from "@/lib/billing/pro-keyless-core";
import type { KeylessDirectory } from "@/lib/billing/pro-keyless-directory";
import { PRO_KEYLESS_PATH } from "@/lib/billing/pro-keyless-plan";
import { sweepProOpenRows } from "@/lib/billing/pro-open-sweep";
import { closeCheckoutsOfAccount, closingCheckoutsAfterGrant } from "@/lib/billing/pro-grant-store";
import { handleBillingCheckout } from "@/lib/billing/checkout-handler";
import { handleProUsdcUnsigned } from "@/lib/billing/pro-usdc-core";
import { uncharged } from "@/lib/billing/pro-uncharged";
import { authHash, authorizationKey } from "@/lib/payments/core/identity";
import type { NewAuthorization, PaymentStore } from "@/lib/payments/core/store";
import type { Hex } from "viem";
import { signAuthorization, headerFor } from "./helpers/pro-usdc-fakes";
import { PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import type { PaymentState } from "@/lib/payments/core/machine";
import { planFromStripePriceId } from "@/lib/billing/plans";
import {
  UnknownStripePriceError,
  CheckoutAlreadyCompleteError,
  customerIdempotencyKey,
  openSubscriptionCheckout,
  pickCanonicalOpenSession,
  proOpenSweepRowOffset,
  subscriptionIsLiving,
  type GuardCheckoutSession,
  type GuardSubscription,
  type StripeGuardReader,
  StripeGuardUnreadableError,
  resolveAccountBillingFromStripeList,
  syncAccountBillingFromStripe,
  completedSessionsAwaitingSubscription,
  usdcBlockedByLivingStripeSubscription,
  closeOpenSubscriptionSessions,
  expireOpenSubscriptionCheckouts,
  subscriptionCheckoutUrls,
  isCompedProAccount,
} from "@/lib/billing/subscription-guard";
import { openSendGate } from "@/lib/billing/pro-send-gate";

process.env.STRIPE_PRICE_PRO = "price_pro_test";
process.env.STRIPE_PRICE_SCALE = "price_scale_test";
process.env.STRIPE_SECRET_KEY = "sk_test_billing_once";
process.env.NEXT_PUBLIC_APP_URL = "http://test.local";

type MemState = {
  customerId: string;
  subscriptions: GuardSubscription[];
  sessions: GuardCheckoutSession[];
  customerCreates: { key?: string }[];
  createCalls: number;
};

type MemHooks = {
  beforeCreate?: () => void | Promise<void>;
  afterListSessions?: (call: number) => void;
  afterListSubscriptions?: (call: number) => void;
};

function memReader(state: MemState, hooks: MemHooks = {}): StripeGuardReader {
  let sessionListCalls = 0;
  let subListCalls = 0;
  return {
    subscriptions: {
      list: async ({ customer, starting_after }) => {
        subListCalls++;
        hooks.afterListSubscriptions?.(subListCalls);
        const data = state.subscriptions
          .filter((s) => ((s as { customer?: string }).customer ?? state.customerId) === customer)
          .sort((a, b) => a.created - b.created);
        const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
        const slice = data.slice(start, start + 100);
        return { data: slice, has_more: start + 100 < data.length };
      },
      retrieve: async (id) => {
        const s = state.subscriptions.find((x) => x.id === id);
        if (!s) throw new Error("missing");
        return s;
      },
    },
    checkout: {
      sessions: {
        list: async (params: { starting_after?: string; customer?: string }) => {
          sessionListCalls++;
          hooks.afterListSessions?.(sessionListCalls);
          const customer = params.customer;
          const data = state.sessions.filter((s) => s.customer === customer).sort((a, b) => a.created - b.created);
          const starting_after = params.starting_after;
          const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
          const slice = data.slice(start, start + 100);
          return { data: slice, has_more: start + 100 < data.length };
        },
        create: async (params) => {
          await hooks.beforeCreate?.();
          const customer = (params as { customer?: string }).customer;
          if (customer !== state.customerId) throw new Error(`customer mismatch: ${String(customer)}`);
          state.createCalls++;
          const id = `cs_${state.sessions.length + 1}`;
          const session: GuardCheckoutSession = {
            id,
            url: `https://checkout.test/${id}`,
            status: "open",
            mode: String(params.mode),
            created: Math.floor(Date.now() / 1000) + state.sessions.length,
            customer,
            subscription: null,
            metadata: (params.metadata ?? undefined) as Record<string, string>,
          };
          state.sessions.push(session);
          return session;
        },
        expire: async (id) => {
          const s = state.sessions.find((x) => x.id === id);
          if (!s) throw new Error("missing");
          if (s.status === "complete") throw new Error("already complete");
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
    customers: {
      create: async (_params, opts) => {
        state.customerCreates.push({ key: opts?.idempotencyKey });
        return { id: state.customerId };
      },
    },
  };
}

function freshState(customerId = "cus_test"): MemState {
  return { customerId, subscriptions: [], sessions: [], customerCreates: [], createCalls: 0 };
}

const noUsdcInFlight = async () => false;

test("2タブ同時・同じプラン → 開いた画面は1つ・URL は同じ", async () => {
  const state = freshState();
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const reader = memReader(state, {
    beforeCreate: async () => {
      if (state.createCalls === 0) await gate;
    },
  });
  const base = {
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro" as const,
    customerId: state.customerId,
  };
  const first = openSubscriptionCheckout(base);
  const second = openSubscriptionCheckout(base);
  release();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  if (r1.ok && r2.ok) assert.equal(r1.url, r2.url);
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 1);
});

test("作った後に生きた契約が見つかる → 作った画面も閉じて pending", async () => {
  const state = freshState();
  let subLists = 0;
  const reader = memReader(state, {
    afterListSubscriptions: () => {
      subLists++;
      if (subLists === 2) {
        state.subscriptions.push({
          id: "sub_live",
          status: "active",
          created: 1,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        });
      }
    },
  });
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: null,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 0);
});

test("complete が混ざっても閉じる輪は最後まで回し pending で開いた画面0", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_u",
    status: "unpaid",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  state.sessions.push(
    {
      id: "cs_a",
      url: "https://checkout.test/a",
      status: "open",
      mode: "subscription",
      created: 1,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
    {
      id: "cs_b",
      url: "https://checkout.test/b",
      status: "open",
      mode: "subscription",
      created: 2,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
  );
  const reader = memReader(state);
  let n = 0;
  reader.checkout.sessions.expire = async (id) => {
    n++;
    const s = state.sessions.find((x) => x.id === id)!;
    if (n === 1) {
      s.status = "complete";
      throw new Error("already complete");
    }
    s.status = "expired";
    return s;
  };
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: "sub_u",
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 0);
});

test("画面一覧の直後に契約だけ生えると新しい画面を作らない", async () => {
  const state = freshState();
  const reader = memReader(state, {
    afterListSessions: (call) => {
      if (call === 1) {
        state.subscriptions.push({
          id: "sub_live",
          status: "active",
          created: 1,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        });
      }
    },
  });
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: null,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.createCalls, 0);
});

test("契約一覧の直後・画面一覧の前に払い終わると新しい画面を作らない", async () => {
  const state = freshState();
  let armed = false;
  const reader = memReader(state, {
    afterListSubscriptions: () => {
      if (armed) return;
      armed = true;
      state.sessions.push({
        id: "cs_paid",
        url: null,
        status: "complete",
        mode: "subscription",
        created: 99,
        customer: state.customerId,
        subscription: null,
        metadata: { plan: "pro" },
      });
      state.subscriptions.push({
        id: "sub_live",
        status: "active",
        created: 1,
        items: { data: [{ price: { id: "price_pro_test" } }] },
      });
    },
  });
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.createCalls, 0);
});

test("画面一覧の直後に払い終わると新しい画面を作らない", async () => {
  const state = freshState();
  let armed = false;
  const reader = memReader(state, {
    afterListSessions: (call) => {
      if (call !== 1 || armed) return;
      armed = true;
      state.sessions.push({
        id: "cs_paid",
        url: null,
        status: "complete",
        mode: "subscription",
        created: 99,
        customer: state.customerId,
        subscription: null,
        metadata: { plan: "pro" },
      });
    },
  });
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.createCalls, 0);
});

test("primary は active を incomplete より優先する", () => {
  const r = resolveAccountBillingFromStripeList({
    account: { id: "acc", plan: "free", stripeSubscriptionId: "sub_inc", proUntil: null },
    subscriptions: [
      { id: "sub_inc", status: "incomplete", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } },
      { id: "sub_act", status: "active", created: 2, items: { data: [{ price: { id: "price_pro_test" } }] } },
    ],
    now: new Date(),
  });
  assert.equal(r.stripeSubscriptionId, "sub_act");
  assert.equal(r.plan, "pro");
});

test("死んだ DB 番号と active → subscription_payment_pending", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_live",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: "sub_canceled_dead",
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
});

test("余り expire 後 retrieve で complete なら pending", async () => {
  const state = freshState();
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const reader = memReader(state, {
    beforeCreate: async () => {
      if (state.createCalls === 0) await gate;
    },
  });
  reader.checkout.sessions.retrieve = async (id) => {
    const s = state.sessions.find((x) => x.id === id)!;
    s.status = "complete";
    return s;
  };
  const base = {
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro" as const,
    customerId: state.customerId,
  };
  const p1 = openSubscriptionCheckout(base);
  const p2 = openSubscriptionCheckout(base);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  const pending = [r1, r2].filter((r) => !r.ok && r.error === "subscription_payment_pending");
  assert.ok(pending.length >= 1, "expected subscription_payment_pending after retrieve sees complete");
});

test("鍵なし: 既存口座に Stripe active なら settle しない", async () => {
  // proKeylessRequirements と同じ EIP-3009 署名を使う。
  const store = createMemoryPaymentStore();
  const accountId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const nowSec = Math.floor(Date.now() / 1000);
  const signed = await signAuthorization({
    nonce: `0x${"aa".repeat(32)}` as Hex,
    validAfter: nowSec - 60,
    validBefore: nowSec + 600,
  });
  const header = headerFor(signed);
  const directory: KeylessDirectory = {
    accountIdForPayer: async () => accountId,
    ensure: async () => ({ accountId }),
    hasPaid: async () => false,
    issueFirstKey: async () => null,
    replaceKey: async () => null,
    claimRecovery: async () => true,
  };
  let settleCalls = 0;
  const deps: ProKeylessDeps = {
    store,
    directory,
    nowMs: () => Date.now(),
    cdpConfigured: () => true,
    verifyPayment: async () => ({ isValid: true }),
    settlePayment: async () => {
      settleCalls++;
      throw new Error("must not settle");
    },
    loadAccount: async () => ({
      id: accountId,
      plan: "free",
      stripeSubscriptionId: "sub_x",
      stripeCustomerId: "cus_x",
      proUntil: null,
    }),
    stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" }),
    expireStripeCheckouts: async () => {},
  };
  const req = new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, {
    headers: { "PAYMENT-SIGNATURE": header },
  });
  const res = await handleProKeyless(req, deps);
  assert.equal(res.status, 409);
  assert.equal(settleCalls, 0);
});

test("鍵なし: もう使われた署名は Stripe の契約があっても断らず、行を残す", async () => {
  const store = createMemoryPaymentStore();
  const accountId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaab";
  const nowSec = Math.floor(Date.now() / 1000);
  const signed = await signAuthorization({
    nonce: `0x${"ab".repeat(32)}` as Hex,
    validAfter: nowSec - 60,
    validBefore: nowSec + 600,
  });
  let stripeReads = 0;
  const res = await handleProKeyless(
    new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": headerFor(signed) } }),
    {
      store,
      directory: {
        accountIdForPayer: async () => accountId,
        ensure: async () => ({ accountId }),
        hasPaid: async () => false,
        issueFirstKey: async () => null,
        replaceKey: async () => null,
        claimRecovery: async () => true,
      },
      nowMs: () => Date.now(),
      cdpConfigured: () => true,
      verifyPayment: async () => ({ isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" }),
      settlePayment: async () => {
        throw new Error("must not settle");
      },
      loadAccount: async () => ({
        id: accountId,
        plan: "free",
        stripeSubscriptionId: "sub_x",
        stripeCustomerId: "cus_x",
        proUntil: null,
      }),
      stripeLivingCheck: async () => {
        stripeReads++;
        return { blocked: true, kind: "stripe_pro_active" };
      },
      expireStripeCheckouts: async () => {},
    },
  );
  const body = (await res.json()) as { error?: string; charged?: unknown };
  assert.notEqual(body.error, "stripe_subscription_active", JSON.stringify(body));
  assert.equal(body.charged, "unknown", JSON.stringify(body));
  assert.equal(stripeReads, 0);
});

test("USDC: Stripe unreadable は 503", async () => {
  const account = {
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    plan: "free",
    stripeSubscriptionId: null,
    stripeCustomerId: "cus_x",
    proUntil: null,
  };
  const req = new NextRequest("http://test.local/api/v1/billing/pro/usdc");
  const res = await proStripeExpireAndGate(req, account, {
    stripeLivingCheck: async () => ({ blocked: true, kind: "unreadable" }),
    expireStripeCheckouts: async () => {},
  });
  assert.equal(res?.status, 503);
});

test("USDC: expire が complete なら 409", async () => {
  const account = {
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    plan: "free",
    stripeSubscriptionId: null,
    stripeCustomerId: "cus_x",
    proUntil: null,
  };
  const req = new NextRequest("http://test.local/api/v1/billing/pro/usdc");
  const res = await proStripeExpireAndGate(req, account, {
    expireStripeCheckouts: async () => {
      throw new CheckoutAlreadyCompleteError();
    },
    stripeLivingCheck: async () => ({ blocked: false }),
  });
  assert.equal(res?.status, 409);
});

test("USDC: settle より前に閉じ、settle は0回", async () => {
  const order: string[] = [];
  const account = {
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    plan: "free",
    stripeSubscriptionId: null,
    stripeCustomerId: "cus_x",
    proUntil: null,
  };
  const req = new NextRequest("http://test.local/api/v1/billing/pro/usdc");
  const res = await proStripeExpireAndGate(req, account, {
    expireStripeCheckouts: async () => {
      order.push("expire");
    },
    stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" }),
  });
  assert.equal(res?.status, 409);
  assert.deepEqual(order, ["expire"]);
});

test("拒否: 生きた契約と開いた画面2枚 → 開いた画面0・409", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_live",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  state.sessions.push(
    {
      id: "cs_a",
      url: "https://checkout.test/a",
      status: "open",
      mode: "subscription",
      created: 1,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
    {
      id: "cs_b",
      url: "https://checkout.test/b",
      status: "open",
      mode: "subscription",
      created: 2,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
  );
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: "sub_live",
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "update_payment_method");
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 0);
});

test("拒否: 届いた支払い待ちと開いた画面1枚 → 開いた画面0・pending", async () => {
  const state = freshState();
  state.sessions.push(
    {
      id: "cs_paid",
      url: null,
      status: "complete",
      mode: "subscription",
      created: 1,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
    {
      id: "cs_open",
      url: "https://checkout.test/o",
      status: "open",
      mode: "subscription",
      created: 2,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
  );
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 0);
});

test("守る条件1〜3: 開いた画面0〜4枚・閉じた結果・契約の有無・落ちる所の全組み合わせ", async () => {
  type Outcome = "expired" | "complete" | "unreadable";
  const outcomes: Outcome[] = ["expired", "complete", "unreadable"];
  // どこで Stripe が読めなくなるか。sessions/subs は何回目の一覧か。
  const faults = ["none", "sessions1", "sessions2", "sessions3", "subs1", "subs2", "create", "create_lost", "lists_after_create", "created_not_listed", "retrieve_keep"] as const;
  const subs = ["none", "unpaid", "active", "active_later", "paid_later"] as const;
  const plans = ["pro", "mixed"] as const;
  let ran = 0;
  for (let n = 0; n <= 4; n++) {
    for (let code = 0; code < outcomes.length ** n; code++) {
      for (const sub of subs) for (const fault of faults) for (const plan of plans) {
        const label = JSON.stringify({ n, code, sub, fault, plan });
        const state = freshState();
        const how = new Map<string, Outcome>();
        for (let i = 0, c = code; i < n; i++, c = Math.floor(c / 3)) {
          const id = `cs_old_${i}`;
          how.set(id, outcomes[c % 3]!);
          state.sessions.push({
            id, url: `https://checkout.test/${id}`, status: "open", mode: "subscription", created: i + 1,
            customer: state.customerId, subscription: null, metadata: { plan: plan === "mixed" && i % 2 === 0 ? "scale" : "pro" },
          });
        }
        const living = (status: string) => state.subscriptions.push({
          id: "sub_live", status, created: 1, items: { data: [{ price: { id: "price_pro_test" } }] },
        });
        if (sub === "unpaid" || sub === "active") living(sub);
        let listed = 0;
        let subListed = 0;
        let readThrew = false;
        const failRead = (): never => {
          readThrew = true;
          throw new Error("ETIMEDOUT");
        };
        const reader = memReader(state, {
          afterListSessions: () => {
            listed++;
            if (fault === `sessions${listed}`) failRead();
            if (fault === "lists_after_create" && state.createCalls > 0) failRead();
          },
          afterListSubscriptions: () => {
            subListed++;
            if (fault === `subs${subListed}`) failRead();
          },
        });
        const s = reader.checkout.sessions;
        const [create, expire, retrieve] = [s.create.bind(s), s.expire.bind(s), s.retrieve.bind(s)];
        const refusedToClose = new Set<string>();
        const list = s.list.bind(s);
        s.list = async (p) => {
          const page = await list(p);
          // Stripe の一覧に、いま作った画面がまだ出ていない。
          return fault === "created_not_listed" ? { ...page, data: page.data.filter((x) => how.has(x.id) || x.status === "complete") } : page;
        };
        s.create = async (p) => {
          if (fault === "create") failRead();
          const made = await create(p);
          if (sub === "active_later") living("active");
          if (sub === "paid_later") {
            state.sessions.push({ ...made, id: "cs_other_tab", status: "complete", url: null });
          }
          if (fault === "create_lost") failRead();
          return made;
        };
        s.expire = async (id) => {
          const outcome = how.get(id) ?? "expired";
          if (outcome === "unreadable") {
            refusedToClose.add(id);
            failRead();
          }
          if (outcome === "complete") state.sessions.find((x) => x.id === id)!.status = "complete";
          return expire(id);
        };
        s.retrieve = async (id) => {
          if (refusedToClose.has(id) || (fault === "retrieve_keep" && state.sessions.find((x) => x.id === id)?.status === "open")) {
            failRead();
          }
          return retrieve(id);
        };
        const r = await openSubscriptionCheckout({
          reader, accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", email: "a@example.com", plan: "pro",
          customerId: state.customerId, storedSubscriptionId: sub === "none" ? null : "sub_live",
        }).catch((e: unknown) => {
          assert.ok(e instanceof StripeGuardUnreadableError, `${label}: ${String(e)}`);
          return null;
        });
        const open = state.sessions.filter((x) => x.status === "open");
        if (r?.ok) {
          assert.equal(readThrew, false, `${label}: 読めないのに URL`);
          assert.deepEqual(open.map((x) => x.url), [r.url], label);
          assert.equal(state.sessions.some((x) => x.status === "complete"), false, label);
          assert.equal(state.subscriptions.length, 0, label);
        } else {
          const unknowable = open.filter((x) => {
            if (refusedToClose.has(x.id)) return false;
            if (fault === "sessions1" && how.has(x.id)) return false;
            return true;
          });
          assert.deepEqual(unknowable.map((x) => x.id), [], label);
          if (r === null) assert.equal(state.sessions.some((x) => x.status === "complete" && how.has(x.id)), false, label);
        }
        ran++;
      }
    }
  }
  assert.equal(ran, (1 + 3 + 9 + 27 + 81) * 5 * 11 * 2);
});

for (const when of ["作る前", "作った後"] as const) {
  test(`${when}の2つの一覧の間に別のタブで払い終わっても、画面を返さない`, async () => {
    const state = freshState();
    let calls = 0;
    // 2つの一覧の、どちらが先でも、2つ目を読む直前に払い終わる。
    const tick = () => {
      if (when === "作った後" && state.createCalls === 0) return;
      if (++calls !== 2) return;
      state.sessions.push({
        id: "cs_other_tab", url: null, status: "complete", mode: "subscription", created: 99,
        customer: state.customerId, subscription: "sub_live", metadata: { plan: "pro" },
      });
      state.subscriptions.push({ id: "sub_live", status: "active", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
    };
    const r = await openSubscriptionCheckout({
      reader: memReader(state, { afterListSessions: tick, afterListSubscriptions: tick }),
      accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", email: "a@example.com", plan: "pro",
      customerId: state.customerId, storedSubscriptionId: null,
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
    assert.equal(state.sessions.filter((s) => s.status === "open").length, 0);
    assert.equal(state.createCalls, when === "作る前" ? 0 : 1);
  });
}

test("USDC: 払い終わった画面が先に見つかっても、残りの画面を全部閉じる", async () => {
  const state = freshState();
  for (const [i, id] of ["cs_paid", "cs_b", "cs_c"].entries()) {
    state.sessions.push({
      id, url: `https://checkout.test/${id}`, status: "open", mode: "subscription", created: i + 1,
      customer: state.customerId, subscription: null, metadata: { plan: "pro" },
    });
  }
  const reader = memReader(state);
  const expire = reader.checkout.sessions.expire;
  reader.checkout.sessions.expire = async (id) => {
    if (id === "cs_paid") state.sessions[0]!.status = "complete";
    return expire(id);
  };
  await assert.rejects(expireOpenSubscriptionCheckouts({ reader, customerId: state.customerId }), CheckoutAlreadyCompleteError);
  assert.deepEqual(state.sessions.map((s) => s.status), ["complete", "expired", "expired"]);
});

test("checkout: 契約番号ありで Checkout が閉じられない → 503 でプラン変更しない", async () => {
  const state = freshState();
  state.sessions.push({
    id: "cs_open",
    url: "https://checkout.test/o",
    status: "open",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: null,
    metadata: { plan: "pro" },
  });
  const reader = memReader(state);
  reader.checkout.sessions.expire = async () => {
    throw new Error("stripe_expire_fail");
  };
  reader.checkout.sessions.retrieve = async () => {
    throw new Error("stripe_retrieve_fail");
  };
  const accountId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  let changeCalled = false;
  const { handleBillingCheckout } = await import("@/lib/billing/checkout-handler");
  const req = new NextRequest("http://localhost/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plan: "scale" }),
  });
  const res = await handleBillingCheckout(req, {
    authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "pro" } })) as never,
    ownerUserId: async () => accountId,
    loadAccount: async () =>
      ({
        id: accountId,
        email: "a@example.com",
        plan: "pro",
        stripeCustomerId: state.customerId,
        stripeSubscriptionId: "sub_live",
        proUntil: null,
      }) as never,
    changePlan: async () => {
      changeCalled = true;
      return { subscriptionId: "sub_live" };
    },
    proPaymentInFlight: noUsdcInFlight,
    reader: () => reader,
  });
  const body = (await res.json()) as { error?: string };
  assert.equal(res.status, 503);
  assert.equal(body.error, "stripe_unreadable");
  assert.equal(changeCalled, false);
});

test("checkout POST: 本番 handler で認証なしは断る", async () => {
  const { handleBillingCheckout } = await import("@/lib/billing/checkout-handler");
  const req = new NextRequest("http://localhost/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plan: "pro" }),
  });
  const res = await handleBillingCheckout(req, {
    authorize: (async () => ({
      ok: false,
      error: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    })) as never,
    proPaymentInFlight: noUsdcInFlight,
  });
  assert.equal(res.status, 401);
});

test("closeOpenSubscriptionSessions は keep 以外を閉じ complete を集約", async () => {
  const state = freshState();
  state.sessions.push(
    {
      id: "cs_keep",
      url: "https://x/k",
      status: "open",
      mode: "subscription",
      created: 1,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
    {
      id: "cs_done",
      url: "https://x/d",
      status: "open",
      mode: "subscription",
      created: 2,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
  );
  const reader = memReader(state);
  reader.checkout.sessions.expire = async (id) => {
    const s = state.sessions.find((x) => x.id === id)!;
    if (id === "cs_done") {
      s.status = "complete";
      throw new Error("already complete");
    }
    s.status = "expired";
    return s;
  };
  const closed = await closeOpenSubscriptionSessions(reader, state.customerId, "cs_keep");
  assert.equal(closed.complete, true);
  assert.equal(state.sessions.find((s) => s.id === "cs_keep")?.status, "open");
  assert.equal(state.sessions.find((s) => s.id === "cs_done")?.status, "complete");
});

test("生きた active 契約があると画面を増やさない", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_live",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: "sub_live",
  });
  assert.equal(r.ok, false);
  assert.equal(state.sessions.length, 0);
});

test("契約なし・画面なし → Pro を押すと画面1つ", async () => {
  const state = freshState();
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.match(r.url, /cs_1/);
  assert.equal(state.sessions.filter((s) => s.status === "open").length, 1);
});

test("開いた Pro の画面あり → 同じ URL", async () => {
  const state = freshState();
  const reader = memReader(state);
  const first = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
  });
  assert.equal(first.ok, true);
  const second = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
  });
  assert.equal(second.ok, true);
  if (first.ok && second.ok) assert.equal(first.url, second.url);
});

test("開いた Pro があり Scale → Pro は expire して Scale 1 つ", async () => {
  const state = freshState();
  const reader = memReader(state);
  await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
  });
  const scale = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "scale",
  });
  assert.equal(scale.ok, true);
  const open = state.sessions.filter((s) => s.status === "open");
  assert.equal(open.length, 1);
  assert.equal(open[0]!.metadata?.plan, "scale");
});

test("2つ open が残った後の作成で古い URL に揃え、余りを expire", async () => {
  const state = freshState();
  state.sessions.push(
    {
      id: "cs_old",
      url: "https://checkout.test/old",
      status: "open",
      mode: "subscription",
      created: 1,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
    {
      id: "cs_new",
      url: "https://checkout.test/new",
      status: "open",
      mode: "subscription",
      created: 2,
      customer: state.customerId,
      subscription: null,
      metadata: { plan: "pro" },
    },
  );
  const reader = memReader(state);
  const r = await openSubscriptionCheckout({
    reader,
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.url, "https://checkout.test/old");
  assert.equal(state.sessions.find((s) => s.id === "cs_new")?.status, "expired");
});

test("customer なし口座でも idempotency key 1 本", async () => {
  const state = freshState();
  const reader = memReader(state);
  const key = customerIdempotencyKey("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "a@example.com");
  await openSubscriptionCheckout({ reader, accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", email: "a@example.com", plan: "pro" });
  assert.equal(state.customerCreates.length, 1);
  assert.equal(state.customerCreates[0]!.key, key);
});

test("unpaid 契約 → 409 update_payment_method", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_unpaid",
    status: "unpaid",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "update_payment_method");
});

test("canceled 契約 → 新しい画面", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_old",
    status: "canceled",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, true);
});

test("complete 画面・契約なし → 409 subscription_payment_pending", async () => {
  const state = freshState();
  state.sessions.push({
    id: "cs_done",
    url: null,
    status: "complete",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: null,
    metadata: { plan: "pro" },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
});

test("USDC: 生きた Stripe 契約 → blocked", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_a",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await usdcBlockedByLivingStripeSubscription({
    reader: memReader(state),
    customerId: state.customerId,
  });
  assert.deepEqual(r, { blocked: true, kind: "stripe_pro_active" });
});

test("planFromStripePriceId: 同じ id が Pro と Scale に当たる → null", () => {
  const prevPro = process.env.STRIPE_PRICE_PRO;
  const prevScale = process.env.STRIPE_PRICE_SCALE;
  process.env.STRIPE_PRICE_PRO = "price_ambiguous";
  process.env.STRIPE_PRICE_SCALE = "price_ambiguous";
  assert.equal(planFromStripePriceId("price_ambiguous"), null);
  process.env.STRIPE_PRICE_PRO = prevPro;
  process.env.STRIPE_PRICE_SCALE = prevScale;
});

test("USDC: customer なし → unreadable（呼び元が番号無しのときは自分で決める）", async () => {
  const r = await usdcBlockedByLivingStripeSubscription({ reader: null, customerId: null });
  assert.deepEqual(r, { blocked: true, kind: "unreadable" });
});

test("webhook: USDC 期間中に契約が全部終わっても pro のまま", () => {
  const future = new Date("2027-01-01T00:00:00.000Z");
  const u = resolveAccountBillingFromStripeList({
    account: { id: "acc", plan: "pro", stripeSubscriptionId: "sub_a", proUntil: future },
    subscriptions: [
      { id: "sub_a", status: "canceled", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } },
      { id: "sub_b", status: "canceled", created: 2, items: { data: [{ price: { id: "price_pro_test" } }] } },
    ],
    now: new Date("2026-06-01T00:00:00.000Z"),
  });
  assert.equal(u.plan, "pro");
  assert.equal(u.stripeSubscriptionId, null);
});

test("webhook: unpaid でも契約番号は残す", () => {
  const u = resolveAccountBillingFromStripeList({
    account: { id: "acc", plan: "free", stripeSubscriptionId: "sub_a", proUntil: null },
    subscriptions: [
      { id: "sub_a", status: "unpaid", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } },
    ],
    now: new Date(),
  });
  assert.equal(u.stripeSubscriptionId, "sub_a");
  assert.equal(u.plan, "free");
});

test("1回解約: 昔の契約番号付き complete 画面 → 新しい画面", async () => {
  const state = freshState();
  state.sessions.push({
    id: "cs_done",
    url: null,
    status: "complete",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: "sub_old_canceled",
    metadata: { plan: "pro" },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: "sub_old_canceled",
  });
  assert.equal(r.ok, true);
});

test("active 契約・DB 番号なし → subscription_payment_pending", async () => {
  const state = freshState();
  state.subscriptions.push({
    id: "sub_live",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  const r = await openSubscriptionCheckout({
    reader: memReader(state),
    accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "a@example.com",
    plan: "pro",
    customerId: state.customerId,
    storedSubscriptionId: null,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "subscription_payment_pending");
});

test("completedSessionsAwaitingSubscription は subscription 空だけ", () => {
  const sessions: GuardCheckoutSession[] = [
    {
      id: "a",
      url: null,
      status: "complete",
      mode: "subscription",
      created: 1,
      customer: "c",
      subscription: null,
    },
    {
      id: "b",
      url: null,
      status: "complete",
      mode: "subscription",
      created: 2,
      customer: "c",
      subscription: "sub_old",
    },
  ];
  assert.equal(completedSessionsAwaitingSubscription(sessions).length, 1);
});

test("戻り先 URL に kind=subscription / prepaid", () => {
  assert.match(subscriptionCheckoutUrls("subscription").success, /kind=subscription/);
  assert.match(subscriptionCheckoutUrls("prepaid").success, /kind=prepaid/);
});

test("見回りのずらしは、候補が何件でも ceil(候補/room) 回で全件に届く", () => {
  const start = 495_000;
  for (const room of [1, 3, 8, 16]) {
    for (const n of [1, 8, 9, 16, 17, 33, 100, 257]) {
      const seen = new Set<number>();
      const rounds = Math.ceil(n / room);
      // 輪の継ぎ目（hour*room が n で割り切れる所）から数える。
      const first = Math.ceil(start / n) * n;
      for (let h = first; h < first + rounds; h++) {
        const o = proOpenSweepRowOffset(h * 3_600_000, n, room);
        for (let k = 0; k < room; k++) seen.add((o + k) % n);
      }
      assert.equal(seen.size, n, `room ${room}, n ${n}`);
    }
  }
});

test("expire は open だけ消す", async () => {
  const state = freshState();
  state.sessions.push({
    id: "cs_open",
    url: "https://x",
    status: "open",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: null,
    metadata: { plan: "pro" },
  });
  await expireOpenSubscriptionCheckouts({ reader: memReader(state), customerId: state.customerId });
  assert.equal(state.sessions[0]!.status, "expired");
});

test("USDC の関所: 昔の払い終わった画面の契約が一覧に出ていれば、番号で読み直さず、払い終わりにも数えない", async () => {
  for (const status of ["canceled", "active"]) {
    const state = freshState();
    state.subscriptions.push({ id: "sub_known", status, created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
    state.sessions.push({ ...openPage("cs_done", "pro"), status: "complete", url: null, subscription: "sub_known" });
    const reader = memReader(state);
    // 読み直すと、昔の1件が読めないだけで USDC の支払いが止まる。生きている契約は、次の契約の一覧が断る。
    reader.subscriptions.retrieve = async () => { throw new Error("stripe down"); };
    await expireOpenSubscriptionCheckouts({ reader, customerId: state.customerId });
    const living = await usdcBlockedByLivingStripeSubscription({ reader, customerId: state.customerId });
    assert.equal(living.blocked, status === "active", status);
  }
});

test("pickCanonicalOpenSession は created が古い方", () => {
  const a: GuardCheckoutSession = {
    id: "b",
    url: "u2",
    status: "open",
    mode: "subscription",
    created: 2,
    customer: "c",
    subscription: null,
  };
  const b: GuardCheckoutSession = {
    id: "a",
    url: "u1",
    status: "open",
    mode: "subscription",
    created: 1,
    customer: "c",
    subscription: null,
  };
  assert.equal(pickCanonicalOpenSession([a, b])?.id, "a");
});

test("subscriptionIsLiving", () => {
  assert.equal(subscriptionIsLiving("active"), true);
  assert.equal(subscriptionIsLiving("canceled"), false);
});

test("見回り: 9 行あるとき offset が効けば最後の行も触る", async () => {
  const baseMs = Date.parse("2026-12-11T00:00:00.000Z");
  const store = createMemoryPaymentStore();
  const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const PAYER = "0x" + "cd".repeat(20);
  const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  for (let i = 1; i <= 9; i++) {
    const nonce = "0x" + String(i).padStart(64, "0");
    store.rows.set(`eip155:8453:${PAYER}:${nonce}`, {
      network: "eip155:8453",
      payer: PAYER,
      nonce,
      authHash: "0x" + "11".repeat(32),
      payTo: PRO_USDC_PAY_TO,
      asset: ASSET,
      valueAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfter: 1,
      validBefore: 9_999_999,
      rail: "x402_exact",
      product: "pro_usdc",
      facilitator: "cdp",
      bindingKind: "account",
      bindingValue: ACCOUNT,
      apiKeyId: null,
      origin: "request",
      state: "pending" as PaymentState,
      settleCalls: 1,
      unresolvedCalls: 1,
      firstSent: true,
      leaseToken: null,
      leaseUntil: null,
      tx: null,
      evidence: null,
      paymentResponse: null,
      failureReason: null,
      releaseReason: null,
      lastError: "settle_unknown",
      fulfilledAt: null,
    });
  }
  const touched = new Set<string>();
  const lastNonce = "0x" + "9".padStart(64, "0");
  for (let hour = 0; hour < 9; hour++) {
    const nowMs = baseMs + hour * 3_600_000;
    await sweepProOpenRows({
      store,
      resolver: {
        resolve: async (row) => {
          touched.add(row.nonce);
          return { kind: "open" };
        },
      },
      ledgerFor: async () => ({ rail: "x402", payer: PAYER, route: "pro:usdc-30d", isOwnWallet: false }),
      now: () => nowMs,
      maxRows: 8,
      budgetMs: 60_000,
    });
    if (touched.has(lastNonce)) break;
  }
  assert.ok(touched.has(lastNonce), `expected last row touched within 9 hours, got ${[...touched].join(",")}`);
});
// ---- 5回目: 断る答え・付与・同時の要求 ----
const ACCOUNT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
type Acc = { id: string; email: string; plan: string; stripeCustomerId: string | null; stripeSubscriptionId: string | null; proUntil: Date | null };
const acc = (over: Partial<Acc> = {}): Acc => ({
  id: ACCOUNT_ID, email: "a@example.com", plan: "free", stripeCustomerId: "cus_test", stripeSubscriptionId: null, proUntil: null, ...over,
});
const openPage = (id: string, plan = "pro", customer = "cus_test"): GuardCheckoutSession => ({
  id, url: `https://checkout.test/${id}`, status: "open", mode: "subscription", created: 1, customer, subscription: null, metadata: { plan },
});
const openCount = (s: MemState) => s.sessions.filter((x) => x.status === "open").length;
const usdcPaid = { plan: "pro", proUntil: new Date(Date.now() + 86_400_000) };

test("偽物の Stripe は別の顧客を空で返し、create は渡された顧客を保つ", async () => {
  const state = freshState("cus_a");
  state.subscriptions.push({
    id: "sub_a",
    status: "active",
    created: 1,
    items: { data: [{ price: { id: "price_pro_test" } }] },
  });
  state.sessions.push({ ...openPage("cs_a"), customer: "cus_a" });
  const reader = memReader(state);
  assert.deepEqual((await reader.subscriptions.list({ customer: "cus_b", limit: 100 })).data, []);
  assert.deepEqual(
    (await reader.checkout.sessions.list({ customer: "cus_b", limit: 100 })).data,
    [],
  );
  assert.deepEqual(
    (await reader.checkout.sessions.list({ limit: 100 } as never)).data,
    [],
  );
  assert.equal((await reader.subscriptions.list({ customer: "cus_a", limit: 100 })).data[0]?.id, "sub_a");
  const made = await reader.checkout.sessions.create({
    mode: "subscription",
    customer: "cus_a",
    metadata: { plan: "pro" },
  } as never);
  assert.equal(made.customer, "cus_a");
  await assert.rejects(
    () => reader.checkout.sessions.create({ mode: "subscription", customer: "cus_b" } as never),
    /customer mismatch/,
  );
});

async function postPro(state: MemState, accounts: (Acc | null | Error)[], hooks: MemHooks = {}) {
  let reads = 0;
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "pro" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => {
        const a = accounts[Math.min(reads++, accounts.length - 1)];
        if (a instanceof Error) throw a;
        return a;
      }) as never,
      reader: () => memReader(state, hooks),
      proPaymentInFlight: noUsdcInFlight,
    },
  );
  return { status: res.status, body: (await res.json()) as { error?: string; url?: string } };
}

test("カードの画面を作る間に USDC の期間が付いた → 画面を閉じて usdc_term_active", async () => {
  const state = freshState();
  const out = await postPro(state, [acc(), acc(usdcPaid)]);
  assert.equal(out.body.error, "usdc_term_active");
  assert.equal(out.body.url, undefined);
  assert.equal(state.createCalls, 1);
  assert.equal(openCount(state), 0);
});

test("作った画面が一覧にまだ出ない時も、期間が付いていれば閉じる", async () => {
  const state = freshState();
  const reader = memReader(state);
  const list = reader.checkout.sessions.list;
  let lists = 0;
  reader.checkout.sessions.list = async (p) => (++lists > 3 ? { data: [], has_more: false } : list(p));
  let reads = 0;
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "pro" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => (reads++ === 0 ? acc() : acc(usdcPaid))) as never,
      reader: () => reader,
      proPaymentInFlight: noUsdcInFlight,
    },
  );
  assert.notEqual(res.status, 200);
  assert.equal(state.createCalls, 1);
  assert.equal(openCount(state), 0);
});

test("渡す直前に口座が読めない・消えた → 画面を残さない", async () => {
  for (const last of [new Error("db down"), null]) {
    const state = freshState();
    const out = await postPro(state, [acc(), last]);
    assert.equal(out.body.url, undefined);
    assert.equal(state.createCalls, 1);
    assert.equal(openCount(state), 0);
  }
});

test("USDC の期間内にもう一度押す → 断る前に、前に渡した画面を閉じる", async () => {
  const state = freshState();
  state.sessions.push(openPage("cs_old"), openPage("cs_scale", "scale"));
  const out = await postPro(state, [acc(usdcPaid)]);
  assert.equal(out.body.error, "usdc_term_active");
  assert.equal(openCount(state), 0);
});

test("新しい customer の番号は、画面を作る前に残す。残せなければ画面を作らない", async () => {
  const run = async (save: () => Promise<void>) => {
    const state = freshState();
    let createdWhenSaved = -1;
    const p = openSubscriptionCheckout({
      reader: memReader(state), accountId: ACCOUNT_ID, email: "a@example.com", plan: "pro", customerId: null,
      onCustomerCreated: async (id) => {
        assert.equal(id, "cus_test");
        createdWhenSaved = state.createCalls;
        await save();
      },
    });
    return { state, p, at: () => createdWhenSaved };
  };
  const ok = await run(async () => {});
  assert.equal((await ok.p).ok, true);
  assert.equal(ok.at(), 0);
  const bad = await run(async () => {
    throw new Error("db down");
  });
  await assert.rejects(bad.p, /db down/);
  assert.equal(bad.state.createCalls, 0);
});

test("閉じるのに一度失敗しても、もう一度試して閉じる", async () => {
  const state = freshState();
  state.sessions.push(openPage("cs_a"));
  const reader = memReader(state);
  const expire = reader.checkout.sessions.expire;
  let calls = 0;
  reader.checkout.sessions.expire = async (id) => {
    if (++calls === 1) throw new Error("timeout");
    return expire(id);
  };
  assert.deepEqual(await closeOpenSubscriptionSessions(reader, "cus_test", null), { complete: false, completeIds: [], unreadable: false, closedOthers: true });
  assert.equal(openCount(state), 0);
});

async function logged(run: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines.join("\n");
}

test("最後まで閉じられない画面は、払い終わった画面と混ざっていても記録に残る", async () => {
  const state = freshState();
  state.sessions.push(openPage("cs_stuck"), openPage("cs_done"));
  const reader = memReader(state);
  reader.checkout.sessions.expire = async (id) => {
    if (id === "cs_done") state.sessions[1]!.status = "complete";
    throw new Error("no");
  };
  const out = await logged(() => closeOpenSubscriptionSessions(reader, "cus_test", null));
  assert.match(out, /billing_checkout_left_open/);
  assert.match(out, /cs_stuck/);
  assert.doesNotMatch(out, /cs_done/);
});

async function settledRow(nonce: string): Promise<{ fresh: NewAuthorization; header: string }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const signed = await signAuthorization({ nonce: `0x${nonce.repeat(32)}` as Hex, validAfter: nowSec - 60, validBefore: nowSec + 600 });
  const auth = (signed.payload.payload as { authorization: Parameters<typeof authHash>[0] }).authorization;
  return {
    header: headerFor(signed),
    fresh: {
      ...authorizationKey("eip155:8453", auth), authHash: authHash(auth), payTo: PRO_USDC_PAY_TO.toLowerCase(),
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", valueAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfter: signed.validAfter, validBefore: signed.validBefore, product: "pro_usdc", bindingKind: "account", bindingValue: ACCOUNT_ID,
    },
  };
}
const TX = `0x${"cd".repeat(32)}`;
const LEDGER = { rail: "x402", payer: null, route: "pro:usdc-30d", isOwnWallet: false } as const;

test("USDC の期間が付いたら、その口座の画面を閉じる。付かなければ閉じない", async () => {
  const base = createMemoryPaymentStore();
  const closed: string[] = [];
  const store = closingCheckoutsAfterGrant(base, async (id) => void closed.push(id));
  const a = await settledRow("a1");
  assert.equal(await store.fulfillProGrant(a.fresh, new Date().toISOString(), 30), null);
  assert.deepEqual(closed, []);
  await base.insertFirstSightSettled(a.fresh, { tx: TX, ledger: LEDGER });
  assert.equal((await store.fulfillProGrant(a.fresh, new Date().toISOString(), 30))?.extended, true);
  assert.deepEqual(closed, [ACCOUNT_ID]);
  assert.equal((await store.fulfillProGrant(a.fresh, new Date().toISOString(), 30))?.extended, false);
  assert.deepEqual(closed, [ACCOUNT_ID], "同じ支払いを読み直しただけでは閉じない");
  const b = await settledRow("b2");
  await base.insertFirstSightSettled(b.fresh, { tx: `0x${"ce".repeat(32)}`, ledger: LEDGER });
  assert.ok(await store.fulfillOutstandingProGrants(ACCOUNT_ID, new Date().toISOString(), 30));
  assert.equal(closed.length, 2);
});

test("付与の後の片付け: 画面を閉じる・Stripe が答えなくても待ち続けない・カードも払い終わっていたら記録する", async () => {
  const loadAccount = async () => ({ stripeCustomerId: "cus_test" });
  const state = freshState();
  state.sessions.push(openPage("cs_a"), openPage("cs_b"));
  await closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount, reader: () => memReader(state) });
  assert.equal(openCount(state), 0);

  const hung = memReader(freshState());
  hung.checkout.sessions.list = () => new Promise(() => {});
  let returned = false;
  const out = await logged(() =>
    Promise.race([
      closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount, reader: () => hung, timeoutMs: 20 }).then(() => void (returned = true)),
      new Promise((r) => setTimeout(r, 2_000)),
    ]),
  );
  assert.equal(returned, true, "Stripe が答えなくても戻る");
  assert.match(out, /billing_checkout_left_open/);

  const paid = freshState();
  paid.sessions.push(openPage("cs_paid"));
  const r = memReader(paid);
  r.checkout.sessions.expire = async () => {
    paid.sessions[0]!.status = "complete";
    throw new Error("complete");
  };
  assert.match(await logged(() => closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount, reader: () => r })), /billing_card_and_usdc/);
});

function keyedCtx(over: Partial<ProCoreDeps>) {
  const account =
    over.account ?? { id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null };
  return buildProCtx(new NextRequest("http://test.local/api/v1/billing/pro/usdc"), {
    store: createMemoryPaymentStore(),
    account,
    apiKeyId: "test-key",
    loadAccount: async (id) => ({ ...account, id }),
    expireStripeCheckouts: async () => {},
    stripeLivingCheck: async () => ({ blocked: false }),
    resolver: null,
    cdpConfigured: () => true,
    verifyPayment: async () => ({ isValid: true }),
    ...over,
  } as ProCoreDeps);
}

test("USDC の関所: complete に契約番号・一覧は空・retrieve active → 送らない", async () => {
  const state = freshState("cus_x");
  state.sessions.push({
    id: "cs_paid",
    url: null,
    status: "complete",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: "sub_1",
    metadata: { plan: "pro" },
  });
  state.subscriptions.push({ id: "sub_1", status: "active", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
  const reader = memReader(state);
  reader.subscriptions.list = async () => ({ data: [], has_more: false });
  const account = { id: ACCOUNT_ID, plan: "free" as const, stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null };
  const req = new NextRequest("http://test.local/api/v1/billing/pro/usdc");
  const block = await proStripeExpireAndGate(req, account, {
    expireStripeCheckouts: (customerId) => expireOpenSubscriptionCheckouts({ reader, customerId }),
    stripeLivingCheck: () => usdcBlockedByLivingStripeSubscription({ reader, customerId: state.customerId }),
  });
  assert.ok(block);
  assert.equal(block.status, 409);
  assert.equal(((await block.json()) as { charged?: unknown }).charged, false);
});

test("USDC の関所: complete に契約番号・retrieve 不可 → 503 charged unknown", async () => {
  const state = freshState("cus_x");
  state.sessions.push({
    id: "cs_paid",
    url: null,
    status: "complete",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: "sub_1",
    metadata: { plan: "pro" },
  });
  const reader = memReader(state);
  reader.subscriptions.list = async () => ({ data: [], has_more: false });
  reader.subscriptions.retrieve = async () => {
    throw new Error("down");
  };
  const account = { id: ACCOUNT_ID, plan: "free" as const, stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null };
  const req = new NextRequest("http://test.local/api/v1/billing/pro/usdc");
  const block = await proStripeExpireAndGate(req, account, {
    expireStripeCheckouts: (customerId) => expireOpenSubscriptionCheckouts({ reader, customerId }),
    stripeLivingCheck: () => usdcBlockedByLivingStripeSubscription({ reader, customerId: state.customerId }),
  });
  assert.ok(block);
  assert.equal(block.status, 503);
  assert.equal(((await block.json()) as { charged?: unknown }).charged, "unknown");
});

test("USDC の関所: complete の契約番号が canceled → 進める", async () => {
  const state = freshState();
  state.sessions.push({
    id: "cs_old",
    url: null,
    status: "complete",
    mode: "subscription",
    created: 1,
    customer: state.customerId,
    subscription: "sub_old",
    metadata: { plan: "pro" },
  });
  state.subscriptions.push({ id: "sub_old", status: "canceled", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
  const reader = memReader(state);
  reader.subscriptions.list = async () => ({ data: state.subscriptions, has_more: false });
  await expireOpenSubscriptionCheckouts({ reader, customerId: state.customerId });
});

test("プラン変更: 動いている USDC がある → 変えない", async () => {
  const state = freshState();
  let changes = 0;
  const store = createMemoryPaymentStore();
  const { fresh } = await settledRow("pc");
  await store.insertReceived(fresh);
  await store.claim(fresh, fresh.authHash, "tok");
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "scale" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "pro" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => acc({ plan: "pro", stripeSubscriptionId: "sub_live" })) as never,
      changePlan: async () => {
        changes++;
        return { subscriptionId: "sub_live" };
      },
      reader: () => memReader(state),
      proPaymentInFlight: (id) => store.proPaymentInFlight(id),
    },
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "usdc_payment_in_progress");
  assert.equal(changes, 0);
});

test("プラン変更: USDC を読めない → 変えない・開いた画面を残さない", async () => {
  const state = freshState("cus_x");
  state.sessions.push(openPage("cs_open", "pro", "cus_x"));
  let changes = 0;
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "scale" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "pro" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => acc({ plan: "pro", stripeSubscriptionId: "sub_live", stripeCustomerId: "cus_x" })) as never,
      changePlan: async () => {
        changes++;
        return { subscriptionId: "sub_live" };
      },
      reader: () => memReader(state),
      proPaymentInFlight: async () => { throw new Error("down"); },
    },
  );
  assert.equal(res.status, 503);
  assert.deepEqual([changes, openCount(state)], [0, 0]);
});

test("USDC の 402: 生きた契約があれば断り、開いた画面も閉じる。閉じ損ねは unreadable と同じ 503", async () => {
  for (const [fails, status] of [
    [false, 409],
    [true, 503],
  ] as const) {
    const closed: string[] = [];
    const res = await handleProUsdcUnsigned(
      keyedCtx({
        stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" }),
        expireStripeCheckouts: async (id) => {
          closed.push(id);
          if (fails) throw new StripeGuardUnreadableError();
        },
      }),
    );
    assert.equal(res.status, status);
    assert.deepEqual(closed, ["cus_x"]);
  }
});

test("USDC の署名: 生きた契約・払い終わった画面・読めない → settle は0回で、先に画面を閉じる", async () => {
  const cases = [
    { status: 409, expire: null, living: { blocked: true, kind: "stripe_pro_active" } },
    { status: 409, expire: new CheckoutAlreadyCompleteError(), living: { blocked: false } },
    { status: 503, expire: new StripeGuardUnreadableError(), living: { blocked: false } },
    { status: 503, expire: null, living: { blocked: true, kind: "unreadable" } },
  ] as const;
  for (const [i, c] of cases.entries()) {
    const { header } = await settledRow(`c${i}`);
    const order: string[] = [];
    const res = await handleProUsdcSigned(
      keyedCtx({
        expireStripeCheckouts: async () => {
          order.push("expire");
          if (c.expire) throw c.expire;
        },
        stripeLivingCheck: async () => c.living,
        settlePayment: async () => {
          order.push("settle");
          throw new Error("must not settle");
        },
      }),
      header,
    );
    assert.equal(res.status, c.status);
    const charged = c.status === 409 ? false : "unknown";
    assert.equal(((await res.json()) as { charged?: unknown }).charged, charged);
    assert.deepEqual(order, ["expire"]);
  }
});

test("USDC の新しい署名（鍵つき）: 先読みで断る間に received ができたら settle まで進む", async () => {
  const { header, fresh } = await settledRow("f1");
  const store = createMemoryPaymentStore();
  let settled = false;
  let stripeReads = 0;
  const res = await handleProUsdcSigned(
    keyedCtx({
      store,
      stripeLivingCheck: async () => {
        stripeReads++;
        if (stripeReads === 1) {
          await store.insertReceived(fresh);
          return { blocked: true, kind: "stripe_pro_active" };
        }
        return { blocked: false };
      },
      settlePayment: async () => {
        settled = true;
        return { kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453" } };
      },
    }),
    header,
  );
  const body = (await res.json()) as { charged?: unknown };
  assert.equal(settled, true);
  assert.equal(res.status, 200);
  assert.notEqual(body.charged, false, JSON.stringify(body));
});

test("uncharged: charged:false のとき pending の行があれば continueRow する", async () => {
  const store = createMemoryPaymentStore();
  const { fresh } = await settledRow("f4");
  await store.insertReceived(fresh);
  const tok = "uncharged-tok";
  await store.claim(fresh, fresh.authHash, tok);
  await store.finishPending(fresh, tok, "chain_lag");
  let continued = false;
  const res = NextResponse.json({ error: "stripe_subscription_active", charged: false }, { status: 409 });
  const out = await uncharged({
    store,
    key: fresh,
    response: res,
    jsonUnknown: () => NextResponse.json({ charged: "unknown" }, { status: 503 }),
    continueRow: async () => {
      continued = true;
      return NextResponse.json({ ok: true }, { status: 200 });
    },
  });
  assert.equal(continued, true);
  assert.equal(out.status, 200);
});

test("USDC の新しい署名（鍵つき）: 先読みの charged:false は pending の行があれば bare 409 にしない", async () => {
  const { header, fresh } = await settledRow("f3");
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  const tok = "tok-pend";
  await store.claim(fresh, fresh.authHash, tok);
  await store.finishPending(fresh, tok, "chain_lag");
  const res = await handleProUsdcSigned(
    keyedCtx({
      store,
      stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" }),
    }),
    header,
  );
  const body = (await res.json()) as { error?: string; charged?: unknown };
  assert.notEqual(body.charged, false, JSON.stringify(body));
  assert.notEqual(body.error, "stripe_subscription_active", JSON.stringify(body));
  assert.ok(res.status !== 409 || body.charged === "unknown", JSON.stringify(body));
});

test("USDC の新しい署名（鍵なし）: 先読みの charged:false は pending の行があれば bare 409 にしない", async () => {
  const { header, fresh } = await settledRow("f7");
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  const tok = "tok-pend-k";
  await store.claim(fresh, fresh.authHash, tok);
  await store.finishPending(fresh, tok, "chain_lag");
  const res = await handleProKeyless(
    new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": header } }),
    {
      store,
      directory: {
        accountIdForPayer: async () => ACCOUNT_ID,
        ensure: async () => ({ accountId: ACCOUNT_ID }),
        hasPaid: async () => true,
        issueFirstKey: async () => null,
        replaceKey: async () => null,
        claimRecovery: async () => true,
      },
      cdpConfigured: () => true,
      verifyPayment: async () => ({ isValid: true }),
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" }),
      expireStripeCheckouts: async () => {},
      settlePayment: async () => {
        throw new Error("must not settle");
      },
      isOwnWallet: async () => false,
    },
  );
  const body = (await res.json()) as { error?: string; charged?: unknown };
  assert.notEqual(body.charged, false, JSON.stringify(body));
  assert.notEqual(body.error, "stripe_subscription_active", JSON.stringify(body));
  assert.ok(res.status !== 409 || body.charged === "unknown", JSON.stringify(body));
});

test("USDC の新しい署名（鍵なし）: 先読みで断る間に received ができたら settle まで進む", async () => {
  const { header, fresh } = await settledRow("f2");
  const store = createMemoryPaymentStore();
  let settled = false;
  let stripeReads = 0;
  const res = await handleProKeyless(
    new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": header } }),
    {
      store,
      directory: {
        accountIdForPayer: async () => ACCOUNT_ID,
        ensure: async () => ({ accountId: ACCOUNT_ID }),
        hasPaid: async () => true,
        issueFirstKey: async () => null,
        replaceKey: async () => null,
        claimRecovery: async () => true,
      },
      cdpConfigured: () => true,
      verifyPayment: async () => ({ isValid: true }),
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      stripeLivingCheck: async () => {
        stripeReads++;
        if (stripeReads === 1) {
          await store.insertReceived(fresh);
          return { blocked: true, kind: "stripe_pro_active" };
        }
        return { blocked: false };
      },
      expireStripeCheckouts: async () => {},
      settlePayment: async () => {
        settled = true;
        return { kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453" } };
      },
      isOwnWallet: async () => false,
    },
  );
  const body = (await res.json()) as { charged?: unknown };
  assert.equal(settled, true);
  assert.equal(res.status, 200);
  assert.notEqual(body.charged, false, JSON.stringify(body));
});

test("同じ署名の2つの要求: Stripe を読む間にもう一方が払い終えた → 「課金していない」と言わず、その結果を返す", async () => {
  const { header, fresh } = await settledRow("d4");
  const store = createMemoryPaymentStore();
  const settle = async () => {
    await store.insertFirstSightSettled(fresh, { tx: TX, ledger: LEDGER });
    return { blocked: true, kind: "stripe_pro_active" } as const;
  };
  const keyed = await handleProUsdcSigned(keyedCtx({ store, stripeLivingCheck: settle }), header);
  assert.equal(keyed.status, 200, await keyed.clone().text());
  assert.notEqual(((await keyed.json()) as { charged?: unknown }).charged, false);

  const two = await settledRow("e5");
  const keylessStore = createMemoryPaymentStore();
  const res = await handleProKeyless(
    new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": two.header } }),
    {
      store: keylessStore,
      directory: {
        accountIdForPayer: async () => ACCOUNT_ID, ensure: async () => ({ accountId: ACCOUNT_ID }), hasPaid: async () => true,
        issueFirstKey: async () => null, replaceKey: async () => null, claimRecovery: async () => true,
      },
      cdpConfigured: () => true,
      verifyPayment: async () => ({ isValid: true }),
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      stripeLivingCheck: async () => {
        await keylessStore.insertFirstSightSettled(two.fresh, { tx: TX, ledger: LEDGER });
        return { blocked: true, kind: "stripe_pro_active" };
      },
      expireStripeCheckouts: async () => {},
    },
  );
  assert.notEqual(((await res.json()) as { charged?: unknown }).charged, false);
  assert.equal(res.status, 200);
});

test("checkout の route の POST は、差し込み口なしの本番の道で、よそのサイトからの要求を断る", async () => {
  const { POST } = await import("@/app/api/billing/checkout/route");
  const before = process.env.APP_ENV;
  process.env.APP_ENV = "test"; // 開発機では送り元を見ない決まりなので、この1回だけ外す
  const res = await POST(
    new NextRequest("http://localhost/api/billing/checkout", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ plan: "pro" }),
    }),
  ).finally(() => {
    if (before === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = before;
  });
  assert.equal(res.status, 403);
});

test("見回り: 候補が上限に届いたら、読めない残りがあると記録する", async () => {
  const { PRO_OPEN_SWEEP_MAX_CANDIDATES } = await import("@/lib/billing/pro-open-sweep");
  const base = createMemoryPaymentStore();
  const run = (n: number) =>
    logged(() =>
      sweepProOpenRows({
        store: { ...base, listProRowsToResolve: async () => new Array(n).fill({ network: "x", payer: "y", nonce: "z" }) as never },
        resolver: { resolve: async () => ({ kind: "unknown" }) } as never,
        ledgerFor: async () => LEDGER,
        maxRows: 1,
      }),
    );
  assert.match(await run(PRO_OPEN_SWEEP_MAX_CANDIDATES), /billing_pro_open_rows_over_cap/);
  assert.doesNotMatch(await run(PRO_OPEN_SWEEP_MAX_CANDIDATES - 1), /over_cap/);
});

// ---- 6回目: 払い終わった画面・生きた契約と USDC の重なり・残りの表の行 ----
const priced = (id: string, status: string, price = "price_pro_test", created = 1): GuardSubscription => ({
  id, status, created, items: { data: [{ price: { id: price } }] },
});
const donePage = (id: string, customer = "cus_test"): GuardCheckoutSession => ({
  ...openPage(id, "pro", customer),
  status: "complete",
  url: null,
});

test("USDC の署名: 払い終わった画面があり契約がまだ一覧に無い → 本物の片付けでも settle は0回", async () => {
  const state = freshState("cus_x");
  state.sessions.push(donePage("cs_paid", "cus_x"), openPage("cs_other", "pro", "cus_x"));
  const { header } = await settledRow("f1");
  let settled = 0;
  const res = await handleProUsdcSigned(
    keyedCtx({
      expireStripeCheckouts: (customerId) => expireOpenSubscriptionCheckouts({ reader: memReader(state), customerId }),
      stripeLivingCheck: () => usdcBlockedByLivingStripeSubscription({ reader: memReader(state), customerId: "cus_x" }),
      settlePayment: async () => {
        settled++;
        throw new Error("must not settle");
      },
    }),
    header,
  );
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as { charged?: unknown }).charged, false);
  assert.equal(settled, 0);
  assert.equal(openCount(state), 0);
});

test("付与の後: 払い終わった画面か生きた契約があれば、番号つきで billing_card_and_usdc。どちらも無ければ出さない", async () => {
  const run = (state: MemState) =>
    logged(() => closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount: async () => ({ stripeCustomerId: "cus_test" }), reader: () => memReader(state) }));
  const waiting = freshState();
  waiting.sessions.push(donePage("cs_paid"));
  assert.match(await run(waiting), /billing_card_and_usdc.*cus_test.*cs_paid/s);
  const living = freshState();
  living.subscriptions.push(priced("sub_live", "active"));
  assert.match(await run(living), /billing_card_and_usdc.*cus_test.*sub_live/s);
  const old = freshState();
  old.sessions.push({ ...donePage("cs_old"), subscription: "sub_old" });
  old.subscriptions.push(priced("sub_old", "canceled"));
  assert.equal(await run(old), "");
});

test("付与の後: 画面が閉じられなくても、生きた契約は見て両方を記録する", async () => {
  const state = freshState();
  state.sessions.push(openPage("cs_stuck"));
  state.subscriptions.push(priced("sub_live", "active"));
  const reader = memReader(state);
  reader.checkout.sessions.expire = async () => {
    throw new Error("no");
  };
  const out = await logged(() => closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount: async () => ({ stripeCustomerId: "cus_test" }), reader: () => reader }));
  assert.match(out, /billing_checkout_left_open/);
  assert.match(out, /billing_card_and_usdc/);
});

test("付与の後: 時間切れの後に二重の支払いが分かっても、記録に残る", async () => {
  const state = freshState();
  state.sessions.push(donePage("cs_late"));
  const reader = memReader(state);
  const list = reader.checkout.sessions.list;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  reader.checkout.sessions.list = async (p) => (await gate, list(p));
  const out = await logged(async () => {
    const closing = closeCheckoutsOfAccount(ACCOUNT_ID, { loadAccount: async () => ({ stripeCustomerId: "cus_test" }), reader: () => reader, timeoutMs: 10 });
    await Promise.race([closing, new Promise((r) => setTimeout(r, 1_000))]);
    release();
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.match(out, /billing_checkout_left_open.*close_timeout/s);
  assert.match(out, /billing_card_and_usdc.*cs_late/s);
});

for (const status of ["past_due", "unpaid", "incomplete", "paused"]) {
  test(`${status} の契約があれば画面を作らず 409。プランは ${status === "past_due" ? "保ち" : "free で"}番号は残す`, async () => {
    const state = freshState();
    state.subscriptions.push(priced("sub_s", status));
    for (const storedSubscriptionId of [null, "sub_s"]) {
      const r = await openSubscriptionCheckout({ reader: memReader(state), accountId: ACCOUNT_ID, email: "a@example.com", plan: "pro", customerId: "cus_test", storedSubscriptionId });
      assert.equal(!r.ok && r.error, "update_payment_method");
    }
    assert.equal(state.createCalls, 0);
    const b = resolveAccountBillingFromStripeList({ account: acc({ stripeSubscriptionId: "sub_s" }), subscriptions: state.subscriptions, now: new Date() });
    assert.deepEqual(b, { plan: status === "past_due" ? "pro" : "free", stripeSubscriptionId: "sub_s" });
    assert.equal((await usdcBlockedByLivingStripeSubscription({ reader: memReader(state), customerId: "cus_test" })).blocked, true);
  });
}

test("webhook の決め方: 死んだ番号は新しい契約に載せ替え、Scale が終わり USDC が残れば pro、2本なら古い番号と警報", () => {
  const now = new Date();
  const of = (account: Partial<Acc>, subscriptions: GuardSubscription[]) =>
    resolveAccountBillingFromStripeList({ account: acc(account), subscriptions, now });
  assert.deepEqual(of({ stripeSubscriptionId: "sub_dead" }, [priced("sub_new", "active")]), { plan: "pro", stripeSubscriptionId: "sub_new" });
  assert.deepEqual(of({ plan: "scale", stripeSubscriptionId: "sub_s", proUntil: usdcPaid.proUntil }, [priced("sub_s", "canceled", "price_scale_test")]), {
    plan: "pro",
    stripeSubscriptionId: null,
  });
  assert.deepEqual(of({ plan: "scale", stripeSubscriptionId: "sub_a" }, [priced("sub_b", "active"), priced("sub_a", "active", "price_scale_test", 2)]), {
    plan: "scale",
    stripeSubscriptionId: "sub_a",
    alertTwoSubscriptions: true,
  });
});

test("webhook の決め方: 払われている契約の価格が読めなければ決めない。前の価格として登録すれば読める", () => {
  const of = (status: string) =>
    resolveAccountBillingFromStripeList({ account: acc({ plan: "pro", stripeSubscriptionId: "sub_old" }), subscriptions: [priced("sub_old", status, "price_old")], now: new Date() });
  for (const status of ["active", "trialing", "past_due"]) assert.throws(() => of(status), UnknownStripePriceError, status);
  assert.deepEqual(of("unpaid"), { plan: "free", stripeSubscriptionId: "sub_old" });
  const saved = [process.env.STRIPE_PRICE_PRO_PREVIOUS, process.env.STRIPE_PRICE_SCALE_PREVIOUS];
  try {
    process.env.STRIPE_PRICE_PRO_PREVIOUS = "price_older, price_old";
    assert.equal(of("active").plan, "pro");
    delete process.env.STRIPE_PRICE_PRO_PREVIOUS;
    process.env.STRIPE_PRICE_SCALE_PREVIOUS = "price_old";
    assert.equal(of("active").plan, "scale");
  } finally {
    for (const [i, name] of ["STRIPE_PRICE_PRO_PREVIOUS", "STRIPE_PRICE_SCALE_PREVIOUS"].entries()) {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    }
  }
});

test("2タブ同時・違うプラン → 開いた画面は0か1、開いていない URL は返さず、負けた側は checkout_changed_try_again", async () => {
  const state = freshState();
  let arrived = 0;
  let release: () => void = () => {};
  const both = new Promise<void>((r) => (release = r));
  const reader = memReader(state, {
    beforeCreate: async () => {
      if (++arrived === 2) release();
      await both;
    },
  });
  const press = (plan: "pro" | "scale") =>
    openSubscriptionCheckout({ reader, accountId: ACCOUNT_ID, email: "a@example.com", plan, customerId: "cus_test" });
  const results = await Promise.all([press("pro"), press("scale")]);
  assert.equal(state.createCalls, 2);
  assert.ok(openCount(state) <= 1);
  const open = state.sessions.filter((s) => s.status === "open").map((s) => s.url);
  for (const r of results) {
    if (r.ok) assert.ok(open.includes(r.url));
    else {
      assert.equal(r.error, "checkout_changed_try_again");
      assert.match("detail" in r ? r.detail : "", /Press the button again/);
    }
  }
  assert.ok(results.some((r) => !r.ok));
});

test("プラン変更の成功: 開いた画面を0枚にしてから変え、updated を返す", async () => {
  const state = freshState();
  state.sessions.push(openPage("cs_open"));
  let openAtChange = -1;
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "scale" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "pro" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => acc({ plan: "pro", stripeSubscriptionId: "sub_live" })) as never,
      changePlan: async () => {
        openAtChange = openCount(state);
        return { subscriptionId: "sub_live" };
      },
      reader: () => memReader(state),
      proPaymentInFlight: noUsdcInFlight,
    },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { updated: true });
  assert.equal(openAtChange, 0);
});

test("見回り: 払われたのに付いていない行は、何時の回でも先に付与される", async () => {
  for (let hour = 0; hour < 5; hour++) {
    const store = createMemoryPaymentStore();
    const paid = await settledRow(`${hour}7`);
    await store.insertFirstSightSettled(paid.fresh, { tx: TX, ledger: LEDGER });
    const stuck = { network: "x", payer: "y", nonce: "z" };
    const out = await logged(async () => {
      const r = await sweepProOpenRows({
        store: { ...store, listProRowsToResolve: async () => new Array(10).fill(stuck) as never },
        resolver: { resolve: async () => ({ kind: "unknown" }) } as never,
        ledgerFor: async () => LEDGER,
        now: () => Date.now() + hour * 3_600_000,
        maxRows: 2,
      });
      assert.equal(r.granted, 1);
    });
    assert.doesNotMatch(out, /over_cap/);
  }
});

test("checkout の route は、試験した handleBillingCheckout をそのまま呼ぶ", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync("src/app/api/billing/checkout/route.ts", "utf8");
  assert.match(route, /return handleBillingCheckout\(request/);
});

test("作った後: 別の画面の払い終わりを一度でも見たら、次の一覧で契約番号が付いていても画面を返さない", async () => {
  for (const firstSeen of ["complete", "open"] as const) {
    const state = freshState();
    // 先に読んだ一覧の中身は変わらないので、書き換えずに差し替える。
    const become = (over: Partial<GuardCheckoutSession>) => {
      state.sessions = state.sessions.map((s) => (s.id === "cs_other" ? { ...s, ...over } : s));
    };
    let lists = 0;
    const reader = memReader(state, {
      beforeCreate: () => void state.sessions.push(openPage("cs_other", "scale")),
      // 作った後の契約一覧（2回目）には、まだ契約が出ていない。その直後に契約番号が付く。
      afterListSubscriptions: (call) => {
        lists = call;
        if (call === 2) {
          become({ status: "complete", url: null, subscription: "sub_x" });
          state.subscriptions.push({ id: "sub_x", status: "active", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
        }
      },
      afterListSessions: () => {
        if (state.createCalls === 1 && lists === 1 && firstSeen === "complete") become({ status: "complete", url: null });
      },
    });
    const r = await openSubscriptionCheckout({ reader, accountId: ACCOUNT_ID, email: "a@example.com", plan: "pro", customerId: "cus_test" });
    assert.equal(!r.ok && r.error, "subscription_payment_pending", firstSeen);
    assert.equal(openCount(state), 0);
  }
});

test("作った後: 一覧で一度見えた別の画面は、次の一覧が読めなくなっても閉じる", async () => {
  const state = freshState();
  const reader = memReader(state, {
    beforeCreate: () => void state.sessions.push(openPage("cs_other", "scale")),
    // 作った後の画面の一覧は読めて cs_other が見える。その後の契約の一覧と、片付けの一覧は読めない。
    afterListSubscriptions: (call) => {
      if (call === 2) throw new Error("stripe down");
    },
    afterListSessions: () => {
      if (state.createCalls === 1 && ++listsAfterCreate > 1) throw new Error("stripe down");
    },
  });
  let listsAfterCreate = 0;
  await assert.rejects(
    openSubscriptionCheckout({ reader, accountId: ACCOUNT_ID, email: "a@example.com", plan: "pro", customerId: "cus_test" }),
    StripeGuardUnreadableError,
  );
  assert.equal(state.createCalls, 1);
  assert.equal(openCount(state), 0);
});

/** 行のある署名の送り直し。settle に入る道の全部で、カード側を先に読む（2026-12-26 独立点検 高1）。 */
type StoredAs = "received" | "released" | "settling_never_sent";
async function storeWithRow(as: StoredAs, fresh: NewAuthorization) {
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  if (as === "released") {
    await store.claim(fresh, fresh.authHash, "tok");
    await store.finishReleased(fresh, "tok", "insufficient_funds");
  }
  if (as !== "settling_never_sent") return store;
  // リースを取った要求が、送る前に落ちた行。時計を進めずに「リース切れ・送った回数0」を見せる。
  let taken = false;
  return {
    ...store,
    get: async (key: Parameters<typeof store.get>[0]) => {
      const row = await store.get(key);
      return row && !taken ? { ...row, state: "settling" as const, leaseActive: false, settleCalls: 0 } : row;
    },
    claim: async (...args: Parameters<typeof store.claim>) => {
      taken = true;
      return store.claim(...args);
    },
  };
}

type CardSide = { name: string; state: () => MemState; unreadable?: true; status: number; error?: string; settles: number };
const CARD_SIDES: CardSide[] = [
  { name: "払い終わった画面", state: () => ({ ...freshState("cus_x"), sessions: [donePage("cs_paid", "cus_x")] }), status: 409, error: "stripe_subscription_active", settles: 0 },
  {
    name: "生きた契約",
    state: () => ({ ...freshState("cus_x"), subscriptions: [{ id: "sub_live", status: "active", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } }] }),
    status: 409, error: "stripe_subscription_active", settles: 0,
  },
  { name: "Stripe が読めない", state: () => freshState("cus_x"), unreadable: true, status: 503, error: "stripe_unreadable", settles: 0 },
  { name: "開いた画面だけ", state: () => ({ ...freshState("cus_x"), sessions: [openPage("cs_open", "pro", "cus_x")] }), status: 200, settles: 1 },
  { name: "何も無い", state: () => freshState("cus_x"), status: 200, settles: 1 },
];

function resend(kind: "keyed" | "keyless", header: string, store: unknown, side: CardSide, state: MemState, over: object = {}) {
  const calls = { settle: 0, openAtSettle: -1 };
  const reader = memReader(state);
  const deps = {
    store,
    expireStripeCheckouts: async (customerId: string) => {
      if (side.unreadable) throw new StripeGuardUnreadableError();
      await expireOpenSubscriptionCheckouts({ reader, customerId });
    },
    stripeLivingCheck: () => usdcBlockedByLivingStripeSubscription({ reader, customerId: state.customerId }),
    settlePayment: async () => {
      calls.settle++;
      calls.openAtSettle = openCount(state);
      return { kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453" } };
    },
    ownWalletContext: null,
    ...over,
  };
  const res =
    kind === "keyed"
      ? handleProUsdcSigned(keyedCtx(deps as unknown as Partial<ProCoreDeps>), header)
      : handleProKeyless(new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": header } }), {
          directory: {
            accountIdForPayer: async () => ACCOUNT_ID, ensure: async () => ({ accountId: ACCOUNT_ID }), hasPaid: async () => true,
            issueFirstKey: async () => null, replaceKey: async () => null, claimRecovery: async () => true,
          },
          cdpConfigured: () => true,
          verifyPayment: async () => ({ isValid: true }),
          loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
          isOwnWallet: async () => false,
          ...deps,
        } as unknown as ProKeylessDeps);
  return res.then((r) => ({ res: r, calls }));
}

for (const kind of ["keyed", "keyless"] as const) {
  test(`送り直し（${kind}）: どの状態の行からでも、settle の前にカード側を読む`, async () => {
    let n = 0x20;
    for (const as of ["received", "released", "settling_never_sent"] as const) {
      for (const side of CARD_SIDES) {
        const where = `${kind} / ${as} / ${side.name}`;
        const { header, fresh } = await settledRow((n++).toString(16));
        const row = { ...fresh, apiKeyId: null };
        const store = await storeWithRow(as, row as NewAuthorization);
        const state = side.state();
        const { res, calls } = await resend(kind, header, store, side, state);
        const body = (await res.json()) as { error?: string; charged?: unknown };
        assert.equal(calls.settle, side.settles, `${where}: settle`);
        assert.equal(res.status, side.status, `${where}: ${JSON.stringify(body)}`);
        if (side.settles === 0) {
          assert.equal(body.error, side.error, where);
          const expectCharged = side.status === 409 ? false : "unknown";
          assert.equal(body.charged, expectCharged, where);
          assert.equal((await store.get(row as NewAuthorization))?.state, "released", where);
        } else {
          assert.notEqual(body.charged, false, where);
          assert.equal(calls.openAtSettle, 0, `${where}: 開いた画面を閉じてから送る`);
        }
      }
    }
  });

  test(`送り直し（${kind}）: カード側を読む間に別の要求が払い終えたら、断らずにその結果を返す`, async () => {
    const { header, fresh } = await settledRow(kind === "keyed" ? "61" : "62");
    const row = { ...fresh, apiKeyId: null } as NewAuthorization;
    const inner = await storeWithRow("received", row);
    let leaseToken = "";
    const store = {
      ...inner,
      claim: async (...args: Parameters<typeof inner.claim>) => {
        const out = await inner.claim(...args);
        leaseToken = String(args[2]);
        return out;
      },
    };
    const side = CARD_SIDES[1];
    const { res, calls } = await resend(kind, header, store, side, side.state(), {
      stripeLivingCheck: async () => {
        if (leaseToken) {
          await inner.markSending(row, leaseToken);
          await inner.finishSettled(row, leaseToken, { tx: TX, paymentResponse: "e30=", ledger: LEDGER });
        }
        return { blocked: true, kind: "stripe_pro_active" };
      },
    });
    const body = (await res.json()) as { tx?: string; charged?: unknown };
    assert.equal(res.status, 200);
    assert.equal(body.tx, TX);
    assert.notEqual(body.charged, false, JSON.stringify(body));
    assert.equal(calls.settle, 0);
  });

  test(`送り直し（${kind}）: カード側を読むのに時間がかかり過ぎたら送らない。同じ署名はまた送れる`, async () => {
    const { header, fresh } = await settledRow(kind === "keyed" ? "63" : "64");
    const store = await storeWithRow("received", { ...fresh, apiKeyId: null } as NewAuthorization);
    let late = 0;
    const clock = () => Date.now() + late;
    const slow = {
      clockMs: clock, nowMs: clock,
      stripeLivingCheck: async () => {
        late = 60_000;
        return { blocked: false };
      },
    };
    const side = CARD_SIDES[4];
    const first = await resend(kind, header, store, side, side.state(), slow);
    assert.equal(first.res.status, 503);
    assert.equal(((await first.res.json()) as { charged?: unknown }).charged, "unknown");
    assert.equal(first.calls.settle, 0);
    const again = await resend(kind, header, store, side, side.state());
    const againBody = (await again.res.json()) as { charged?: unknown };
    assert.equal(again.res.status, 200);
    assert.notEqual(againBody.charged, false, JSON.stringify(againBody));
    assert.equal(again.calls.settle, 1);
  });
}

test("送り直し: 手で付けた Pro と Scale は、鍵つきと鍵なしで画面を閉じて 409 charged:false。行は settling のままにしない", async () => {
  for (const kind of ["keyed", "keyless"] as const) {
    for (const [plan, nonce] of [
      ["pro", kind === "keyed" ? "65" : "69"],
      ["scale", kind === "keyed" ? "66" : "6a"],
    ] as const) {
      const where = `${kind} / ${plan}`;
      const { header, fresh } = await settledRow(nonce);
      const row = (kind === "keyless" ? { ...fresh, apiKeyId: null } : fresh) as NewAuthorization;
      const store = await storeWithRow("received", row);
      const state = freshState("cus_x");
      state.sessions.push(openPage("cs_open", "pro", "cus_x"));
      const account = { id: ACCOUNT_ID, plan, stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null };
      const { res, calls } = await resend(kind, header, store, CARD_SIDES[4]!, state, {
        account,
        loadAccount: async () => account,
      });
      const body = (await res.json()) as { error?: string; charged?: unknown };
      assert.equal(res.status, 409, where);
      assert.equal(body.error, "already_on_plan", where);
      assert.equal(body.charged, false, where);
      assert.equal(calls.settle, 0, where);
      assert.equal(openCount(state), 0, where);
      const after = (await store.get(row))?.state;
      assert.ok(after === "released" || after === "received", `${where} ${after}`);
    }
  }
});

test("最初の要求: 手で付けた Pro と Scale は、署名の有無と鍵の有無によらず、開いた画面を先に閉じてから断る", async () => {
  const outcomes = [
    { name: "閉じられた", status: 409, error: "already_on_plan", charged: false, open: 0 },
    { name: "払い終わっていた", status: 409, error: "stripe_subscription_active", charged: false, open: null },
    { name: "読めない", status: 503, error: "stripe_unreadable", charged: "unknown", open: 1 },
  ] as const;
  let n = 0x70;
  for (const way of ["unsigned", "keyed", "keyless"] as const) {
    for (const plan of ["pro", "scale"] as const) {
      for (const want of outcomes) {
        const where = `${way} / ${plan} / ${want.name}`;
        const state = freshState("cus_x");
        state.sessions.push(openPage("cs_open", "pro", "cus_x"));
        const account = { id: ACCOUNT_ID, plan, stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null };
        let settles = 0;
        let expires = 0;
        const reader = memReader(state);
        const over = {
          account,
          loadAccount: async () => account,
          expireStripeCheckouts: async (customerId: string) => {
            expires++;
            if (want.name === "払い終わっていた") throw new CheckoutAlreadyCompleteError();
            if (want.name === "読めない") throw new StripeGuardUnreadableError();
            await expireOpenSubscriptionCheckouts({ reader, customerId });
          },
          settlePayment: async () => {
            settles++;
            throw new Error("must not settle");
          },
        };
        const { header } = await settledRow((n++).toString(16));
        const res =
          way === "unsigned"
            ? await handleProUsdcUnsigned(keyedCtx(over as unknown as Partial<ProCoreDeps>))
            : (await resend(way, header, createMemoryPaymentStore(), CARD_SIDES[4]!, state, over)).res;
        const body = (await res.json()) as { error?: string; charged?: unknown };
        assert.deepEqual([res.status, body.error, body.charged], [want.status, want.error, want.charged], where);
        assert.equal(settles, 0, where);
        assert.equal(expires, 1, where);
        if (want.open !== null) assert.equal(openCount(state), want.open, where);
      }
    }
  }
});

for (const kind of ["keyed", "keyless"] as const) {
  test(`送り直し（${kind}）: カード側を読む手段が渡されていなければ、読めない時と同じく引かない`, async () => {
    const side = CARD_SIDES[4];
    const missing = kind === "keyed" ? ["stripeLivingCheck"] : ["stripeLivingCheck", "loadAccount"];
    for (const [i, name] of missing.entries()) {
      const { header, fresh } = await settledRow((kind === "keyed" ? 0x70 : 0x72 + i).toString(16));
      const store = await storeWithRow("received", { ...fresh, apiKeyId: null } as NewAuthorization);
      const { res, calls } = await resend(kind, header, store, side, side.state(), { [name]: undefined });
      assert.equal(res.status, 503, name);
      assert.equal(((await res.json()) as { charged?: unknown }).charged, "unknown", name);
      assert.equal(calls.settle, 0, name);
    }
  });

  test(`送り直し（${kind}）: 読む間に別の要求が送ってから落ちた行には「課金していない」と言わず、もう一度送らない`, async () => {
    const { header, fresh } = await settledRow(kind === "keyed" ? "75" : "76");
    const inner = await storeWithRow("received", { ...fresh, apiKeyId: null } as NewAuthorization);
    // もう一方の要求が送った直後に落ち、リースも切れた行（settling・送った回数1）。着いたかはまだ分からない。
    let sentElsewhere = false;
    const store = {
      ...inner,
      get: async (key: Parameters<typeof inner.get>[0]) => {
        const row = await inner.get(key);
        return row && sentElsewhere ? { ...row, state: "settling" as const, leaseActive: false, settleCalls: 1 } : row;
      },
    };
    const side = CARD_SIDES[1];
    const { res, calls } = await resend(kind, header, store, side, side.state(), {
      stripeLivingCheck: async () => {
        sentElsewhere = true;
        return { blocked: true, kind: "stripe_pro_active" };
      },
    });
    const body = (await res.json()) as { error?: string; charged?: unknown };
    assert.equal(body.charged, "unknown", JSON.stringify(body));
    assert.notEqual(body.error, "stripe_subscription_active");
    assert.equal(calls.settle, 0);
  });
}

test("送り直し（鍵なし）: 口座が読めない時は引かない", async () => {
  const { header, fresh } = await settledRow("67");
  const store = await storeWithRow("received", { ...fresh, apiKeyId: null } as NewAuthorization);
  const side = CARD_SIDES[4];
  const { res, calls } = await resend("keyless", header, store, side, side.state(), { loadAccount: async () => null });
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { charged?: unknown }).charged, "unknown");
  assert.equal(calls.settle, 0);
});

test("settlePayment を呼ぶのは Pro の claimAndSettle だけで、その前に必ず関所と markSending がある", () => {
  const files = execFileSync("git", ["ls-files", "src/lib/billing", "src/app/api/cron", "src/app/api/billing"], { encoding: "utf8" })
    .trim().split("\n").filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 20, "読む対象がある");
  const callers = files.filter((f) => /settlePayment\s*\)\s*\(|(?<![\w.?])settlePayment\s*\(/.test(readFileSync(f, "utf8")));
  // 売り手枠は別の台帳と別の関所を持つ（この直しの範囲の外）。
  assert.deepEqual(callers.filter((f) => !f.includes("seller-plan")).sort(), ["src/lib/billing/pro-keyless-core.ts", "src/lib/billing/pro-usdc-core.ts"]);
  for (const f of ["src/lib/billing/pro-keyless-core.ts", "src/lib/billing/pro-usdc-core.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.equal(src.split("?? settlePayment)(").length, 2, `${f}: 送る所は1か所`);
    const body = src.slice(src.indexOf("async function claimAndSettle("), src.indexOf("?? settlePayment)("));
    const at = ["store.claim(", "yieldToRivalPayment(", "openSendGate(", "if (gateBlock) return", ".markSending("].map((s) => body.indexOf(s));
    assert.ok(at.every((n, k) => n > 0 && (k === 0 || n > at[k - 1]!)), `${f}: 順番 ${at.join(",")}`);
  }
});

test("charged:false を書く所は、行を読み直す道か、理由の決まった例外だけ", () => {
  // 増えたら、答える直前に行を読み直しているかを確かめてから、この数を変える。
  const count = (f: string) => readFileSync(f, "utf8").split(/charged: false/).length - 1;
  // keyed: previous_authorization_live 2・another_payment_in_progress・attachChargedFalse・new_signature_charged（別の欄）。
  assert.equal(count("src/lib/billing/pro-usdc-core.ts"), 5);
  // keyless: attachChargedFalse・authorization_conflict。
  assert.equal(count("src/lib/billing/pro-keyless-core.ts"), 2);
  assert.equal(count("src/lib/billing/pro-send-gate.ts"), 0);
});

test("条件 C: 一時的な拒否は charged:unknown・耐久する拒否だけ charged:false", async () => {
  const { fresh } = await settledRow("0c");
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  await store.claim(fresh, fresh.authHash, "t-c");
  const order: string[] = [];
  const watched = {
    ...store,
    finishReleased: async (key: NewAuthorization, token: string, reason: string) => {
      order.push(`release:${reason}`);
      return store.finishReleased(key, token, reason);
    },
  };
  const gateBlock = await openSendGate({
    request: new NextRequest("http://test.local/api/v1/billing/pro/usdc"),
    store: watched,
    key: fresh,
    token: "t-c",
    accountId: ACCOUNT_ID,
    started: Date.now(),
    now: Date.now,
    readers: {
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      expireStripeCheckouts: async () => {
        throw new StripeGuardUnreadableError();
      },
      stripeLivingCheck: async () => ({ blocked: false }),
    },
    json: (body, status, headers) => {
      order.push("json");
      return NextResponse.json(body, { status, headers });
    },
    attachChargedFalse: async (res) => res as NextResponse,
    answerRow: async () => NextResponse.json({ error: "row" }, { status: 409 }),
  });
  assert.ok(gateBlock);
  const body = (await gateBlock.json()) as { charged?: unknown };
  assert.equal(body.charged, "unknown");
  assert.equal(order[0]?.startsWith("release:"), true, order.join(","));
  assert.ok(order.indexOf("json") > 0);
  assert.equal((await store.get(fresh))?.state, "released");
  assert.notEqual(await store.claim(fresh, fresh.authHash, "again"), null);
});

test("条件 C: 続く拒否は finishReleased の後にだけ答え、行は released", async () => {
  const { fresh } = await settledRow("0f");
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  await store.claim(fresh, fresh.authHash, "t-d");
  const order: string[] = [];
  const watched = {
    ...store,
    finishReleased: async (key: NewAuthorization, token: string, reason: string) => {
      order.push(`release:${reason}`);
      return store.finishReleased(key, token, reason);
    },
  };
  const gateBlock = await openSendGate({
    request: new NextRequest("http://test.local/api/v1/billing/pro/usdc"),
    store: watched,
    key: fresh,
    token: "t-d",
    accountId: ACCOUNT_ID,
    started: Date.now(),
    now: Date.now,
    readers: {
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      expireStripeCheckouts: async () => {},
      stripeLivingCheck: async () => ({ blocked: true, kind: "stripe_pro_active" as const }),
    },
    json: (body, status, headers) => {
      order.push("json");
      return NextResponse.json(body, { status, headers });
    },
    attachChargedFalse: async (res) => {
      order.push("attach");
      return res as NextResponse;
    },
    answerRow: async () => NextResponse.json({ error: "row" }, { status: 409 }),
  });
  assert.ok(gateBlock);
  assert.equal(gateBlock.status, 409);
  assert.equal(order[0]?.startsWith("release:"), true, order.join(","));
  const answered = Math.max(order.indexOf("json"), order.indexOf("attach"));
  assert.ok(answered > 0, order.join(","));
  assert.equal((await store.get(fresh))?.state, "released");
  const body = (await gateBlock.json()) as { charged?: unknown };
  assert.ok(body.charged === false || order.includes("attach"), order.join(",") + JSON.stringify(body));
  assert.notEqual(body.charged, "unknown", JSON.stringify(body));
});

test("claim: settled・pending・リース中 settling は null", async () => {
  const settledStore = createMemoryPaymentStore();
  const { fresh: f1 } = await settledRow("01");
  await settledStore.insertFirstSightSettled(f1, { tx: TX, ledger: LEDGER });
  assert.equal(await settledStore.claim(f1, f1.authHash, "t1"), null);

  const pendingStore = createMemoryPaymentStore();
  const { fresh: f2 } = await settledRow("02");
  await pendingStore.insertReceived(f2);
  const tok = "t2";
  await pendingStore.claim(f2, f2.authHash, tok);
  await pendingStore.finishPending(f2, tok, "lag");
  assert.equal(await pendingStore.claim(f2, f2.authHash, "t2b"), null);

  const leaseStore = createMemoryPaymentStore();
  const { fresh: f3 } = await settledRow("03");
  await leaseStore.insertReceived(f3);
  await leaseStore.claim(f3, f3.authHash, "t3");
  assert.equal(await leaseStore.claim(f3, f3.authHash, "t3b"), null);
});

test("isCompedProAccount: 顧客番号があっても手で付けた Pro", () => {
  assert.ok(isCompedProAccount({ plan: "pro", stripeSubscriptionId: null, proUntil: null, stripeCustomerId: "cus_x" }));
});


test("uncharged: 答える直前の読みで行が進んでいれば、その結果。読めなければ unknown", async () => {
  const { fresh } = await settledRow("0d");
  const said = () => NextResponse.json({ error: "stripe_subscription_active", charged: false }, { status: 409 });
  const unknown = () => NextResponse.json({ error: "temporarily_unavailable", charged: "unknown" }, { status: 503 });
  const ask = async (store: PaymentStore) =>
    ((await (
      await uncharged({ store, key: fresh, response: said(), jsonUnknown: unknown, continueRow: async (row) => NextResponse.json({ from: row.state }) })
    ).json()) as { charged?: unknown; from?: string });

  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  await store.claim(fresh, fresh.authHash, "a");
  await store.finishReleased(fresh, "a", "card_side_refused");
  assert.equal((await ask(store)).charged, false);
  // 読む直前に、同じ署名の別の要求が送り終えた。
  const raced = { ...store, get: async (k: Parameters<typeof store.get>[0]) => {
    await store.claim(fresh, fresh.authHash, "b");
    await store.markSending(fresh, "b");
    await store.finishSettled(fresh, "b", { tx: TX, paymentResponse: "x", ledger: LEDGER });
    return store.get(k);
  } };
  assert.deepEqual(await ask(raced), { from: "settled" });
  assert.equal((await ask({ ...store, get: async () => { throw new Error("db down"); } })).charged, "unknown");
});

for (const kind of ["keyed", "keyless"] as const) {
  test(`送る権利が続けて取れない時（${kind}）: 打ち切る前に行を読み、払い終わっていればその結果。まだなら同じ署名を送るよう案内する`, async () => {
    for (const paidInTheEnd of [true, false]) {
      const { header, fresh } = await settledRow(kind === "keyed" ? (paidInTheEnd ? "a1" : "a2") : paidInTheEnd ? "a3" : "a4");
      const row = { ...fresh, apiKeyId: null } as NewAuthorization;
      const store = createMemoryPaymentStore();
      await store.insertReceived(row);
      let claims = 0;
      let readsAfterSecond = 0;
      const crowded = {
        ...store,
        // 同じ署名の別の要求が、いつも先に送る権利を取る。
        claim: async () => { claims++; return null; },
        get: async (key: Parameters<typeof store.get>[0]) => {
          // 2回目の読み直しまでは、行は received のまま。打ち切りの直前に、別の要求が払い終える。
          if (claims >= 2 && ++readsAfterSecond === (kind === "keyed" ? 3 : 2) && paidInTheEnd) {
            await store.claim(row, row.authHash, "other");
            await store.markSending(row, "other");
            await store.finishSettled(row, "other", { tx: TX, paymentResponse: "x", ledger: LEDGER });
          }
          return store.get(key);
        },
      };
      const { res, calls } = await resend(kind, header, crowded, CARD_SIDES[4]!, freshState("cus_x"));
      const body = (await res.json()) as { error?: string; charged?: unknown; detail?: string };
      assert.equal(claims, 2, JSON.stringify(body));
      assert.equal(calls.settle, 0);
      if (paidInTheEnd) {
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.notEqual(body.charged, false, JSON.stringify(body));
      } else {
        assert.deepEqual([res.status, body.charged], [503, "unknown"], JSON.stringify(body));
        assert.match(body.detail ?? "", /Send the same PAYMENT-SIGNATURE/);
      }
    }
  });
}

test("verify の残高不足は、競争が無いとき 402 charged:false。settle は0", async () => {
  for (const kind of ["keyed", "keyless"] as const) {
    const { header } = await settledRow(kind === "keyed" ? "f8" : "f9");
    const store = createMemoryPaymentStore();
    const { res, calls } = await resend(kind, header, store, CARD_SIDES[4]!, freshState("cus_x"), {
      verifyPayment: async () => ({ isValid: false, invalidReason: "insufficient_funds" }),
    });
    const body = (await res.json()) as { charged?: unknown };
    assert.equal(res.status, 402, kind);
    assert.equal(body.charged, false, kind);
    assert.equal(calls.settle, 0, kind);
  }
});

for (const kind of ["keyed", "keyless"] as const) {
  test(`業者が答えない時（${kind}）: 課金していないと言い切らず、同じ署名を送るよう案内する。verify で落ちた答えも行を読み直す`, async () => {
    const down = await settledRow(kind === "keyed" ? "e1" : "e2");
    const a = await resend(kind, down.header, createMemoryPaymentStore(), CARD_SIDES[4]!, freshState("cus_x"), {
      verifyPayment: async () => { throw new Error("down"); },
    });
    assert.equal(a.res.status, 502);
    const body = (await a.res.json()) as { charged?: unknown; error?: string; detail?: string };
    assert.deepEqual([body.error, body.charged], ["facilitator_unavailable", "unknown"]);
    assert.match(body.detail ?? "", /Send the same PAYMENT-SIGNATURE/);
    assert.equal(a.calls.settle, 0);

    // 業者を待つ間に、同じ署名の別の要求が払い終えた。その結果を答える。
    const during = await settledRow(kind === "keyed" ? "e7" : "e8");
    const paid = createMemoryPaymentStore();
    const c = await resend(kind, during.header, paid, CARD_SIDES[4]!, freshState("cus_x"), {
      verifyPayment: async () => {
        await paid.insertFirstSightSettled(during.fresh, { tx: TX, ledger: LEDGER });
        throw new Error("down");
      },
    });
    const duringBody = (await c.res.json()) as { charged?: unknown };
    assert.equal(c.res.status, 200, JSON.stringify(duringBody));
    assert.notEqual(duringBody.charged, false, JSON.stringify(duringBody));
    assert.equal(c.calls.settle, 0);

    // verify が断った後、行を読むたびに別の要求が進む。最後の読みで settled を見る。
    const two = await settledRow(kind === "keyed" ? "e3" : "e4");
    const store = createMemoryPaymentStore();
    let verified = false;
    let readsAfter = 0;
    const late = { ...store, get: async (k: Parameters<typeof store.get>[0]) => {
      if (verified && ++readsAfter === 2) await store.insertFirstSightSettled(two.fresh, { tx: TX, ledger: LEDGER });
      return store.get(k);
    } };
    const b = await resend(kind, two.header, late, CARD_SIDES[4]!, freshState("cus_x"), {
      verifyPayment: async () => { verified = true; return { isValid: false, invalidReason: "insufficient_funds" }; },
    });
    const paidBody = (await b.res.json()) as { charged?: unknown };
    assert.equal(b.res.status, 200, JSON.stringify(paidBody));
    assert.notEqual(paidBody.charged, false, JSON.stringify(paidBody));
    assert.equal(b.calls.settle, 0);
  });

  test(`送り直し（${kind}）: settled の行からは関所も settle も通らない`, async () => {
    const { header, fresh } = await settledRow(kind === "keyed" ? "e5" : "e6");
    const store = createMemoryPaymentStore();
    await store.insertFirstSightSettled(fresh, { tx: TX, ledger: LEDGER });
    let gate = 0;
    const { res, calls } = await resend(kind, header, store, CARD_SIDES[4]!, freshState("cus_x"), {
      stripeLivingCheck: async () => { gate++; return { blocked: false }; },
    });
    const settledBody = (await res.json()) as { charged?: unknown };
    assert.equal(res.status, 200);
    assert.notEqual(settledBody.charged, false, JSON.stringify(settledBody));
    assert.deepEqual([gate, calls.settle], [0, 0]);
  });
}

test("checkout: ①の USDC の読みが落ちたら、作った画面を閉じて 503。URL は返さない", async () => {
  const state = freshState();
  let expired = 0;
  const reader = memReader(state);
  const expire = reader.checkout.sessions.expire;
  reader.checkout.sessions.expire = async (id) => { expired++; return expire(id); };
  const res = await handleBillingCheckout(
    new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan: "pro" }) }),
    {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => ACCOUNT_ID,
      loadAccount: (async () => acc()) as never,
      reader: () => reader,
      proPaymentInFlight: async () => { throw new Error("schema not ready"); },
    },
  );
  assert.equal(res.status, 503);
  const body = (await res.json()) as { url?: string; error?: string };
  assert.deepEqual([body.error, body.url], ["stripe_unreadable", undefined]);
  assert.deepEqual([state.createCalls, expired, openCount(state)], [1, 1, 0]);
});

test("終わった契約番号が残る口座: USDC の期間内なら pro のまま、期間が無ければ free", async () => {
  const state = freshState("cus_x");
  state.subscriptions.push({ id: "sub_old", status: "canceled", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
  const read = (proUntil: Date | null) =>
    syncAccountBillingFromStripe({
      reader: memReader(state),
      account: { id: ACCOUNT_ID, plan: "pro", stripeSubscriptionId: "sub_old", proUntil, stripeCustomerId: "cus_x" },
    });
  assert.deepEqual(await read(new Date(Date.now() + 86_400_000)), { plan: "pro", stripeSubscriptionId: null });
  assert.deepEqual(await read(null), { plan: "free", stripeSubscriptionId: null });
});

test("webhook の契約番号: 一覧が空でも読む。口座に終わった契約番号が残っていても、今の契約で決める", async () => {
  const sub = (id: string, status: string) => ({ id, status, created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
  const read = (stored: string | null, event: string | null, subs: ReturnType<typeof sub>[], listed: ReturnType<typeof sub>[] = []) => {
    const state = freshState("cus_x");
    state.subscriptions.push(...(subs as never[]));
    const reader = memReader(state);
    reader.subscriptions.list = async () => ({ data: listed as never[], has_more: false });
    return syncAccountBillingFromStripe({
      reader,
      account: { id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: stored, proUntil: null, stripeCustomerId: "cus_x" },
      eventSubscriptionId: event,
    });
  };
  const old = sub("sub_old", "canceled");
  const fresh = sub("sub_new", "active");
  assert.deepEqual(await read(null, "sub_new", [fresh]), { plan: "pro", stripeSubscriptionId: "sub_new" });
  assert.deepEqual(await read("sub_old", "sub_new", [old, fresh]), { plan: "pro", stripeSubscriptionId: "sub_new" });
  assert.deepEqual(await read("sub_old", "sub_new", [old, fresh], [old]), { plan: "pro", stripeSubscriptionId: "sub_new" });
  assert.deepEqual(await read("sub_old", "sub_old", [old]), { plan: "free", stripeSubscriptionId: null });
  // 片方でも読めなければ、分からないまま free にしない。
  await assert.rejects(() => read("sub_old", "sub_gone", [old]), StripeGuardUnreadableError);
  await assert.rejects(() => read("sub_gone", "sub_new", [fresh]), StripeGuardUnreadableError);
  // 一覧に動いている契約があれば、それで決める（イベントの番号で置き換えない）。
  const live = sub("sub_live", "active");
  assert.deepEqual(await read("sub_live", "sub_new", [live, fresh], [live]), { plan: "pro", stripeSubscriptionId: "sub_live" });
});

for (const [name, moved] of [
  ["払い終えた", { state: "settled" as const }],
  ["送った後に落ちた（リース切れの settling）", { state: "settling" as const, leaseActive: false, settleCalls: 1 }],
] as const) test(`関所: 契約を読む間に行が進んだら（${name}）、契約の答えでなく行の結果を返す`, async () => {
  const { fresh } = await settledRow("0e");
  const store = createMemoryPaymentStore();
  await store.insertReceived(fresh);
  await store.claim(fresh, fresh.authHash, "mine");
  let done = false;
  // 契約を読み終えた後、行を見ると別の要求が払い終えている。
  const raced = { ...store, get: async (k: Parameters<typeof store.get>[0]) => {
    const row = await store.get(k);
    return done && row ? { ...row, ...moved } : row;
  } };
  const out = await openSendGate({
    request: new NextRequest("http://test.local/api/v1/billing/pro/usdc"),
    store: raced,
    key: fresh,
    token: "mine",
    accountId: ACCOUNT_ID,
    started: Date.now(),
    now: Date.now,
    readers: {
      loadAccount: async () => ({ id: ACCOUNT_ID, plan: "free", stripeSubscriptionId: null, stripeCustomerId: "cus_x", proUntil: null }),
      expireStripeCheckouts: async () => {},
      stripeLivingCheck: async () => { done = true; return { blocked: false }; },
    },
    json: (body, status, headers) => NextResponse.json(body, { status, headers }),
    attachChargedFalse: async (res) => res as NextResponse,
    answerRow: async () => NextResponse.json({ from: "row" }),
  });
  assert.deepEqual(await out?.json(), { from: "row" });
});
