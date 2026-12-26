// billing-once: Stripe の写しで設計表の行を確かめる。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/billing-once.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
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
import type { Hex } from "viem";
import { signAuthorization, headerFor } from "./helpers/pro-usdc-fakes";
import { PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import type { PaymentState } from "@/lib/payments/core/machine";
import {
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
  completedSessionsAwaitingSubscription,
  usdcBlockedByLivingStripeSubscription,
  closeOpenSubscriptionSessions,
  expireOpenSubscriptionCheckouts,
  subscriptionCheckoutUrls,
} from "@/lib/billing/subscription-guard";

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
          .filter((s) => true)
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
        list: async ({ starting_after }) => {
          sessionListCalls++;
          hooks.afterListSessions?.(sessionListCalls);
          const data = [...state.sessions].sort((a, b) => a.created - b.created);
          const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
          const slice = data.slice(start, start + 100);
          return { data: slice, has_more: start + 100 < data.length };
        },
        create: async (params) => {
          await hooks.beforeCreate?.();
          state.createCalls++;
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
    },
  );
  const body = (await res.json()) as { error?: string; charged?: unknown };
  assert.notEqual(body.error, "stripe_subscription_active", JSON.stringify(body));
  assert.notEqual(body.charged, false, "お金が動いたかもしれないのに、動いていないと言わない");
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
      throw new Error("checkout_already_complete");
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

test("守る条件1〜3: 開いた画面枚数と閉じた結果の組み合わせ", async () => {
  type CloseResult = "expired" | "complete" | "unreadable";
  const cases: {
    openCount: number;
    closeResults: CloseResult[];
    living: boolean;
    expectOpen: number;
    expectError?: string;
    expect503?: boolean;
    expectOk?: boolean;
  }[] = [
    { openCount: 0, closeResults: [], living: true, expectOpen: 0, expectError: "update_payment_method" },
    { openCount: 2, closeResults: ["expired", "expired"], living: false, expectOpen: 1, expectOk: true },
    { openCount: 2, closeResults: ["complete", "expired"], living: false, expectOpen: 0, expectError: "subscription_payment_pending" },
    { openCount: 1, closeResults: ["unreadable"], living: true, expectOpen: 1, expect503: true },
  ];

  for (const c of cases) {
    const state = freshState();
    if (c.living) {
      state.subscriptions.push({
        id: "sub_live",
        status: "unpaid",
        created: 1,
        items: { data: [{ price: { id: "price_pro_test" } }] },
      });
    }
    for (let i = 0; i < c.openCount; i++) {
      state.sessions.push({
        id: `cs_${i}`,
        url: `https://checkout.test/${i}`,
        status: "open",
        mode: "subscription",
        created: i + 1,
        customer: state.customerId,
        subscription: null,
        metadata: { plan: "pro" },
      });
    }
    const reader = memReader(state);
    let expireIdx = 0;
    const origExpire = reader.checkout.sessions.expire.bind(reader.checkout.sessions);
    reader.checkout.sessions.expire = async (id) => {
      const mode = c.closeResults[expireIdx++] ?? "expired";
      if (mode === "complete") {
        const s = state.sessions.find((x) => x.id === id);
        if (s) s.status = "complete";
        throw new Error("already complete");
      }
      if (mode === "unreadable") throw new Error("unreadable");
      return origExpire(id);
    };
    reader.checkout.sessions.retrieve = async (id) => {
      if (c.closeResults.includes("unreadable")) throw new Error("unreadable");
      const s = state.sessions.find((x) => x.id === id);
      if (!s) throw new Error("missing");
      return s;
    };

    try {
      if (c.expect503) {
        await assert.rejects(
          () =>
            openSubscriptionCheckout({
              reader,
              accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
              email: "a@example.com",
              plan: "pro",
              customerId: state.customerId,
              storedSubscriptionId: c.living ? "sub_live" : null,
            }),
          (err: unknown) => err instanceof StripeGuardUnreadableError,
        );
      } else {
        const r = await openSubscriptionCheckout({
          reader,
          accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          email: "a@example.com",
          plan: "pro",
          customerId: state.customerId,
          storedSubscriptionId: c.living ? "sub_live" : null,
        });
        if (c.expectOk) {
          assert.equal(r.ok, true, JSON.stringify(c));
        } else {
          assert.equal(r.ok, false, JSON.stringify(c));
          if (!r.ok && c.expectError) assert.equal(r.error, c.expectError, JSON.stringify(c));
        }
      }
      assert.equal(
        state.sessions.filter((s) => s.mode === "subscription" && s.status === "open").length,
        c.expectOpen,
        JSON.stringify(c),
      );
    } catch (e) {
      throw new Error(`${JSON.stringify(c)}: ${e instanceof Error ? e.message : e}`);
    }
  }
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

test("USDC: customer なし → Stripe を読まず通す", async () => {
  const r = await usdcBlockedByLivingStripeSubscription({ reader: null, customerId: null });
  assert.deepEqual(r, { blocked: false });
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

test("見回りのずらしは候補件数を法にする", () => {
  const offsets = new Set<number>();
  const n = 9;
  for (let h = 0; h < n * 2; h++) {
    offsets.add(proOpenSweepRowOffset(h * 3_600_000, n));
  }
  assert.ok(offsets.size > 1);
  for (const o of offsets) assert.ok(o >= 0 && o < n);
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