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
    id: "M1_strip_internal_fields",
    desc: "stop stripping x402_accept from tool JSON",
    apply: (s) =>
      s.replace(
        "  const { x402_accept: _x402, approval_hold_facts: _facts, ...rest } = payload;\n  return rest as T;",
        "  return payload;",
      ),
  },
  {
    id: "M2_preconnect_keep_hold",
    desc: "keep hold row on connect_failed",
    apply: (s) => s.replace(
      'if (response.kind === "connect_failed") {\n    await input.ledger.finalizeApprovalHold({ nowMs: input.nowMs, rowId: held.rowId, drop: true });',
      'if (response.kind === "connect_failed") {\n    await input.ledger.finalizeApprovalHold({ nowMs: input.nowMs, rowId: held.rowId });',
    ),
  },
  {
    id: "M3_missing_spend_rule_triggers",
    desc: "approval without spend_rule on spend_rule_refused",
    apply: (s) => s.replace(
      "if (spendRule === undefined) return false;",
      "if (spendRule === undefined) return true;",
    ),
  },
  {
    id: "M4_untrusted_url_drops_hold",
    desc: "drop hold when approval URL is untrusted",
    apply: (s) =>
      s.replace(
        "    if (approval === null) {\n      return {",
        "    if (approval === null) {\n      await input.ledger.finalizeApprovalHold({ nowMs: input.nowMs, rowId: held.rowId, drop: true });\n      return {",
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
  writeFileSync(TARGET, m.apply(original), "utf8");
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
  console.error(`${failures} mutation(s) survived`);
  process.exit(1);
}
console.log(`all ${MUTATIONS.length} mutations killed`);