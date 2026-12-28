// 記録を切らさない購入の枠（l1-coverage.ts）の純関数・入口・cron の登録。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as C from "@/lib/observatory/l1-coverage";
import { L1_WINDOW_DAYS } from "@/lib/decision/rules";

const ON = { L1_COVERAGE_MAX_PER_DAY: "120", L1_COVERAGE_MAX_USD_PER_DAY: "1.00" };

test("the lane is off unless both limits are positive, and env can only lower the ceilings", () => {
  assert.equal(C.coverageLimits({}), null);
  for (const [n, usd] of [["120", undefined], [undefined, "1"], ["0", "1"], ["120", "0"], ["-1", "1"], ["120", "1e9"], ["abc", "1"], ["120", "$1"], ["1.5", "1"]] as const) {
    assert.equal(C.coverageLimits({ L1_COVERAGE_MAX_PER_DAY: n, L1_COVERAGE_MAX_USD_PER_DAY: usd }), null, `${n} / ${usd}`);
  }
  assert.deepEqual(C.coverageLimits(ON), { maxPerDay: 120, maxUnitsPerDay: 1_000_000n, askedHosts: false });
  assert.deepEqual(C.coverageLimits({ L1_COVERAGE_MAX_PER_DAY: "9999", L1_COVERAGE_MAX_USD_PER_DAY: "500" }), { maxPerDay: 120, maxUnitsPerDay: 1_000_000n, askedHosts: false });
  assert.equal(C.coverageLimits({ ...ON, L1_COVERAGE_ASKED_HOSTS: "on" })?.askedHosts, true);
  assert.equal(C.coverageLimits({ ...ON, L1_COVERAGE_ASKED_HOSTS: "true" })?.askedHosts, false);
});

test("the lane buys 5 days before the decision window closes", () => {
  assert.equal(C.COVERAGE_WINDOW_DAYS, L1_WINDOW_DAYS);
  assert.equal(C.COVERAGE_REBUY_MIN_AGE_DAYS, 25);
  assert.equal(C.COVERAGE_MAX_PRICE_UNITS, 50_000n);
  assert.equal(C.COVERAGE_DAY_MAX_UNITS, 1_000_000n);
});

test("what is left never goes below zero and asked stays inside its own ceiling and the day", () => {
  const limits = C.coverageLimits({ ...ON, L1_COVERAGE_ASKED_HOSTS: "on" })!;
  assert.deepEqual(C.coverageRemaining(limits, { paid: 200, spentUnits: 2_000_000n, askedSpentUnits: 0n, firstCount: 25 }), { count: 0, units: 0n, askedUnits: 0n, firstCount: 0 });
  assert.deepEqual(C.coverageRemaining(limits, { paid: 1, spentUnits: 100_000n, askedSpentUnits: 450_000n, firstCount: 3 }), { count: 119, units: 900_000n, askedUnits: 50_000n, firstCount: 17 });
  assert.equal(C.coverageRemaining({ ...limits, askedHosts: false }, { paid: 0, spentUnits: 0n, askedSpentUnits: 0n, firstCount: 0 }).askedUnits, 0n);
});

test("the gate stops on price, on the lane total, on the count and when closed", () => {
  const left = { count: 1, units: 20_000n, askedUnits: 5_000n, firstCount: 0 };
  const g = (o: Partial<Parameters<typeof C.coverageGate>[0]>) => C.coverageGate({ group: "expiring", left, priceUnits: 20_000n, first: false, closed: false, ...o });
  assert.equal(g({}), "ok");
  assert.equal(g({ priceUnits: 20_001n }), "cap");
  assert.equal(g({ group: "asked", priceUnits: 5_001n }), "cap");
  assert.equal(g({ left: { ...left, units: 10_000_000n }, priceUnits: 50_001n }), "cap");
  assert.equal(g({ left: { ...left, count: 0 } }), "cap");
  assert.equal(g({ first: true }), "cap");
  assert.equal(g({ first: true, left: { ...left, firstCount: 1 } }), "ok");
  assert.equal(g({ priceUnits: null }), "price_unknown");
  assert.equal(g({ left: null }), "closed");
  assert.equal(g({ group: undefined }), "closed");
  assert.equal(g({ closed: true }), "closed");
});

test("runL1Batch refuses to combine the coverage run with another run kind", async () => {
  const { runL1Batch } = await import("@/lib/observatory/l1-runner");
  for (const other of [{ onlyOwnChain: true }, { onlyEndpointId: "00000000-0000-4000-8000-0000000000e1" }, { longWaitPaidTimeoutMs: 60_000 }]) {
    await assert.rejects(() => runL1Batch({ onlyCoverage: true, ...other }), /onlyCoverage cannot be combined/);
  }
});

test("the route is authorized, and answers coverage_off before the lease and the database when the limits are unset", async (t) => {
  const keys = ["CRON_SECRET", "L1_COVERAGE_MAX_PER_DAY", "L1_COVERAGE_MAX_USD_PER_DAY", "DATABASE_URL"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  });
  for (const k of keys) delete process.env[k];
  process.env.CRON_SECRET = "test-cron-secret-coverage-000000000000";
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/cron/l1-coverage/route");
  const url = "http://localhost/api/cron/l1-coverage";
  assert.equal((await GET(new NextRequest(url))).status, 403);
  const auth = { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } };
  const off = await GET(new NextRequest(url, auth));
  assert.equal(off.status, 200);
  assert.deepEqual(await off.json(), { ok: true, skipped: "coverage_off" });
  process.env.L1_COVERAGE_MAX_PER_DAY = "1";
  process.env.L1_COVERAGE_MAX_USD_PER_DAY = "1";
  assert.notDeepEqual(await (await GET(new NextRequest(url, auth))).json(), { ok: true, skipped: "coverage_off" });
});

test("the route shares the l1-purchase lease and never fires in the same minute as another purchase run", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-coverage/route.ts"), "utf8");
  assert.match(route, /acquireLeaseFailClosed\("l1-purchase", 330\)/);
  assert.match(route, /export const maxDuration = 300/);
  const at = (x: string) => route.indexOf(x);
  assert.ok(at("authorizeCron(request)") > 0 && at("coverageLimits() === null") > at("authorizeCron(request)"));
  assert.ok(at('acquireLeaseFailClosed("l1-purchase"') > at("coverageLimits() === null"), "the off answer comes before the lease");
  const { crons } = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  const mine = crons.filter((c) => c.path === "/api/cron/l1-coverage");
  assert.deepEqual(mine.map((c) => c.schedule), ["50 3,9,15,21 * * *"]);
  for (const c of crons.filter((c) => c.path !== "/api/cron/l1-coverage" && /^[0-9,]+$/.test(c.schedule.split(" ")[0]))) {
    assert.ok(!c.schedule.split(" ")[0].split(",").includes("50"), c.path);
  }
});
