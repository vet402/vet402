#!/usr/bin/env node
/**
 * audit-screens r4 変異。1本ずつ前景・timeout 付き。
 * 用法: node scripts/test-mutations-audit-screens.mjs <1-5>
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const testFile = "tests/audit-screens.test.ts";
const checkScript = "scripts/check-pages-db-down.mjs";

const MUTATIONS = {
  1: {
    file: "src/lib/public/records-read-errors.ts",
    find: 'readonly digest = PUBLIC_RECORDS_UNREAD_DIGEST;',
    replace: "// digest removed for mutation",
    test: "audit",
  },
  2: {
    file: "src/app/leaderboard/error.tsx",
    find: `import { PublicRouteError } from "@/components/site/PublicRouteError";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <PublicRouteError error={error} reset={reset} title="the leaderboard" />;
}`,
    replace: `import { DocErrorPanel } from "@/components/site/DocRouteFallback";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <DocErrorPanel error={error} reset={reset} title="the leaderboard" />;
}`,
    test: "audit",
  },
  3: {
    file: "src/app/erc-8004/page.tsx",
    find: "requireErc8004MatchOk(matchRead);",
    replace: "/* requireErc8004MatchOk removed for mutation */",
    test: "check",
  },
  4: {
    file: "src/lib/public/records-read.ts",
    find: "throw new PublicRecordsUnavailableError();",
    replace: "return recordsUnread;",
    test: "audit",
  },
  5: {
    file: "src/app/leaderboard/page.tsx",
    find: "if (isRecordsUnread(boardRead)) {",
    replace: "if (false && isRecordsUnread(boardRead)) {",
    test: "check",
  },
};

const n = process.argv[2];
const m = MUTATIONS[n];
if (!m) {
  console.error("usage: node scripts/test-mutations-audit-screens.mjs <1-5>");
  process.exit(2);
}

const path = join(ROOT, m.file);
const original = readFileSync(path, "utf8");
if (!original.includes(m.find)) {
  console.error(`mut${n}: find string missing in ${m.file}`);
  process.exit(2);
}
let mutated = original.replace(m.find, m.replace);
if (m.extraFind && m.extraReplace) {
  if (!mutated.includes(m.extraFind)) {
    console.error(`mut${n}: extra find missing in ${m.file}`);
    process.exit(2);
  }
  mutated = mutated.replace(m.extraFind, m.extraReplace);
}
writeFileSync(path, mutated);
console.log(`mut${n}: applied to ${m.file}`);

let cmd;
let args;
if (m.test === "check") {
  cmd = "node";
  args = [checkScript, "--skip-build"];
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