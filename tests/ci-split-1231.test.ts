// 2026-12-31: CI の unit / db ジョブ分割が npm test・test:db の中身を漏らさず、必須チェック名を保つ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const CI = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };

/** Top-level `jobs:` entries → job id → block text (includes the id line). */
function jobBlocks(yml: string): Map<string, string> {
  const lines = yml.split("\n");
  const jobsIdx = lines.findIndex((l) => l === "jobs:");
  assert.ok(jobsIdx >= 0, "jobs: not found");
  const map = new Map<string, string>();
  let id: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (id) map.set(id, buf.join("\n"));
  };
  for (let i = jobsIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^  ([a-z0-9-]+):\s*$/);
    if (m) {
      flush();
      id = m[1];
      buf = [line];
      continue;
    }
    if (id && (line.startsWith("    ") || line === "  " || line === "")) {
      buf.push(line);
      continue;
    }
    if (id && line.match(/^  [a-z0-9-]+:/) === null && !line.startsWith(" ")) {
      flush();
      break;
    }
    if (id) buf.push(line);
  }
  flush();
  return map;
}

function jobByExactDisplayName(blocks: Map<string, string>, displayName: string): string {
  const re = new RegExp(`^    name: ${displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
  for (const block of blocks.values()) {
    if (re.test(block)) return block;
  }
  return "";
}

function matrixShardInts(block: string): number[] {
  const shardLine = block
    .split("\n")
    .find((l) => /^\s+shard:\s*\[/.test(l));
  assert.ok(shardLine, `matrix shard list not found in:\n${block.slice(0, 400)}`);
  return [...shardLine.matchAll(/\b(\d+)\b/g)].map((m) => Number(m[1]));
}

function shardDenominator(block: string): number {
  const m = block.match(/\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/);
  assert.ok(m, `expected matrix.shard/N shard denominator in job block`);
  return Number(m[1]);
}

const blocks = jobBlocks(CI);
const unitGate = jobByExactDisplayName(blocks, "typecheck + unit tests");
const dbGate = jobByExactDisplayName(blocks, "db-backed integration tests");

test("ci.yml keeps the two branch-protection job display names", () => {
  assert.ok(unitGate.length > 0, "typecheck + unit tests");
  assert.ok(dbGate.length > 0, "db-backed integration tests");
});

test("aggregator jobs use if: always() and list every split job in needs", () => {
  assert.match(unitGate, /if:\s*always\(\)/);
  assert.match(dbGate, /if:\s*always\(\)/);
  assert.match(unitGate, /needs:\s*\[static,\s*unit-root,\s*unit-packages\]/);
  assert.match(dbGate, /needs:\s*\[db-shard\]/);
});

test("shard matrix sizes match --test-shard denominators (no gap in shard indices)", () => {
  const unitRoot = blocks.get("unit-root") ?? "";
  const dbShard = blocks.get("db-shard") ?? "";
  assert.ok(unitRoot.includes("fail-fast: false"));
  assert.ok(dbShard.includes("fail-fast: false"));

  const unitShards = matrixShardInts(unitRoot).sort((a, b) => a - b);
  const unitDenom = shardDenominator(unitRoot);
  assert.deepEqual(unitShards, Array.from({ length: unitDenom }, (_, i) => i + 1));

  const dbShards = matrixShardInts(dbShard).sort((a, b) => a - b);
  const dbDenom = shardDenominator(dbShard);
  assert.deepEqual(dbShards, Array.from({ length: dbDenom }, (_, i) => i + 1));
});

test("notify-red-main still depends on the aggregator job ids test and db-tests", () => {
  const notify = blocks.get("notify-red-main") ?? "";
  assert.match(notify, /needs:\s*\[test,\s*build/);
  assert.match(notify, /db-tests/);
});

test("every npm test and test:db step group appears in ci.yml or CI shard scripts", () => {
  const testScript = PKG.scripts.test;
  const dbScript = PKG.scripts["test:db"];
  const rootShard = PKG.scripts["test:root-shard"];
  const dbShard = PKG.scripts["test:db-shard"];
  const unitPackages = PKG.scripts["ci:unit-packages"];
  assert.ok(testScript);
  assert.ok(dbScript);
  assert.ok(rootShard);
  assert.ok(dbShard);
  assert.ok(unitPackages);

  const wired = CI + rootShard + unitPackages + dbShard;

  const requiredFromTest = [
    "scripts/report-test-gates.mjs",
    "env -u DATABASE_URL",
    "tsx --test",
    "tests/*.test.ts",
    "npm run sdk:test",
    "npm run middleware:test",
    "npm run mcp:test",
    "npm run rwa:test",
    "npm run vet402:test",
  ];
  for (const needle of requiredFromTest) {
    assert.match(wired, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), needle);
  }

  const requiredFromDb = ["--test-concurrency=1", "--test-force-exit", "grep -l TEST_DATABASE_URL tests/*.test.ts"];
  for (const needle of requiredFromDb) {
    assert.ok(wired.includes(needle), `missing db coverage for ${needle}`);
  }
  assert.match(CI, /test:db-shard/);
  assert.match(CI, /test:root-shard/);
  assert.match(CI, /ci:unit-packages/);
});