// 道具の数・順・読み書きの別を、実際の tools/list から数えて文書と突き合わせる（2026-12-23）。
// 本番（2026-12-23 に tools/list を読んだ）は GATEWAY_PAY_PLAN_ENABLED だけが点いていて 14 本。
// Run: env -u DATABASE_URL npx tsx --test tests/mcp-docs-tools-1223.test.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { mcpToolList } from "@/lib/mcp/tool-list";
import { MCP_CONNECT_STEPS, MCP_READ_ONLY_LINE } from "@/lib/docs/mcp-first-prompts";
import { MCP_DOCS_INTRO } from "@/lib/docs/mcp-page-text";
import { MCP_DOCS_TOOL_APPROVAL } from "@/lib/docs/mcp-try-in-chat";
import { MCP_TOOLS_LIST_FLAGS_OFF } from "./helpers/mcp-tools-list-flags-off";

const NAMES = [...MCP_TOOLS_LIST_FLAGS_OFF, "GATEWAY_PAY_PLAN_ENABLED", "PROXY_HEADER_SOURCE"];
const saved = Object.fromEntries(NAMES.map((k) => [k, process.env[k]]));
const read = (path: string) => readFileSync(path, "utf8");
type Tool = { name: string; title: string; description: string; annotations: { readOnlyHint: boolean } };
let live: Tool[] = [];

async function toolsList(): Promise<Tool[]> {
  const { POST } = await import("@/app/api/mcp/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-real-ip": "198.51.100.9", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return (JSON.parse(line ? line.slice(5) : text) as { result: { tools: Tool[] } }).result.tools;
}

before(async () => {
  for (const k of NAMES) delete process.env[k];
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.GATEWAY_PAY_PLAN_ENABLED = "true";
  live = await toolsList();
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("mcpToolList is what tools/list returns, also when a flag is off", async () => {
  const brief = (t: Tool) => ({ name: t.name, title: t.title, description: t.description, readOnly: t.annotations.readOnlyHint });
  assert.equal(live.length, 14);
  assert.deepEqual(mcpToolList(), live.map(brief));
  delete process.env.GATEWAY_PAY_PLAN_ENABLED;
  try {
    const without = await toolsList();
    assert.equal(without.length, 13);
    assert.deepEqual(mcpToolList(), without.map(brief));
  } finally {
    process.env.GATEWAY_PAY_PLAN_ENABLED = "true";
  }
});

test("public/llms.txt lists the same MCP tool count, names and order as mcpToolList", () => {
  const savedGateway = process.env.GATEWAY_PAY_PLAN_ENABLED;
  delete process.env.GATEWAY_PAY_PLAN_ENABLED;
  try {
    const names = mcpToolList().map((t) => t.name);
    const line = read("public/llms.txt").split("\n").find((l) => l.includes("Tools (")) ?? "";
    const m = /Tools \((\d+)\), in `tools\/list` order: ([a-z0-9_, ]+)\./.exec(line);
    assert.ok(m, "llms.txt MCP line");
    assert.equal(Number(m[1]), names.length);
    assert.deepEqual(m[2]!.split(", "), names);
  } finally {
    if (savedGateway === undefined) delete process.env.GATEWAY_PAY_PLAN_ENABLED;
    else process.env.GATEWAY_PAY_PLAN_ENABLED = savedGateway;
  }
});

test("quickstart, /ja, llms-install and README list the same tools in the same order", () => {
  const names = live.map((t) => t.name);
  const quickstart = [...read("docs/quickstart.md").matchAll(/^\d+\. `([a-z0-9_]+)`/gm)].map((m) => m[1]);
  assert.deepEqual(quickstart, names);
  const ja = /tools\/list の順は ([a-z0-9_、]+) です/.exec(read("src/app/ja/page.tsx"));
  assert.deepEqual(ja?.[1]!.split("、"), names);
  const install = read("llms-install.md");
  assert.deepEqual([...install.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((m) => m[1]), names);
  assert.match(install, new RegExp(`returns these ${names.length} tools`));
  assert.match(read("README.md"), new RegExp(`The hosted MCP server exposes ${names.length} tools`));
});

test("the MCP section of openapi names every tool and says which ones are not read-only", () => {
  const yaml = read("docs/openapi.yaml");
  const section = yaml.slice(yaml.indexOf("operationId: mcpEntry\n"), yaml.indexOf("operationId: mcpEntryGet"));
  const listed = section.slice(section.indexOf("Tools"), section.indexOf("Limits:"));
  for (const t of live) assert.ok(listed.includes(`\`${t.name}\``), t.name);
  assert.doesNotMatch(section, /all with `readOnlyHint: true`/);
  assert.doesNotMatch(section, /Read only and/);
});

test("the tools that are not read-only are the two approval tools, and no docs text calls every tool a read", () => {
  assert.deepEqual(live.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ["request_payment_approval", "get_payment_approval"]);
  assert.match(MCP_READ_ONLY_LINE, /request_payment_approval/);
  assert.match(MCP_READ_ONLY_LINE, /get_payment_approval/);
  assert.doesNotMatch(MCP_DOCS_INTRO, /read only/);
  assert.doesNotMatch(MCP_DOCS_TOOL_APPROVAL, /allow vet402 tools to run without asking/);
  for (const step of MCP_CONNECT_STEPS) assert.doesNotMatch(step, /the tool is a read/);
  const page = read("src/app/docs/mcp/page.tsx");
  assert.match(page, /mcpToolList\(\)/);
  assert.doesNotMatch(page, /TOOL_NAMES\)\.length|read-only tools|exposes read-only checks/);
});

test("the approval limits on /docs/mcp and in the design doc are the numbers the code uses", async () => {
  const c = await import("@/lib/approve/constants");
  const r = await import("@/lib/approve/rate-limit");
  assert.deepEqual([r.APPROVE_REQUEST_PER_MIN, r.APPROVE_GET_PER_MIN, r.APPROVE_SIGN_PER_MIN], [10, 30, 30]);
  assert.deepEqual([c.APPROVAL_TTL_MS, c.APPROVAL_HEADER_TTL_MS, c.APPROVAL_MAX_AMOUNT_ATOMIC], [900_000, 600_000, "5000000"]);
  const route = read("src/app/api/mcp/route.ts");
  assert.match(route, /bucket: "approve-request", limit: APPROVE_REQUEST_PER_MIN/);
  assert.match(route, /bucket: "approve-get", limit: APPROVE_GET_PER_MIN/);
  const page = read("src/app/docs/mcp/page.tsx");
  for (const name of ["APPROVE_REQUEST_PER_MIN", "APPROVE_GET_PER_MIN", "USER_APPROVAL_CAP_PARAM", "CHECK_GITHUB_REPO_PER_MIN"]) assert.ok(page.includes(name), name);
  const doc = read("docs/design/approve-pay.md");
  const table = doc.slice(doc.indexOf("## Limits"), doc.indexOf("## Threats"));
  assert.match(table, /`approve-request` 10\/min\/IP/);
  assert.match(table, /`approve-get` 30\/min\/IP/);
  assert.match(table, /`approval_max_usd`/);
  assert.match(table, /wallet-check/);
});

test("the fix-first page links to a seller CI page that exists", () => {
  const src = read("src/components/site/sellers/FixFirstPreview.tsx");
  assert.doesNotMatch(src, /href="\/docs\/seller-ci"/);
  assert.match(src, /href="https:\/\/github\.com\/vet402\/vet402\/blob\/main\/docs\/seller-ci\.md"/);
  assert.ok(read("docs/seller-ci.md").length > 0);
});
