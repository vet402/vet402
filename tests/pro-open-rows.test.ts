/**
 * Pro の「開いた行」の表と、それを付与まで進める cron。
 * Run: env -u DATABASE_URL npx tsx --test tests/pro-open-rows.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { proRowBlocksNewPayment, proRowNeedsChainRead } from "@/lib/payments/core/open-pro";
import { sweepProOpenRows, proOpenCronResponse } from "@/lib/billing/pro-open-sweep";
import { handleProOpenCron } from "@/app/api/cron/pro-open-rows/route";
import { PRO_USDC_PERIOD_DAYS, PRO_USDC_PRICE_ATOMIC, PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import type { PaymentState } from "@/lib/payments/core/machine";
import type { ChainResolution } from "@/lib/payments/core/resolve";

const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const PAYER = "0x" + "ab".repeat(20);
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/**
 * 状態 × リース × settle_calls。blocks = 新しい支払いを止めるか。
 * released は validBefore の前だけ止める。生きているリースの settling も止める。
 * chainRead = cron がチェーンを読み直すか（released は期限内でも期限後でも読む。生きているリースは読まない）。
 */
const NOW_MS = Date.parse("2026-12-11T00:00:00.000Z");
const NOW_SEC = NOW_MS / 1000;
const FUTURE = NOW_SEC + 600;
const PAST = NOW_SEC - 1;

const TABLE: {
  state: PaymentState;
  leaseActive: boolean;
  settleCalls: number;
  validBefore: number;
  blocks: boolean;
  chainRead: boolean;
}[] = [
  { state: "received", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "settling", leaseActive: true, settleCalls: 0, validBefore: FUTURE, blocks: true, chainRead: false },
  { state: "settling", leaseActive: true, settleCalls: 1, validBefore: FUTURE, blocks: true, chainRead: false },
  { state: "settling", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "settling", leaseActive: false, settleCalls: 1, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "pending", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "pending", leaseActive: false, settleCalls: 1, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "released", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "released", leaseActive: false, settleCalls: 1, validBefore: FUTURE, blocks: true, chainRead: true },
  { state: "released", leaseActive: false, settleCalls: 0, validBefore: PAST, blocks: false, chainRead: true },
  { state: "released", leaseActive: false, settleCalls: 1, validBefore: PAST, blocks: false, chainRead: true },
  { state: "settled", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: false, chainRead: false },
  { state: "settled", leaseActive: false, settleCalls: 1, validBefore: FUTURE, blocks: false, chainRead: false },
  { state: "failed", leaseActive: false, settleCalls: 0, validBefore: FUTURE, blocks: false, chainRead: false },
  { state: "failed", leaseActive: false, settleCalls: 1, validBefore: FUTURE, blocks: false, chainRead: false },
];

function nonceOf(i: number): string {
  return "0x" + i.toString(16).padStart(64, "0");
}

function put(
  store: ReturnType<typeof createMemoryPaymentStore>,
  input: {
    nonce: string;
    state: PaymentState;
    settleCalls: number;
    leaseActive: boolean;
    product?: "pro_usdc" | "paid_check";
    accountId?: string;
    fulfilled?: boolean;
    validBefore?: number;
    nowMs?: number;
    apiKeyId?: string | null;
  },
): void {
  const now = input.nowMs ?? Date.now();
  const settling = input.state === "settling";
  const leaseUntil = settling ? (input.leaseActive ? now + 60_000 : now - 1_000) : null;
  const tx = input.state === "settled" ? "0x" + input.nonce.slice(2) : null;
  store.rows.set(`eip155:8453:${PAYER}:${input.nonce}`, {
    network: "eip155:8453",
    payer: PAYER,
    nonce: input.nonce,
    authHash: "0x" + "11".repeat(32),
    payTo: PRO_USDC_PAY_TO,
    asset: ASSET,
    valueAtomic: PRO_USDC_PRICE_ATOMIC,
    validAfter: 1,
    validBefore: input.validBefore ?? 9_999_999,
    rail: "x402_exact",
    product: input.product ?? "pro_usdc",
    facilitator: "cdp",
    bindingKind: input.product === "paid_check" ? "target" : "account",
    bindingValue: input.accountId ?? ACCOUNT,
    apiKeyId: input.apiKeyId === undefined ? null : input.apiKeyId,
    origin: "request",
    state: input.state,
    settleCalls: input.settleCalls,
    unresolvedCalls: input.state === "released" ? 0 : input.settleCalls,
    firstSent: input.settleCalls > 0,
    leaseToken: settling ? "00000000-0000-4000-8000-000000000001" : null,
    leaseUntil,
    tx,
    evidence: input.state === "settled" ? "facilitator_tx" : null,
    paymentResponse: null,
    failureReason: input.state === "failed" ? "expired_unused" : null,
    releaseReason: input.state === "released" ? "insufficient_funds" : null,
    lastError: input.state === "pending" ? "settle_unknown" : null,
    fulfilledAt: input.fulfilled ? new Date(now) : null,
  });
}

function ledgerFor() {
  return Promise.resolve({ rail: "x402" as const, payer: PAYER, route: "pro:usdc-30d", isOwnWallet: false });
}

test("状態の表: released は validBefore の前だけ止め、生きているリースも止める。cron は released を読む", async () => {
  const store = createMemoryPaymentStore({ now: () => NOW_MS });
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  TABLE.forEach((row, i) => {
    assert.equal(
      proRowBlocksNewPayment({ ...row, nowSec: NOW_SEC }),
      row.blocks,
      `${row.state} lease=${row.leaseActive} settle=${row.settleCalls} before=${row.validBefore > NOW_SEC}`,
    );
    assert.equal(proRowNeedsChainRead(row), row.chainRead, `${row.state} chain`);
    put(store, { nonce: nonceOf(i + 1), ...row, nowMs: NOW_MS });
  });
  put(store, { nonce: nonceOf(90), state: "pending", settleCalls: 1, leaseActive: false, product: "paid_check" });
  put(store, { nonce: nonceOf(91), state: "pending", settleCalls: 1, leaseActive: false, accountId: OTHER });

  const open = await store.listOpenProRows(ACCOUNT, 50);
  const openNonces = new Set(open.map((r) => r.nonce));
  const read = await store.listProRowsToResolve(50);
  const readNonces = new Set(read.map((r) => r.nonce));
  for (const [i, row] of TABLE.entries()) {
    const nonce = nonceOf(i + 1);
    assert.equal(openNonces.has(nonce), row.blocks, `open ${row.state} settle=${row.settleCalls} lease=${row.leaseActive}`);
    assert.equal(readNonces.has(nonce), row.chainRead, `read ${row.state} settle=${row.settleCalls} lease=${row.leaseActive}`);
  }
  assert.equal(openNonces.has(nonceOf(90)), false, "paid_check is not a Pro open row");
  assert.equal(readNonces.has(nonceOf(90)), false, "paid_check is not resolved by the Pro sweep");
  assert.equal(openNonces.has(nonceOf(91)), false, "another account does not block this one");
  assert.equal(readNonces.has(nonceOf(91)), true, "the sweep reads every account");
  assert.equal(TABLE.length, 15);
});

test("Postgres の listOpenProRows は期限内の released と生きている settling を含め、読み直しは released を残す", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/payments/core/store-pg.ts"), "utf8");
  const open = src.slice(src.indexOf("listOpenProRows:"), src.indexOf("fulfillProGrant"));
  const read = src.slice(src.indexOf("listProRowsToResolve:"), src.indexOf("listSettledUnfulfilledPro"));
  assert.match(open, /received/);
  assert.match(open, /pending/);
  assert.match(open, /settling/);
  assert.match(open, /released/);
  assert.match(open, /valid_before > extract\(epoch FROM now\(\)\)/);
  assert.doesNotMatch(open, /lease_until <= now\(\)/);
  assert.match(read, /released/);
  assert.match(read, /pro_usdc/);
  assert.match(read, /lease_until <= now\(\)/);
});

test("pending を 1 回だけ付与し、2 回目は期間を延ばさない", async () => {
  const store = createMemoryPaymentStore();
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(store, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
  const tx = "0x" + "22".repeat(32);
  const deps = {
    store,
    resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "settled", tx }) },
    ledgerFor,
    now: () => Date.parse("2026-12-11T00:00:00.000Z"),
  };
  const first = await sweepProOpenRows(deps);
  assert.equal(first.settled, 1);
  assert.equal(first.granted, 1);
  const until = store.accounts.get(ACCOUNT)?.proUntil;
  assert.equal(until, Date.parse("2026-12-11T00:00:00.000Z") + PRO_USDC_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  const second = await sweepProOpenRows(deps);
  assert.equal(second.granted, 0);
  assert.equal(second.settled, 0);
  assert.equal(store.accounts.get(ACCOUNT)?.proUntil, until);
});

test("期限内の released は新しい支払いを止め、cron は着金を 1 回だけ付与する", async () => {
  const now = Date.parse("2026-12-11T00:00:00.000Z");
  const store = createMemoryPaymentStore({ now: () => now });
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(store, {
    nonce: nonceOf(2),
    state: "released",
    settleCalls: 1,
    leaseActive: false,
    validBefore: now / 1000 + 600,
    nowMs: now,
  });
  assert.equal((await store.listOpenProRows(ACCOUNT, 5)).length, 1);
  const tx = "0x" + "55".repeat(32);
  const summary = await sweepProOpenRows({
    store,
    resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "settled", tx }) },
    ledgerFor,
    now: () => now,
  });
  assert.equal(summary.granted, 1);
  const again = await sweepProOpenRows({
    store,
    resolver: { resolve: async () => { throw new Error("should not read a settled row"); } },
    ledgerFor,
    now: () => now,
  });
  assert.equal(again.granted, 0);
  assert.equal(again.examined, 0);
});

test("released は開いた行ではないが、第三者の着金は cron が 1 回だけ付与する", async () => {
  const store = createMemoryPaymentStore();
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(store, { nonce: nonceOf(2), state: "released", settleCalls: 1, leaseActive: false });
  assert.equal((await store.listOpenProRows(ACCOUNT, 5)).length, 0);
  const tx = "0x" + "33".repeat(32);
  const summary = await sweepProOpenRows({
    store,
    resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "settled", tx }) },
    ledgerFor,
    now: () => Date.parse("2026-12-11T00:00:00.000Z"),
  });
  assert.equal(summary.granted, 1);
  assert.equal(store.accounts.get(ACCOUNT)?.plan, "pro");
  const again = await sweepProOpenRows({
    store,
    resolver: { resolve: async () => { throw new Error("should not read a settled row"); } },
    ledgerFor,
    now: () => Date.parse("2026-12-11T00:00:00.000Z"),
  });
  assert.equal(again.examined, 0);
  assert.equal(again.granted, 0);
});

test("件数の上限でチェーン読みを残し、失敗した行の次も進め、予算を超えた分は次回へ回す", async () => {
  const store = createMemoryPaymentStore();
  store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(store, { nonce: nonceOf(1), state: "settled", settleCalls: 1, leaseActive: false });
  put(store, { nonce: nonceOf(2), state: "pending", settleCalls: 1, leaseActive: false });
  let reads = 0;
  const capped = await sweepProOpenRows({
    store,
    resolver: { resolve: async () => { reads += 1; throw new Error("no"); } },
    ledgerFor,
    now: () => 0,
    maxRows: 1,
  });
  assert.equal(capped.granted, 1);
  assert.equal(reads, 0, "the row cap spends the slot on the unfulfilled grant");
  assert.equal((await store.get({ network: "eip155:8453", payer: PAYER, nonce: nonceOf(2) }))?.state, "pending");

  const noisy = createMemoryPaymentStore();
  noisy.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(noisy, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
  put(noisy, { nonce: nonceOf(2), state: "pending", settleCalls: 1, leaseActive: false });
  const tx = "0x" + "44".repeat(32);
  const mixed = await sweepProOpenRows({
    store: noisy,
    resolver: {
      resolve: async (row): Promise<ChainResolution> => {
        if (row.nonce === nonceOf(1)) throw new Error("rpc down");
        return { kind: "settled", tx };
      },
    },
    ledgerFor,
    now: () => Date.parse("2026-12-11T00:00:00.000Z"),
  });
  assert.equal(mixed.rowErrors, 1);
  assert.equal(mixed.granted, 1);
  assert.equal(noisy.accounts.get(ACCOUNT)?.plan, "pro");

  const slow = createMemoryPaymentStore();
  slow.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
  put(slow, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
  put(slow, { nonce: nonceOf(2), state: "pending", settleCalls: 1, leaseActive: false });
  let t = 1_000;
  const budgeted = await sweepProOpenRows({
    store: slow,
    resolver: {
      resolve: async (): Promise<ChainResolution> => {
        t += 10_000;
        return { kind: "failed", reason: "expired_unused" };
      },
    },
    ledgerFor,
    now: () => t,
    budgetMs: 5_000,
  });
  assert.equal(budgeted.failed, 1);
  assert.equal(budgeted.skippedBudget, 1);
  assert.equal((await slow.get({ network: "eip155:8453", payer: PAYER, nonce: nonceOf(2) }))?.state, "pending");
});

test("過去ブロックの状態が履歴でない間は 500。一時的な読めなさは 200 で次回へ回す", async () => {
  const store = createMemoryPaymentStore();
  put(store, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
  const stuck = await sweepProOpenRows({
    store,
    resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "pending", reason: "authorization_state_not_historical" }) },
    ledgerFor,
    now: () => 0,
  });
  assert.equal(stuck.historicalUnresolved, 1);
  assert.equal(proOpenCronResponse(stuck).status, 500);
  assert.equal((await store.get({ network: "eip155:8453", payer: PAYER, nonce: nonceOf(1) }))?.state, "pending");

  const retryStore = createMemoryPaymentStore();
  put(retryStore, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
  const retry = await sweepProOpenRows({
    store: retryStore,
    resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "pending", reason: "deadline:latest_block" }) },
    ledgerFor,
    now: () => 0,
  });
  assert.equal(retry.historicalUnresolved, 0);
  assert.equal(retry.rowErrors, 0);
  assert.equal(proOpenCronResponse(retry).status, 200);
});

test("鍵なしの pending を cron が settled にすると route は pro:keyless-30d。鍵つきは pro:usdc-30d", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "pro-open-rows-test-secret";
  try {
    const store = createMemoryPaymentStore();
    store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
    store.accounts.set(OTHER, { plan: "free", proUntil: null, stripeSubscriptionId: null });
    const keylessNonce = nonceOf(1);
    const keyedNonce = nonceOf(2);
    put(store, {
      nonce: keylessNonce,
      state: "pending",
      settleCalls: 1,
      leaseActive: false,
      accountId: OTHER,
      apiKeyId: null,
    });
    put(store, {
      nonce: keyedNonce,
      state: "pending",
      settleCalls: 1,
      leaseActive: false,
      accountId: ACCOUNT,
      apiKeyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    });
    const res = await handleProOpenCron(
      new NextRequest("https://vet402.com/api/cron/pro-open-rows", {
        headers: { authorization: "Bearer pro-open-rows-test-secret" },
      }),
      {
        store,
        resolver: {
          resolve: async (row): Promise<ChainResolution> => ({ kind: "settled", tx: row.nonce }),
        },
        acquireLease: async () => ({ acquired: true, release: async () => {} }),
      },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.settled, 2);
    assert.equal(body.granted, 2);
    assert.equal(store.ledger.get(`eip155:8453:${PAYER}:${keylessNonce}`)?.route, "pro:keyless-30d");
    assert.equal(store.ledger.get(`eip155:8453:${PAYER}:${keyedNonce}`)?.route, "pro:usdc-30d");
    assert.equal((await store.get({ network: "eip155:8453", payer: PAYER, nonce: keylessNonce }))?.state, "settled");
    assert.equal((await store.get({ network: "eip155:8453", payer: PAYER, nonce: keyedNonce }))?.state, "settled");
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("cron は秘密が違うと 403、リースを持てないと 409、同時の 2 本目は sweep しない", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "pro-open-rows-test-secret";
  try {
    const { GET } = await import("@/app/api/cron/pro-open-rows/route");
    const denied = await GET(new NextRequest("https://vet402.com/api/cron/pro-open-rows"));
    assert.equal(denied.status, 403);

    const store = createMemoryPaymentStore();
    store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
    put(store, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
    let held = false;
    let reads = 0;
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const req = () => new NextRequest("https://vet402.com/api/cron/pro-open-rows", {
      headers: { authorization: "Bearer pro-open-rows-test-secret" },
    });
    const first = handleProOpenCron(req(), {
      store,
      resolver: {
        resolve: async (): Promise<ChainResolution> => {
          reads += 1;
          if (reads === 1) await gate;
          return { kind: "open" };
        },
      },
      ledgerFor,
      acquireLease: async () => {
        if (held) return { acquired: false, reason: "held" };
        held = true;
        return { acquired: true, release: async () => { held = false; } };
      },
    });
    const started = Date.now();
    while (reads === 0 && Date.now() - started < 1_000) {
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(reads, 1);
    const second = await handleProOpenCron(req(), {
      store,
      resolver: { resolve: async () => { reads += 1; return { kind: "open" }; } },
      ledgerFor,
      acquireLease: async () => {
        if (held) return { acquired: false, reason: "held" };
        held = true;
        return { acquired: true, release: async () => { held = false; } };
      },
    });
    assert.equal(second.status, 409);
    assert.equal(reads, 1, "the second run does not resolve");
    releaseGate();
    const done = await first;
    assert.equal(done.status, 200);
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("確定できない行があると cron は 500 を返し、本文に件数がある", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "pro-open-rows-test-secret";
  try {
    const store = createMemoryPaymentStore();
    put(store, { nonce: nonceOf(1), state: "pending", settleCalls: 1, leaseActive: false });
    const res = await handleProOpenCron(
      new NextRequest("https://vet402.com/api/cron/pro-open-rows", {
        headers: { authorization: "Bearer pro-open-rows-test-secret" },
      }),
      {
        store,
        resolver: { resolve: async (): Promise<ChainResolution> => ({ kind: "pending", reason: "authorization_state_not_historical" }) },
        ledgerFor,
        acquireLease: async () => ({ acquired: true, release: async () => {} }),
      },
    );
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.historicalUnresolved, 1);
    assert.equal(body.error, "authorization_state_not_historical");
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("vercel.json がこの cron を載せる", () => {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  const mine = vercel.crons.filter((c) => c.path === "/api/cron/pro-open-rows");
  assert.equal(mine.length, 1);
  assert.equal(mine[0]?.schedule, "*/5 * * * *");
});
