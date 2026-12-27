// tools/list の inputSchema.required と、引数なしの呼び出しが断られる道具の対応（2026-12-28）。
// 最上位に anyOf・oneOf・allOf を置かない。Claude の API はそれを含む道具の一覧ごと 400 で断る
// （input_schema does not support oneOf, allOf, or anyOf at the top level）。
// 「どれか 1 つ」が要る道具は required で書けないので、説明文の Required: … or … に残す。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { NextRequest } from "next/server";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";
// 本番と同じ 14 個にする（gateway_pay_plan は旗が開いている時だけ並ぶ）。
process.env.GATEWAY_PAY_PLAN_ENABLED = "true";

const EITHER_OR = ["check_after_payment", "check_payment_proof", "get_purchase_receipts", "request_payment_approval"];
const REQUIRED: Record<string, string[]> = {
  check_8004_agent: ["agentId"],
  check_concordium_agent: ["agent"],
  check_github_repo: ["url"],
  check_my_x402_endpoint: ["url"],
  check_x402_seller: ["url"],
  gateway_pay_plan: ["address"],
  get_payment_approval: ["id"],
  safe_pay_plan: ["url"],
};
const NONE_NEEDED = ["check_nearai_attestation", "find_x402_sellers"];

type Tool = { name: string; description: string; inputSchema: Record<string, unknown> & { required?: string[]; properties?: Record<string, unknown> } };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function rpc(method: string, params: Record<string, unknown>) {
  const { POST } = await import("@/app/api/mcp/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        "x-real-ip": `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as { result?: Record<string, unknown>; error?: { message: string } };
}

const listed = async () => (await rpc("tools/list", {})).result!.tools as Tool[];

test("tools/list: required names the argument of each tool that refuses {}, and exists in properties", async () => {
  const tools = await listed();
  assert.equal(tools.length, 14);
  const withRequired = Object.fromEntries(tools.filter((t) => t.inputSchema.required?.length).map((t) => [t.name, t.inputSchema.required]));
  assert.deepEqual(withRequired, REQUIRED);
  for (const t of tools) {
    for (const name of t.inputSchema.required ?? []) assert.ok(t.inputSchema.properties?.[name], `${t.name}.${name}`);
    for (const word of ["anyOf", "oneOf", "allOf"]) assert.equal(word in t.inputSchema, false, `${t.name}: ${word} at the top level`);
    if (EITHER_OR.includes(t.name)) assert.match(t.description, /Required: .* or /, t.name);
  }
});

test("calling the 14 tools with {}: the refused ones are those with required plus the either-or ones", async () => {
  // 外には出さない。引数の検査を通った道具は、ここで読み手の失敗になってよい（入力の誤りとは別）。
  globalThis.fetch = (async () => {
    throw new Error("network is off in this test");
  }) as typeof fetch;
  const refused: string[] = [];
  for (const t of await listed()) {
    const r = await rpc("tools/call", { name: t.name, arguments: {} });
    const result = r.result as { isError?: boolean; content?: { text: string }[] } | undefined;
    const text = result?.content?.[0]?.text ?? r.error?.message ?? "";
    if (r.error || (result?.isError && /"error":\s*"(missing_|invalid_)|\b(missing|invalid)_[a-z0-9_]+/.test(text))) refused.push(t.name);
  }
  assert.deepEqual(refused.sort(), [...Object.keys(REQUIRED), ...EITHER_OR].sort());
  for (const name of NONE_NEEDED) assert.equal(refused.includes(name), false, name);
});

test("a missing argument is still answered with the vet402 message, not a schema error", async () => {
  const r = await rpc("tools/call", { name: "check_x402_seller", arguments: {} });
  const result = r.result as { isError?: boolean; content: { text: string }[] };
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /missing_x402_url/);
});

test("the MCP SDK v1 client reads this tools/list", async () => {
  const require = createRequire(join(process.cwd(), "packages/mcp-server/package.json"));
  const { ListToolsResultSchema } = require("@modelcontextprotocol/sdk/types.js") as { ListToolsResultSchema: { parse: (v: unknown) => { tools: Tool[] } } };
  const parsed = ListToolsResultSchema.parse((await rpc("tools/list", {})).result);
  assert.equal(parsed.tools.length, 14);
  assert.deepEqual(parsed.tools.find((t) => t.name === "check_x402_seller")?.inputSchema.required, ["url"]);
});
