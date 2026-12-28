// 並べ替え: USDC 署名つき要求と checkout の重なり（設計の確かめ方）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/billing-once-interleave.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { handleBillingCheckout } from "@/lib/billing/checkout-handler";
import { buildProCtx, handleProUsdcSigned, type ProCoreDeps } from "@/lib/billing/pro-usdc-core";
import { handleProKeyless, type ProKeylessDeps } from "@/lib/billing/pro-keyless-core";
import { PRO_KEYLESS_PATH } from "@/lib/billing/pro-keyless-plan";
import { authorizationKey, authHash } from "@/lib/payments/core/identity";
import { signAuthorization, headerFor, type SignedAuthorization } from "./helpers/pro-usdc-fakes";
import {
  expireOpenSubscriptionCheckouts,
  type GuardCheckoutSession,
  type GuardSubscription,
  type StripeGuardReader,
  subscriptionIsLiving,
  usdcBlockedByLivingStripeSubscription,
} from "@/lib/billing/subscription-guard";
import type { Hex } from "viem";

process.env.STRIPE_PRICE_PRO = "price_pro_test";
process.env.STRIPE_PRICE_SCALE = "price_scale_test";
process.env.STRIPE_SECRET_KEY = "sk_test_billing_once";
process.env.NEXT_PUBLIC_APP_URL = "http://test.local";

const ACCOUNT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

type MemState = {
  customerId: string;
  subscriptions: GuardSubscription[];
  sessions: GuardCheckoutSession[];
  createCalls: number;
  /** 番号では読めるが、一覧にはまだ出ていない契約。 */
  unlisted: Set<string>;
};

function freshState(customerId = "cus_test"): MemState {
  return { customerId, subscriptions: [], sessions: [], createCalls: 0, unlisted: new Set() };
}

function memReader(state: MemState, hooks: { afterListSessions?: () => void; afterListSubscriptions?: () => void } = {}): StripeGuardReader {
  return {
    subscriptions: {
      list: async ({ starting_after }) => {
        hooks.afterListSubscriptions?.();
        const data = state.subscriptions.filter((s) => !state.unlisted.has(s.id)).sort((a, b) => a.created - b.created);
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

/**
 * 役（要求・人）を1つずつ進める仕組み。外への呼び出し（台帳・口座・Stripe・facilitator）は全部、始まる前に止まって順番を待つ。
 * 全員が止まるか終わるまで待ってから、種で決めた1人だけを進めるので、呼び出しの区切りの並びを種ごとに再現できる。
 */
function createTurns(seed: number) {
  let x = (seed * 2654435761 + 1) >>> 0 || 1;
  const random = () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
  const parked: { actor: string; go: () => void }[] = [];
  const order: string[] = [];
  const turn = (actor: string) => new Promise<void>((go) => parked.push({ actor, go }));
  async function run(actors: Record<string, () => Promise<void>>) {
    let live = Object.keys(actors).length;
    const failures: unknown[] = [];
    for (const start of Object.values(actors)) void start().catch((e) => failures.push(e)).finally(() => live--);
    while (live > 0) {
      const until = Date.now() + 5_000;
      while (parked.length < live) {
        assert.ok(Date.now() < until, `seed ${seed}: 順番を待たない呼び出しで止まった（${order.slice(-5).join(",")}）`);
        await new Promise((r) => setImmediate(r));
      }
      if (live === 0) break;
      assert.equal(parked.length, live, `seed ${seed}: 1人が2つ同時に待っている`);
      const [next] = parked.splice(Math.floor(random() * parked.length), 1);
      order.push(next!.actor);
      next!.go();
      await new Promise((r) => setImmediate(r));
    }
    return { failures, order: order.join("") };
  }
  return { turn, random, run };
}

/** この試験がわざと起こす読めない失敗。入口（handleProUsdc・handleProKeylessHttp）が 503・charged:"unknown" にする。それ以外の例外は製品の誤り。 */
const PLANNED = ["store unreadable", "account unreadable", "stripe unreadable"];
const unplanned = (failures: unknown[]) => failures.filter((e) => !(e instanceof Error && PLANNED.includes(e.message)));

type Core = "keyed" | "keyless";
type Answer = { actor: string; nonce: Hex; status: number; charged: unknown; error: string; chargedWhenAnswered: boolean };

/** 1つの世界。口座は1つ。台帳・Stripe・facilitator・時計を、役どうしで共有する。 */
function createWorld(seed: number, opts: { faults: boolean }) {
  const turns = createTurns(seed);
  const { turn, random } = turns;
  const startMs = Date.now();
  let elapsed = 0;
  const now = () => startMs + elapsed;
  const chance = (p: number) => opts.faults && random() < p;
  const store = createMemoryPaymentStore({ now });
  let funded = !chance(0.2);
  const state = freshState(`cus_${seed}`);
  /** 人が払える画面。URL を受け取った画面だけ。 */
  const given = new Set<string>();
  const sends = new Map<string, number>();
  const charges = new Map<string, number>();
  // 返事が無かった支払いは、チェーンに届いた物と、まだ届いていない物がある。届いた物だけ、verify が「もう使った」と言う。
  const landed = new Set<string>();
  const answers: Answer[] = [];

  /** 順番を待つ。待つ間に時計が進むことがある（合計はリースの 62 秒より短い）。 */
  async function step(actor: string) {
    await turn(actor);
    if (chance(0.06)) elapsed = Math.min(55_000, elapsed + Math.floor(random() * 30_000));
  }

  const storeFor = (actor: string) =>
    new Proxy(store, {
      get(target, prop, self) {
        const value = Reflect.get(target, prop, self) as unknown;
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          await step(actor);
          if (prop === "get" && chance(0.02)) throw new Error("store unreadable");
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

  const readerFor = (actor: string): StripeGuardReader => {
    const base = memReader(state);
    const wait = <A extends unknown[], R>(fn: (...a: A) => Promise<R>, p = 0.03) => async (...a: A): Promise<R> => {
      await step(actor);
      if (chance(p)) throw new Error("stripe unreadable");
      return structuredClone(await fn(...a));
    };
    return {
      subscriptions: { list: wait(base.subscriptions.list), retrieve: wait(base.subscriptions.retrieve) },
      checkout: {
        sessions: {
          list: wait(base.checkout.sessions.list),
          create: wait(base.checkout.sessions.create, 0),
          // Stripe は、もう開いていない画面の expire を断る。
          expire: wait(async (id: string) => {
            const s = state.sessions.find((v) => v.id === id);
            if (!s || s.status !== "open") throw new Error("session is not open");
            return base.checkout.sessions.expire(id);
          }, 0),
          retrieve: wait(base.checkout.sessions.retrieve),
        },
      },
      customers: base.customers,
    };
  };

  const account = () => {
    const acc = store.accounts.get(ACCOUNT_ID);
    return {
      id: ACCOUNT_ID,
      email: "a@example.com",
      plan: acc?.plan ?? "free",
      stripeCustomerId: state.customerId,
      stripeSubscriptionId: acc?.stripeSubscriptionId ?? null,
      proUntil: acc?.proUntil != null ? new Date(acc.proUntil) : null,
    };
  };

  async function usdc(actor: string, core: Core, signed: SignedAuthorization, nonce: Hex) {
    const reader = readerFor(actor);
    const shared = {
      store: storeFor(actor),
      loadAccount: async () => {
        await step(actor);
        if (chance(0.03)) throw new Error("account unreadable");
        return account();
      },
      expireStripeCheckouts: (customerId: string) => expireOpenSubscriptionCheckouts({ reader, customerId }),
      stripeLivingCheck: () => usdcBlockedByLivingStripeSubscription({ reader, customerId: state.customerId }),
      resolver: null,
      cdpConfigured: () => true,
      ownWalletContext: null,
      verifyPayment: async () => {
        await step(actor);
        if (landed.has(nonce)) return { isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" };
        if (chance(0.05)) throw new Error("facilitator down");
        if (!funded) return { isValid: false, invalidReason: "insufficient_funds" };
        return { isValid: true };
      },
      settlePayment: async () => {
        await step(actor);
        sends.set(nonce, (sends.get(nonce) ?? 0) + 1);
        const roll = opts.faults ? random() : 1;
        const refused = !funded;
        const lost = !refused && roll < 0.12;
        // 返事が無い送りは、引かれたかもしれない。引かれた側に数える。
        if (!refused) charges.set(nonce, (charges.get(nonce) ?? 0) + 1);
        // 送った後、返事が届くまでの間にも、ほかの役が動ける。
        await step(actor);
        if (refused) return { kind: "failed" as const, result: { success: false, errorReason: "insufficient_funds", transaction: "", network: "eip155:8453" } };
        if (lost) {
          if (chance(0.5)) landed.add(nonce);
          return { kind: "unreachable" as const, detail: "timeout" };
        }
        landed.add(nonce);
        return { kind: "settled" as const, result: { success: true, transaction: `0x${nonce.slice(2)}`, network: "eip155:8453" } };
      },
    };
    const header = headerFor(signed);
    let res: Response;
    if (core === "keyed") {
      await step(actor);
      const ctx = buildProCtx(new NextRequest("http://test.local/api/v1/billing/pro/usdc"), {
        ...shared,
        account: account(),
        apiKeyId: "k",
        clockMs: now,
      } as unknown as ProCoreDeps);
      res = await handleProUsdcSigned(ctx, header);
    } else {
      const wait = <T>(v: T) => async () => {
        await step(actor);
        return v;
      };
      res = await handleProKeyless(
        new NextRequest(`http://test.local${PRO_KEYLESS_PATH}`, { headers: { "PAYMENT-SIGNATURE": header } }),
        {
          ...shared,
          nowMs: now,
          isOwnWallet: async () => false,
          directory: {
            accountIdForPayer: wait(ACCOUNT_ID),
            ensure: wait({ accountId: ACCOUNT_ID }),
            hasPaid: wait(true),
            issueFirstKey: wait(null),
            replaceKey: wait(null),
            claimRecovery: wait(true),
          },
        } as unknown as ProKeylessDeps,
      );
    }
    const chargedWhenAnswered = (charges.get(nonce) ?? 0) > 0;
    const body = (await res.json()) as { charged?: unknown; error?: string };
    answers.push({ actor, nonce, status: res.status, charged: body.charged, error: body.error ?? "", chargedWhenAnswered });
  }

  async function checkout(actor: string, plan: "pro" | "scale") {
    const reader = readerFor(actor);
    const res = await handleBillingCheckout(
      new NextRequest("http://localhost/api/billing/checkout", { method: "POST", body: JSON.stringify({ plan }) }),
      {
        authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
        ownerUserId: async () => ACCOUNT_ID,
        loadAccount: (async () => {
          await step(actor);
          return account();
        }) as never,
        reader: () => reader,
        proPaymentInFlight: (id) => storeFor(actor).proPaymentInFlight(id),
      },
    );
    const url = ((await res.json()) as { url?: string }).url;
    if (url) given.add(url.split("/").pop()!);
  }

  /** 受け取った画面で払う人。払い終わり・契約番号が画面に付く・契約が一覧に出る、は別の瞬間になる。 */
  async function human(actor: string) {
    for (let i = 0; i < 6; i++) {
      await step(actor);
      const open = state.sessions.find((s) => s.status === "open" && given.has(s.id));
      if (!open || random() < 0.5) continue;
      open.status = "complete";
      await step(actor);
      const id = `sub_${open.id}`;
      state.unlisted.add(id);
      state.subscriptions.push({ id, status: "active", created: state.subscriptions.length + 1, items: { data: [{ price: { id: "price_pro_test" } }] } });
      open.subscription = id;
      // 一覧に出るまでの遅れは、短い時も、要求が1本終わるほど長い時もある。
      for (let lag = Math.floor(random() * 30); lag >= 0; lag--) await step(actor);
      state.unlisted.delete(id);
      return;
    }
  }

  /** 残高の無い財布に、途中で入金する人。 */
  async function fund(actor: string) {
    for (let i = 0; i < 12; i++) await step(actor);
    funded = true;
  }

  const charged = () => [...charges.values()].reduce((n, v) => n + v, 0);
  return { turns, state, store, given, answers, charges, sends, usdc, checkout, human, fund, charged };
}

async function signedFor(seed: number, which: number) {
  const nonce = `0x${which.toString(16).padStart(2, "0")}${seed.toString(16).padStart(62, "0")}` as Hex;
  const nowSec = Math.floor(Date.now() / 1000);
  return { nonce, signed: await signAuthorization({ nonce, validAfter: nowSec - 60, validBefore: nowSec + 600 }) };
}

/** 種の数。どれも固定の範囲なので、落ちた種はそのまま再現できる。 */
const SEEDS = 2000;

for (const core of ["keyed", "keyless"] as const) {
  test(`並べ替え（${core}）: USDC を引いたら、払える画面も生きた契約も残らない`, async () => {
    const orders = new Set<string>();
    const seen = { usdcWon: 0, cardWon: 0, neither: 0 };
    let doubleSuccess = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      const w = createWorld(seed, { faults: seed % 2 === 1 });
      const one = await signedFor(seed, 1);
      if (seed % 3 === 0) {
        w.state.sessions.push({ id: "cs_before", url: "https://checkout.test/cs_before", status: "open", mode: "subscription", created: 1, customer: w.state.customerId, subscription: null, metadata: { accountId: ACCOUNT_ID, plan: "pro" } });
        w.given.add("cs_before");
      }
      const actors: Record<string, () => Promise<void>> = {
        a: () => w.usdc("a", core, one.signed, one.nonce),
        c: () => w.checkout("c", "pro"),
        h: () => w.human("h"),
      };
      if (seed % 4 === 0) actors.d = () => w.checkout("d", seed % 8 === 0 ? "scale" : "pro");
      const { failures, order } = await w.turns.run(actors);
      assert.deepEqual(unplanned(failures), [], `seed ${seed}: ${order}`);
      orders.add(order);
      const card = hasLivingCard(w.state);
      const payable = w.state.sessions.some((s) => w.given.has(s.id) && (s.status === "open" || s.status === "complete"));
      if (w.charged() > 0 && (card || payable)) {
        doubleSuccess++;
        assert.fail(`seed ${seed}: USDC を引いたのに ${card ? "生きた契約" : "払える画面"} が残った（${order}）`);
      }
      seen[w.charged() > 0 ? "usdcWon" : card ? "cardWon" : "neither"]++;
    }
    console.log(`interleave ${core} card-vs-usdc: seeds=${SEEDS} orders=${orders.size} doubleSuccess=${doubleSuccess} ${JSON.stringify(seen)}`);
    // 並びが本当に入れ替わり、どちらが勝つ場合も通ったこと。片方しか起きない試験は何も確かめていない。
    assert.ok(orders.size > SEEDS * 0.9, `並び ${orders.size}`);
    assert.ok(seen.usdcWon > 50 && seen.cardWon > 50, JSON.stringify(seen));
  });

  test(`並べ替え（${core}）: 同じ署名を同時に送っても、引かれた署名に「課金していない」と答えない`, async () => {
    const orders = new Set<string>();
    const falseByError: Record<string, number> = {};
    let chargedFalseOnSent = 0;
    let doubleSettle = 0;
    let runsCharged = 0;
    let saidFalse = 0;
    const later: Record<string, number> = {};
    for (let seed = 0; seed < SEEDS; seed++) {
      const w = createWorld(seed, { faults: true });
      const one = await signedFor(seed, 1);
      const actors: Record<string, () => Promise<void>> = {
        a: () => w.usdc("a", core, one.signed, one.nonce),
        b: () => w.usdc("b", core, one.signed, one.nonce),
      };
      if (seed % 3 === 0) actors.e = () => w.usdc("e", core, one.signed, one.nonce);
      if (seed % 5 === 0) actors.c = () => w.checkout("c", "pro");
      if (seed % 2 === 0) actors.f = () => w.fund("f");
      const { failures, order } = await w.turns.run(actors);
      // 全部の答えを受け取った後に、案内どおり同じ署名をもう一度送る人。
      const again = await w.turns.run({ d: () => w.usdc("d", core, one.signed, one.nonce) });
      assert.deepEqual(unplanned([...failures, ...again.failures]), [], `seed ${seed}: ${order}`);
      orders.add(order);
      if (w.charged() > 1) doubleSettle++;
      if (w.charged() > 0) runsCharged++;
      for (const answer of w.answers) {
        if (answer.charged !== false) continue;
        saidFalse++;
        falseByError[answer.error] = (falseByError[answer.error] ?? 0) + 1;
        if (answer.chargedWhenAnswered) chargedFalseOnSent++;
        else if (w.charged() > 0) later[answer.error] = (later[answer.error] ?? 0) + 1;
        assert.equal(answer.chargedWhenAnswered, false, `seed ${seed}: 引かれた後に charged:false（${answer.error}・${order}）`);
      }
    }
    console.log(
      `interleave ${core} same-signature: seeds=${SEEDS} orders=${orders.size} charged=${runsCharged} doubleSettle=${doubleSettle} chargedFalseOnSent=${chargedFalseOnSent} saidFalse=${saidFalse} ${JSON.stringify(falseByError)} later=${JSON.stringify(later)}`,
    );
    assert.equal(doubleSettle, 0);
    assert.ok(orders.size > SEEDS * 0.9, `並び ${orders.size}`);
    assert.ok(runsCharged > 200 && saidFalse > 50, `${runsCharged} ${saidFalse}`);
    // 後から引かれうる答えに charged:false を付けてよいのは、同じ署名をまた送るよう案内する答えだけ（uncharged の頭の一覧）。
    for (const error of Object.keys(later)) assert.ok(MAY_BE_SENT_AGAIN.includes(error), `${error}: 後で同じ署名が引かれた`);
  });
}

/** 期限の内なら同じ署名で払えると案内する答え。残高不足は、足してから同じ署名を送り直せる。 */
const MAY_BE_SENT_AGAIN = ["previous_authorization_live", "another_payment_in_progress", "insufficient_funds"];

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
  const body = (await res.json()) as { error?: string; detail?: string };
  assert.equal(body.error, "usdc_payment_in_progress");
  assert.equal(body.detail, "A USDC payment for this account is being confirmed. Try again in a minute. If you still see this after an hour, write to support@vet402.com.");
  assert.equal(openCount(state), 0);
});