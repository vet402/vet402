// GET /api/v1/find の 200 を、rest:check と同じく client_usage_daily に 1 件足す（DB なし）。
// 書くのは応答の後。400 と Authorization 付きは足さない。記録の失敗は応答を落とさない。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/v1/find/route";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

function harness(opts?: { failUsageWrite?: boolean }) {
  const tasks: Array<() => Promise<void>> = [];
  const seen: string[] = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  __setDbForTests({
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({ returning: async () => [] }),
      }),
    }),
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      seen.push(text);
      if (opts?.failUsageWrite && text.includes("client_usage_daily")) throw new Error("usage write failed");
      return { rows: [] };
    },
  });
  return { tasks, seen };
}

function usageWrites(seen: string[]): string[] {
  return seen.filter((s) => s.includes("client_usage_daily") && !s.includes("client_usage_daily_network"));
}

function findRequest(query: string, extra?: Record<string, string>): NextRequest {
  return new NextRequest(`https://vet402.com/api/v1/find?${query}`, {
    headers: { "user-agent": "curl/8.7.1", "x-real-ip": "203.0.113.50", ...extra },
  });
}

test("GET /api/v1/find?q= の 200 は client_usage_daily に rest:find を 1 件書く", async () => {
  const { tasks, seen } = harness();
  const res = await GET(findRequest("q=weather"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.basis, "q");
  assert.equal(body.input, "weather");
  assert.equal(JSON.stringify(body).includes("rest:find"), false);
  assert.equal(tasks.length, 1);
  assert.equal(usageWrites(seen).length, 0);
  await tasks[0]();
  const writes = usageWrites(seen);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"rest:find"/);
  assert.match(writes[0], /"other"/);
  assert.equal(writes[0].includes("weather"), false);
  assert.equal(writes[0].includes("203.0.113.50"), false);
  assert.equal(writes[0].includes("curl/8.7.1"), false);
});

test("GET /api/v1/find?url= の 200 は client_usage_daily に rest:find を 1 件書く", async () => {
  const { tasks, seen } = harness();
  const pasted = "https://api.example.com/v1/weather/forecast";
  const res = await GET(findRequest(`url=${encodeURIComponent(pasted)}`));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.basis, "url");
  assert.equal(tasks.length, 1);
  assert.equal(usageWrites(seen).length, 0);
  await tasks[0]();
  const writes = usageWrites(seen);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"rest:find"/);
  assert.match(writes[0], /"other"/);
  assert.equal(writes[0].includes("api.example.com"), false);
});

test("GET /api/v1/find の 400 と Authorization 付きは client_usage_daily に足さない", async () => {
  const both = harness();
  const bad = await GET(findRequest(`q=weather&url=${encodeURIComponent("https://api.example.com/x")}`));
  assert.equal(bad.status, 400);
  assert.equal(both.tasks.length, 0);

  const keyed = harness();
  const authed = await GET(findRequest("q=weather", { authorization: "Bearer vk_x" }));
  assert.equal(authed.status, 200);
  assert.equal(keyed.tasks.length, 0);
  const body = await authed.json();
  assert.equal(body.basis, "q");
});

test("GET /api/v1/find の記帳が失敗しても 200 のまま", async () => {
  const { tasks } = harness({ failUsageWrite: true });
  const res = await GET(findRequest("q=weather"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.basis, "q");
  assert.equal(tasks.length, 1);
  await tasks[0]();
});
