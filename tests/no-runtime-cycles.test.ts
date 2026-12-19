// Run: npx tsx --test tests/no-runtime-cycles.test.ts
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";

test("src に実行時の循環 import がない", { timeout: 60_000 }, () => {
  const result = spawnSync(
    "npx",
    ["madge", "--circular", "--extensions", "ts,tsx", "--ts-config", "tsconfig.json", "src"],
    { encoding: "utf8" },
  );
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.equal(result.status, 0, output);
  assert.match(output, /No circular dependency found/);
});
