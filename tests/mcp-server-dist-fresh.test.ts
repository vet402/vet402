// The committed packages/mcp-server/dist must match its src (2026-12-06, SAFE_PAY phase 2).
//
// Before this, dist said MCP_VERSION 0.3.3 while src and package.json said 0.3.4, so every
// `npm run mcp:test` rebuilt dist and left the working tree dirty, and the Claude plugin that starts
// dist/index.js (tests/agent-skill-plugin.test.ts) ran older code than src. This test does not build:
// it reads what is committed, so a src change without a rebuilt dist fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PKG = join(process.cwd(), "packages/mcp-server");

test("every src module has a built dist module", () => {
  const missing = readdirSync(join(PKG, "src"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.replace(/\.ts$/, ".js"))
    .filter((f) => !existsSync(join(PKG, "dist", f)));
  assert.deepEqual(missing, [], `dist is missing ${missing.join(", ")}. Run npm run build in packages/mcp-server and commit dist.`);
});

test("dist carries the same version as package.json and src", () => {
  const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as { version: string };
  const distVersion = readFileSync(join(PKG, "dist/version.js"), "utf8").match(/MCP_VERSION = "([^"]+)"/)?.[1];
  const distServer = readFileSync(join(PKG, "dist/index.js"), "utf8").match(/version: "(\d+\.\d+\.\d+)"/)?.[1];
  assert.equal(distVersion, pkg.version, "dist/version.js is older than package.json");
  assert.equal(distServer, pkg.version, "dist/index.js McpServer version is older than package.json");
});

test("every tool name registered in src is in dist/index.js", () => {
  const src = readFileSync(join(PKG, "src/index.ts"), "utf8");
  const dist = readFileSync(join(PKG, "dist/index.js"), "utf8");
  const names = [...src.matchAll(/server\.tool\(\s*"([a-z_0-9]+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 8, `found only ${names.length} tools in src`);
  for (const n of names) assert.ok(dist.includes(`"${n}"`), `dist/index.js has no tool ${n}`);
});
