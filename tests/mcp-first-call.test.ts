// MCP tools/list の説明と、初回 tools/call で失敗しやすい入力のエラー文を固定する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { ERROR_TEXT, INPUT_TEXT, SERVER_INSTRUCTIONS, TOOL_TEXT } from "@/lib/mcp/text";
import { parseBody } from "./mcp-route.test";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";
process.env.PRICE_REFERENCE_ENABLED = "true";

const V2025 = { "mcp-protocol-version": "2025-06-18" };
const init = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1.0.0" } },
};
const call = (name: string, args: Record<string, unknown>, id = 9) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

let ipSeq = 0;
const freshIp = () => `198.51.100.${++ipSeq % 250}`;

async function post(body: unknown) {
  const { POST } = await import("@/app/api/mcp/route");
  const { NextRequest } = await import("next/server");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-real-ip": freshIp(),
        ...V2025,
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { res, json: parseBody(res.headers.get("content-type") ?? "", text) as { result?: Record<string, unknown> } };
}

function toolError(json: { result?: Record<string, unknown> }): { isError: boolean; message: string; code?: string } {
  const r = json.result as { isError?: boolean; content: { text: string }[] };
  assert.equal(r.isError, true);
  const parsed = JSON.parse(r.content[0].text) as { error?: string; message?: string };
  return { isError: true, message: parsed.message ?? "", code: parsed.error };
}

test("initialize instructions name typical first calls", async () => {
  const i = await post(init);
  const instructions = String((i.json.result as { instructions?: string }).instructions ?? "");
  assert.equal(instructions, SERVER_INSTRUCTIONS);
  assert.match(instructions, /check_x402_seller with url https:\/\/api\.exa\.ai\/search/);
  assert.match(instructions, /tools\/list/);
});

test("tools/list descriptions start with required arguments", async () => {
  await post(init);
  const l = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  const tools = (l.json.result as { tools: { name: string; description: string }[] }).tools;
  assert.equal(tools[0]?.name, "find_x402_sellers");
  for (const name of [
    "check_x402_seller",
    "check_my_x402_endpoint",
    "find_x402_sellers",
    "get_purchase_receipts",
    "safe_pay_plan",
    "check_payment_proof",
    "check_after_payment",
    "check_8004_agent",
    "check_concordium_agent",
    "check_nearai_attestation",
    "get_price_reference",
  ] as const) {
    const t = tools.find((x) => x.name === name);
    assert.ok(t, name);
    assert.equal(t.description, TOOL_TEXT[name].description, name);
    if (name === "find_x402_sellers") {
      assert.match(t.description, /^Which x402 API will actually deliver for this task\?/);
    } else if (name === "check_x402_seller") {
      assert.match(t.description, /^Did this x402 seller deliver when vet402 paid it\?/);
    } else {
      assert.match(t.description, /^Required/, `${name} leads with Required`);
    }
  }
});

test("tools/list inputSchema descriptions match INPUT_TEXT", async () => {
  await post(init);
  const l = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  const tools = (l.json.result as {
    tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[];
  }).tools;
  const seller = tools.find((t) => t.name === "check_x402_seller");
  assert.equal(seller?.inputSchema.properties.url?.description, INPUT_TEXT.url);
  const find = tools.find((t) => t.name === "find_x402_sellers");
  assert.equal(find?.inputSchema.properties.query?.description, INPUT_TEXT.query);
});

type FirstFailCase = {
  tool: string;
  args: Record<string, unknown>;
  code: string;
  hint: RegExp;
};

const FIRST_FAILS: FirstFailCase[] = [
  { tool: "check_x402_seller", args: {}, code: "missing_x402_url", hint: /api\.exa\.ai\/search/ },
  { tool: "check_x402_seller", args: { url: "" }, code: "missing_x402_url", hint: /api\.exa\.ai\/search/ },
  { tool: "check_x402_seller", args: { url: "http://api.exa.ai/search" }, code: "invalid_url", hint: /https:\/\/api\.exa\.ai\/search/ },
  { tool: "check_my_x402_endpoint", args: {}, code: "missing_endpoint_url", hint: /https:\/\// },
  { tool: "find_x402_sellers", args: { query: "" }, code: "invalid_query", hint: /weather/ },
  { tool: "check_payment_proof", args: {}, code: "invalid_body", hint: /eip155:8453/ },
  { tool: "check_payment_proof", args: { network: "eip155:8453" }, code: "invalid_body", hint: /transaction/ },
  { tool: "check_after_payment", args: {}, code: "invalid_body", hint: /eip155:8453/ },
  { tool: "check_after_payment", args: { network: "eip155:8453", transaction: "0x12", url: "http://x.example" }, code: "invalid_url", hint: /https:\/\// },
  { tool: "get_purchase_receipts", args: {}, code: "missing_receipt_target", hint: /export\.csv/ },
  { tool: "safe_pay_plan", args: {}, code: "missing_x402_url", hint: /api\.exa\.ai\/search/ },
  { tool: "check_8004_agent", args: {}, code: "invalid_agent_id", hint: /agentId/ },
  { tool: "check_concordium_agent", args: {}, code: "invalid_concordium_agent", hint: /1350/ },
  { tool: "get_price_reference", args: {}, code: "missing_use_bucket", hint: /weather/ },
];

for (const c of FIRST_FAILS) {
  test(`${c.tool} first-call mistake → ${c.code} with example`, async () => {
    const r = await post(call(c.tool, c.args));
    assert.equal(r.res.status, 200, "input errors stay HTTP 200");
    const err = toolError(r.json);
    assert.equal(err.code, c.code);
    assert.equal(err.message, ERROR_TEXT[c.code as keyof typeof ERROR_TEXT]);
    assert.match(err.message, c.hint);
  });
}

test("find_x402_sellers with empty arguments object returns hint, not an error", async () => {
  const r = await post(call("find_x402_sellers", {}));
  const result = r.json.result as { isError?: boolean; structuredContent?: { note?: string } };
  assert.notEqual(result.isError, true);
  assert.match(String(result.structuredContent?.note ?? ""), /weather/);
});