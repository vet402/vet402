// stdio 道具の数をコードの登録と文書の数字で突き合わせる（sdk-s3）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");

test("stdio MCP tool count matches packages/mcp-server/src/index.ts registration", () => {
  const src = readFileSync(join(PKG, "src", "index.ts"), "utf8");
  const names = [...src.matchAll(/server\.(?:tool|registerTool)\(\s*\n?\s*"([a-z0-9_]+)"/g)].map((m) => m[1]);
  assert.equal(names.length, 12);
  const readme = readFileSync(join(PKG, "README.md"), "utf8");
  assert.match(readme, /Twelve tools/);
  const rootReadme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.match(rootReadme, /stdio server `@vet402\/mcp-server` exposes 12 tools/);
});