// MCP の接続の印と段の語（src/lib/kpi/mcp-steps.ts）を DB なしで固定する。書いた行は tests/mcp-steps-1230.pg.test.ts。
// env -u DATABASE_URL npx tsx --test tests/mcp-steps-1230.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { SITE_EVENTS } from "@/lib/site-events";
import { issueMcpSessionId, mcpFailure } from "@/lib/kpi/mcp-steps";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";
afterEach(() => {
  delete process.env.MCP_SESSION_ID_ENABLED;
  delete process.env.ENTRY_STEPS_ENABLED;
  setAfterResponseSchedulerForTest(null);
});

let ip = 0;
async function post(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/mcp/route");
  return POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-real-ip": `198.51.100.${++ip}`, "user-agent": "node", ...headers },
      body: JSON.stringify(body),
    }),
  );
}
const init = (name = "some-agent") => ({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name, version: "1.0.0" } } });
const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
const idOf = (r: Response) => r.headers.get("mcp-session-id");

test("initialize answers with a fresh random id, and the body does not change", async () => {
  const a = await post(init());
  const b = await post(init());
  assert.match(idOf(a) ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(idOf(a), idOf(b));
  process.env.MCP_SESSION_ID_ENABLED = "false";
  const off = await post(init());
  assert.equal(idOf(off), null);
  assert.equal(await a.text(), await off.text());
});

test("no id on other methods, on crawlers, on vet402's own checks, and on 2026-07-28 requests", async () => {
  assert.equal(idOf(await post(list)), null);
  assert.equal(idOf(await post(list, { "mcp-session-id": "x" })), null, "an id is not echoed");
  assert.equal(idOf(await post(init("mcp-registry-probe"))), null);
  assert.equal(idOf(await post(init("kizuna-eval"))), null);
  assert.equal(idOf(await post(init(), { "user-agent": "kizuna-eval/1" })), null);
  assert.equal(idOf(await post(init(), { "mcp-protocol-version": "2026-07-28" })), null);
});

test("a successful initialize under 2026-07-28 still gets no id", () => {
  const ask = (v: string) =>
    issueMcpSessionId(new Request("http://localhost:3000/mcp", { method: "POST", headers: { "mcp-protocol-version": v } }), init(), "application/json", '{"result":{}}');
  assert.ok(ask("2025-11-25"));
  assert.equal(ask("2026-07-28"), null);
  assert.equal(ask("2027-01-01"), null);
});

test("a request without an id, with an unknown id or with a very long id gets the same 200", async () => {
  const plain = await post(list);
  const want = await plain.text();
  assert.equal(plain.status, 200);
  for (const id of ["never-issued", "x".repeat(4000)]) {
    const r = await post(list, { "mcp-session-id": id });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), want);
  }
});

test("DELETE stays 405, which the specification allows", async () => {
  const { DELETE } = await import("@/app/api/mcp/route");
  assert.equal((await DELETE()).status, 405);
});

test("steps are off unless ENTRY_STEPS_ENABLED is true: nothing is scheduled for initialize and tools/list beyond today's counts", async () => {
  const count = async () => {
    let n = 0;
    setAfterResponseSchedulerForTest(() => void n++);
    await post(init());
    await post(list);
    return n;
  };
  assert.equal(await count(), 1, "client_usage_daily only");
  process.env.ENTRY_STEPS_ENABLED = "1";
  assert.equal(await count(), 1, "only the word true turns it on");
  process.env.ENTRY_STEPS_ENABLED = "true";
  assert.equal(await count(), 3);
});

test("the browser beacon cannot write these events", () => {
  for (const e of ["mcp_step", "entry_refused", "entry_first_call", "entry_call"]) assert.ok(!(SITE_EVENTS as readonly string[]).includes(e), e);
});

test("mcpFailure returns a word from a fixed list and never text from the answer", () => {
  const json = (v: unknown) => ({ contentType: "application/json", body: JSON.stringify(v) });
  const tool = (text: string) => json({ result: { isError: true, content: [{ type: "text", text }] } });
  assert.equal(mcpFailure(json({ result: { tools: [] } })), null);
  assert.equal(mcpFailure({ contentType: "text/event-stream", body: `event: message\ndata: ${JSON.stringify({ result: {} })}\n\n` }), null);
  assert.equal(mcpFailure({ stopped: "daily_limit" }), "daily_limit");
  assert.equal(mcpFailure(json({ error: { code: -32602, message: "secret.example" } })), "rpc-32602");
  assert.equal(mcpFailure(json({ error: { code: 4242 } })), "rpc_other");
  assert.equal(mcpFailure(tool('{"error":"invalid_url"}')), "invalid_url");
  assert.equal(mcpFailure(tool('{"error":"temporarily_unavailable"}')), "unavailable");
  assert.equal(mcpFailure(tool("Input validation error: secret.example")), "invalid_input");
  for (const text of ['{"error":"secret_example"}', '{"error":"toString"}', "secret.example", ""]) assert.equal(mcpFailure(tool(text)), "tool_error");
});
