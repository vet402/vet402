// ============================================================
// 長い待ちの売り手の測り直し（2026-12-06・SAFE_PAY C1）。
// 一覧の掲載だけを 1 回 2 件まで、支払い付き 60 秒で、runL1Batch の 1 件指定で買う。最悪でも 300 秒の内で終わる。
// Run: npx tsx --test tests/l1-long-wait.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rotateForDay, runL1LongWait } from "@/lib/observatory/l1-long-wait";
import { L1_LONG_WAIT_SELLERS, type LongWaitSeller } from "@/lib/observatory/l1-long-wait-sellers";
import {
  L1_LONG_WAIT_BATCH_BUDGET_MS,
  L1_LONG_WAIT_MAX_PER_RUN,
  L1_LONG_WAIT_PAID_TIMEOUT_MS,
  L1_REQUEST_TIMEOUT_MS,
  l1PaidTimeoutMs,
} from "@/lib/observatory/l1-timing";
import { worstCasePurchaseMs, type L1BatchSummary } from "@/lib/observatory/l1-runner";

const seller = (i: number): LongWaitSeller => ({
  id: `slow-${i}`,
  resourceUrl: `https://slow${i}.example/api`,
  method: "POST",
  requestedOn: "2026-12-06",
  source: "seller_retest",
});

function fakeSummary(over: Partial<L1BatchSummary> = {}): L1BatchSummary {
  return { attempted: 1, settled: 1, settleFailed: 0, skipped: 0, stoppedForDeadline: false, disabledReason: null, ...over } as L1BatchSummary;
}

/** 偽の時計。runBatch の 1 回が durationMs 進める。 */
function clock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("the canon starts empty or holds only listings with a seller request", () => {
  for (const s of L1_LONG_WAIT_SELLERS) {
    assert.match(s.resourceUrl, /^https:\/\//);
    assert.match(s.requestedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(s.source === "dispute" || s.source === "seller_retest");
  }
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-long-wait-sellers.ts"), "utf8");
  assert.ok(!/^import /m.test(src), "the canon imports nothing (no DB, no payment code)");
  assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(src), "no email address in the canon");
});

test("the paid wait is 60 s only when the long-wait path passes it", () => {
  assert.equal(l1PaidTimeoutMs("eip155:8453"), L1_REQUEST_TIMEOUT_MS);
  assert.equal(l1PaidTimeoutMs("eip155:8453", { longWaitPaidTimeoutMs: L1_LONG_WAIT_PAID_TIMEOUT_MS }), 60_000);
  assert.equal(l1PaidTimeoutMs("eip155:42220", { longWaitPaidTimeoutMs: 60_000 }), 60_000);
  assert.equal(l1PaidTimeoutMs("eip155:42220", { longWaitPaidTimeoutMs: 10_000 }), 45_000, "never shorter than the network wait");
});

test("manual run: one slow purchase at the worst case ends inside 300 s, paid wait 60 s, only that endpoint", async () => {
  const c = clock();
  const calls: Record<string, unknown>[] = [];
  const out = await runL1LongWait({
    list: [seller(1)],
    now: c.now,
    resolveEndpointId: async (s) => `ep-${s.id}`,
    runBatch: async (opts) => {
      calls.push(opts as Record<string, unknown>);
      c.advance(worstCasePurchaseMs(L1_REQUEST_TIMEOUT_MS, L1_LONG_WAIT_PAID_TIMEOUT_MS));
      return fakeSummary();
    },
  });
  assert.equal(out.ran, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].onlyEndpointId, "ep-slow-1");
  assert.equal(calls[0].limit, 1);
  assert.equal(calls[0].longWaitPaidTimeoutMs, 60_000);
  assert.equal(calls[0].timeoutMs, 20_000);
  assert.equal(calls[0].batchBudgetMs, L1_LONG_WAIT_BATCH_BUDGET_MS);
  assert.equal(out.elapsedMs, 103_000);
  assert.ok(out.elapsedMs <= 300_000);
});

test("two at most per run, and the second starts only when 103 s are left in the 190 s budget", async () => {
  // 1 件目が 87 秒で終われば 2 件目が始まる（残り 103 秒）。2 件目が最悪でも 190 秒で終わる。
  {
    const c = clock();
    const ran: string[] = [];
    const out = await runL1LongWait({
      list: [seller(1), seller(2), seller(3)],
      now: c.now,
      resolveEndpointId: async (s) => `ep-${s.id}`,
      runBatch: async (opts) => {
        ran.push(String(opts?.onlyEndpointId));
        // runL1Batch に渡す予算は残りだけ。
        assert.ok((opts?.batchBudgetMs ?? 0) <= L1_LONG_WAIT_BATCH_BUDGET_MS);
        c.advance(ran.length === 1 ? 87_000 : 103_000);
        return fakeSummary();
      },
    });
    assert.equal(ran.length, L1_LONG_WAIT_MAX_PER_RUN);
    assert.equal(out.ran, 2);
    assert.ok(out.elapsedMs <= L1_LONG_WAIT_BATCH_BUDGET_MS, `elapsed ${out.elapsedMs}`);
    assert.ok(out.elapsedMs + 0 <= 300_000);
  }
  // 1 件目が 88 秒掛かれば残りは 102 秒で、2 件目は始めない。
  {
    const c = clock();
    let n = 0;
    const out = await runL1LongWait({
      list: [seller(1), seller(2)],
      now: c.now,
      resolveEndpointId: async (s) => `ep-${s.id}`,
      runBatch: async () => {
        n++;
        c.advance(88_000);
        return fakeSummary();
      },
    });
    assert.equal(n, 1);
    assert.equal(out.items.at(-1)?.outcome, "deadline");
  }
});

test("a listing that is no longer active is skipped without a purchase", async () => {
  let n = 0;
  const out = await runL1LongWait({
    list: [seller(1), seller(2)],
    now: () => 0, // UTC day 0: no rotation
    resolveEndpointId: async (s) => (s.id === "slow-1" ? null : "ep-2"),
    runBatch: async () => {
      n++;
      return fakeSummary();
    },
  });
  assert.equal(n, 1);
  assert.deepEqual(out.items.map((i) => i.outcome), ["not_listed", "ran"]);
});

test("an empty list buys nothing", async () => {
  const out = await runL1LongWait({ list: [], runBatch: async () => assert.fail("must not run") });
  assert.equal(out.ran, 0);
  assert.equal(out.listed, 0);
});

test("the order rotates by day so every listing gets a turn", () => {
  assert.deepEqual(rotateForDay([1, 2, 3], 0), [1, 2, 3]);
  assert.deepEqual(rotateForDay([1, 2, 3], 1), [2, 3, 1]);
  assert.deepEqual(rotateForDay([1, 2, 3], 5), [3, 1, 2]);
  assert.deepEqual(rotateForDay([], 3), []);
});

test("the daily batch refuses the long wait without onlyEndpointId", async () => {
  const { runL1Batch } = await import("@/lib/observatory/l1-runner");
  await assert.rejects(() => runL1Batch({ longWaitPaidTimeoutMs: 60_000 }), /needs onlyEndpointId/);
});

test("the route shares the l1-purchase lease, keeps maxDuration 300 and is on a daily cron", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-long-wait/route.ts"), "utf8");
  assert.match(route, /export const maxDuration = 300/);
  assert.match(route, /acquireLeaseFailClosed\("l1-purchase", 330\)/);
  assert.match(route, /authorizeCron\(request\)/);
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  const mine = vercel.crons.filter((c) => c.path === "/api/cron/l1-long-wait");
  assert.equal(mine.length, 1, "one daily firing");
  assert.match(mine[0].schedule, /^\d{1,2} \d{1,2} \* \* \*$/);
  const daily = vercel.crons.find((c) => c.path === "/api/cron/l1-purchase");
  assert.ok(daily);
  assert.notEqual(mine[0].schedule, daily.schedule, "not at the same minute as the daily batch");
});

test("the route answers empty_list without touching the lease when the canon is empty", async () => {
  if (L1_LONG_WAIT_SELLERS.length > 0) return;
  process.env.CRON_SECRET = "test-cron-secret-long-wait-000000000000";
  const { GET } = await import("@/app/api/cron/l1-long-wait/route");
  const res = await GET(new Request("http://localhost/api/cron/l1-long-wait", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }) as never);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; skipped: string };
  assert.deepEqual(body, { ok: true, skipped: "empty_list", listed: 0 });
});
