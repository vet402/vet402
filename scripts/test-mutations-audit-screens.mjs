#!/usr/bin/env node
/**
 * audit-screens 変異（設計の確かめ方）。1本ずつ前景・timeout 付き。
 * 用法: node scripts/test-mutations-audit-screens.mjs <1-8>
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const testFile = "tests/audit-screens.test.ts";

const MUTATIONS = {
  1: {
    file: "src/app/leaderboard/page.tsx",
    find: "const boardRead = await readPublicRecords(() => fetchLeaderboard(MAX_ROWS));",
    replace: "const boardRead = { ok: false as const };",
  },
  2: {
    file: "src/app/approve/[id]/page.tsx",
    find: "if (!db) {",
    replace: "if (!db) notFound(); if (false) {",
  },
  3: {
    file: "src/app/leaderboard/page.tsx",
    find: "{boardUnread ? (",
    replace: "{false && boardUnread ? (",
  },
  4: {
    file: "src/components/site/home/PasteCheck.tsx",
    find: 'action="/check" method="get"',
    replace: "",
  },
  5: {
    file: "src/lib/mcp/tools.ts",
    find: 'fitBudget(out, ["reasons", "l1_purchases"]);',
    replace: 'fitBudget(out, ["reasons", "reason_codes", "l1_purchases"]);',
  },
  6: {
    file: "src/app/x402/page.tsx",
    find: "readPublicRecordsRevalidated(() => getObservatoryStatsCached())",
    replace: "readPublicRecords(() => getObservatoryStatsCached())",
  },
  7: {
    file: "src/app/agent/[agentId]/page.tsx",
    find: "{identityUnread ? (",
    replace: "{false && identityUnread ? (",
  },
  8: {
    file: "src/app/agent/[agentId]/page.tsx",
    find: "if (!r.ok) return true;",
    replace: "if (!r.ok) return false;",
  },
};

const n = process.argv[2];
const m = MUTATIONS[n];
if (!m) {
  console.error("usage: node scripts/test-mutations-audit-screens.mjs <1-8>");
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

const r = spawnSync(
  "npx",
  ["tsx", "--test", "--test-concurrency=2", testFile],
  { cwd: ROOT, encoding: "utf8", timeout: 120_000, env: { ...process.env, DATABASE_URL: undefined } },
);
writeFileSync(path, original);
console.log(`mut${n}: reverted ${m.file}`);

if (r.status !== 0) {
  console.log("test failed as expected for mutation", n);
  process.exit(0);
}
console.error(`mut${n}: expected test failure but passed`);
process.exit(1);