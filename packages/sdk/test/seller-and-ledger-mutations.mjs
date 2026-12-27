#!/usr/bin/env node
/** Breaks one rule at a time and checks that its test fails. */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { run, RUN_TIMEOUT_MS } from "../test-mutations-runner.mjs";

const sdkRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(sdkRoot, "..", "..");
const mcpRoot = join(repoRoot, "packages/mcp-server");

const MUTATIONS = [
  {
    id: "solana-mark",
    file: join(sdkRoot, "src/spend-ledger.ts"),
    find: "ledgerRowMatchesPaymentMark(row, nonce)",
    replace: "row.evm !== null && row.evm.nonce === nonce && row.answerPending === true",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "S2 Solana ledger ack",
  },
  {
    id: "delivery-trial0",
    file: join(sdkRoot, "src/delivery-rate.ts"),
    find: "if (!(conclusive > 0)) return null;",
    replace: "if (!(conclusive > 0)) return 1;",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "D3 deliveryRate null",
  },
  {
    id: "canonical-base",
    file: join(sdkRoot, "src/find-buy-quote-probe.ts"),
    find: "const network = canonicalListingNetwork(a.network);",
    replace: "const network = a.network;",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "Q1 quote probe accepts network base",
  },
  {
    id: "approval-ttl",
    file: join(sdkRoot, "src/spend-ledger.ts"),
    find: "return nowMs <= approvalHoldExpiresAtMs(row);",
    replace: "return nowMs - row.at <= APPROVAL_HOLD_TTL_MS;",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "H1 approval hold expires",
  },
  {
    id: "url-host-unify",
    file: join(sdkRoot, "src/x402-pay.ts"),
    find: "if (!loopback && isLocalHost(url.hostname)) {",
    replace: "if (false) {",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "seller URL check: one rule",
  },
  {
    id: "solana-live",
    file: join(sdkRoot, "src/payment-guard.ts"),
    find: "row.svmAnswerPending = holdAck && !ctx.named && row.svm !== null;",
    replace: "row.svmAnswerPending = false;",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/pay-or-refuse-svm.test.mjs"),
    pattern: "S12 holdUntilAcknowledged",
  },
  {
    id: "solana-live-named",
    file: join(sdkRoot, "src/payment-guard.ts"),
    find: "row.svmAnswerPending = holdAck && !ctx.named && row.svm !== null;",
    replace: "row.svmAnswerPending = holdAck && row.svm !== null;",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/pay-or-refuse-svm.test.mjs"),
    pattern: "S12b",
  },
  {
    id: "lock-other-host",
    file: join(sdkRoot, "src/pay-checked.ts"),
    find: 'return typeof row.hostname === "string" && row.hostname.length > 0 ? row.hostname : null;',
    replace: "return localHostname();",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/p1-paychecked-safety-acceptance.test.mjs"),
    pattern: "安全 7b",
  },
  {
    id: "job-in-progress",
    file: join(sdkRoot, "src/find-and-pay.ts"),
    find: "if (running.has(job))",
    replace: "if (false)",
    cwd: sdkRoot,
    test: join(sdkRoot, "test/seller-and-ledger-rules.test.mjs"),
    pattern: "findAndPay concurrent same job",
  },
  {
    id: "find-pay-default",
    file: join(mcpRoot, "src/find-and-pay-tool.ts"),
    find: 'export const DEFAULT_FIND_AND_PAY_MODE: FindAndPayMode = "quote";',
    replace: 'export const DEFAULT_FIND_AND_PAY_MODE: FindAndPayMode = "buy";',
    cwd: mcpRoot,
    test: join(mcpRoot, "test/find-and-pay-tool.test.mjs"),
    pattern: "#3b default mode is quote",
  },
];

function read(path) {
  return readFileSync(path, "utf8");
}

function write(path, text) {
  writeFileSync(path, text, "utf8");
}

async function runOneTest(testPath, pattern, cwd) {
  const args = [
    "--test",
    "--test-force-exit",
    `--test-name-pattern=${pattern}`,
    testPath,
  ];
  return run(process.execPath, args, { cwd, timeoutMs: RUN_TIMEOUT_MS });
}

async function main() {
  const backups = new Map();
  const rows = [];
  for (const m of MUTATIONS) {
    if (!backups.has(m.file)) backups.set(m.file, read(m.file));
    const src = read(m.file);
    if (!src.includes(m.find)) {
      rows.push({ id: m.id, kill: "STALE" });
      continue;
    }
    write(m.file, src.replace(m.find, m.replace));
    const buildCwd = m.file.includes("/mcp-server/") ? mcpRoot : sdkRoot;
    await run("npm", ["run", "build"], { cwd: buildCwd, timeoutMs: 120_000 });
  const r = await runOneTest(m.test, m.pattern, m.cwd);
    const killed = !r.timedOut && r.code !== 0;
    rows.push({ id: m.id, kill: killed ? "KILL" : r.timedOut ? "TIMEOUT" : "SURVIVED" });
    write(m.file, backups.get(m.file));
  }
  await run("npm", ["run", "build"], { cwd: sdkRoot, timeoutMs: 120_000 });
  await run("npm", ["run", "build"], { cwd: mcpRoot, timeoutMs: 120_000 });
  for (const row of rows) console.log(`${row.id}: ${row.kill}`);
  if (rows.some((r) => r.kill !== "KILL")) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
