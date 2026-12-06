// SAFE_PAY C3 (2026-12-06): the paid priority re-measure, built up to the price and the payment.
// Closed by PRIORITY_RETEST_PRICED = false: the intake answers 503 priced false, the hourly cron returns
// not_priced without touching the database. When opened (tests pass priced: true), a request gets L0 on the
// first run and L1 on the next, inside 1 hour and 24 hours. No network, no money: probe and batch are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import {
  newPriorityRetestRequest,
  planPriorityRetest,
  PRIORITY_RETEST_L0_WITHIN_MS,
  PRIORITY_RETEST_L1_WITHIN_MS,
  PRIORITY_RETEST_PRICED,
  runPriorityRetest,
  verifyPriorityRetestPayment,
  type PriorityRetestRow,
} from "@/lib/observatory/priority-retest";

const PAY_TO = "0x00000000000000000000000000000000000000aa";
const T0 = new Date("2026-12-06T00:00:00Z");

test("C3-1 closed: PRIORITY_RETEST_PRICED is false and no payment check exists", () => {
  assert.equal(PRIORITY_RETEST_PRICED, false);
  assert.equal(verifyPriorityRetestPayment, null);
  const src = readFileSync("src/lib/observatory/priority-retest.ts", "utf8");
  assert.match(src, /^export const PRIORITY_RETEST_PRICED = false;$/m, "the one line that opens it");
});

test("C3-2 a request is due for L0 within 1 hour and L1 within 24 hours", () => {
  const r = newPriorityRetestRequest({ url: "https://seller.example/v1/q", payTo: PAY_TO }, T0, "id-1");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.row.l0DueAt.getTime() - T0.getTime(), PRIORITY_RETEST_L0_WITHIN_MS);
  assert.equal(r.row.l1DueAt.getTime() - T0.getTime(), PRIORITY_RETEST_L1_WITHIN_MS);
  assert.equal(PRIORITY_RETEST_L0_WITHIN_MS, 3_600_000);
  assert.equal(PRIORITY_RETEST_L1_WITHIN_MS, 86_400_000);
  for (const [input, err] of [
    [{ url: "http://seller.example/x", payTo: PAY_TO }, "invalid_url"],
    [{ url: "https://seller.example/x", method: "PUT", payTo: PAY_TO }, "invalid_method"],
    [{ url: "https://seller.example/x", network: "solana:main", payTo: PAY_TO }, "unsupported_network"],
    [{ url: "https://seller.example/x", payTo: "nope" }, "invalid_pay_to"],
  ] as const) {
    const bad = newPriorityRetestRequest(input, T0, "x");
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error, err);
  }
});

test("C3-3 the plan: L0 first, then L1, and late flags after each due time", () => {
  const r = newPriorityRetestRequest({ url: "https://seller.example/v1/q", payTo: PAY_TO }, T0, "id-2");
  assert.ok(r.ok);
  if (!r.ok) return;
  const row = r.row;
  assert.deepEqual(planPriorityRetest(row, T0), { l0: true, l1: false, l0Late: false, l1Late: false });
  assert.equal(planPriorityRetest(row, new Date(T0.getTime() + PRIORITY_RETEST_L0_WITHIN_MS + 1)).l0Late, true);
  const afterL0: PriorityRetestRow = { ...row, l0DoneAt: T0, status: "l0_done" };
  assert.deepEqual(planPriorityRetest(afterL0, T0), { l0: false, l1: true, l0Late: false, l1Late: false });
  assert.equal(planPriorityRetest(afterL0, new Date(T0.getTime() + PRIORITY_RETEST_L1_WITHIN_MS + 1)).l1Late, true);
  assert.deepEqual(planPriorityRetest({ ...afterL0, l1DoneAt: T0, status: "done" }, T0), { l0: false, l1: false, l0Late: false, l1Late: false });
});

test("C3-4 closed run touches nothing", async () => {
  let touched = 0;
  const out = await runPriorityRetest({ db: { execute: async () => { touched++; return []; } } });
  assert.deepEqual(out, { skipped: "not_priced" });
  assert.equal(touched, 0);
});

test("C3-5 opened run: no table is skipped, and one request gets L0 then L1 on the next run", async () => {
  const noTable = await runPriorityRetest({ priced: true, db: { execute: async () => { throw Object.assign(new Error("x"), { code: "42P01" }); } } });
  assert.deepEqual(noTable, { skipped: "no_table" });

  const state = { l0: null as string | null, l1: null as string | null, status: "pending" };
  const db = {
    execute: async (q: unknown) => {
      const chunks = (q as { queryChunks: unknown[] }).queryChunks;
      const text = chunks.map((c) => (typeof c === "object" && c && "value" in c ? (c as { value: string[] }).value.join("") : "?")).join("");
      if (text.includes("FROM priority_retest_requests")) {
        if (state.status === "done") return [];
        return [{ id: "r1", url: "https://seller.example/v1/q", method: "GET", host: "seller.example", network: "eip155:8453", pay_to: PAY_TO,
          requested_at: T0.toISOString(), l0_due_at: new Date(T0.getTime() + 3_600_000).toISOString(), l1_due_at: new Date(T0.getTime() + 86_400_000).toISOString(),
          l0_done_at: state.l0, l1_done_at: state.l1, status: state.status }];
      }
      if (text.includes("SET l0_done_at")) { state.l0 = T0.toISOString(); state.status = "l0_done"; return []; }
      if (text.includes("SET l1_done_at")) { state.l1 = T0.toISOString(); state.status = "done"; return []; }
      throw new Error(`unexpected: ${text}`);
    },
  };
  const probes: string[] = [];
  const batches: unknown[] = [];
  const deps = {
    priced: true, db, now: () => new Date(T0.getTime() + 60_000),
    probe: async (t: { resourceUrl: string }) => { probes.push(t.resourceUrl); return {} as never; },
    resolveEndpointId: async () => "ep-1",
    runBatch: async (o: unknown) => { batches.push(o); return {} as never; },
  };
  const first = await runPriorityRetest(deps);
  assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l1Ran: 0, refused: 0, late: [] });
  const second = await runPriorityRetest(deps);
  assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l1Ran: 1, refused: 0, late: [] });
  assert.deepEqual(probes, ["https://seller.example/v1/q"]);
  assert.equal(batches.length, 1);
  assert.equal((batches[0] as { onlyEndpointId: string }).onlyEndpointId, "ep-1");
  const third = await runPriorityRetest(deps);
  assert.deepEqual(third, { skipped: null, open: 0, l0Ran: 0, l1Ran: 0, refused: 0, late: [] });
});

test("C3-6 the intake answers 503 priced false with the free request page, and the cron answers not_priced", async () => {
  process.env.PROXY_HEADER_SOURCE = "generic";
  const { POST } = await import("@/app/api/v1/sellers/priority-retest/route");
  const res = await POST(new NextRequest("https://vet402.com/api/v1/sellers/priority-retest", { method: "POST", body: "{}", headers: { "x-forwarded-for": "203.0.113.9" } }));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { priced: false, accepting: false, reason: "not_priced", free_request: "https://vet402.com/sellers/plan" });

  process.env.CRON_SECRET = "test-cron-secret-priority-retest-0000000";
  const { GET } = await import("@/app/api/cron/priority-retest/route");
  const denied = await GET(new Request("http://localhost/api/cron/priority-retest") as never);
  assert.equal(denied.status, 403);
  const ok = await GET(new Request("http://localhost/api/cron/priority-retest", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }) as never);
  assert.deepEqual(await ok.json(), { ok: true, skipped: "not_priced" });
});

test("C3-7 no price, no Stripe Price and no x402 accept are written for it", () => {
  for (const f of ["src/lib/observatory/priority-retest.ts", "src/app/api/v1/sellers/priority-retest/route.ts", "src/app/api/cron/priority-retest/route.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /price_[A-Za-z0-9]{8,}|stripe\.prices|payment-required|PAYMENT-REQUIRED|amountUsd\s*[:=]\s*\d/i, f);
  }
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.ok(vercel.crons.some((c) => c.path === "/api/cron/priority-retest" && c.schedule === "17 * * * *"), "hourly cron");
});
