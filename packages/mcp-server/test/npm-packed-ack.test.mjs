// Packed @vet402/mcp-server must clear answerPending via @vet402/sdk, not ../../sdk/dist.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MCP_ROOT = join(ROOT, "mcp-server");
const SDK_ROOT = join(ROOT, "sdk");
const dirs = [];

after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function unpack(tgz, destName, stage) {
  const unpackDir = mkdtempSync(join(stage, "u-"));
  execFileSync("tar", ["xzf", tgz, "-C", unpackDir]);
  const vetDir = join(stage, "node_modules", "@vet402");
  mkdirSync(vetDir, { recursive: true });
  execFileSync("mv", [join(unpackDir, "package"), join(vetDir, destName)]);
}

test("packed mcp-server dist has no monorepo sdk relative imports", () => {
  const stage = mkdtempSync(join(tmpdir(), "pack-stage-"));
  dirs.push(stage);
  execFileSync("npm", ["run", "build"], { cwd: SDK_ROOT, stdio: "ignore" });
  execFileSync("npm", ["run", "build"], { cwd: MCP_ROOT, stdio: "ignore" });
  const sdkTgz = execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: SDK_ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .pop();
  const mcpTgz = execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: MCP_ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .pop();
  mkdirSync(join(stage, "node_modules"), { recursive: true });
  unpack(join(stage, sdkTgz), "sdk", stage);
  unpack(join(stage, mcpTgz), "mcp-server", stage);
  const mcpDist = join(stage, "node_modules", "@vet402", "mcp-server", "dist", "payment-answer-ack.js");
  const js = readFileSync(mcpDist, "utf8");
  assert.doesNotMatch(js, /\.\.\/\.\.\/sdk\/dist/);
  const holder = readFileSync(
    join(stage, "node_modules", "@vet402", "mcp-server", "dist", "sdk-can-hold.js"),
    "utf8",
  );
  assert.match(holder, /@vet402\/sdk/);
});