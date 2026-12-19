// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/mcp-tools-list-flags-off.test.ts
// M1: flags off → tools/list matches origin/main (fixture from detached origin/main via tests/helpers/mcp-tools-list-flags-off.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MCP_TOOLS_LIST_FLAGS_OFF, fetchMcpToolsListFlagsOff } from "./helpers/mcp-tools-list-flags-off";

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

test("flags off: tools/list JSON matches origin/main fixture (all tools)", async () => {
  delete process.env.DATABASE_URL;
  for (const name of MCP_TOOLS_LIST_FLAGS_OFF) {
    stashEnv(name);
    delete process.env[name];
  }
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as unknown;
  const actual = await fetchMcpToolsListFlagsOff();
  assert.deepEqual(actual, expected);
});