// billing-once: Stripe の写しで設計表の行を確かめる。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/billing-once.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { sweepProOpenRows } from "@/lib/billing/pro-open-sweep";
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
  resolveAccountBillingFromStripeList,
  completedSessionsAwaitingSubscription,
  usdcBlockedByLivingStripeSubscription,
  expireOpenSubscriptionCheckouts,
  subscriptionCheckoutUrls,
} from "@/lib/billing/subscription-guard";

process.env.STRIPE_PRICE_PRO = "price_pro_test";
process.env.STRIPE_PRICE_SCALE = "price_scale_test";
process.env.NEXT_PUBLIC_APP_URL = "http://test.local";

type MemState = {
  customerId: string;
  subscriptions: GuardSubscription[];
  sessions: GuardCheckoutSession[];
  customerCreates: { key?: string }[];
};

function memReader(state: MemState): StripeGuardReader {
  return {
    subscriptions: {
      list: async ({ customer, starting_after }) => {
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
          const data = [...state.sessions].sort((a, b) => a.created - b.created);
          const start = starting_after ? data.findIndex((s) => s.id === starting_after) + 1 : 0;
          const slice = data.slice(start, start + 100);
          return { data: slice, has_more: start + 100 < data.length };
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
  return { customerId, subscriptions: [], sessions: [], customerCreates: [] };
}

test("openSubscriptionCheckout は画面を契約より先に読む", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/subscription-guard.ts"), "utf8");
  const fn = src.slice(
    src.indexOf("export async function openSubscriptionCheckout"),
    src.indexOf("export function stripeReaderFromClient"),
  );
  let pos = 0;
  const ordered: boolean[] = [];
  while (pos < fn.length) {
    const sessionsAt = fn.indexOf("listAllCheckoutSessions", pos);
    const subsAt = fn.indexOf("listAllSubscriptions", pos);
    if (sessionsAt < 0 || subsAt < 0) break;
    ordered.push(sessionsAt < subsAt);
    pos = subsAt + 1;
  }
  assert.ok(ordered.length >= 2);
  assert.ok(ordered.every(Boolean), "sessions before subscriptions on every read");
});

test("作った後の dedupe 関門がある", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/subscription-guard.ts"), "utf8");
  assert.match(src, /openAfter\.length <= 1 && openAfter\[0\]\?\.id === created\.id/);
});

test("USDC settle 前に expire し unreadable を止める", () => {
  const core = readFileSync(join(process.cwd(), "src/lib/billing/pro-usdc-core.ts"), "utf8");
  assert.match(core, /expireStripeCheckouts && account\.stripeCustomerId/);
  assert.match(core, /outcome\.blocked && outcome\.kind === "unreadable"/);
  assert.doesNotMatch(core, /if \(false && c\.deps\.expireStripeCheckouts/);
  assert.doesNotMatch(core, /if \(false && outcome\.blocked && outcome\.kind === "unreadable"/);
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

test("webhook checkout.session.completed は契約番号を先に書かない", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/billing/webhook/route.ts"), "utf8");
  const block = src.slice(src.indexOf("checkout.session.completed"));
  assert.doesNotMatch(
    block.slice(0, 1200),
    /stripeSubscriptionId:\s*[\s\S]*session\.subscription/,
    "subscription id must come from syncAccountBillingFromStripe, not inline on completed",
  );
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

test("unpaid の番号を null にしない実装", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/subscription-guard.ts"), "utf8");
  assert.doesNotMatch(src, /primary\.status === 'unpaid' \? null/);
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

test("見回りのずらしは 0〜8", () => {
  const offsets = new Set<number>();
  for (let h = 0; h < 24; h++) {
    offsets.add(proOpenSweepRowOffset(h * 3_600_000));
  }
  assert.ok(offsets.size > 1);
  for (const o of offsets) assert.ok(o >= 0 && o <= 8);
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