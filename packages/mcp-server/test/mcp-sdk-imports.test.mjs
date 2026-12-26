// MCP src must not reach into the monorepo SDK dist (sdk-s2b design).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dirname, "../src");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

test("mcp-server src has no ../../sdk/dist imports", () => {
  const files = walk(SRC);
  const bad = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    if (text.includes("../../sdk/dist")) bad.push(f);
  }
  assert.deepEqual(bad, []);
});

test("built payment-answer-ack does not import monorepo sdk dist", () => {
  const js = readFileSync(join(import.meta.dirname, "../dist/payment-answer-ack.js"), "utf8");
  assert.doesNotMatch(js, /\.\.\/\.\.\/sdk\/dist/);
  const holder = readFileSync(join(import.meta.dirname, "../dist/sdk-can-hold.js"), "utf8");
  assert.match(holder, /@vet402\/sdk/);
});