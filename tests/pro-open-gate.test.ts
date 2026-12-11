/**
 * 未確定の行があるあいだ、署名なしでも別 nonce でも新しい settle をしない。
 * Run: env -u DATABASE_URL npx tsx --test tests/pro-open-gate.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { sweepProOpenRows } from "@/lib/billing/pro-open-sweep";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { PRO_USDC_CONFIRM_SEC, PRO_USDC_PATH, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC, PRO_USDC_ROUTE } from "@/lib/billing/pro-usdc-plan";
import {
  FakeBaseChain,
  MemoryProStore,
  facilitatorFor,
  headerFor,
  signAuthorization,
  payer,
} from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-10T00:00:00.000Z");
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const KEY = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const DAY = 24 * 60 * 60 * 1000;
const LEDGER = { rail: "x402" as const, payer: null, route: PRO_USDC_ROUTE, isOwnWallet: false };

function harness(chainLagSec = 0) {
  const clock = { ms: T0 };
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000) - chainLagSec);
  const mem = new MemoryProStore(async () => {}, () => clock.ms);
  mem.addAccount(ACCOUNT);
  const calls: { key: string; request: number }[] = [];
  let n = 0;
  const deps = (mode: Parameters<typeof facilitatorFor>[1]["mode"] = "settled"): ProUsdcDeps => ({
    authenticate: async () => ({ ok: true, ctx: { apiKeyId: KEY, ownerId: ACCOUNT, plan: "free" } }) as never,
    nowMs: () => clock.ms,
    ...mem.deps(chain),
    ...facilitatorFor(chain, { mode, calls, request: n++ }),
    cdpConfigured: () => true,
  });
  const post = (depsIn: ProUsdcDeps, sig?: string) => {
    const headers: Record<string, string> = { authorization: "Bearer k" };
    if (sig) headers["PAYMENT-SIGNATURE"] = sig;
    return handleProUsdc(new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, { method: "POST", headers }), depsIn);
  };
  const sign = async (byte: string, validAfter = T0 / 1000 - 60, validBefore = T0 / 1000 + 600) => {
    const s = await signAuthorization({
      nonce: `0x${byte.repeat(32)}` as `0x${string}`,
      validAfter,
      validBefore,
    });
    return headerFor(s);
  };
  const atomic = () => [...mem.payment.ledger.values()].reduce((sum, row) => sum + BigInt(row.amountAtomic), 0n).toString();
  const days = () => {
    const until = mem.payment.accounts.get(ACCOUNT)?.proUntil ?? null;
    return until === null ? null : (until - clock.ms) / DAY;
  };
  const sweep = () =>
    sweepProOpenRows({
      store: mem.payment,
      resolver: createProUsdcChainResolver(chain),
      ledgerFor: async (row) => ({ rail: "x402", payer: row.payer, route: PRO_USDC_ROUTE, isOwnWallet: false }),
      now: () => clock.ms,
    });
  return { clock, chain, mem, deps, post, sign, atomic, days, sweep };
}

async function seed(h: ReturnType<typeof harness>, nonceByte: string, validBefore: number, validAfter = validBefore - 600) {
  const nonce = `0x${nonceByte.repeat(32)}`;
  const key = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce };
  const row = {
    ...key,
    authHash: `0x${"11".repeat(32)}`,
    payTo: PRO_USDC_PAY_TO.toLowerCase(),
    asset: ASSET,
    valueAtomic: PRO_USDC_PRICE_ATOMIC,
    validAfter,
    validBefore,
    product: "pro_usdc" as const,
    bindingKind: "account" as const,
    bindingValue: ACCOUNT,
  };
  if (!(await h.mem.payment.insertReceived(row))) throw new Error(`insert ${nonceByte}`);
  return { key, row, nonce };
}

function expireLease(h: ReturnType<typeof harness>) {
  for (const row of h.mem.payment.rows.values()) row.leaseUntil = h.clock.ms - 5_000;
}

async function bodyOf(res: Response) {
  return (await res.json()) as { error?: string; extended?: boolean; detail?: string };
}

test("状態の表: 署名なしと別 nonce は、未確定のあいだ新しい settle をしない", async () => {
  const future = T0 / 1000 + 600;
  const past = T0 / 1000 - 10;
  const cases: { name: string; prepare: (h: ReturnType<typeof harness>) => Promise<void>; unsigned: number; signed: number; consumed: boolean }[] = [
    { name: "received", prepare: async (h) => { await seed(h, "01", future); }, unsigned: 202, signed: 202, consumed: false },
    {
      name: "settling live c0",
      prepare: async (h) => {
        const s = await seed(h, "02", future);
        await h.mem.payment.claim(s.key, s.row.authHash, randomUUID());
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "settling live c1",
      prepare: async (h) => {
        const s = await seed(h, "03", future);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "settling expired c0",
      prepare: async (h) => {
        const s = await seed(h, "04", future);
        await h.mem.payment.claim(s.key, s.row.authHash, randomUUID());
        expireLease(h);
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "settling expired c1 unused",
      prepare: async (h) => {
        const s = await seed(h, "05", future);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
        expireLease(h);
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "pending unused",
      prepare: async (h) => {
        const s = await seed(h, "06", future);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
        await h.mem.payment.finishPending(s.key, token, "settle_unknown");
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "released before validBefore",
      prepare: async (h) => {
        const s = await seed(h, "07", future);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
        await h.mem.payment.finishReleased(s.key, token, "insufficient_funds");
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "released inside confirm window unused",
      prepare: async (h) => {
        const s = await seed(h, "08", past);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
        await h.mem.payment.finishReleased(s.key, token, "insufficient_funds");
      },
      unsigned: 202,
      signed: 202,
      consumed: false,
    },
    {
      name: "settled is a separate purchase",
      prepare: async (h) => {
        const s = await seed(h, "09", future);
        const token = randomUUID();
        await h.mem.payment.claim(s.key, s.row.authHash, token);
        await h.mem.payment.markSending(s.key, token);
        await h.mem.payment.finishSettled(s.key, token, { tx: `0x${"ab".repeat(32)}`, paymentResponse: null, ledger: LEDGER });
      },
      unsigned: 200,
      signed: 200,
      consumed: true,
    },
    {
      name: "failed allows one new payment",
      prepare: async (h) => {
        const s = await seed(h, "0a", future);
        await h.mem.payment.resolveFailed(s.key, "expired_unused");
      },
      unsigned: 402,
      signed: 200,
      consumed: true,
    },
  ];

  for (const row of cases) {
    const h = harness();
    await row.prepare(h);
    const unsigned = await h.post(h.deps());
    const signed = await h.post(h.deps("settled"), await h.sign("fe"));
    const consumed = h.chain.consumed(payer.address, `0x${"fe".repeat(32)}`);
    assert.equal(unsigned.status, row.unsigned, row.name);
    assert.equal(signed.status, row.signed, row.name);
    assert.equal(consumed, row.consumed, row.name);
  }
});

test("A: validBefore で使用済みの released は 49 USDC・30 日で止まり、新しい nonce は settle しない", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  const first = await h.sign("a1", T0 / 1000 - 600, validBefore);
  assert.equal((await h.post(h.deps("failed"), first)).status, 402);
  const used = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: `0x${"a1".repeat(32)}`,
    validAfter: T0 / 1000 - 600,
    validBefore,
  });
  assert.equal(used.ok, true);
  h.clock.ms = T0 + 600 * 1000;
  const unsigned = await h.post(h.deps());
  const unsignedBody = await bodyOf(unsigned);
  const fresh = await h.sign("a2", h.clock.ms / 1000 - 60, h.clock.ms / 1000 + 600);
  const paid = await h.post(h.deps("settled"), fresh);
  const paidBody = await bodyOf(paid);
  await h.sweep();
  assert.equal(unsigned.status, 200);
  assert.equal(unsignedBody.extended, true);
  assert.equal(paid.status, 200);
  assert.equal(paidBody.extended, false);
  assert.equal(h.chain.consumed(payer.address, `0x${"a2".repeat(32)}`), false);
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("C: チェーンが 2 秒遅れでも validBefore では新しい nonce を settle せず、古い署名の 49 USDC・30 日で止まる", async () => {
  const h = harness(2);
  const validBefore = T0 / 1000 + 600;
  assert.equal((await h.post(h.deps("failed"), await h.sign("c1", T0 / 1000 - 600, validBefore))).status, 402);
  h.clock.ms = T0 + 600 * 1000;
  const unsigned = await h.post(h.deps());
  const fresh = await h.sign("c2", h.clock.ms / 1000 - 60, h.clock.ms / 1000 + 600);
  const paid = await h.post(h.deps("settled"), fresh);
  const late = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: `0x${"c1".repeat(32)}`,
    validAfter: T0 / 1000 - 600,
    validBefore,
  });
  await h.sweep();
  assert.equal(unsigned.status, 202);
  assert.equal(paid.status, 202);
  assert.equal(h.chain.consumed(payer.address, `0x${"c2".repeat(32)}`), false);
  assert.equal(late.ok, true);
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("pending の別 nonce は先の着金を 1 回付与し、新しい署名は settle しない", async () => {
  const h = harness();
  const opened = await h.post(h.deps("unknown_executed"), await h.sign("b1"));
  assert.equal(opened.status, 503);
  const again = await h.post(h.deps("settled"), await h.sign("b2"));
  const againBody = await bodyOf(again);
  await h.sweep();
  assert.equal(again.status, 200);
  assert.equal(againBody.extended, true);
  assert.equal(h.chain.consumed(payer.address, `0x${"b1".repeat(32)}`), true);
  assert.equal(h.chain.consumed(payer.address, `0x${"b2".repeat(32)}`), false);
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("リース切れ settling の別 nonce は先の着金を 1 回付与し、新しい署名は settle しない", async () => {
  const h = harness();
  const s = await seed(h, "a1", T0 / 1000 + 600, T0 / 1000 - 600);
  const token = randomUUID();
  await h.mem.payment.claim(s.key, s.row.authHash, token);
  await h.mem.payment.markSending(s.key, token);
  const early = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: s.nonce,
    validAfter: T0 / 1000 - 600,
    validBefore: T0 / 1000 + 600,
  });
  expireLease(h);
  const paid = await h.post(h.deps("settled"), await h.sign("a2"));
  const paidBody = await bodyOf(paid);
  await h.sweep();
  assert.equal(early.ok, true);
  assert.equal(paid.status, 200);
  assert.equal(paidBody.extended, true);
  assert.equal(h.chain.consumed(payer.address, `0x${"a2".repeat(32)}`), false);
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("確認待ちが終わった未使用の released は failed になり、新しい支払いは 1 回だけ通る", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  await h.post(h.deps("failed"), await h.sign("d1", T0 / 1000 - 600, validBefore));
  h.clock.ms = (validBefore + PRO_USDC_CONFIRM_SEC) * 1000;
  const unsigned = await h.post(h.deps());
  assert.equal(unsigned.status, 402);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "failed");
  const paid = await h.post(
    h.deps("settled"),
    await h.sign("d2", h.clock.ms / 1000 - 60, h.clock.ms / 1000 + 600),
  );
  const paidBody = await bodyOf(paid);
  const old = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: `0x${"d1".repeat(32)}`,
    validAfter: T0 / 1000 - 600,
    validBefore,
  });
  assert.equal(paid.status, 200);
  assert.equal(paidBody.extended, true);
  assert.equal(old.ok, false);
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("取り消しは authorizationState が true でも付与せず、新しい支払いは 1 回だけ通る", async () => {
  const h = harness();
  await h.post(h.deps("failed"), await h.sign("e1"));
  const canceled = h.chain.cancel(payer.address, `0x${"e1".repeat(32)}`);
  assert.equal(canceled.ok, true);
  const paid = await h.post(h.deps("settled"), await h.sign("e2"));
  const paidBody = await bodyOf(paid);
  assert.equal(paid.status, 200);
  assert.equal(paidBody.extended, true);
  assert.equal([...h.mem.payment.rows.values()].find((r) => r.nonce === `0x${"e1".repeat(32)}`)?.state, "failed");
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("チェーンを読めないあいだは 202 で、新しい nonce を settle しない", async () => {
  const h = harness();
  await h.post(h.deps("failed"), await h.sign("f1"));
  h.chain.faults.add("latestBlock");
  const paid = await h.post(h.deps("settled"), await h.sign("f2"));
  const paidBody = await bodyOf(paid);
  assert.equal(paid.status, 202);
  assert.equal(paidBody.error, "previous_authorization_live");
  assert.equal(h.chain.consumed(payer.address, `0x${"f2".repeat(32)}`), false);
  assert.equal(h.atomic(), "0");
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "released");

  h.clock.ms = T0 + 600 * 1000;
  const later = await h.post(h.deps("settled"), await h.sign("f3", h.clock.ms / 1000 - 60, h.clock.ms / 1000 + 600));
  const laterBody = await bodyOf(later);
  assert.equal(later.status, 202);
  assert.equal(laterBody.error, "pro_grant_pending");
  assert.match(String(laterBody.detail), /still being confirmed until/);
  assert.equal(h.chain.consumed(payer.address, `0x${"f3".repeat(32)}`), false);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "released");
});

test("sameAfterPaid: 期限後に着金した同じ署名は 200・30日・49000000 で、請求していないとは言わない", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  const sig = await h.sign("a1", T0 / 1000 - 600, validBefore);
  assert.equal((await h.post(h.deps("failed"), sig)).status, 402);
  const used = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: `0x${"a1".repeat(32)}`,
    validAfter: T0 / 1000 - 600,
    validBefore,
  });
  assert.equal(used.ok, true);
  h.clock.ms = validBefore * 1000;
  const again = await h.post(h.deps("settled"), sig);
  const body = (await again.json()) as { extended?: boolean; charged?: unknown };
  assert.equal(again.status, 200);
  assert.equal(body.extended, true);
  assert.notEqual(body.charged, false);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "settled");
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("期限内の未使用の同じ署名は settle まで進む", async () => {
  const h = harness();
  const sig = await h.sign("11");
  assert.equal((await h.post(h.deps("failed"), sig)).status, 402);
  const again = await h.post(h.deps("settled"), sig);
  const body = (await again.json()) as { extended?: boolean };
  assert.equal(again.status, 200);
  assert.equal(body.extended, true);
  assert.equal(h.chain.consumed(payer.address, `0x${"11".repeat(32)}`), true);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "settled");
  assert.equal(h.atomic(), "49000000");
  assert.equal(h.days(), 30);
});

test("期限後でまだ確定できない同じ署名は 202 で、charged false とは言わない", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  const sig = await h.sign("a3", T0 / 1000 - 600, validBefore);
  assert.equal((await h.post(h.deps("failed"), sig)).status, 402);
  h.clock.ms = validBefore * 1000;
  const again = await h.post(h.deps("settled"), sig);
  const body = (await again.json()) as { error?: string; charged?: unknown };
  assert.equal(again.status, 202);
  assert.equal(body.error, "pro_grant_pending");
  assert.equal(body.charged, "unknown");
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "released");
  assert.equal(h.atomic(), "0");
  assert.equal(h.days(), null);
});

test("チェーンが読めない期限後の同じ署名は 202 で、着金していても請求していないとは言わない", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  const sig = await h.sign("a5", T0 / 1000 - 600, validBefore);
  assert.equal((await h.post(h.deps("failed"), sig)).status, 402);
  const used = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: `0x${"a5".repeat(32)}`,
    validAfter: T0 / 1000 - 600,
    validBefore,
  });
  assert.equal(used.ok, true);
  h.clock.ms = validBefore * 1000;
  h.chain.faults.add("latestBlock");
  const again = await h.post(h.deps("settled"), sig);
  const body = (await again.json()) as { charged?: unknown };
  assert.equal(again.status, 202);
  assert.equal(body.charged, "unknown");
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "released");
  assert.equal(h.atomic(), "0");
  assert.equal(h.days(), null);
});

test("未使用で確定した同じ署名だけ 402 charged false", async () => {
  const h = harness();
  const validBefore = T0 / 1000 + 600;
  const sig = await h.sign("a4", T0 / 1000 - 600, validBefore);
  assert.equal((await h.post(h.deps("failed"), sig)).status, 402);
  h.clock.ms = (validBefore + PRO_USDC_CONFIRM_SEC) * 1000;
  const again = await h.post(h.deps("settled"), sig);
  const body = (await again.json()) as { charged?: unknown };
  assert.equal(again.status, 402);
  assert.equal(body.charged, false);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "failed");
  assert.equal(h.atomic(), "0");
  assert.equal(h.days(), null);
});
