#!/usr/bin/env node
/** README mppx guard: removing the BLOCK check must turn mppx.test red. */
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sdkRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = join(sdkRoot, "README.md");
const testFile = join(sdkRoot, "test/mppx.test.mjs");
const TIMEOUT_MS = 180_000;
const FIND = `  if (check.recommendation === "BLOCK") {
    throw new Error(\`vet402: \${check.recommendation ?? "no answer"} (\${check.reasonCode})\`);
  }`;
const REPLACE = "  // BLOCK guard removed";

function runMppxTests() {
  return (
    spawnSync(
      process.execPath,
      ["--test", "--test-concurrency=1", `--test-timeout=${TIMEOUT_MS}`, testFile],
      { cwd: sdkRoot, encoding: "utf8", timeout: TIMEOUT_MS + 30_000, env: { ...process.env, DATABASE_URL: undefined } },
    ).status ?? 1
  );
}

function main() {
  if (runMppxTests() !== 0) {
    console.error("baseline mppx tests not green");
    process.exit(1);
  }
  const orig = readFileSync(readme, "utf8");
  if (!orig.includes(FIND)) {
    console.error("STALE: README BLOCK guard not found");
    process.exit(1);
  }
  writeFileSync(readme, orig.replace(FIND, REPLACE));
  try {
    const code = runMppxTests();
    if (code === 0) {
      console.error("SURVIVED: README without BLOCK guard still passed");
      process.exit(1);
    }
    console.log("killed: README BLOCK guard removal");
  } finally {
    writeFileSync(readme, orig);
  }
  if (runMppxTests() !== 0) {
    console.error("restore failed: mppx tests not green after revert");
    process.exit(1);
  }
}

main();