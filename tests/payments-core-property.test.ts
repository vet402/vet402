// 2026-12-10 D1 B2・B3: 支払いの芯の性質試験（設計書 §5.1 の格子・Base の差し込み口）。
//
// 格子: 同時の本数 N ∈ {1,2,4,8} × facilitator の台本 12 × チェーン読み取りの失敗 6 × 第三者の提出 4 × 時刻境界 4 = 4,608 回。
// 決定的なスケジューラ: 芯の store の各操作・facilitator・チェーン読み・待ちの前で必ず止まり、種（セルの番号）から作る乱数で
// 次に進む要求を選ぶ。await の点ごとに順序が変わり、同じ種なら同じ順序になる。時計は偽物（固定の T0 から進むだけ）。
//
// 各回の後に確かめる性質（I1〜I11）は設計書 §5.1 のとおり。I1 の「charged:false を一度も言っていない」は、お金を動かしたのが
// vet402 の settle のときに確かめる（第三者が先に・released の後に提出した場合、vet402 は自分では取っていないので charged:false は事実）。
//
// Run: env -u DATABASE_URL npx tsx --test tests/payments-core-property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { b64json, checkSignature, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import type { SettleOutcome, VerifyResult } from "@/lib/x402/cdp-facilitator";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { PaymentStore, PaymentRow } from "@/lib/payments/core/store";
import { resolveOpenRows, type ChainResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import { PAID_CHECK_ROUTE } from "@/lib/paid-check/config";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";

// 署名が合わない時だけ、契約の財布かどうかを1回読む。試験は本物の RPC を読まない。
let payerCodeReads = 0;
setPayerCodeReaderForTest(async () => {
  payerCodeReads++;
  return undefined;
});

const T0 = 1_796_000_000; // 固定の時刻（秒）。この試験は実時計を読まない（偽の時計だけ）。
const VALID_AFTER = T0 - 60;
const VALID_BEFORE = T0 + 120;
const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const forger = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const NONCE = `0x${"ab".repeat(32)}`;
const TX_VET = `0x${"11".repeat(32)}`;
const TX_WRONG = `0x${"12".repeat(32)}`;
const TX_THIRD = `0x${"33".repeat(32)}`;
const URL_A = "https://api.example.org/a";
const URL_B = "https://api.example.org/b";
const VERDICT = { canonical_url: URL_A, not_in_catalog: false, recommendation: "ALLOW" };
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
process.env.CDP_API_KEY_ID = "test-key-id";
process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
process.env.PROXY_HEADER_SOURCE = "generic";
delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
delete process.env.PAID_CHECK_PRICE_ATOMIC;

async function header(signer = payer, upper = false): Promise<string> {
  const auth = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: String(VALID_AFTER),
    validBefore: String(VALID_BEFORE),
    nonce: NONCE,
  };
  const signature = await signer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: { from: auth.from, to: auth.to, value: 2000n, validAfter: BigInt(VALID_AFTER), validBefore: BigInt(VALID_BEFORE), nonce: NONCE as `0x${string}` },
  });
  const wire = upper ? { ...auth, from: payer.address.toLowerCase(), nonce: `0x${NONCE.slice(2).toUpperCase()}` } : auth;
  const p = { x402Version: 2, accepted: paymentRequirements({ amount: "2000", payTo: BASE_PAYTO }), payload: { signature, authorization: wire } };
  return b64json(p as BasePaymentPayload);
}

// ---------- 決定的なスケジューラ ----------
function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return (n: number) => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s % n;
  };
}

class Scheduler {
  private waiters: (() => void)[] = [];
  constructor(private pick: (n: number) => number) {}
  point(): Promise<void> {
    return new Promise((res) => this.waiters.push(res));
  }
  async runAll<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
    const out: T[] = new Array(tasks.length);
    let left = tasks.length;
    let error: unknown = null;
    tasks.forEach((f, i) =>
      f().then(
        (v) => {
          out[i] = v;
          left--;
        },
        (e) => {
          error ??= e;
          left--;
        },
      ),
    );
    let idle = 0;
    while (left > 0) {
      await new Promise((r) => setImmediate(r));
      if (this.waiters.length === 0) {
        if (++idle > 200) throw new Error("scheduler stalled");
        continue;
      }
      idle = 0;
      const [w] = this.waiters.splice(this.pick(this.waiters.length), 1);
      w();
    }
    if (error) throw error;
    return out;
  }
}

// ---------- 格子の軸 ----------
const SCRIPTS = [
  "success",
  "success_receipt_mismatch",
  "pending_completed",
  "pending_failed",
  "rejected_pre_record",
  "failed_recorded",
  "authorization_used",
  "refused_ours",
  "unknown_5xx",
  "timeout",
  "exception_after_broadcast",
  "success_response_lost",
] as const;
const CHAIN_FAILS = ["none", "getlogs_range", "timeout", "wrong_chain", "no_archive", "no_receipt"] as const;
const THIRD = ["none", "before_first_sight", "during_pending", "after_released"] as const;
const TIMES = ["minus1", "equal", "plus1", "late_resend"] as const;
const NS = [1, 2, 4, 8] as const;

type Script = (typeof SCRIPTS)[number];
type Res = { id: number; target: string; status: number; body: Record<string, unknown> | null; payStatus: string | null; ms: number; lost: boolean; rowAtEnd: PaymentRow | null };

type World = {
  clockMs: number;
  used: null | { by: "vet402" | "third"; tx: string };
  verifyCalls: number;
  settleCalls: number;
  resolverCalls: number;
  chainFailBudget: number;
  chargedFalseAt: number | null;
  settleAfterChargedFalse: number;
  settleOnNonSettling: number;
  seq: number;
  writes: { target: string; method: string }[];
  lostIds: Set<number>;
};

const WRITES = ["insertReceived", "claim", "markSending", "finishSettled", "finishPending", "finishReleased", "releaseReceived", "abandonExpired", "resolveSettled", "resolveFailed", "insertFirstSightSettled"] as const;

/** 1 つの要求のための store: 操作の前でスケジューラに止まり、書けた操作を要求の target つきで記録する（I8）。 */
function scheduledStore(inner: PaymentStore, sched: Scheduler, world: World, target: string): PaymentStore {
  const out = {} as PaymentStore;
  for (const m of ["get", ...WRITES] as const) {
    (out as unknown as Record<string, unknown>)[m] = async (...args: unknown[]) => {
      await sched.point();
      const r = await (inner as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m](...args);
      if (m !== "get" && (r === true || (m === "claim" && r))) world.writes.push({ target, method: m });
      return r;
    };
  }
  return out;
}

function chainResolver(world: World, sched: Scheduler, mode: (typeof CHAIN_FAILS)[number]): ChainResolver {
  return {
    async resolve(): Promise<ChainResolution> {
      await sched.point();
      world.resolverCalls++;
      if (world.chainFailBudget > 0) {
        world.chainFailBudget--;
        return { kind: "pending", reason: mode };
      }
      if (world.used) return { kind: "settled", tx: world.used.tx };
      // EIP-3009: validAfter < ts < validBefore のときだけ使える。最新ブロックの時刻 ≥ validBefore なら、もう使えない。
      if (Math.floor(world.clockMs / 1000) >= VALID_BEFORE) return { kind: "failed", reason: "expired_unused" };
      return { kind: "open" };
    },
  };
}

function facilitatorFor(world: World, sched: Scheduler, script: Script, store: MemoryPaymentStore, reqId: number) {
  const nowSec = () => Math.floor(world.clockMs / 1000);
  const verifyPayment = async (): Promise<VerifyResult> => {
    await sched.point();
    world.verifyCalls++;
    if (world.used) return { isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" };
    if (nowSec() >= VALID_BEFORE) return { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_valid_before" };
    return { isValid: true, payer: payer.address };
  };
  const settlePayment = async (): Promise<SettleOutcome> => {
    const row = [...store.rows.values()][0];
    if (!row || row.state !== "settling") world.settleOnNonSettling++;
    world.settleCalls++;
    if (world.chargedFalseAt !== null) world.settleAfterChargedFalse++;
    await sched.point();
    world.clockMs += script === "timeout" ? 15_000 : 1_000;
    const ok = (tx: string): SettleOutcome => ({ kind: "settled", result: { success: true, transaction: tx, network: "eip155:8453", payer: payer.address } });
    const failed = (reason: string): SettleOutcome => ({ kind: "failed", result: { success: false, errorReason: reason, transaction: "" } });
    if (world.used) return failed("invalid_exact_evm_nonce_already_used");
    if (nowSec() >= VALID_BEFORE) return failed("invalid_exact_evm_payload_authorization_valid_before");
    const move = () => (world.used = { by: "vet402", tx: TX_VET });
    switch (script) {
      case "success":
        move();
        return ok(TX_VET);
      case "success_receipt_mismatch":
        move();
        return ok(TX_WRONG);
      case "pending_completed":
        move();
        return { kind: "unknown", detail: "status 202" };
      case "pending_failed":
        return { kind: "unknown", detail: "status 202" };
      case "rejected_pre_record":
        return failed("insufficient_funds");
      case "failed_recorded":
        return { kind: "unknown", detail: "status 200" }; // success:false で tx あり（チェーンでは revert）
      case "authorization_used":
        return failed("invalid_exact_evm_nonce_already_used");
      case "refused_ours":
        return { kind: "unknown", detail: "status 401" };
      case "unknown_5xx":
        return { kind: "unknown", detail: "status 500" };
      case "timeout":
        move();
        return { kind: "unknown", detail: "TimeoutError" };
      case "exception_after_broadcast":
        move();
        return failed("Error: transaction receipt wait timed out after broadcast");
      case "success_response_lost":
        move();
        world.lostIds.add(reqId);
        return ok(TX_VET);
    }
  };
  return { verifyPayment, settlePayment };
}

const sigCache = new Map<string, boolean>();
const cachedCheckSignature: typeof checkSignature = async (p) => {
  const k = JSON.stringify(p.payload);
  let v = sigCache.get(k);
  if (v === undefined) {
    v = await checkSignature(p);
    sigCache.set(k, v);
  }
  return v;
};

type Cell = { n: number; script: Script; chainFail: (typeof CHAIN_FAILS)[number]; third: (typeof THIRD)[number]; time: (typeof TIMES)[number]; seed: number };

async function runCell(c: Cell, headers: { normal: string; upper: string; forged: string }, opts: { failLedgerOnce?: boolean } = {}) {
  const world: World = {
    clockMs: T0 * 1000,
    used: c.third === "before_first_sight" ? { by: "third", tx: TX_THIRD } : null,
    verifyCalls: 0,
    settleCalls: 0,
    resolverCalls: 0,
    chainFailBudget: c.chainFail === "none" ? 0 : 1,
    chargedFalseAt: null,
    settleAfterChargedFalse: 0,
    settleOnNonSettling: 0,
    seq: 0,
    writes: [],
    lostIds: new Set(),
  };
  const sched = new Scheduler(rng(c.seed + 1));
  const store = createMemoryPaymentStore({ now: () => world.clockMs });
  if (opts.failLedgerOnce) store.failLedgerTimes = 1;
  const resolver = chainResolver(world, sched, c.chainFail);
  const responses: Res[] = [];
  let nextId = 0;

  const send = (hdr: string, sellerUrl: string) => async (): Promise<Res> => {
    const id = nextId++;
    const target = `GET https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(sellerUrl)}`;
    const f = facilitatorFor(world, sched, c.script, store, id);
    const deps: PaidCheckHandlerDeps = {
      paymentStore: scheduledStore(store, sched, world, target),
      paymentResolver: resolver,
      ownWalletContext: null,
      handleCheck: async () => {
        await sched.point();
        return new Response(JSON.stringify(VERDICT), { status: 200, headers: { "content-type": "application/json" } });
      },
      verifyPayment: f.verifyPayment,
      settlePayment: f.settlePayment,
      checkSignature: cachedCheckSignature,
      sleep: async (ms) => {
        world.clockMs += ms;
        await sched.point();
      },
      clockSec: () => Math.floor(world.clockMs / 1000),
      recordOverage: async () => assert.fail("the legacy ledger is not used on the core path"),
    };
    const start = world.clockMs;
    const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(sellerUrl)}`, {
      headers: { "PAYMENT-SIGNATURE": hdr, "x-forwarded-for": `10.${c.seed % 250}.${Math.floor(c.seed / 250) % 250}.${id % 250}` },
    });
    const res = await handlePaidCheck(req, deps, { nowMs: () => world.clockMs });
    const text = await res.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (body && body.charged === false && world.chargedFalseAt === null) world.chargedFalseAt = world.seq;
    world.seq++;
    const out: Res = {
      id,
      target,
      status: res.status,
      body,
      payStatus: res.headers.get("X-Payment-Status"),
      ms: world.clockMs - start,
      lost: world.lostIds.has(id),
      rowAtEnd: await store.get({ network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: NONCE }),
    };
    responses.push(out);
    return out;
  };

  // I10: 偽のヘッダ（署名者が from と違う）は facilitator にも支払いの読み取りにも触れない。断り文を選ぶために、財布のコードを多くて1回読む。
  payerCodeReads = 0;
  const before = { v: world.verifyCalls, s: world.settleCalls, r: world.resolverCalls };
  const forged = await sched.runAll([send(headers.forged, URL_A)]);
  assert.equal(forged[0].status, 402, "I10: a forged header gets 402");
  assert.deepEqual({ v: world.verifyCalls, s: world.settleCalls, r: world.resolverCalls }, before, "I10: no facilitator call and no payment read");
  assert.ok(payerCodeReads <= 1, `I10: at most one wallet code read, got ${payerCodeReads}`);
  assert.match(JSON.stringify(forged[0].body), /signature_does_not_match_from/, "I10: an unread wallet keeps the plain reason");
  assert.equal(store.rows.size, 0, "I10: no row");
  payerCodeReads = 0;
  responses.length = 0;
  world.chargedFalseAt = null; // 偽のヘッダへの 402 はこの認可の話ではない

  // 同時の N 本。奇数番目は大文字・小文字の写し（I9）、N ≥ 2 なら最後の 1 本は別の URL（I8）。
  const tasks = Array.from({ length: c.n }, (_, i) => {
    const intruder = c.n >= 2 && i === c.n - 1;
    return send(i % 2 === 1 ? headers.upper : headers.normal, intruder ? URL_B : URL_A);
  });
  await sched.runAll(tasks);

  const key = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: NONCE };
  const afterFirst = await store.get(key);
  if (c.third === "during_pending" && !world.used && afterFirst && ["received", "settling", "pending"].includes(afterFirst.state)) {
    world.used = { by: "third", tx: TX_THIRD };
  }
  if (c.third === "after_released" && !world.used && afterFirst?.state === "released") {
    world.used = { by: "third", tx: TX_THIRD };
  }

  const ownerUrl = () => {
    const r = [...store.rows.values()][0];
    return r && r.bindingValue.endsWith(encodeURIComponent(URL_B)) ? URL_B : URL_A;
  };

  // 送り直し（応答が消えた・結果が分からなかった払い手）。late_resend は validBefore を過ぎてから。
  if (c.time === "late_resend") world.clockMs = Math.max(world.clockMs, (VALID_BEFORE + 1) * 1000);
  await sched.runAll([send(headers.normal, ownerUrl())]);

  // 解決 1 回目: validBefore の境界で（チェーンの読み取りは 1 回だけ失敗し得る）。
  const off = c.time === "minus1" ? -1 : c.time === "equal" ? 0 : 1;
  world.clockMs = Math.max(world.clockMs, (VALID_BEFORE + off) * 1000);
  const ledgerFor = () => ({ rail: "x402" as const, payer: payer.address, route: PAID_CHECK_ROUTE, isOwnWallet: false });
  const sweep = async () => {
    const rows = [...store.rows.values()].map((r) => ({ ...r, leaseActive: r.state === "settling" && (r.leaseUntil ?? 0) > world.clockMs }));
    await sched.runAll([() => resolveOpenRows(store, rows, resolver, ledgerFor)]);
  };
  await sweep();
  const atBoundary = await store.get(key);
  if (!world.used && off === -1 && Math.floor(world.clockMs / 1000) < VALID_BEFORE) {
    assert.notEqual(atBoundary?.state, "failed", "B4: before validBefore an unused authorization is not failed");
  }

  // 解決 2 回目・3 回目: 十分に後（リースも切れ、チェーンも読める）。
  world.clockMs = Math.max(world.clockMs, (VALID_BEFORE + 600) * 1000);
  await sweep();
  await sweep();
  // 決着の後の送り直し（I1: 結び付いた要求に 200 を少なくとも 1 回）。
  await sched.runAll([send(headers.normal, ownerUrl())]);

  return { world, store, responses, key };
}

function checkInvariants(c: Cell, out: Awaited<ReturnType<typeof runCell>>) {
  const { world, store, responses } = out;
  const label = JSON.stringify(c);
  const rows = [...store.rows.values()];
  const row = rows[0] ?? null;
  // I7: トリガーと同じ規則を破った回数 0。
  assert.deepEqual(store.violations, [], `I7 ${label}`);
  // I9: 写しでも行は 1 つ。
  assert.ok(rows.length <= 1, `I9 ${label}`);
  assert.equal(payerCodeReads, 0, `I10: a matching signature never reads the wallet code ${label}`);
  // I5: settle は認可ごとに 4 回以下（Base は 1 回）、settling の行でしか呼ばない。
  assert.ok(world.settleCalls <= 1, `I5 settle calls ${world.settleCalls} ${label}`);
  assert.equal(world.settleOnNonSettling, 0, `I5 settle outside settling ${label}`);
  // I3: charged:false の後に settle しない。
  assert.equal(world.settleAfterChargedFalse, 0, `I3 ${label}`);
  // I6: どの答えも 57 秒以内。
  for (const r of responses) assert.ok(r.ms <= 57_000, `I6 ${r.ms} ms ${label}`);
  // I8: 書けた操作はすべて、行の binding と同じ target の要求から。
  if (row) for (const w of world.writes) assert.equal(w.target, row.bindingValue, `I8 ${w.method} ${label}`);
  // I4: already_settled と言ったとき、その時点で行に evidence がある。
  for (const r of responses) if (r.payStatus === "already_settled") assert.ok(r.rowAtEnd?.evidence, `I4 ${label}`);

  const moved = world.used !== null;
  if (moved) {
    // I1
    assert.equal(row?.state, "settled", `I1 settled row ${label} rows=${JSON.stringify(rows)}`);
    assert.equal(store.ledger.size, 1, `I1 one ledger row ${label}`);
    const bound = responses.filter((r) => row && r.target === row.bindingValue && !r.lost);
    assert.ok(bound.some((r) => r.status === 200), `I1 a 200 to the bound request ${label} ${JSON.stringify(responses.map((r) => [r.status, r.payStatus, r.body?.error]))}`);
    if (world.used!.by === "vet402") {
      assert.ok(
        !responses.some((r) => r.body?.charged === false),
        `I1 no charged:false when vet402 moved the money ${label} ${JSON.stringify(responses.map((r) => [r.id, r.target.slice(-3), r.status, r.payStatus, r.body?.error ?? null]))}`,
      );
    }
  } else {
    // I2
    assert.notEqual(row?.state, "settled", `I2 ${label}`);
    assert.equal(store.ledger.size, 0, `I2 ledger ${label}`);
  }
}

test("grid: N × 12 scripts × 6 chain failures × 4 third-party × 4 time boundaries — I1〜I10 hold", { timeout: 900_000 }, async () => {
  const headers = { normal: await header(), upper: await header(payer, true), forged: await header(forger) };
  let seed = 0;
  let cells = 0;
  for (const n of NS)
    for (const script of SCRIPTS)
      for (const chainFail of CHAIN_FAILS)
        for (const third of THIRD)
          for (const time of TIMES) {
            const c: Cell = { n, script, chainFail, third, time, seed: seed++ };
            checkInvariants(c, await runCell(c, headers));
            cells++;
          }
  assert.equal(cells, 4 * 12 * 6 * 4 * 4);
});

test("I11: the ledger insert failing leaves the row unsettled; the answer is still the main 200; the sweep settles it with one ledger row", async () => {
  const headers = { normal: await header(), upper: await header(payer, true), forged: await header(forger) };
  let seed = 100_000;
  for (const n of NS)
    for (const time of TIMES) {
      const c: Cell = { n, script: "success", chainFail: "none", third: "none", time, seed: seed++ };
      const out = await runCell(c, headers, { failLedgerOnce: true });
      const firstSettled = out.responses.find((r) => r.payStatus === "settled");
      assert.ok(firstSettled, "the payer still gets the 200 answer (Base keeps the main answer)");
      assert.equal(firstSettled!.status, 200);
      assert.notEqual(firstSettled!.rowAtEnd?.state, "settled", "I11: no settled row without its ledger row");
      checkInvariants(c, out);
    }
});

test("the scheduler is deterministic: the same seed gives the same answers", async () => {
  const headers = { normal: await header(), upper: await header(payer, true), forged: await header(forger) };
  const c: Cell = { n: 8, script: "success_response_lost", chainFail: "timeout", third: "during_pending", time: "late_resend", seed: 4242 };
  const a = await runCell(c, headers);
  const b = await runCell(c, headers);
  const shape = (o: typeof a) => o.responses.map((r) => [r.status, r.payStatus, r.body?.error ?? null]);
  assert.deepEqual(shape(a), shape(b));
});
