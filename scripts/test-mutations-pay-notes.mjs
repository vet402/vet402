#!/usr/bin/env node
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
if (!process.env.TEST_DATABASE_URL) {
  console.error("TEST_DATABASE_URL is required: two of the three checks read a database");
  process.exit(1);
}
const targets = [
  {
    file: "src/lib/paid-check/handler.ts",
    find: "keepUnusedOnFailure: true",
    replace: "keepUnusedOnFailure: false",
    test: "env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pay-notes.test.ts",
    expectFail: /not ok \d+ - row1|✖ row1/,
  },
  {
    file: "src/lib/billing/pro-keyless-directory.ts",
    find: "throw new KeylessEnsureRefusedError();",
    replace: "// mutation: ensure guard removed",
    test: "env -u DATABASE_URL npx tsx --test --test-force-exit tests/acct-guard.pg.test.ts",
    expectFail: /Missing expected rejection|keyless_wallet_missing|KeylessEnsureRefusedError/,
  },
  {
    file: "src/lib/billing/pro-keyless-directory.ts",
    find: "const rebound = await this.accountIdForPayer(payer);",
    replace: "const rebound = null as string | null; await this.accountIdForPayer(payer);",
    test: "env -u DATABASE_URL npx tsx --test --test-force-exit tests/acct-guard.pg.test.ts",
    expectFail: /KeylessEnsureRefusedError|keyless_ensure_refused/,
  },
];

function run(cmd) {
  try {
    return { code: 0, out: execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: "pipe", timeout: 120_000 }) };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

let killed = 0;
for (const t of targets) {
  const path = `${ROOT}/${t.file}`;
  const orig = readFileSync(path, "utf8");
  if (!orig.includes(t.find)) {
    console.error(`miss find in ${t.file}`);
    process.exit(1);
  }
  writeFileSync(path, orig.replace(t.find, t.replace));
  const r = run(t.test);
  writeFileSync(path, orig);
  // A run that passes, or that dies before the named test ran, does not count.
  if (r.code === 0 || !t.expectFail.test(r.out)) {
    console.error(`mutation survived: ${t.file}`);
    process.exit(1);
  }
  killed += 1;
  console.log(`killed ${t.file}`);
}
console.log(`mutations killed ${killed}/${targets.length}`);