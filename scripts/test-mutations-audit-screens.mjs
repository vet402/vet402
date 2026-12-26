#!/usr/bin/env node
/**
 * audit-screens r3 変異。1本ずつ前景・timeout 付き。
 * 用法: node scripts/test-mutations-audit-screens.mjs <1-4>
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const testFile = "tests/audit-screens.test.ts";
const checkScript = "scripts/check-pages-db-down.mjs";

const MUTATIONS = {
  1: {
    file: "src/lib/public/records-read.ts",
    find: "throw new PublicRecordsUnavailableError();",
    replace: "return recordsUnread;",
    test: "audit",
  },
  2: {
    file: "src/app/error.tsx",
    find: "recordsUnread={recordsUnread}",
    replace: "recordsUnread={false}",
    test: "audit",
  },
  3: {
    file: "src/app/leaderboard/page.tsx",
    find: "if (isRecordsUnread(boardRead)) {",
    replace: "if (false && isRecordsUnread(boardRead)) {",
    test: "check",
  },
  4: {
    file: "src/lib/mcp/tools.ts",
    find: 'fitBudget(out, ["reasons", "l1_purchases"]);',
    replace: 'fitBudget(out, ["reasons", "reason_codes", "l1_purchases"]);',
    test: "audit",
  },
};

const n = process.argv[2];
const m = MUTATIONS[n];
if (!m) {
  console.error("usage: node scripts/test-mutations-audit-screens.mjs <1-4>");
  process.exit(2);
}

const path = join(ROOT, m.file);
const original = readFileSync(path, "utf8");
if (!original.includes(m.find)) {
  console.error(`mut${n}: find string missing in ${m.file}`);
  process.exit(2);
}
writeFileSync(path, original.replace(m.find, m.replace));
console.log(`mut${n}: applied to ${m.file}`);

let cmd;
let args;
if (m.test === "check") {
  cmd = "node";
  args = [checkScript];
} else {
  cmd = "npx";
  args = ["tsx", "--test", "--test-concurrency=2", testFile];
}

const r = spawnSync(cmd, args, {
  cwd: ROOT,
  encoding: "utf8",
  timeout: 600_000,
  env: { ...process.env, DATABASE_URL: undefined },
});
writeFileSync(path, original);
console.log(`mut${n}: reverted ${m.file}`);

if (r.status !== 0) {
  console.log("test failed as expected for mutation", n);
  process.exit(0);
}
console.error(`mut${n}: expected test failure but passed`);
if (r.stdout) console.error(r.stdout.slice(0, 2000));
if (r.stderr) console.error(r.stderr.slice(0, 2000));
process.exit(1);