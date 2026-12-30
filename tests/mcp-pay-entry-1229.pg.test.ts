// /mcp と /mcp/pay の日の枠（鍵なし 100 回）と利用の数が 1 つに合算される（2026-12-29）。本物のルートと本物の DB。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/mcp-pay-entry-1229.pg.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps } from "./helpers/keyless-verdict-deps";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("mcp pay entry limits (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "mcp-pay-entry-pepper";
  delete process.env.MCP_ENABLED;

  const delayedUsage: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => {
    delayedUsage.push(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
      await task();
    });
  });
  after(() => setAfterResponseSchedulerForTest(null));

  async function drainDelayedUsage() {
    while (delayedUsage.length > 0) {
      const batch = delayedUsage.splice(0);
      await Promise.all(batch.map((run) => run()));
    }
  }

  const IP = "198.51.100.141";
  type Result = { isError?: boolean; content: { text: string }[] };

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    setMcpDepsForTest({
      ...(keylessVerdictDeps() as object),
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
      findUntested: async () => [],
    } as never);
    const db = getDb()!;
    await db.execute(sql`TRUNCATE keyless_daily_usage, ip_rate_limits, client_usage_daily`);
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { keylessDailyRowId, readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const hash = (await keylessDailyIpHash(IP))!;
    return {
      burn: (n: number) =>
        db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${keylessDailyRowId(hash, "mcp")}, ${utcDay()}::date, ${n})
          ON CONFLICT (ip_hash, day) DO UPDATE SET count = ${n}`),
      used: async () => (await readKeylessDailyCount(hash, "mcp")) ?? 0,
      usage: async () => {
        const out = (await db.execute(sql`SELECT route, sum(count)::int AS n FROM client_usage_daily GROUP BY route ORDER BY route`)) as unknown;
        const rows = (Array.isArray(out) ? out : (out as { rows: unknown[] }).rows) as { route: string; n: number }[];
        return Object.fromEntries(rows.map((r) => [r.route, r.n]));
      },
    };
  }

  async function call(entry: "full" | "pay", name: string, args: object, method = "tools/call"): Promise<Result> {
    const { POST } = entry === "full" ? await import("@/app/api/mcp/route") : await import("@/app/api/mcp/pay/route");
    const params = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } : { name, arguments: args };
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/mcp${entry === "pay" ? "/pay" : ""}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "x-real-ip": IP },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const text = await res.text();
    assert.equal(res.status, 200, text);
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return (JSON.parse(line ? line.slice(5) : text) as { result: Result }).result;
  }
  const find = (entry: "full" | "pay") => call(entry, "find_x402_sellers", { query: "weather" });
  const check = (entry: "full" | "pay") => call(entry, "check_x402_seller", { url: "https://nobody-here.example/x" });

  const TEST1_USAGE = { "mcp:check_x402_seller": 3, "mcp:find_x402_sellers": 6 } as const;

  test("日の枠: 2 つの入口を合わせて 100 回。check_x402_seller はどちらでも数えない", async () => {
    const s = await setup();
    await s.burn(97);
    assert.notEqual((await find("full")).isError, true);
    assert.notEqual((await find("pay")).isError, true);
    assert.equal(await s.used(), 99);
    await check("pay");
    await check("full");
    assert.equal(await s.used(), 99, "check は数えない");
    assert.notEqual((await find("pay")).isError, true);
    const [pay, full] = [await find("pay"), await find("full")];
    for (const r of [pay, full]) {
      assert.equal(r.isError, true);
      const said = JSON.parse(r.content[0]!.text) as { error: string; limit: number; message: string; get_key_url: string };
      assert.deepEqual([said.error, said.limit], ["keyless_daily_limit", 100]);
      assert.match(said.message, /limited to 100 per UTC day/);
      assert.ok(said.get_key_url);
    }
    assert.notEqual((await check("pay")).isError, true, "枠の後も確認は答える");
    await drainDelayedUsage();
    assert.deepEqual(await s.usage(), TEST1_USAGE);
  });

  test("利用の数: どちらの入口も同じ route の行に足す", async () => {
    const s = await setup();
    for (const e of ["full", "pay"] as const) {
      await call(e, "", {}, "initialize");
      await find(e);
      await check(e);
    }
    const want = { "mcp:check_x402_seller": 2, "mcp:find_x402_sellers": 2, "mcp:initialize": 2 };
    await drainDelayedUsage();
    assert.deepEqual(await s.usage(), want);
  });
}