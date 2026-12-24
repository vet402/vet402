/**
 * Mutation checks for find_and_pay guards (s3-mcp-b brief). Run one at a time:
 * node --test-concurrency=1 --test-timeout=120000 test/find-and-pay-mutations.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_TARGET = join(ROOT, "src/find-and-pay-tool.ts");
const DEFAULT_TEST = join(ROOT, "test/find-and-pay-tool.test.mjs");
const TIMEOUT_MS = 120_000;
const mutations = [
  {
    name: "remove_quote_not_saved_gate",
    apply: (s) => s.replace("const quoteSpendPersisted = spendDirResolved !== null;", "const quoteSpendPersisted = true;"),
    expectFail: /quote_not_saved|spend dir off quote/,
  },
  {
    name: "remove_quote_exceeded_next_action",
    apply: (s) => s.replace('c === "quote_exceeded",', ""),
    expectFail: /#6 quote then higher/,
  },
  {
    name: "remove_buy_apiurl_in_sdk",
    target: join(ROOT, "../sdk/src/find-and-buy.ts"),
    test: join(ROOT, "../../mcp-server/test/find-and-pay-stdio.test.mjs"),
    apply: (s) => s.replace(
      '...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),',
      "",
    ),
    expectFail: /#1 stdio buy|#1 buy q=paid/,
  },
];

let failed = 0;
for (const m of mutations) {
  const target = m.target ?? DEFAULT_TARGET;
  const testFile = m.test ?? DEFAULT_TEST;
  const original = readFileSync(target, "utf8");
  const mutated = m.apply(original);
  if (mutated === original) {
    console.log(`SKIP ${m.name} (pattern missed)`);
    failed += 1;
    continue;
  }
  writeFileSync(target, mutated);
  const buildPkg = target.includes("/sdk/") ? join(ROOT, "../sdk") : ROOT;
  spawnSync("npm", ["run", "build"], { cwd: buildPkg, stdio: "ignore" });
  if (target.includes("/sdk/")) {
    spawnSync("npm", ["install", "../sdk", "--no-save"], { cwd: ROOT, stdio: "ignore" });
  } else {
    spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "ignore" });
  }
  const out = spawnSync(process.execPath, ["--test", `--test-timeout=${TIMEOUT_MS}`, testFile], {
    cwd: target.includes("/sdk/") ? ROOT : ROOT,
    encoding: "utf8",
    timeout: TIMEOUT_MS + 10_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  writeFileSync(target, original);
  spawnSync("npm", ["run", "build"], { cwd: join(ROOT, "../sdk"), stdio: "ignore" });
  spawnSync("npm", ["install", "../sdk", "--no-save"], { cwd: ROOT, stdio: "ignore" });
  spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "ignore" });
  const combined = `${out.stdout}\n${out.stderr}`;
  const killed = m.expectFail.test(combined) && out.status !== 0;
  console.log(`${killed ? "KILL" : "SURVIVED"} ${m.name}`);
  if (!killed) failed += 1;
}
process.exit(failed > 0 ? 1 : 0);