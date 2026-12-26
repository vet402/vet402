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
        const reader = memReader(state, {
          afterListSessions: () => {
            listed++;
            if (fault === `sessions${listed}`) throw new Error("ETIMEDOUT");
            if (fault === "lists_after_create" && state.createCalls > 0) throw new Error("ETIMEDOUT");
          },
          afterListSubscriptions: () => {
            subListed++;
            if (fault === `subs${subListed}`) throw new Error("ETIMEDOUT");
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
          if (fault === "create") throw new Error("ETIMEDOUT");
          const made = await create(p);
          if (sub === "active_later") living("active");
          if (sub === "paid_later") {
            state.sessions.push({ ...made, id: "cs_other_tab", status: "complete", url: null });
          }
          if (fault === "create_lost") throw new Error("ETIMEDOUT");
          return made;
        };
        s.expire = async (id) => {
          const outcome = how.get(id) ?? "expired";
          if (outcome === "unreadable") {
            refusedToClose.add(id);
            throw new Error("ETIMEDOUT");
          }
          if (outcome === "complete") state.sessions.find((x) => x.id === id)!.status = "complete";
          return expire(id);
        };
        s.retrieve = async (id) => {
          if (refusedToClose.has(id) || (fault === "retrieve_keep" && state.sessions.find((x) => x.id === id)?.status === "open")) {
            throw new Error("ETIMEDOUT");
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
          assert.deepEqual(open.map((x) => x.url), [r.url], label);
          assert.equal(state.sessions.some((x) => x.status === "complete"), false, label);
          assert.equal(state.subscriptions.length, 0, label);
        } else {
          // 一覧そのものが最後まで読めない回だけは、番号を知らない古い画面を閉じようが無い。
          const unknowable = fault === "sessions1" ? [] : open.filter((x) => !refusedToClose.has(x.id));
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