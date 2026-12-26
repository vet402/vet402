// ownchain-turn: ?lane=own_chain 専用回と runL1Batch({ onlyOwnChain: true })。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveL1PurchaseLane } from "@/lib/observatory/l1-purchase-lane";

test("resolveL1PurchaseLane: 無しは普段の回", () => {
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("")), "daily");
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("limit=1")), "daily");
});

test("resolveL1PurchaseLane: own_chain が 1 つだけなら専用回", () => {
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("lane=own_chain")), "own_chain");
});

test("resolveL1PurchaseLane: 空・知らない値・重ねて 2 つは invalid", () => {
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("lane=")), "invalid");
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("lane=refresh")), "invalid");
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("lane=own_chain&lane=own_chain")), "invalid");
  assert.equal(resolveL1PurchaseLane(new URLSearchParams("lane=own_chain&lane=refresh")), "invalid");
});

test("runL1Batch refuses onlyOwnChain combined with playground or long-wait options", async () => {
  const { runL1Batch } = await import("@/lib/observatory/l1-runner");
  await assert.rejects(
    () => runL1Batch({ onlyOwnChain: true, onlyEndpointId: "00000000-0000-4000-8000-0000000000e1" }),
    /onlyOwnChain cannot be combined/,
  );
  await assert.rejects(
    () => runL1Batch({ onlyOwnChain: true, longWaitPaidTimeoutMs: 60_000 }),
    /onlyOwnChain cannot be combined/,
  );
  await assert.rejects(
    () =>
      runL1Batch({
        onlyOwnChain: true,
        onlyEndpointId: "00000000-0000-4000-8000-0000000000e1",
        priorityRetestRequestId: "r1",
      }),
    /onlyOwnChain cannot be combined/,
  );
});

test("l1-purchase route reads lane after authorizeCron and before acquireLease", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-purchase/route.ts"), "utf8");
  const authAt = route.indexOf("authorizeCron(request)");
  const laneAt = route.indexOf("const laneMode = resolveL1PurchaseLane");
  const leaseAt = route.indexOf('acquireLeaseFailClosed("l1-purchase"');
  const invalidAt = route.indexOf("invalid_lane");
  assert.ok(authAt >= 0 && laneAt > authAt && invalidAt > laneAt && leaseAt > invalidAt);
  assert.match(route, /status: 400/);
});

test("invalid lane returns 400 without calling runL1Batch (route wires resolveL1PurchaseLane)", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-purchase/route.ts"), "utf8");
  assert.match(route, /laneMode === "invalid"/);
  assert.match(route, /onlyOwnChain: true/);
});

test("dedicated run marks ownChainCandidatesReadFailed on own_chain read failure", () => {
  const runner = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(runner, /if \(dedicatedOwnChain\) summary\.ownChainCandidatesReadFailed = true/);
});

test("unknown lane on l1-purchase GET is 400 before the batch runs", async () => {
  process.env.CRON_SECRET = "test-cron-secret-ownchain-turn-0000000";
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/cron/l1-purchase/route");
  const res = await GET(
    new NextRequest("http://localhost/api/cron/l1-purchase?lane=refresh", {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: string };
  assert.equal(body.error, "invalid_lane");
});