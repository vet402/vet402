// 「つながる → 初めて役に立つ答え」の記録を、本物の Postgres と route の関数まで通して固定する。TEST_DATABASE_URL required.
//   - 印を返す客: 接続ごとに open・list・答え・失敗が同じ caller_hash で並ぶ。旗が切なら、今までの 3 つの道具の行だけ
//   - 印の無い版（2026-07-28）と印を返さない客: 日の合計だけ。社内と巡回は接続の行を持たない
//   - REST: 400 の理由の語、週の最初の口
//   - 要求の中身・印・IP・UA の文字がどの表にも無い。表が無くても、書けなくても、答えは同じ
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("mcp steps (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.VET402_FUNNEL_HMAC_SECRET = "local-test-only";

  test("mcp and rest entry steps on a real database", async (t) => {
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const mcp = await import("@/app/api/mcp/route");
    const check = await import("@/app/api/v1/check/route");
    const find = await import("@/app/api/v1/find/route");
    const decision = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const db = getDb()!;

    const tasks: Promise<unknown>[] = [];
    setAfterResponseSchedulerForTest((task) => void tasks.push(Promise.resolve().then(task)));
    const settle = async () => {
      while (tasks.length > 0) await Promise.all(tasks.splice(0));
    };
    // 毎分の枠も空にする。続けて流すと 429 で落ち、壊した行を見つけたように見える。
    const wipe = () => db.execute(sql`TRUNCATE funnel_events, site_events_daily, client_usage_daily, keyless_caller_days, keyless_week_salts, keyless_carry_bits, ip_rate_limits`);
    const steps = async () => rowsOf<{ h: string; s: string }>(await db.execute(sql`SELECT caller_hash AS h, tool_name AS s FROM funnel_events`)).sort((a, b) => (a.s < b.s ? -1 : 1));
    const totals = async () =>
      rowsOf<{ k: string }>(await db.execute(sql`SELECT event || ' ' || path || ' ' || source || ' ' || count AS k FROM site_events_daily`)).map((r) => r.k).sort();

    const SECRET_IP = "203.0.113.77";
    const post = async (body: unknown, headers: Record<string, string> = {}, path = "/mcp") => {
      const res = await mcp.POST(
        new NextRequest(`http://localhost:3000${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-real-ip": SECRET_IP, "user-agent": "Secret-Agent/9", ...headers },
          body: JSON.stringify(body),
        }),
      );
      const text = await res.text();
      await settle();
      return { status: res.status, text, id: res.headers.get("mcp-session-id") };
    };
    const init = (name: string) => ({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name, version: "1.0.0" } } });
    const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
    const call = (name: string, args: Record<string, unknown>, extra = {}) => ({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args, ...extra } });
    const URL_ASKED = "https://secret-seller.example/private?token=abc";

    t.after(async () => {
      setAfterResponseSchedulerForTest(null);
      delete process.env.ENTRY_STEPS_ENABLED;
      await wipe();
    });

    await t.test("flag on: one connection reads as open, list, failure, answer under one hash", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      const { id } = await post(init("secret-client-name"));
      assert.ok(id);
      const sid = { "mcp-session-id": id };
      await post(list, sid);
      await post(call("check_x402_seller", { url: "no url secret-input" }), sid);
      await post(call("check_x402_seller", { url: URL_ASKED }), sid);
      await post(call("check_payment_proof", {}), sid);
      await post(call("secret_tool", {}), sid);
      const rows = await steps();
      assert.equal(new Set(rows.map((r) => r.h)).size, 1);
      const names = rows.map((r) => r.s);
      for (const want of ["open/other", "list/ok", "fail/check_x402_seller/invalid_url", "ok/check_x402_seller", "fail/unknown_tool/rpc-32602"])
        assert.equal(names.filter((n) => n === want).length, 1, `${want} in ${names.join(", ")}`);
      assert.equal(names.filter((n) => n.startsWith("fail/check_payment_proof/")).length, 1, names.join(", "));
      assert.equal(names.filter((n) => n === "check_x402_seller").length, 2, "today's row per call is unchanged");
      // 2 本目の接続は別の hash
      await post(init("another"));
      assert.equal(new Set((await steps()).map((r) => r.h)).size, 2);
    });

    await t.test("flag off (the default): only the three described tools leave a row", async () => {
      await wipe();
      delete process.env.ENTRY_STEPS_ENABLED;
      const { id } = await post(init("x"));
      const sid = { "mcp-session-id": id! };
      await post(list, sid);
      await post(call("check_x402_seller", { url: URL_ASKED }), sid);
      await post(call("check_payment_proof", {}), sid);
      assert.deepEqual((await steps()).map((r) => r.s), ["check_x402_seller"]);
      assert.deepEqual(await totals(), []);
    });

    await t.test("2026-07-28 clients and clients that drop the id are daily totals, and checks named kizuna- are told apart", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      const meta = (name: string) => ({
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name, version: "2.1.358" }, "io.modelcontextprotocol/clientCapabilities": {} },
      });
      const modern = (method: string, name?: string) => ({ "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(name ? { "mcp-name": name } : {}) });
      const r = await post({ jsonrpc: "2.0", id: 1, method: "server/discover", params: meta("claude-code") }, modern("server/discover"));
      assert.equal(r.status, 200);
      assert.equal(r.id, null);
      // 仕様どおり、新しい版の要求に付いた印は読まない
      await post({ ...list, params: meta("claude-code") }, { ...modern("tools/list"), "mcp-session-id": "ignored" });
      await post(call("check_x402_seller", { url: URL_ASKED }, meta("claude-code")), modern("tools/call", "check_x402_seller"));
      // いちばん長い道具の名前。理由の語が切れない
      await post(call("request_payment_approval", {}, meta("claude-code")), modern("tools/call", "request_payment_approval"));
      await post({ ...list, params: meta("kizuna-eval") }, modern("tools/list"));
      await post(init("mcp-registry-probe"));
      await post(list);
      assert.deepEqual((await steps()).filter((s) => s.s.includes("/")), []);
      assert.deepEqual((await totals()).filter((k) => k.startsWith("mcp_step")), [
        "mcp_step no_session/list/ok other 1",
        "mcp_step no_session_version/fail/request_payment_approval/missing_x402_url claude 1",
        "mcp_step no_session_version/list/ok claude 1",
        "mcp_step no_session_version/list/ok self-monitor 1",
        "mcp_step no_session_version/ok/check_x402_seller claude 1",
        "mcp_step no_session_version/open claude 1",
      ]);
    });

    await t.test("/mcp/pay is its own entry, and a request with a key is marked", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      await post(init("cursor"), {}, "/mcp/pay");
      await post(init("cursor"), { authorization: "Bearer not-a-real-key" });
      assert.deepEqual((await steps()).map((r) => r.s), ["open.pay/cursor", "open/cursor+key"]);
    });

    const get = async (handler: (r: InstanceType<typeof NextRequest>) => Promise<Response>, path: string, ip = SECRET_IP) => {
      const res = await handler(new NextRequest(`http://localhost:3000${path}`, { headers: { "x-real-ip": ip, "user-agent": "vet402-sdk/0.14.0 node" } }));
      const text = await res.text();
      await settle();
      return { status: res.status, text };
    };

    await t.test("REST: reasons of 400 and 404 as words, and the first entry of a caller once a week", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      assert.equal((await get(check.GET, "/api/v1/check?url=secret-input%20x")).status, 400);
      assert.equal((await get(find.GET, "/api/v1/find?query=secret-input")).status, 400);
      const dec = (id: string) => (r: InstanceType<typeof NextRequest>) => decision.GET(r, { params: Promise.resolve({ resourceId: id }) });
      assert.equal((await get(dec("secret-id"), "/api/v1/resources/secret-id/decision?role=payer")).status, 400);
      assert.equal((await get(dec("a".repeat(64)), `/api/v1/resources/${"a".repeat(64)}/decision?role=payer`)).status, 404);
      const seller = `/api/v1/check?url=${encodeURIComponent(URL_ASKED)}`;
      assert.equal((await get(check.GET, seller)).status, 200);
      await get(check.GET, seller);
      await get(check.GET, seller, "203.0.113.78");
      assert.deepEqual(await totals(), [
        "entry_first_call rest:check/new vet402-sdk 2",
        "entry_refused decision vet402-sdk/400/invalid_resource_id 1",
        "entry_refused decision vet402-sdk/404/not_found 1",
        "entry_refused rest:check vet402-sdk/400/invalid_url 1",
        "entry_refused rest:find vet402-sdk/400/invalid_query 1",
      ]);
      // 語の形でない error は other。そのまま残さない
      await wipe();
      const { recordEntryRefusal } = await import("@/lib/kpi/entry-counts");
      for (const error of ["https://secret-seller.example/x", "Secret Words", 7, undefined]) recordEntryRefusal(new Headers({ "user-agent": "node" }), "rest:check", 400, { error });
      await settle();
      assert.deepEqual(await totals(), ["entry_refused rest:check other/400/other 4"]);
      // 旗が切なら何も足さない
      await wipe();
      delete process.env.ENTRY_STEPS_ENABLED;
      await get(check.GET, "/api/v1/check?url=secret-input%20x");
      await get(check.GET, seller);
      assert.deepEqual(await totals(), []);
    });

    await t.test("a call stopped by the minute limit is a daily total and no row, a caller's first entry can be mcp, and /find/<words> is counted apart", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      const { id } = await post(init("x"));
      const sid = { "mcp-session-id": id! };
      await post(call("check_x402_seller", { url: URL_ASKED }), sid);
      process.env.MCP_RATE_PER_MIN = "1";
      try {
        assert.equal((await post(call("check_x402_seller", { url: URL_ASKED }), sid)).status, 429);
      } finally {
        delete process.env.MCP_RATE_PER_MIN;
      }
      assert.deepEqual((await steps()).map((r) => r.s), ["check_x402_seller", "ok/check_x402_seller", "open/other"]);
      const short = await import("@/app/short/find/route");
      const { SHORT_URL_TARGET_HEADER } = await import("@/lib/short-url/proxy");
      const res = await short.GET(new NextRequest("http://localhost:3000/find/weather", { headers: { "x-real-ip": SECRET_IP, "user-agent": "node", [SHORT_URL_TARGET_HEADER]: "/find/weather" } }));
      await settle();
      assert.equal(res.status, 200);
      assert.deepEqual(await totals(), [
        "entry_call url:find other 1",
        "entry_first_call mcp/new other 1",
        "mcp_step session/fail/check_x402_seller/minute_limit other 1",
      ]);
    });

    await t.test("no input, session id, IP, user agent or client name is stored", async () => {
      await wipe();
      process.env.ENTRY_STEPS_ENABLED = "true";
      const { id } = await post(init("secret-client-name"));
      await post(call("check_x402_seller", { url: URL_ASKED }), { "mcp-session-id": id! });
      await post(call("check_x402_seller", { url: "secret-input x" }));
      await get(check.GET, "/api/v1/check?url=secret-input%20x");
      const dump = JSON.stringify([
        rowsOf(await db.execute(sql`SELECT * FROM funnel_events`)),
        rowsOf(await db.execute(sql`SELECT * FROM site_events_daily`)),
        rowsOf(await db.execute(sql`SELECT * FROM keyless_caller_days`)),
      ]);
      assert.ok(dump.length > 200);
      for (const no of ["secret", "Secret", "203.0.113", id!]) assert.ok(!dump.includes(no), no);
    });

    await t.test("without the tables, the answers are the same", async () => {
      process.env.ENTRY_STEPS_ENABLED = "true";
      const want = await post(list);
      await db.execute(sql`ALTER TABLE funnel_events RENAME TO funnel_events_away`);
      await db.execute(sql`ALTER TABLE site_events_daily RENAME TO site_events_daily_away`);
      try {
        const i = await post(init("x"));
        assert.equal(i.status, 200);
        assert.ok(i.id);
        assert.deepEqual(await post(list, { "mcp-session-id": i.id }), want);
        assert.deepEqual(await post(list), want);
        assert.equal((await get(check.GET, "/api/v1/check?url=x%20y")).status, 400);
      } finally {
        await db.execute(sql`ALTER TABLE funnel_events_away RENAME TO funnel_events`);
        await db.execute(sql`ALTER TABLE site_events_daily_away RENAME TO site_events_daily`);
      }
    });
  });
}
