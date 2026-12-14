// 鍵で通る全ての口の鍵つきの日次（client_usage_keyed_daily）（2026-12-14）。
// guard.ts の authenticateApiRequest を通る口は withKeyedUsage が、MCP の道具は route.ts の countUsage が数える。
// 数えるのは有効な鍵で 2xx を返した呼び出しだけ。鍵なし・無効な鍵・4xx・5xx・例外は数えない。
// 鍵の入口（api_key_entry）は初回だけ。既存の 4 つの口（check・decision・resolve・resources の decision）の
// 1 回 1 行は tests/client-usage-weekly.pg.test.ts が固定している（route ごとの件数をそのまま比べる）。
//
// Run: TEST_DATABASE_URL=postgres:///vouch_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/keyed-usage-all-routes.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ELIZA_UA = "elizaos-plugin-vet402-check/0.1.2";

if (!TEST_DB) {
  test("keyed usage on every keyed route (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("keyed 2xx on guard routes and MCP tools count once per call per route; keyless, bad key, 4xx, 5xx do not", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { authenticateApiRequest } = await import("@/lib/api/guard");
    const { withKeyedUsage } = await import("@/lib/api/client-usage-keyed");
    const watchlist = await import("@/app/api/v1/watchlist/route");
    const webhooks = await import("@/app/api/v1/webhooks/route");
    const { POST: mcpPOST } = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");

    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];
    execFileSync(
      "psql",
      [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-07-client-usage-keyed-paid.sql")],
      { stdio: "pipe" },
    );
    await db.execute(sql`TRUNCATE client_usage_keyed_daily, api_key_entry, client_usage_daily, ip_rate_limits`);

    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const saved = {
      daily: process.env.KEYLESS_DAILY_X402,
      pepper: process.env.API_KEY_PEPPER,
      proxy: process.env.PROXY_HEADER_SOURCE,
    };
    delete process.env.KEYLESS_DAILY_X402;
    process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyed-usage-all-routes-pepper";
    process.env.PROXY_HEADER_SOURCE = "generic";
    t.after(() => {
      setAfterResponseSchedulerForTest(null);
      for (const [k, v] of [
        ["KEYLESS_DAILY_X402", saved.daily],
        ["API_KEY_PEPPER", saved.pepper],
        ["PROXY_HEADER_SOURCE", saved.proxy],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };
    let ipSeq = 10;
    const nextIp = () => `198.51.100.${++ipSeq}`;
    const keyed = async () =>
      rows(
        await db.execute(sql`SELECT client, route, count::int AS n FROM client_usage_keyed_daily ORDER BY route, client`),
      ).map((r) => `${r.route} ${r.client} ${r.n}`);
    const rest = (path: string, init: { method?: string; key?: string | null; body?: unknown } = {}) =>
      new NextRequest(`http://localhost${path}`, {
        method: init.method ?? "GET",
        headers: {
          "x-forwarded-for": nextIp(),
          "user-agent": ELIZA_UA,
          ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });

    const key = await createApiKey({ name: "keyed-usage-all-routes" });
    const key2 = await createApiKey({ name: "keyed-usage-all-routes-2" });

    await t.test("keyed GET /api/v1/watchlist (2xx) adds one row per call under rest:watchlist", async () => {
      const r1 = await watchlist.GET(rest("/api/v1/watchlist", { key: key.key }));
      assert.equal(r1.status, 200, await r1.clone().text());
      await drain();
      assert.deepEqual(await keyed(), [`rest:watchlist ${ELIZA_UA} 1`]);
      const r2 = await watchlist.GET(rest("/api/v1/watchlist", { key: key.key }));
      assert.equal(r2.status, 200);
      await drain();
      assert.deepEqual(await keyed(), [`rest:watchlist ${ELIZA_UA} 2`]);
      // 応答は変えない（本文は今までの形のまま）
      assert.deepEqual(await r2.json(), { watchlist: [] });
    });

    await t.test("another keyed route is its own row; the key entry is written once at the first call", async () => {
      const r = await webhooks.GET(rest("/api/v1/webhooks", { key: key.key }));
      assert.equal(r.status, 200, await r.clone().text());
      await drain();
      assert.deepEqual(await keyed(), [`rest:watchlist ${ELIZA_UA} 2`, `rest:webhooks ${ELIZA_UA} 1`]);
      const entry = rows(
        await db.execute(sql`SELECT client, route FROM api_key_entry WHERE api_key_id = ${key.id}::uuid`),
      );
      assert.deepEqual(entry, [{ client: ELIZA_UA, route: "rest:watchlist" }]);
    });

    await t.test("keyless, invalid key, 4xx and 5xx add nothing", async () => {
      const before = await keyed();
      const noKey = await watchlist.GET(rest("/api/v1/watchlist"));
      assert.equal(noKey.status, 401);
      const badKey = await watchlist.GET(rest("/api/v1/watchlist", { key: "vouch_live_not_a_real_key" }));
      assert.equal(badKey.status, 401);
      // 4xx: 鍵は有効だが本文が形に合わない
      const bad = await watchlist.POST(rest("/api/v1/watchlist", { method: "POST", key: key2.key, body: { targetType: "nope" } }));
      assert.ok(bad.status >= 400 && bad.status < 500, String(bad.status));
      // 5xx と例外: 有効な鍵で照合した後にハンドラが 503 を返す・投げる
      const failing = withKeyedUsage("rest:watchlist", async (req: Request) => {
        const auth = await authenticateApiRequest(req);
        assert.ok(auth.ok);
        return new Response(null, { status: 503 });
      });
      assert.equal((await failing(rest("/api/v1/watchlist", { key: key2.key }))).status, 503);
      const throwing = withKeyedUsage("rest:watchlist", async (req: Request): Promise<Response> => {
        await authenticateApiRequest(req);
        throw new Error("boom");
      });
      await assert.rejects(throwing(rest("/api/v1/watchlist", { key: key2.key })), /boom/);
      await drain();
      assert.deepEqual(await keyed(), before);
      const entry2 = rows(await db.execute(sql`SELECT 1 FROM api_key_entry WHERE api_key_id = ${key2.id}::uuid`));
      assert.equal(entry2.length, 0, "no key entry for a key that never got a 2xx");
    });

    await t.test("keyed MCP tool call (answered) adds one row under the tool's route; keyless and bad key do not", async () => {
      const send = (body: unknown, headers: Record<string, string> = {}) =>
        mcpPOST(
          new NextRequest("http://localhost:3000/api/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2025-06-18",
              "x-real-ip": nextIp(),
              "user-agent": "grok-bot/1.0",
              ...headers,
            },
            body: JSON.stringify(body),
          }),
        );
      const call = { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "check_x402_seller", arguments: { url: "https://nobody-here.example/x" } } };
      const before = await keyed();
      const keylessRes = await send(call);
      assert.equal(keylessRes.status, 200, await keylessRes.clone().text());
      const badRes = await send(call, { authorization: "Bearer vouch_live_not_a_real_key" });
      assert.equal(badRes.status, 200);
      await drain();
      assert.deepEqual(await keyed(), before, "keyless and bad-key MCP calls are not keyed");

      const ok = await send(call, { authorization: `Bearer ${key.key}` });
      assert.equal(ok.status, 200);
      const text = await ok.text();
      assert.match(text, /"result"/);
      await drain();
      assert.deepEqual(await keyed(), [
        `mcp:check_x402_seller grok-bot 1`,
        `rest:watchlist ${ELIZA_UA} 2`,
        `rest:webhooks ${ELIZA_UA} 1`,
      ]);
      // initialize は道具の呼び出しではないので、鍵つきでも数えない
      await send(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Cursor", version: "1.0.0" } } },
        { authorization: `Bearer ${key.key}` },
      );
      await drain();
      assert.equal((await keyed()).length, 3);
    });
  });
}
