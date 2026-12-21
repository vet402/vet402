// M1 (feat/trust-p1-3): tools/list with protect / trust rollout flags unset must match origin/main on P1-3 parity tools.
// Fixture: tests/fixtures/mcp-tools-list-origin-main.json — capture on detached origin/main:
//   env -u DATABASE_URL ./node_modules/.bin/tsx tests/helpers/mcp-tools-list-flags-off.ts > tests/fixtures/mcp-tools-list-origin-main.json
function parseBody(ct: string, text: string): Record<string, unknown> {
  if (ct.includes("text/event-stream")) {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line!.slice(5)) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

/** Branch-added or rollout flags that must be unset for origin/main parity. */
export const MCP_TOOLS_LIST_FLAGS_OFF = [
  "PROTECT_RANKING_BLEND_ENABLED",
  "AGENT_TRUST_PROFILE_ENABLED",
  "SAFE_PAY_PLAN_PROTECT_ENABLED",
  "PROTECT_LITE_SESSION_ECONOMIC",
  "PROTECT_DECLARATION_V2_ENABLED",
  "MANDATE_VERIFY_ENABLED",
  "PROTECT_AGREED_TERMS_ENABLED",
  "PARENT_ORDER_REF_ENABLED",
  "PRICE_REFERENCE_ENABLED",
] as const;

/** tools/list entries that P1-3 changes when flags are on; must match origin/main when flags are off. */
export const MCP_TOOLS_LIST_PARITY_TOOL_NAMES = ["safe_pay_plan"] as const;

export type McpToolsListOriginMainFixture = {
  toolNames: string[];
  tools: unknown[];
};

export function normalizeJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJsonKeys);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = normalizeJsonKeys(obj[k]);
    return out;
  }
  return value;
}

function applyFlagsOff(): void {
  delete process.env.DATABASE_URL;
  process.env.PROXY_HEADER_SOURCE = "generic";
  for (const name of MCP_TOOLS_LIST_FLAGS_OFF) {
    if (name === "PROTECT_RANKING_BLEND_ENABLED") process.env[name] = "false";
    else delete process.env[name];
  }
}

let ipSeq = 0;
const freshIp = () => `198.51.100.${++ipSeq % 250}`;

const V2025 = { "mcp-protocol-version": "2025-06-18" };
const init = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "1.0.0" } },
};

/** Full tools/list `result.tools` after initialize (2025-06-18), flags off. */
export async function fetchMcpToolsListFlagsOff(): Promise<unknown[]> {
  applyFlagsOff();
  const { POST } = await import("@/app/api/mcp/route");
  const { NextRequest } = await import("next/server");
  const post = async (body: unknown, extraHeaders: Record<string, string> = {}) => {
    const req = new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-real-ip": freshIp(),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    const res = await POST(req);
    const text = await res.text();
    if (res.status !== 200) throw new Error(`MCP POST ${res.status}: ${text.slice(0, 200)}`);
    return parseBody(res.headers.get("content-type") ?? "", text);
  };
  await post(init, V2025);
  const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, V2025);
  const tools = (listed.result as { tools: unknown[] } | undefined)?.tools;
  if (!Array.isArray(tools)) throw new Error("tools/list missing result.tools");
  return normalizeJsonKeys(tools) as unknown[];
}

export function buildMcpToolsListOriginMainFixture(allTools: unknown[]): McpToolsListOriginMainFixture {
  const toolNames = allTools.map((t) => (t as { name: string }).name);
  const paritySet = new Set<string>(MCP_TOOLS_LIST_PARITY_TOOL_NAMES);
  const tools = allTools.filter((t) => paritySet.has((t as { name: string }).name));
  return { toolNames, tools };
}

export function pickMcpToolsListParityTools(allTools: unknown[]): unknown[] {
  const byName = new Map(allTools.map((t) => [(t as { name: string }).name, t]));
  return MCP_TOOLS_LIST_PARITY_TOOL_NAMES.map((name) => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`tools/list missing parity tool ${name}`);
    return tool;
  });
}

if (process.argv[1]?.endsWith("mcp-tools-list-flags-off.ts")) {
  fetchMcpToolsListFlagsOff().then((tools) => {
    process.stdout.write(JSON.stringify(buildMcpToolsListOriginMainFixture(tools), null, 2) + "\n");
  });
}