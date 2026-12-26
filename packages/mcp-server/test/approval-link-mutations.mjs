/**
 * S2 approval-link mutation checks (§3.6). Break one gate, expect approval tests to fail, restore.
 * Run: node test/approval-link-mutations.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "src/approval-request.ts");
const TEST_FILES = [
  join(ROOT, "test/approval-link-tools.test.mjs"),
  join(ROOT, "test/approval-link.test.mjs"),
];
const TIMEOUT_MS = 120_000;

const original = readFileSync(TARGET, "utf8");

const MUTATIONS = [
  {
    id: "M1_write_retrieval_token_to_ledger",
    desc: "store retrieval_token in approvalExpiresAt on the ledger row",
    apply: (s) =>
      s.replace(
        "approvalExpiresAt: approval.expires_at,",
        "approvalExpiresAt: approval.expires_at + (approval.retrieval_token ?? \"\"),",
      ),
  },
  {
    id: "M2_request_before_hold",
    desc: "call approval MCP before beginApprovalHold",
    apply: (s) => {
      const holdStart = "  const held = await input.ledger.beginApprovalHold(holdInput);";
      const callStart = "  const mcpUrl = (input.env[APPROVAL_MCP_URL_ENV]";
      const responseEnd = '  if (response.kind === "ok") {';
      const iHold = s.indexOf(holdStart);
      const iCall = s.indexOf(callStart);
      const iEnd = s.indexOf(responseEnd);
      if (iHold < 0 || iCall < 0 || iEnd < iCall) return s;
      const holdSection = s.slice(iHold, iCall);
      const callSection = s.slice(iCall, iEnd);
      return s.slice(0, iHold) + callSection + holdSection + s.slice(iEnd);
    },
  },
  {
    id: "M3_ignore_existing_approval_hold",
    desc: "skip approval_pending reuse and call MCP again",
    apply: (s) =>
      s.replace(
        "        if (stored !== null) {\n          return {",
        "        if (false && stored !== null) {\n          return {",
      ),
  },
  {
    id: "M4_drop_hold_without_answer",
    desc: "drop hold row on timeout and unreachable after connect",
    apply: (s) =>
      s.replace(
        '  const timeoutMsg =\n    response.kind === "timeout"',
        '  await input.ledger.finalizeApprovalHold({ nowMs: input.nowMs, rowId: holdRowId, drop: true });\n  const timeoutMsg =\n    response.kind === "timeout"',
      ),
  },
];

function runTests() {
  const r = spawnSync(
    "node",
    ["--test", "--test-force-exit", "--test-concurrency=2", ...TEST_FILES],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        VET402_PAYMENT_JOURNAL: "off",
        VET402_SPEND_DIR: "off",
        VET402_SPEND_RULES: "off",
      },
      encoding: "utf8",
      timeout: TIMEOUT_MS,
    },
  );
  return r.status ?? 1;
}

let failures = 0;
for (const m of MUTATIONS) {
  const mutated = m.apply(original);
  if (mutated === original) {
    console.error(`${m.id}: the source no longer has the text this mutation replaces`);
    failures += 1;
    continue;
  }
  writeFileSync(TARGET, mutated, "utf8");
  const build = spawnSync("npm", ["run", "build"], { cwd: ROOT, encoding: "utf8", timeout: TIMEOUT_MS });
  if (build.status !== 0) {
    console.error(`${m.id}: build failed after mutation`);
    failures += 1;
    writeFileSync(TARGET, original, "utf8");
    continue;
  }
  const status = runTests();
  writeFileSync(TARGET, original, "utf8");
  spawnSync("npm", ["run", "build"], { cwd: ROOT, encoding: "utf8", timeout: TIMEOUT_MS });
  if (status === 0) {
    console.error(`${m.id} SURVIVED (${m.desc})`);
    failures += 1;
  } else {
    console.log(`${m.id} killed`);
  }
}

if (failures > 0) {
  console.error(`${failures} mutation(s) survived or could not run`);
  process.exit(1);
}
console.log(`all ${MUTATIONS.length} mutations killed`);