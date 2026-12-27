// Hosted MCP tools at vet402.com/mcp — README の一覧が実装の TOOL_NAMES と揃う。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(PKG, "..", "..");

test("README Hosted endpoint lists every hosted read-only tool name", () => {
  const readme = readFileSync(join(PKG, "README.md"), "utf8");
  const hosted = JSON.parse(
    readFileSync(join(ROOT, "tests/fixtures/mcp-tools-list-origin-main.json"), "utf8"),
  ).toolNames.filter((name) => name !== "request_payment_approval" && name !== "get_payment_approval");
  for (const name of hosted) {
    assert.ok(readme.includes(`\`${name}\``), `README missing hosted tool ${name}`);
  }
});