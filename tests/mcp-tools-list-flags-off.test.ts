// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/mcp-tools-list-flags-off.test.ts
// Fixture 再生成: env -u DATABASE_URL ./node_modules/.bin/tsx tests/helpers/mcp-tools-list-flags-off.ts > tests/fixtures/mcp-tools-list-origin-main.json
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  MCP_TOOLS_LIST_FLAGS_OFF,
  pickMcpToolsListParityTools,
  fetchMcpToolsListFlagsOff,
  type McpToolsListOriginMainFixture,
} from "./helpers/mcp-tools-list-flags-off";

const FIXTURE = join(process.cwd(), "tests/fixtures/mcp-tools-list-origin-main.json");

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function stashEnv(key: string) {
  if (!(key in saved)) saved[key] = process.env[key];
}

function loadFixture(): McpToolsListOriginMainFixture {
  return JSON.parse(readFileSync(FIXTURE, "utf8")) as McpToolsListOriginMainFixture;
}

async function toolsListFlagsOff() {
  delete process.env.DATABASE_URL;
  for (const name of MCP_TOOLS_LIST_FLAGS_OFF) {
    stashEnv(name);
    if (name === "PROTECT_RANKING_BLEND_ENABLED") process.env[name] = "false";
    else delete process.env[name];
  }
  return fetchMcpToolsListFlagsOff();
}

test("flags off: tools/list tool name order matches origin/main", async () => {
  const { toolNames: expected } = loadFixture();
  const actual = await toolsListFlagsOff();
  assert.deepEqual(
    actual.map((t) => (t as { name: string }).name),
    expected,
  );
});

test("flags off: P1-3 parity tools in tools/list match origin/main fixture", async () => {
  const { tools: expected } = loadFixture();
  const actual = await toolsListFlagsOff();
  assert.deepEqual(pickMcpToolsListParityTools(actual), expected);
});