import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LOCAL_MCP_KEYED_TOOLS, LOCAL_MCP_PAYING_TOOLS, LOCAL_MCP_TOOLS } from "@/components/docs/local-mcp-tools";

const index = readFileSync("packages/mcp-server/src/index.ts", "utf8");

/** Each server.tool(...) block: the name and the source up to the next registration. */
function registrations(): { name: string; body: string }[] {
  const starts = [...index.matchAll(/server\.(?:tool|registerTool)\(\s*"([a-z0-9_]+)"/g)];
  return starts.map((m, i) => ({ name: m[1]!, body: index.slice(m.index!, starts[i + 1]?.index ?? index.length) }));
}

test("/docs/api names exactly the tools the local server registers", () => {
  const names = registrations().map((r) => r.name);
  assert.ok(names.length > 0);
  assert.deepEqual([...LOCAL_MCP_TOOLS].sort(), [...names].sort());
});

test("the package README and /docs/api name the same tools as able to sign and pay", () => {
  // buyer.ts is the module that signs. A tool that calls into it, or hands it the signer, is a paying tool.
  const paying = registrations()
    .filter((r) => /\b(payIfTrusted|runFindAndPayTool|runSafePayTool|safePay|findAndPay)\w*\(/.test(r.body))
    .map((r) => r.name)
    .sort();
  assert.deepEqual(paying, [...LOCAL_MCP_PAYING_TOOLS].sort());
});

test("the API reference renders the lists", () => {
  const page = readFileSync("src/components/docs/ApiDocsRest.tsx", "utf8");
  for (const list of ["LOCAL_MCP_PAYING_TOOLS", "LOCAL_MCP_READING_TOOLS", "LOCAL_MCP_KEYED_TOOLS"]) {
    assert.ok(page.includes(`<LocalToolNames names={${list}} />`), list);
  }
  assert.equal(LOCAL_MCP_KEYED_TOOLS.length, 5);
});
