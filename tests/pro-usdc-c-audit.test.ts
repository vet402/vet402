/**
 * Design §1 C1–C21 mapped to focused regression tests on payment core Pro USDC.
 * Run: env -u DATABASE_URL npx tsx --test tests/pro-usdc-c-audit.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { PRO_BLOCK_SEARCH_MAX_READS, resolveProUsdcAuthorization, viemProChainReader } from "@/lib/billing/pro-usdc-confirm";
import { PRO_USDC_PATH, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import {
  BASE_SWITCH_BLOCK,
  BASE_SWITCH_SEC,
  FakeBaseChain,
  MemoryProStore,
  baseTimestampOf,
  facilitatorFor,
  headerFor,
  signAuthorization,
  payer,
} from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-10T00:00:00.000Z");
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const KEY = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function harness(account = ACCOUNT) {
  const clock = { ms: T0 };
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const mem = new MemoryProStore(async () => {}, () => clock.ms);
  mem.addAccount(account);
  let n = 0;
  const calls: { key: string; request: number }[] = [];
  const deps = (mode: Parameters<typeof facilitatorFor>[1]["mode"] = "settled"): ProUsdcDeps => ({
    authenticate: async () => ({ ok: true, ctx: { apiKeyId: KEY, ownerId: account, plan: "free" } }) as never,
    nowMs: () => clock.ms,
    ...mem.deps(chain),
    ...facilitatorFor(chain, { mode, calls, request: n++ }),
    cdpConfigured: () => true,
  });
  const post = async (depsIn: ProUsdcDeps, sig?: string) => {
    const headers: Record<string, string> = { authorization: "Bearer k" };
    if (sig) headers["PAYMENT-SIGNATURE"] = sig;
    return handleProUsdc(new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, { method: "POST", headers }), depsIn);
  };
  const sign = async (byte: string) => {
    const s = await signAuthorization({
      nonce: `0x${byte.repeat(32)}` as `0x${string}`,
      validAfter: T0 / 1000 - 600,
      validBefore: T0 / 1000 + 600,
    });
    return headerFor(s);
  };
  return { clock, chain, mem, deps, post, sign };
}

const cases: { name: string; run: (h: ReturnType<typeof harness>) => Promise<void> }[] = [
  {
    name: "C1 settled before grant does not double-extend on resend",
    run: async (h) => {
      const sig = await h.sign("c1");
      assert.equal((await h.post(h.deps(), sig)).status, 200);
      const again = await h.post(h.deps(), sig);
      assert.equal(again.status, 200);
      const body = await again.json();
      assert.equal(body.extended, false);
    },
  },
  {
    name: "C2 unknown settle keeps row open as 503 not false grant",
    run: async (h) => {
      const sig = await h.sign("c2");
      const res = await h.post(h.deps("unknown_executed"), sig);
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error, "settlement_unknown");
      const open = await h.mem.payment.listOpenProRows(ACCOUNT, 5);
      assert.equal(open.length, 1);
      assert.equal(open[0]?.state, "pending");
      assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "free");
    },
  },
  {
    name: "C3 valid_before_too_soon with existing row continues",
    run: async (h) => {
      const sig = await h.sign("c3");
      const opened = await h.post(h.deps("unknown_lost"), sig);
      assert.equal(opened.status, 503);
      h.clock.ms += 3_600_000;
      const res = await h.post(h.deps(), sig);
      assert.equal(res.status, 402);
      assert.equal((await res.json()).error, "expired_unused");
    },
  },
  {
    name: "C4 comped pro blocks new USDC purchase",
    run: async (h) => {
      h.mem.addAccount(ACCOUNT, "pro", null, null);
      const sig = await h.sign("c4");
      const res = await h.post(h.deps(), sig);
      assert.equal(res.status, 409);
    },
  },
  {
    name: "C5 concurrent grants use GREATEST pro_until",
    run: async (h) => {
      const store = createMemoryPaymentStore({ now: () => h.clock.ms });
      store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
      const iso = new Date(h.clock.ms).toISOString();
      const settle = async (nonceByte: string, txByte: string) => {
        const key = { network: "eip155:8453", payer: "0x" + "01".repeat(20), nonce: "0x" + nonceByte.repeat(32) };
        await store.insertReceived({
          ...key,
          authHash: "0x" + txByte.repeat(32),
          payTo: PRO_USDC_PAY_TO,
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          valueAtomic: PRO_USDC_PRICE_ATOMIC,
          validAfter: 1,
          validBefore: 9999,
          product: "pro_usdc",
          bindingKind: "account",
          bindingValue: ACCOUNT,
        });
        store.rows.set(`${key.network}:${key.payer}:${key.nonce}`, {
          ...store.rows.get(`${key.network}:${key.payer}:${key.nonce}`)!,
          state: "settled",
          tx: "0x" + txByte.repeat(32),
          evidence: "facilitator_tx",
        });
        return store.fulfillProGrant(key, iso, 30);
      };
      const a = await settle("a5", "11");
      const b = await settle("b5", "22");
      assert.equal(a?.extended, true);
      assert.equal(b?.extended, true);
      assert.equal(store.accounts.get(ACCOUNT)?.proUntil, h.clock.ms + 60 * 24 * 60 * 60 * 1000);
    },
  },
  {
    name: "C6 first reservation wins other account 409",
    run: async (h) => {
      const sig = await h.sign("c6");
      await h.post(h.deps(), sig);
      const other = "cccccccc-cccc-cccc-cccc-cccccccccccc";
      h.mem.addAccount(other);
      const otherDeps: ProUsdcDeps = {
        ...h.deps(),
        authenticate: async () => ({ ok: true, ctx: { apiKeyId: KEY, ownerId: other, plan: "free" } }) as never,
        loadAccount: async () => ({
          id: other,
          email: "o@example.com",
          plan: "free",
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          proUntil: null,
        }),
      };
      const res = await handleProUsdc(
        new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, {
          method: "POST",
          headers: { authorization: "Bearer k", "PAYMENT-SIGNATURE": sig },
        }),
        otherDeps,
      );
      assert.equal(res.status, 409);
    },
  },
  {
    name: "C7 pro route loads without pro_usdc_purchases table",
    run: async (h) => {
      const res = await h.post(h.deps(), await h.sign("c7"));
      assert.equal(res.status, 200);
      assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "pro");
      assert.equal([...h.mem.payment.ledger.values()][0]?.route, "pro:usdc-30d");
    },
  },
  {
    name: "C8 chain resolver uses signature window not head-only",
    run: async (h) => {
      const nonce = `0x${"c8".repeat(32)}` as `0x${string}`;
      const used = h.chain.use({
        from: payer.address,
        to: PRO_USDC_PAY_TO,
        value: PRO_USDC_PRICE_ATOMIC,
        nonce,
        validAfter: T0 / 1000 - 600,
        validBefore: T0 / 1000 + 600,
      });
      assert.equal(used.ok, true);
      h.clock.ms += 6 * 60 * 60 * 1000;
      const out = await createProUsdcChainResolver(h.chain).resolve({
        network: "eip155:8453",
        payer: payer.address.toLowerCase(),
        nonce,
        payTo: PRO_USDC_PAY_TO,
        valueAtomic: PRO_USDC_PRICE_ATOMIC,
        validAfter: T0 / 1000 - 600,
        validBefore: T0 / 1000 + 600,
      });
      assert.equal(out.kind, "settled");
      if (out.kind === "settled") assert.equal(out.tx, used.tx);
    },
  },
  {
    name: "C9 resolver pending on RPC stress not false failed",
    run: async (h) => {
      const nonce = `0x${"c9".repeat(32)}` as `0x${string}`;
      const used = h.chain.use({
        from: payer.address,
        to: PRO_USDC_PAY_TO,
        value: PRO_USDC_PRICE_ATOMIC,
        nonce,
        validAfter: T0 / 1000 - 600,
        validBefore: T0 / 1000 + 600,
      });
      assert.equal(used.ok, true);
      h.clock.ms += 3_600_000;
      h.chain.faults.add("authorizationLogs");
      const out = await createProUsdcChainResolver(h.chain).resolve({
        network: "eip155:8453",
        payer: payer.address.toLowerCase(),
        nonce,
        payTo: PRO_USDC_PAY_TO,
        valueAtomic: PRO_USDC_PRICE_ATOMIC,
        validAfter: T0 / 1000 - 600,
        validBefore: T0 / 1000 + 600,
      });
      assert.equal(out.kind, "settled");
      if (out.kind === "settled") assert.equal(out.tx, used.tx);
    },
  },
  {
    name: "C10 unsigned with open row returns 202 not 402",
    run: async (h) => {
      const sig = await h.sign("ca");
      const opened = await h.post(h.deps("unknown_lost"), sig);
      assert.equal(opened.status, 503);
      const res = await h.post(h.deps());
      assert.equal(res.status, 202);
      assert.equal((await res.json()).error, "pro_grant_pending");
    },
  },
  {
    name: "C11 pre-broadcast failure keeps validBefore and blocks a new payment until then",
    run: async (h) => {
      const sig = await h.sign("cb");
      const refused = await h.post(h.deps("failed"), sig);
      assert.equal(refused.status, 402);
      const rows = [...h.mem.payment.rows.values()];
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.state, "released");
      assert.equal(rows[0]?.settleCalls, 1);
      assert.equal(rows[0]?.validBefore, T0 / 1000 + 600);
      const open = await h.mem.payment.listOpenProRows(ACCOUNT, 5);
      assert.equal(open.length, 1);
      assert.equal(open[0]?.validBefore, T0 / 1000 + 600);
      const again = await h.post(h.deps());
      assert.equal(again.status, 202);
      const body = await again.json();
      const until = new Date((T0 / 1000 + 600) * 1000).toISOString();
      assert.equal(body.error, "previous_authorization_live");
      assert.equal(body.charged, false);
      assert.equal(body.previous_authorization_valid_until, until);
      assert.equal(body.retry_after, 600);
      assert.equal(again.headers.get("retry-after"), "600");
      assert.equal(body.detail.includes(`valid until ${until}`), true);
      assert.equal(body.detail.includes("same signature"), true);
      assert.equal(body.detail.includes("new signature"), true);
    },
  },
  {
    name: "C12 pro route uses pro:usdc-30d ledger route",
    run: async (h) => {
      const sig = await h.sign("cc");
      await h.post(h.deps(), sig);
      const led = [...h.mem.payment.ledger.values()];
      assert.equal(led[0]?.route, "pro:usdc-30d");
    },
  },
  {
    name: "C13 concurrent same header single settle",
    run: async (h) => {
      const sig = await h.sign("cd");
      const d = h.deps();
      const [a, b] = await Promise.all([h.post(d, sig), h.post(d, sig)]);
      const [aj, bj] = await Promise.all([a.json(), b.json()]);
      const statuses = [a.status, b.status].sort();
      const granted = [aj, bj].find((body) => body.extended === true);
      assert.equal(granted?.extended, true);
      if (statuses[1] === 200) {
        assert.deepEqual(statuses, [200, 200]);
        assert.deepEqual([aj.extended, bj.extended].sort(), [false, true]);
      } else {
        assert.deepEqual(statuses, [200, 202]);
        const waiting = a.status === 202 ? aj : bj;
        assert.equal(waiting.error, "pro_grant_pending");
        assert.equal(waiting.retry_after, 30);
        assert.equal(String(waiting.detail).includes("tens of seconds"), true);
      }
      assert.equal(h.mem.payment.rows.size, 1);
      const row = [...h.mem.payment.rows.values()][0];
      assert.equal(row?.settleCalls, 1);
      assert.equal(row?.state, "settled");
      assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "pro");
    },
  },
  {
    name: "C14 no reserved_block still resolves via signature window",
    run: async (h) => {
      const sig = await h.sign("ce");
      const opened = await h.post(h.deps("unknown_executed"), sig);
      assert.equal(opened.status, 503);
      h.clock.ms += 86_400_000;
      const paid = await h.post(h.deps(), sig);
      assert.equal(paid.status, 200);
      assert.equal((await paid.json()).extended, true);
    },
  },
  {
    name: "C15 uppercase nonce normalizes to same row",
    run: async (h) => {
      const lower = `0x${"cf".repeat(32)}` as `0x${string}`;
      const signed = await signAuthorization({
        nonce: lower,
        validAfter: T0 / 1000 - 600,
        validBefore: T0 / 1000 + 600,
      });
      // The first settle does not run on chain, so a second header is not refused as already used.
      // If the uppercase nonce were a different authorization, it would insert a second row.
      const opened = await h.post(h.deps("unknown_lost"), headerFor(signed, "lower"));
      assert.equal(opened.status, 503);
      await h.post(h.deps(), headerFor(signed, "checksum_upper_nonce"));
      assert.equal(h.mem.payment.rows.size, 1);
    },
  },
  {
    name: "C16 unsigned pending does not spin forever 402",
    run: async (h) => {
      const opened = await h.post(h.deps("unknown_executed"), await h.sign("d0"));
      assert.equal(opened.status, 503);
      const open = await h.mem.payment.listOpenProRows(ACCOUNT, 3);
      assert.equal(open.length, 1);
      const again = await h.post(h.deps());
      assert.equal(again.status, 200);
      assert.equal((await again.json()).extended, true);
    },
  },
  {
    name: "C17 block clock used without unbounded getBlock search",
    run: async (h) => {
      h.clock.ms += 3_600_000;
      const out = await resolveProUsdcAuthorization(
        {
          payer: payer.address.toLowerCase() as `0x${string}`,
          nonce: `0x${"17".repeat(32)}`,
          payTo: PRO_USDC_PAY_TO,
          amountAtomic: PRO_USDC_PRICE_ATOMIC,
          validAfterSec: T0 / 1000 - 600,
          validBeforeSec: T0 / 1000 + 600,
        },
        { chain: h.chain, budgetMs: 15_000 },
      );
      assert.equal(out.kind, "failed");
      if (out.kind === "failed") assert.equal(out.reason, "expired_unused");
      assert.ok(h.chain.counts.blockTimestamp > 0);
      assert.ok(h.chain.counts.blockTimestamp <= PRO_BLOCK_SEARCH_MAX_READS * 2);
    },
  },
  {
    name: "C18 cancel on chain yields failed not grant",
    run: async (h) => {
      const sig = await h.sign("d1");
      const opened = await h.post(h.deps("unknown_lost"), sig);
      assert.equal(opened.status, 503);
      const canceled = h.chain.cancel(payer.address, `0x${"d1".repeat(32)}`);
      assert.equal(canceled.ok, true);
      const res = await h.post(h.deps(), sig);
      const body = await res.json();
      const row = [...h.mem.payment.rows.values()][0];
      assert.equal(res.status, 402);
      assert.equal(body.error, "canceled");
      assert.equal(body.charged, false);
      assert.equal(row?.state, "failed");
      assert.equal(row?.failureReason, "canceled");
      assert.equal(row?.settleCalls, 1);
      assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "free");
    },
  },
  {
    name: "C19 failed row exposes failure_reason as 402 error",
    run: async (h) => {
      const sig = await h.sign("d2");
      await h.post(h.deps("failed"), sig);
      const key = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: "0x" + "d2".repeat(32) };
      await h.mem.payment.resolveFailed(key, "canceled");
      const res = await h.post(h.deps(), sig);
      assert.equal(res.status, 402);
      assert.equal((await res.json()).error, "canceled");
    },
  },
  {
    name: "C20 resolve respects deadline budget",
    run: async (h) => {
      h.chain.hangs.add("latestBlock");
      const started = Date.now();
      const out = await resolveProUsdcAuthorization(
        {
          payer: payer.address.toLowerCase() as `0x${string}`,
          nonce: `0x${"20".repeat(32)}`,
          payTo: PRO_USDC_PAY_TO,
          amountAtomic: PRO_USDC_PRICE_ATOMIC,
          validAfterSec: T0 / 1000 - 600,
          validBeforeSec: T0 / 1000 + 600,
        },
        { chain: h.chain, budgetMs: 40 },
      );
      assert.equal(out.kind, "pending");
      assert.ok(Date.now() - started < 1_000);
    },
  },
  {
    name: "C21 uses Base 0.2s block schedule via block-clock",
    run: async (h) => {
      h.clock.ms += 3_600_000;
      const seen: { n: bigint; ts: bigint }[] = [];
      const chain = h.chain;
      const original = chain.blockTimestamp.bind(chain);
      chain.blockTimestamp = async (n: bigint) => {
        const ts = await original(n);
        seen.push({ n, ts });
        return ts;
      };
      const out = await resolveProUsdcAuthorization(
        {
          payer: payer.address.toLowerCase() as `0x${string}`,
          nonce: `0x${"21".repeat(32)}`,
          payTo: PRO_USDC_PAY_TO,
          amountAtomic: PRO_USDC_PRICE_ATOMIC,
          validAfterSec: T0 / 1000 - 600,
          validBeforeSec: T0 / 1000 + 600,
        },
        { chain, budgetMs: 15_000 },
      );
      assert.equal(out.kind, "failed");
      if (out.kind === "failed") assert.equal(out.reason, "expired_unused");
      const onSchedule = seen.filter((s) => s.n >= BASE_SWITCH_BLOCK);
      assert.ok(onSchedule.length > 0);
      for (const s of onSchedule) {
        assert.equal(s.ts, BASE_SWITCH_SEC + (s.n - BASE_SWITCH_BLOCK) / 5n);
      }
      assert.equal(baseTimestampOf(BASE_SWITCH_BLOCK + 5n) - baseTimestampOf(BASE_SWITCH_BLOCK), 1n);
    },
  },
];

test("released then a new payment before validBefore does not become 98 USDC; the same signature settles and grants", async () => {
  const h = harness();
  const nonce1 = `0x${"f1".repeat(32)}`;
  const nonce2 = `0x${"f2".repeat(32)}`;
  const sig = await h.sign("f1");
  const refused = await h.post(h.deps("failed"), sig);
  assert.equal(refused.status, 402);
  assert.equal(h.chain.consumed(payer.address, nonce1), false);

  const blocked = await h.post(h.deps("settled"), await h.sign("f2"));
  assert.equal(blocked.status, 202);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.error, "previous_authorization_live");
  assert.equal(h.chain.consumed(payer.address, nonce2), false);
  // 2026-12-23: 使わなかった署名も、断った印（released・settle 0 回）で残る。
  assert.equal(h.mem.payment.rows.size, 2);
  assert.equal([...h.mem.payment.rows.values()].find((r) => r.nonce === nonce2)?.settleCalls, 0);
  assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "free");

  const paid = await h.post(h.deps("settled"), sig);
  assert.equal(paid.status, 200);
  const paidBody = await paid.json();
  assert.equal(paidBody.extended, true);
  assert.equal(h.chain.consumed(payer.address, nonce1), true);
  assert.equal(h.chain.execution(payer.address, nonce1)?.value, PRO_USDC_PRICE_ATOMIC);
  assert.equal(h.chain.consumed(payer.address, nonce2), false);
  assert.equal(h.mem.payment.rows.size, 2);
  assert.equal([...h.mem.payment.rows.values()][0]?.state, "settled");
  assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.plan, "pro");
  assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.proUntil, T0 + 30 * 24 * 60 * 60 * 1000);
  assert.equal([...h.mem.payment.ledger.values()].length, 1);
});

test("confirm window keeps a released row closed to a new nonce; after it, one new payment is accepted", async () => {
  const h = harness();
  const nonce1 = `0x${"f5".repeat(32)}`;
  await h.post(h.deps("failed"), await h.sign("f5"));
  h.clock.ms = T0 + 600 * 1000;
  const open = await h.post(h.deps());
  assert.equal(open.status, 202);
  const openBody = await open.json();
  assert.equal(openBody.error, "pro_grant_pending");
  assert.match(String(openBody.detail), /still being confirmed until/);
  const fresh = await signAuthorization({
    nonce: `0x${"f6".repeat(32)}` as `0x${string}`,
    validAfter: h.clock.ms / 1000 - 60,
    validBefore: h.clock.ms / 1000 + 600,
  });
  const blocked = await h.post(h.deps("settled"), headerFor(fresh));
  assert.equal(blocked.status, 202);
  assert.equal(h.chain.consumed(payer.address, `0x${"f6".repeat(32)}`), false);
  const old = h.chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce: nonce1,
    validAfter: T0 / 1000 - 600,
    validBefore: T0 / 1000 + 600,
  });
  assert.equal(old.ok, false);
  h.clock.ms = T0 + (600 + 60) * 1000;
  const later = await signAuthorization({
    nonce: `0x${"f7".repeat(32)}` as `0x${string}`,
    validAfter: h.clock.ms / 1000 - 60,
    validBefore: h.clock.ms / 1000 + 600,
  });
  const paid = await h.post(h.deps("settled"), headerFor(later));
  assert.equal(paid.status, 200);
  assert.equal((await paid.json()).extended, true);
  assert.equal(h.chain.consumed(payer.address, nonce1), false);
  assert.equal([...h.mem.payment.rows.values()].find((r) => r.nonce === nonce1)?.state, "failed");
  assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.proUntil, h.clock.ms + 30 * 24 * 60 * 60 * 1000);
});

test("a live settling lease blocks another nonce and an unsigned request", async () => {
  const h = harness();
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let entered = false;
  const d = h.deps("settled");
  const settle = d.settlePayment!;
  d.settlePayment = (async (...args: Parameters<typeof settle>) => {
    entered = true;
    await gate;
    return settle(...args);
  }) as typeof d.settlePayment;
  const sig = await h.sign("f3");
  const first = h.post(d, sig);
  const started = Date.now();
  while (!entered && Date.now() - started < 2_000) await new Promise((r) => setImmediate(r));
  assert.equal(entered, true);
  const until = new Date((T0 / 1000 + 600) * 1000).toISOString();
  const other = await h.post(d, await h.sign("f4"));
  assert.equal(other.status, 202);
  const otherBody = await other.json();
  assert.equal(otherBody.error, "pro_grant_pending");
  assert.equal(otherBody.charged, "unknown");
  assert.equal(otherBody.retry_after, 30);
  assert.equal(otherBody.previous_authorization_valid_until, until);
  assert.match(otherBody.detail, /tens of seconds/);
  assert.equal(other.headers.get("retry-after"), "30");
  const unsigned = await h.post(d);
  assert.equal(unsigned.status, 202);
  assert.equal((await unsigned.json()).retry_after, 30);
  assert.equal(h.mem.payment.rows.size, 2);
  releaseGate();
  const done = await first;
  assert.equal(done.status, 200);
  // 待たせた署名の自動の再送は、済んだ支払いの結果を返す。2 回目は引かない（2026-12-23）。
  const resent = await h.post(d, await h.sign("f4"));
  assert.equal((await resent.json()).new_signature_charged, false);
  assert.equal(h.chain.consumed(payer.address, `0x${"f4".repeat(32)}`), false);
  assert.equal(h.mem.payment.accounts.get(ACCOUNT)?.proUntil, T0 + 30 * 24 * 60 * 60 * 1000);
});

test("pending with settle_calls 0 returns 202 without claimAndSettle recursion", async () => {
  const h = harness();
  const sig = await h.sign("c2");
  const lost = await h.post(h.deps("unknown_executed"), sig);
  assert.equal(lost.status, 503);
  const key = { network: "eip155:8453" as const, payer: payer.address.toLowerCase(), nonce: `0x${"c2".repeat(32)}` };
  const id = `${key.network}:${key.payer}:${key.nonce}`;
  const row = h.mem.payment.rows.get(id);
  assert.ok(row);
  h.mem.payment.rows.set(id, { ...row, state: "pending", settleCalls: 0 });
  let claims = 0;
  const store = h.mem.payment;
  const origClaim = store.claim.bind(store);
  store.claim = (async (...args: Parameters<typeof origClaim>) => {
    claims += 1;
    if (claims > 25) throw new Error("claimAndSettle loop");
    return origClaim(...args);
  }) as typeof store.claim;
  const res = await h.post({ ...h.deps(), resolver: null }, sig);
  assert.equal(res.status, 202, JSON.stringify(await res.clone().json()));
  assert.equal((await res.json()).error, "pro_grant_pending");
  assert.equal(claims, 0, "pending must not call claimAndSettle");
});

/** 2026-12-28 まとめ 2: 付与の書き込みが落ちた時は、裸の例外でなく、受け取ったことと次の手を返す。 */
async function paidNotGranted(res: Response) {
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.deepEqual([body.error, body.charged], ["pro_grant_pending", true]);
  assert.match(body.detail, /not charged a second time/);
}

test("expired settling lease with settle_calls > 0 does not call continueRow forever", async () => {
  const h = harness();
  const sig = await h.sign("e7");
  // 2026-12-28 まとめ 2: 送った後の失敗は、裸の例外でなく「分からない」の 503 で返す。
  const lost = await h.post(h.deps("throws_lost"), sig);
  assert.equal(lost.status, 503);
  assert.equal((await lost.json()).charged, "unknown");
  h.clock.ms += 120_000;
  const res = await h.post(h.deps(), sig);
  assert.equal(res.status, 202);
  assert.equal((await res.json()).error, "pro_grant_pending");
});

for (const c of cases) {
  test(c.name, async () => c.run(harness()));
}

test("settled ungranted resend grants after a Stripe id is attached; a new signature stays 409 with settle 0", async () => {
  const h = harness();
  const sig = await h.sign("e6");
  const store = h.mem.payment;
  const original = store.fulfillProGrant.bind(store);
  let boom = true;
  store.fulfillProGrant = (async (...args: Parameters<typeof original>) => {
    if (boom) {
      boom = false;
      throw new Error("grant once");
    }
    return original(...args);
  }) as typeof store.fulfillProGrant;
  await paidNotGranted(await h.post(h.deps(), sig));
  const settled = [...store.rows.values()][0];
  assert.equal(settled?.state, "settled");
  assert.equal(settled?.fulfilledAt ?? null, null);
  assert.equal(settled?.settleCalls, 1);

  h.mem.addAccount(ACCOUNT, "pro", "sub_after_crash", null);
  let verifies = 0;
  let settles = 0;
  const d = h.deps();
  const verify = d.verifyPayment!;
  const settlePay = d.settlePayment!;
  d.verifyPayment = (async (...args: Parameters<typeof verify>) => {
    verifies += 1;
    return verify(...args);
  }) as typeof d.verifyPayment;
  d.settlePayment = (async (...args: Parameters<typeof settlePay>) => {
    settles += 1;
    return settlePay(...args);
  }) as typeof d.settlePayment;

  const again = await h.post(d, sig);
  const body = await again.json();
  const end = T0 + 30 * 24 * 60 * 60 * 1000;
  assert.equal(again.status, 200);
  assert.equal(body.extended, true);
  assert.equal(body.plan, "pro");
  assert.equal(body.days, 30);
  assert.equal(body.period_end, new Date(end).toISOString());
  assert.equal(verifies, 0);
  assert.equal(settles, 0);
  const account = store.accounts.get(ACCOUNT);
  assert.equal(account?.plan, "pro");
  assert.equal(account?.stripeSubscriptionId, "sub_after_crash");
  assert.equal(account?.proUntil, end);
  assert.equal(store.grants.size, 1);
  const grant = [...store.grants.values()][0];
  assert.equal(grant?.accountId, ACCOUNT);
  assert.equal(grant?.periodEnd, end);
  assert.ok([...store.rows.values()][0]?.fulfilledAt);
  assert.equal([...store.rows.values()][0]?.settleCalls, 1);

  const fresh = await h.post(d, await h.sign("e9"));
  const freshBody = await fresh.json();
  assert.equal(fresh.status, 409);
  assert.equal(freshBody.error, "stripe_subscription_active");
  assert.equal(freshBody.charged, false);
  assert.equal(verifies, 0);
  assert.equal(settles, 0);
  assert.equal(store.rows.size, 1);
  assert.equal([...store.rows.values()][0]?.settleCalls, 1);
  assert.equal(store.accounts.get(ACCOUNT)?.proUntil, end);
  assert.equal(store.accounts.get(ACCOUNT)?.stripeSubscriptionId, "sub_after_crash");
});

test("pending and unsigned follow-ups still grant after a Stripe id is attached", async () => {
  const pending = harness();
  const sig = await pending.sign("ea");
  const opened = await pending.post(pending.deps("unknown_executed"), sig);
  assert.equal(opened.status, 503);
  assert.equal([...pending.mem.payment.rows.values()][0]?.state, "pending");
  pending.mem.addAccount(ACCOUNT, "pro", "sub_pending", null);
  let verifies = 0;
  let settles = 0;
  const d = pending.deps();
  const verify = d.verifyPayment!;
  const settlePay = d.settlePayment!;
  d.verifyPayment = (async (...args: Parameters<typeof verify>) => {
    verifies += 1;
    return verify(...args);
  }) as typeof d.verifyPayment;
  d.settlePayment = (async (...args: Parameters<typeof settlePay>) => {
    settles += 1;
    return settlePay(...args);
  }) as typeof d.settlePayment;
  const confirmed = await pending.post(d, sig);
  const confirmedBody = await confirmed.json();
  assert.equal(confirmed.status, 200);
  assert.equal(confirmedBody.extended, true);
  assert.equal(verifies, 0);
  assert.equal(settles, 0);
  assert.equal(pending.mem.payment.accounts.get(ACCOUNT)?.stripeSubscriptionId, "sub_pending");
  assert.equal(pending.mem.payment.accounts.get(ACCOUNT)?.proUntil, T0 + 30 * 24 * 60 * 60 * 1000);
  assert.equal([...pending.mem.payment.rows.values()][0]?.settleCalls, 1);

  const swept = harness();
  const openSig = await swept.sign("eb");
  const store = swept.mem.payment;
  const original = store.fulfillProGrant.bind(store);
  let boom = true;
  store.fulfillProGrant = (async (...args: Parameters<typeof original>) => {
    if (boom) {
      boom = false;
      throw new Error("grant once");
    }
    return original(...args);
  }) as typeof store.fulfillProGrant;
  await paidNotGranted(await swept.post(swept.deps(), openSig));
  swept.mem.addAccount(ACCOUNT, "pro", "sub_sweep", null);
  const unsigned = await swept.post(swept.deps());
  const unsignedBody = await unsigned.json();
  assert.equal(unsigned.status, 200);
  assert.equal(unsignedBody.extended, true);
  assert.equal(store.accounts.get(ACCOUNT)?.stripeSubscriptionId, "sub_sweep");
  assert.equal(store.accounts.get(ACCOUNT)?.proUntil, T0 + 30 * 24 * 60 * 60 * 1000);
});

test("active Stripe Pro is 409 before verify; null and empty subscription ids still get 402", async () => {
  const subscribed = harness();
  subscribed.mem.addAccount(ACCOUNT, "pro", "sub_123", null);
  let verifies = 0;
  let settles = 0;
  const d = subscribed.deps();
  const verify = d.verifyPayment!;
  const settle = d.settlePayment!;
  d.verifyPayment = (async (...args: Parameters<typeof verify>) => {
    verifies += 1;
    return verify(...args);
  }) as typeof d.verifyPayment;
  d.settlePayment = (async (...args: Parameters<typeof settle>) => {
    settles += 1;
    return settle(...args);
  }) as typeof d.settlePayment;

  const unsigned = await subscribed.post(d);
  assert.equal(unsigned.status, 409);
  const ub = await unsigned.json();
  assert.equal(ub.error, "stripe_subscription_active");
  assert.match(String(ub.detail), /next billing date/);
  assert.equal(ub.charged, false);

  const signed = await subscribed.post(d, await subscribed.sign("e8"));
  assert.equal(signed.status, 409);
  const sb = await signed.json();
  assert.equal(sb.error, "stripe_subscription_active");
  assert.equal(sb.charged, false);
  assert.equal(verifies, 0);
  assert.equal(settles, 0);
  assert.equal(subscribed.mem.payment.rows.size, 0);
  assert.equal(subscribed.mem.payment.accounts.get(ACCOUNT)?.plan, "pro");

  const absent = harness();
  absent.mem.addAccount(ACCOUNT, "free", null, null);
  assert.equal((await absent.post(absent.deps())).status, 402);

  const empty = harness();
  empty.mem.addAccount(ACCOUNT, "free", "", null);
  assert.equal((await empty.post(empty.deps())).status, 402);
});

test("production blockTimestamp reads getBlock, not the Base timetable", async () => {
  let getBlockCalls = 0;
  const reader = viemProChainReader({
    async getBlock() {
      getBlockCalls += 1;
      return { number: 53_556_132n, timestamp: 123n };
    },
  } as never);
  assert.equal(await reader.blockTimestamp(53_556_132n), 123n);
  assert.equal(getBlockCalls, 1);
});

test("expired USDC pro pays again at 402; a null clock stays the comped 409", async () => {
  const expired = harness();
  expired.mem.addAccount(ACCOUNT, "pro", null, new Date(T0 - 1));
  const again = await expired.post(expired.deps());
  assert.equal(again.status, 402);
  assert.notEqual((await again.json()).error, "already_on_plan");

  const inTerm = harness();
  inTerm.mem.addAccount(ACCOUNT, "pro", null, new Date(T0 + 86_400_000));
  const extend = await inTerm.post(inTerm.deps());
  assert.equal(extend.status, 402);
  assert.notEqual((await extend.json()).error, "already_on_plan");

  const comped = harness();
  comped.mem.addAccount(ACCOUNT, "pro", null, null);
  const blocked = await comped.post(comped.deps());
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "already_on_plan");
});