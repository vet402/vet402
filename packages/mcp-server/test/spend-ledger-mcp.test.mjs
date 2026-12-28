// MCP spend ledger: acceptance tests 14–20 (MCP side) and recording paths.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync, writeFileSync,
  chmodSync,
  unlinkSync,
  existsSync,
  rmSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { payIfTrusted } from "../dist/pay-if-trusted.js";
import { runSafePayTool } from "../dist/safe-pay-tool.js";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resolveMaxPerTxUsd } from "../dist/ceiling.js";
import {
  getSpendLedgerSetup,
  resetSpendLedgerEnvForTests,
  spendLedgerSetupFromEnv,
  SPEND_DIR_ENV,
  SPEND_RULES_ENV,
  SPEND_TEST_HOME_ENV,
} from "../dist/spend-ledger-env.js";
import {
  payFetch,
  PAYEE,
  RESOURCE,
  RESOURCE_ID,
  PAYER_ADDR,
  okAccept,
  rulesFile,
  allowDecision,
} from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { world, payToOf } from "../../sdk/test/_safe-pay-harness.mjs";
import { parseSpendLedgerFile, sumLedgerMicrosInDay } from "../../sdk/dist/spend-ledger.js";
import { paymentRequestKey } from "../../sdk/dist/payment-guard.js";
import { assertPathUnderRoot } from "./helpers/spend-ledger-temp.mjs";
import { lsHomeVet402 } from "./helpers/spend-ledger-home.mjs";
import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { fileURLToPath } from "node:url";

const HOOK_NO_LEDGER = join(dirname(fileURLToPath(import.meta.url)), "helpers/hook-no-file-spend-ledger.mjs");
const HOOK_FAIL_LEDGER_OPEN_ONCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "helpers/hook-fail-ledger-open-once.mjs",
);
const OPEN_LEDGER_RECOVER = join(dirname(fileURLToPath(import.meta.url)), "helpers/open-ledger-recover-once.mjs");
const LEDGER_PAY_WORKER = join(dirname(fileURLToPath(import.meta.url)), "../../sdk/test/spend-ledger-pay-worker.mjs");
const MP_LEDGER_WORKER = join(dirname(fileURLToPath(import.meta.url)), "../../sdk/test/spend-ledger-multiprocess-worker.mjs");

const RPC = "http://127.0.0.1:9/rpc";
const FAKE_KEY = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const FAKE_SIG = `0x${"11".repeat(65)}`;
const URL_A = "https://ledger-mcp-a.example/v1/q";
const URL_B = "https://ledger-mcp-b.example/v1/q";
const HASH = "c".repeat(64);
const PIT_INDEX_ARGS = { resourceId: RESOURCE_ID, resource: RESOURCE, payee: PAYEE, amountUsd: 0.06 };

const FORBIDDEN_HINT_RE =
  /change the server env|sets spend rules off|tool input.*rules file|VOUCH_MAX_PER_TX_USD.*rules file.*considered/i;

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

function envBase(spendDir, extra = {}) {
  return {
    VET402_PAYMENT_JOURNAL: "off",
    [SPEND_DIR_ENV]: spendDir,
    VOUCH_SESSION_MAX_USD: "50",
    ...extra,
  };
}

function evmSigner(signs = []) {
  return {
    address: PAYER_ADDR,
    signTypedData: async () => {
      signs.push(1);
      return FAKE_SIG;
    },
  };
}

function pitFetch(amountMicros = "60000") {
  const accept = { ...okAccept, amount: amountMicros, payTo: PAYEE };
  return payFetch({ rpcUrl: RPC, accept });
}

async function ledgerSetup(env, recordOnly = false) {
  return recordOnly ? spendLedgerSetupFromEnv(env, true) : getSpendLedgerSetup(env);
}

async function callPayIfTrusted(env, spendDir, signs, resource = RESOURCE, amountUsd = 0.06, maxPerTxUsd = undefined) {
  const { fetch } = pitFetch(String(Math.round(amountUsd * 1_000_000)));
  const ceiling = resolveMaxPerTxUsd(maxPerTxUsd ?? 1, env.VOUCH_MAX_PER_TX_USD);
  const setup = await ledgerSetup(env);
  return payIfTrusted({
    resourceId: RESOURCE_ID,
    resource,
    payee: PAYEE,
    amountUsd,
    maxPerTxUsd: ceiling.effective,
    signer: evmSigner(signs),
    fetch,
    apiUrl: "https://api.stub",
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" } },
    spendLedger: setup.ledger,
    paymentRpcUrl: RPC,
    ceilingResolution: ceiling,
  });
}

function readLedger(spendDir) {
  const raw = readFileSync(join(spendDir, "ledger-v1.json"), "utf8");
  return parseSpendLedgerFile(JSON.parse(raw));
}

function assertNoEscapeHints(blob) {
  assert.doesNotMatch(blob, FORBIDDEN_HINT_RE);
}

/** Two workers on one ledger dir; both wait on GO (same pattern as SDK §7 test 2). */
async function runConcurrentLedgerWorkers(dir, settingsA, settingsB, timeoutMs = 30_000) {
  let childA;
  let childB;
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("concurrent worker timeout")), timeoutMs);
      let outA = "";
      let outB = "";
      let done = 0;
      let statusA = null;
      let statusB = null;
      const goPath = join(dir, "go");
      const readyPoll = setInterval(() => {
        if (existsSync(join(dir, "ready-a")) && existsSync(join(dir, "ready-b"))) {
          clearInterval(readyPoll);
          writeFileSync(goPath, "1");
        }
      }, 5);
      const allDone = () => {
        if (done < 2) return;
        clearInterval(readyPoll);
        clearTimeout(timer);
        resolve({ a: { stdout: outA, status: statusA }, b: { stdout: outB, status: statusB } });
      };
      const wire = (child, onStdout, onExit) => {
        child.stdout.on("data", onStdout);
        child.stderr.on("data", () => {});
        child.on("exit", onExit);
        child.on("error", reject);
      };
      childA = spawn(process.execPath, [LEDGER_PAY_WORKER, JSON.stringify({ ...settingsA, dir, waitForGo: true })], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      wire(
        childA,
        (chunk) => {
          outA += chunk;
        },
        (code) => {
          statusA = code;
          done += 1;
          allDone();
        },
      );
      childB = spawn(process.execPath, [LEDGER_PAY_WORKER, JSON.stringify({ ...settingsB, dir, waitForGo: true })], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      wire(
        childB,
        (chunk) => {
          outB += chunk;
        },
        (code) => {
          statusB = code;
          done += 1;
          allDone();
        },
      );
    });
  } finally {
    for (const c of [childA, childB]) {
      if (c && c.exitCode === null && !c.killed) c.kill("SIGKILL");
    }
  }
}

function assertMcpRefuse(payload, reasonCode) {
  assert.equal(payload.signed, false);
  assert.ok(payload.refuse_reasons.includes(reasonCode), payload.refuse_reasons?.join(","));
}

function assertMcpSafeRefuse(payload, reasonCode) {
  assert.equal(payload.paid, false);
  assert.ok(payload.reason_codes.includes(reasonCode), payload.reason_codes?.join(","));
}

function countNeedle(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let at = 0;
  while (true) {
    const i = haystack.indexOf(needle, at);
    if (i < 0) break;
    count += 1;
    at = i + needle.length;
  }
  return count;
}

/** SL31: key, payment header, body, and query must not leak into ledger or stderr (query may appear in tool JSON). */
function assertNoPaymentSecretsInSinks({ ledgerText, stderr, toolText }, { key, paymentHeader, bodyMark, queryMark }) {
  for (const [label, blob] of [
    ["ledger", ledgerText],
    ["stderr", stderr],
    ["tool-json", toolText],
  ]) {
    assert.equal(countNeedle(blob, key), 0, `${label} leaked payer key`);
    if (paymentHeader) assert.equal(countNeedle(blob, paymentHeader), 0, `${label} leaked payment header`);
    assert.equal(countNeedle(blob, bodyMark), 0, `${label} leaked request body mark`);
    if (label === "tool-json") continue;
    if (queryMark) assert.equal(countNeedle(blob, queryMark), 0, `${label} leaked url query mark`);
  }
}

test("SL15 corrupt ledger without rules still pays and names spend_ledger_unreadable", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl15-"));
  writeFileSync(join(spendDir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r.decision, "PAID", JSON.stringify(r));
  assert.equal(signs.length, 1);
  assert.ok(r.summary.includes("spend_ledger_unreadable") || r.refuse_reasons.includes("spend_ledger_unreadable") || (r.decision_record?.reason_codes ?? []).includes("spend_ledger_unreadable"));
  assert.ok(r.summary.includes("Totals restart from zero"));
  assertNoEscapeHints(JSON.stringify(r));
  assertPathUnderRoot(spendDir, tmpdir());
});

test("SL record pay_if_trusted then safe_pay leaves two rows and matching micros total", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-rec-"));
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  const signsPit = [];
  const r1 = await callPayIfTrusted(env, spendDir, signsPit, RESOURCE, 0.06);
  assert.equal(r1.decision, "PAID");
  const w = world({
    [URL_A]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(0), hash: HASH },
    [URL_B]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(1), hash: HASH },
  });
  const setup = await ledgerSetup(env);
  const r2 = await runSafePayTool(
    { url: URL_B },
    { env, signer: w.signer, fetch: w.fetchImpl, spendLedger: setup.ledger },
  );
  assert.equal(r2.status, "paid");
  const ledger = readLedger(spendDir);
  assert.equal(ledger.rows.length, 2);
  const now = Date.now();
  const sum = sumLedgerMicrosInDay(ledger.rows, now, false);
  const signedMicros = BigInt(60000) * 2n;
  assert.equal(sum, signedMicros);
  assert.equal(signsPit.length + w.seen.eip3009.length, 2);
});

test("SL20 two tools share maxPerDay 0.10: second $0.06 call refuses", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl20-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl20r-"));
  const rulesPath = rulesFile(rulesDir, 0.1);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath, VOUCH_SESSION_MAX_USD: "50" });
  const signs = [];
  const r1 = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r1.decision, "PAID");
  const w = world({
    [URL_B]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(1), hash: HASH },
  });
  const setup = await ledgerSetup(env);
  const r2 = await runSafePayTool(
    { url: URL_B, maxUsd: 0.06 },
    { env, signer: w.signer, fetch: w.fetchImpl, spendLedger: setup.ledger },
  );
  assert.equal(r2.payment_state, "not_paid");
  assert.ok(r2.reason_codes.includes("spend_rule_refused"));
  assert.match(r2.summary ?? "", /24-hour/i);
  assert.match(r2.summary ?? "", /rules file/i);
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(signs.length, 1);
});

test("SL20 reverse order: safe_pay then pay_if_trusted with same cap", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl20b-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl20br-"));
  const rulesPath = rulesFile(rulesDir, 0.1);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const w = world({
    [URL_A]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(0), hash: HASH },
  });
  const setup = await ledgerSetup(env);
  const r1 = await runSafePayTool({ url: URL_A, maxUsd: 0.06 }, { env, signer: w.signer, fetch: w.fetchImpl, spendLedger: setup.ledger });
  assert.equal(r1.status, "paid");
  const signs = [];
  const r2 = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r2.decision, "REFUSE");
  assert.ok((r2.decision_record?.reason_codes ?? r2.refuse_reasons).includes("spend_rule_refused"));
  assert.match(r2.summary ?? "", /24-hour/i);
  assert.equal(signs.length, 0);
});

test("SL17 invalid rules file variants refuse before signing", async () => {
  const cases = [
    ["unreadable", (p) => chmodSync(p, 0o000)],
    ["not-json", (p) => writeFileSync(p, "not json", { mode: 0o600 })],
    [
      "maxPerDayUSD typo beside valid maxPerDayUsd",
      (p) =>
        writeFileSync(
          p,
          JSON.stringify({ version: 1, rules: { maxPerDayUsd: 100, maxPerDayUSD: 1, requireAllow: false } }),
          { mode: 0o600 },
        ),
    ],
    ["negative maxPerDayUsd", (p) => writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerDayUsd: -1 } }), { mode: 0o600 })],
    ["missing maxPerDayUsd", (p) => writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerTxUsd: 1 } }), { mode: 0o600 })],
    ["world-writable", (p) => chmodSync(p, 0o666)],
    [
      "unknown perPayee field",
      (p) =>
        writeFileSync(
          p,
          JSON.stringify({
            version: 1,
            rules: { maxPerDayUsd: 5, perPayee: { "0xabc": { maxPerDayUsd: 1, typo: 1 } } },
          }),
          { mode: 0o600 },
        ),
    ],
  ];
  const UNREADABLE = new Set(["unreadable", "not-json"]);
  for (const [label, mut] of cases) {
    const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl17-"));
    const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl17r-"));
    const rulesPath = join(rulesDir, "spend-rules.json");
    writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 5 } }), { mode: 0o600 });
    mut(rulesPath);
    const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
    const signs = [];
    const r = await callPayIfTrusted(env, spendDir, signs);
    assert.equal(signs.length, 0, label);
    assert.equal(r.decision, "REFUSE", label);
    for (const [tool, args] of BOTH_TOOLS_INDEX) {
      const viaTool = await callMcpTool(
        tool,
        args,
        { [SPEND_DIR_ENV]: spendDir, [SPEND_RULES_ENV]: rulesPath, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
        { payFlow: true },
      );
      assert.equal(viaTool.signCount, 0, `${label} ${tool}`);
      const reasons = tool === "safe_pay" ? viaTool.payload.reason_codes : viaTool.payload.refuse_reasons;
      assert.deepEqual(reasons, [UNREADABLE.has(label) ? "spend_rules_unreadable" : "spend_rules_invalid"], `${label} ${tool}`);
    }
    if (existsSync(rulesPath)) chmodSync(rulesPath, 0o600);
    assertNoEscapeHints(JSON.stringify(r));
  }
});

test("index: a default rules file under a folder that cannot be searched does not sign", async () => {
  if (process.getuid?.() === 0) return;
  for (const [tool, args] of BOTH_TOOLS_INDEX) {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-rulesdir-"));
    const locked = join(fakeHome, "locked");
    mkdirSync(join(locked, "spend"), { recursive: true });
    writeFileSync(join(locked, "spend-rules.json"), JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.01 } }), { mode: 0o600 });
    chmodSync(locked, 0o000);
    try {
      const env = {
        [SPEND_TEST_HOME_ENV]: locked,
        [SPEND_DIR_ENV]: join(locked, "spend"),
        VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
      };
      const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
      assert.equal(r.signCount, 0, tool);
      assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unwritable"), tool);
    } finally {
      chmodSync(locked, 0o700);
    }
  }
});

test("index: spend dir off and rules unset, a rulesSeen true ledger without read permission pays and says spend_ledger_unreadable", async () => {
  if (process.getuid?.() === 0) return;
  if (process.getuid?.() === 0) return;
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-seenperm-"));
  const ledgerPath = join(fakeHome, "spend", "ledger-v1.json");
  mkdirSync(join(fakeHome, "spend"), { recursive: true });
  writeFileSync(ledgerPath, JSON.stringify({ version: 1, rulesSeen: true, rows: [] }));
  chmodSync(ledgerPath, 0o000);
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  for (const [tool, args] of BOTH_TOOLS_INDEX) {
    const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
    assert.equal(r.signCount, 1, tool);
    assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
  }
});

test("SL18 lowering maxPerDayUsd takes effect on the next payment without ledger cache reset", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl18-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl18r-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs = [];
  await callPayIfTrusted(env, spendDir, signs);
  assert.equal(signs.length, 1);
  writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.05, requireAllow: false } }), { mode: 0o600 });
  const signs2 = [];
  const r2 = await callPayIfTrusted(env, spendDir, signs2);
  assert.equal(r2.decision, "REFUSE");
  assert.equal(signs2.length, 0);
  assert.equal(r2.decision_record?.spend_rule, "max_per_day");
  assert.ok(
    (r2.decision_record?.reason_codes ?? r2.refuse_reasons).includes("spend_rule_refused"),
    "expected spend_rule_refused",
  );
  const mcpEnv = {
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: rulesPath,
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const pit2 = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, mcpEnv, { payFlow: true });
  assertMcpRefuse(pit2.payload, "spend_rule_refused");
  assert.equal(pit2.payload.decision_record?.spend_rule, "max_per_day");
  assert.equal(pit2.signCount, 0);
  const sp2 = await callMcpTool(
    "safe_pay",
    { url: URL_B, maxUsd: 0.06 },
    { ...mcpEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { payFlow: true },
  );
  assertMcpSafeRefuse(sp2.payload, "spend_rule_refused");
  assert.equal(sp2.payload.spend_rule, "max_per_day");
  assert.equal(sp2.signCount, 0);
});

test("SL14 corrupt ledger variants refuse and never mutate bytes", async () => {
  const bodies = [
    ["brace-only", "{broken"],
    ["empty", ""],
    ["version-2", JSON.stringify({ version: 2, rulesSeen: false, rows: [] })],
    ["bad-amount", JSON.stringify({ version: 1, rulesSeen: false, rows: [{ amountMicros: "x" }] })],
  ];
  for (const [label, body] of bodies) {
    const spendDir = mkdtempSync(join(tmpdir(), `mcp-sl14-${label}-`));
    const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl14r-"));
    const rulesPath = rulesFile(rulesDir, 5);
    const ledgerPath = join(spendDir, "ledger-v1.json");
    writeFileSync(ledgerPath, body, { mode: 0o600 });
    const before = readFileSync(ledgerPath);
    const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
    const signs = [];
    const r = await callPayIfTrusted(env, spendDir, signs);
    assert.equal(signs.length, 0, label);
    assert.equal(r.decision, "REFUSE", label);
    assert.ok((r.decision_record?.reason_codes ?? r.refuse_reasons).includes("spend_ledger_unreadable"), label);
    assert.equal(readFileSync(ledgerPath).equals(before), true, label);
  }
});

test("SL16 unwritable spend dir with rules refuses", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl16-"));
  chmodSync(spendDir, 0o500);
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl16r-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(signs.length, 0);
  assert.equal(r.decision, "REFUSE");
  chmodSync(spendDir, 0o700);
});

test("SL16 ENOSPC on lock write refuses with rules", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl16b-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl16br-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const { createFileSpendLedger } = await import("../../sdk/dist/file-spend-ledger.js");
  const ledger = createFileSpendLedger({
    dir: spendDir,
    rulesPath,
    rulesEnforced: true,
    testing: { failLockTmpWriteWithCode: "ENOSPC" },
  });
  const r = await ledger.reservePayment({
    nowMs: Date.now(),
    amountMicros: "60000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER_ADDR,
    payTo: PAYEE,
    asset: okAccept.asset,
    host: "api.example.com",
    resourceId: RESOURCE_ID,
    requestKey: "a".repeat(64),
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "test",
    intent: {
      payTo: PAYEE,
      host: "api.example.com",
      resourceId: RESOURCE_ID,
      recommendation: "ALLOW",
      deliveryRate: 0.99,
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unwritable");
});

test("SL17 missing explicit rules path and rules deleted after rulesSeen refuse", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl17b-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl17br-"));
  const rulesPath = join(rulesDir, "missing-rules.json");
  const envMissing = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs0 = [];
  const r0 = await callPayIfTrusted(envMissing, spendDir, signs0);
  assert.equal(signs0.length, 0);
  assert.equal(r0.decision, "REFUSE");

  const rulesPath2 = rulesFile(rulesDir, 5);
  const env2 = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath2 });
  resetSpendLedgerEnvForTests();
  const signs1 = [];
  await callPayIfTrusted(env2, spendDir, signs1);
  assert.equal(signs1.length, 1);
  unlinkSync(rulesPath2);
  const signs2 = [];
  const r2 = await callPayIfTrusted(env2, spendDir, signs2);
  assert.equal(signs2.length, 0);
  assert.ok((r2.decision_record?.reason_codes ?? r2.refuse_reasons).includes("spend_rules_missing"));
});

test("SL17 default rules path: rulesSeen then file deleted refuses without cache reset", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-sl17c-home-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  const rulesPath = join(fakeHome, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 5, requireAllow: false } }),
    { mode: 0o600 },
  );
  const env = envBase(spendDir, { [SPEND_TEST_HOME_ENV]: fakeHome });
  assertPathUnderRoot(rulesPath, fakeHome);
  assertPathUnderRoot(spendDir, fakeHome);
  const signs1 = [];
  await callPayIfTrusted(env, spendDir, signs1);
  assert.equal(signs1.length, 1);
  unlinkSync(rulesPath);
  const signs2 = [];
  const r2 = await callPayIfTrusted(env, spendDir, signs2);
  assert.equal(signs2.length, 0);
  assert.ok((r2.decision_record?.reason_codes ?? r2.refuse_reasons).includes("spend_rules_missing"));

  resetSpendLedgerEnvForTests();
  const signs3 = [];
  const r3 = await callPayIfTrusted(env, spendDir, signs3);
  assert.equal(signs3.length, 0);
  assert.ok((r3.decision_record?.reason_codes ?? r3.refuse_reasons).includes("spend_rules_missing"));
  const pit = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    { [SPEND_TEST_HOME_ENV]: fakeHome, [SPEND_DIR_ENV]: spendDir, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { unsetEnv: [SPEND_RULES_ENV], payFlow: true },
  );
  assertMcpRefuse(pit.payload, "spend_rules_missing");
  assert.equal(pit.signCount, 0);
  const sp = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { [SPEND_TEST_HOME_ENV]: fakeHome, [SPEND_DIR_ENV]: spendDir, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { unsetEnv: [SPEND_RULES_ENV], payFlow: true },
  );
  assertMcpSafeRefuse(sp.payload, "spend_rules_missing");
  assert.equal(sp.signCount, 0);
});

test("SL17 never-used rules: unset env and no rules file still pays", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-sl17d-home-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  const env = envBase(spendDir, { [SPEND_TEST_HOME_ENV]: fakeHome });
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r.decision, "PAID");
  assert.equal(signs.length, 1);
});

test("SL17 off with rulesSeen on ledger still pays", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl17e-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl17er-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const envRules = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs1 = [];
  await callPayIfTrusted(envRules, spendDir, signs1);
  assert.equal(signs1.length, 1);
  const envOff = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  resetSpendLedgerEnvForTests();
  const signs2 = [];
  const r2 = await callPayIfTrusted(envOff, spendDir, signs2, RESOURCE, 0.06);
  assert.equal(r2.decision, "PAID");
  assert.equal(signs2.length, 1);
});

test("SL max_per_tx rules message names rule file amount not env default", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl-cap-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl-capr-"));
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, maxPerTxUsd: 0.25, requireAllow: false } }),
    { mode: 0o600 },
  );
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs = [];
  const setup = await ledgerSetup(env);
  const accept = { ...okAccept, amount: "400000" };
  const { fetch } = payFetch({ rpcUrl: RPC, accept, decision: allowDecision(PAYEE, "400000") });
  const ceiling = resolveMaxPerTxUsd(1, env.VOUCH_MAX_PER_TX_USD);
  const r = await payIfTrusted({
    resourceId: RESOURCE_ID,
    resource: RESOURCE,
    payee: PAYEE,
    amountUsd: 0.4,
    maxPerTxUsd: ceiling.effective,
    signer: evmSigner(signs),
    fetch,
    apiUrl: "https://api.stub",
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" } },
    spendLedger: setup.ledger,
    paymentRpcUrl: RPC,
    ceilingResolution: ceiling,
  });
  assert.equal(signs.length, 0);
  assert.match(r.summary, /\$0\.25/);
  assert.match(r.summary, /rules file/i);
  assert.doesNotMatch(r.summary, /\$1(\.00)?/);
  assertNoEscapeHints(JSON.stringify(r));
});

test("SL19 tool inputs cannot raise caps above rules and env", async () => {
  resetSpendLedgerEnvForTests();
  const homeBefore = lsHomeVet402();
  const spendDirRule = mkdtempSync(join(tmpdir(), "mcp-sl19r-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl19rr-"));
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 1, maxPerTxUsd: 0.05, requireAllow: false } }),
    { mode: 0o600 },
  );
  assertPathUnderRoot(spendDirRule, tmpdir());
  const ruleMcpEnv = {
    [SPEND_DIR_ENV]: spendDirRule,
    [SPEND_RULES_ENV]: rulesPath,
    VOUCH_MAX_PER_TX_USD: "0.5",
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const pitRule = await callMcpTool(
    "pay_if_trusted",
    { resourceId: RESOURCE_ID, payee: PAYEE, amountUsd: 0.06, maxPerTxUsd: 1 },
    ruleMcpEnv,
    { payFlow: true },
  );
  assertMcpRefuse(pitRule.payload, "spend_rule_refused");
  assert.equal(pitRule.signCount, 0);
  const spRule = await callMcpTool(
    "safe_pay",
    { url: URL_A, maxUsd: 0.06 },
    { ...ruleMcpEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { payFlow: true },
  );
  assertMcpSafeRefuse(spRule.payload, "spend_rule_refused");
  assert.equal(spRule.signCount, 0);

  resetSessionSpendForTests();
  const spendDirCeil = mkdtempSync(join(tmpdir(), "mcp-sl19c-"));
  const ceilMcpEnv = {
    [SPEND_DIR_ENV]: spendDirCeil,
    [SPEND_RULES_ENV]: "off",
    VOUCH_MAX_PER_TX_USD: "0.5",
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const pitCeil = await callMcpTool(
    "pay_if_trusted",
    { resourceId: RESOURCE_ID, payee: PAYEE, amountUsd: 0.06, maxPerTxUsd: 0.05 },
    ceilMcpEnv,
    { payFlow: true },
  );
  assertMcpRefuse(pitCeil.payload, "price_above_ceiling");
  const spCeil = await callMcpTool(
    "safe_pay",
    { url: URL_B, maxUsd: 0.05 },
    { ...ceilMcpEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { payFlow: true, sellerUsd: 0.06 },
  );
  assertMcpSafeRefuse(spCeil.payload, "price_above_ceiling");
  assert.equal(lsHomeVet402(), homeBefore);
});

test("price_above_ceiling summary names tool maxPerTxUsd when it binds below env", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-cap-tool-"));
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off", VOUCH_MAX_PER_TX_USD: "1" });
  const accept = { ...okAccept, amount: "400000" };
  const { fetch } = payFetch({ rpcUrl: RPC, accept, decision: allowDecision(PAYEE, "400000") });
  const ceiling = resolveMaxPerTxUsd(0.3, env.VOUCH_MAX_PER_TX_USD);
  const setup = await ledgerSetup(env);
  const signs = [];
  const r = await payIfTrusted({
    resourceId: RESOURCE_ID,
    resource: RESOURCE,
    payee: PAYEE,
    amountUsd: 0.4,
    maxPerTxUsd: ceiling.effective,
    signer: evmSigner(signs),
    fetch,
    apiUrl: "https://api.stub",
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" } },
    spendLedger: setup.ledger,
    paymentRpcUrl: RPC,
    ceilingResolution: ceiling,
  });
  assert.equal(signs.length, 0);
  assert.match(r.summary, /maxPerTxUsd in this tool call/i);
  assert.doesNotMatch(r.summary, /VOUCH_MAX_PER_TX_USD \(\$1\)/);
});

test("doc: request identity follows the URL string", async () => {
  const base = { network: "eip155:8453", payer: PAYER_ADDR, request: { method: "GET", body: null } };
  const plain = await paymentRequestKey({ ...base, resource: "https://ledger-doc.example/r" });
  const slash = await paymentRequestKey({ ...base, resource: "https://ledger-doc.example/r/" });
  const query = await paymentRequestKey({ ...base, resource: "https://ledger-doc.example/r?q=1" });
  assert.notEqual(plain, slash);
  assert.notEqual(plain, query);
});

test("doc: two processes same spend ledger same request sign at most once", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-doc-conc-"));
  const label = `mcp-conc-${Date.now()}`;
  const pair = await runConcurrentLedgerWorkers(
    dir,
    { mode: "same_request", maxPerDay: "1", requestKeyLabel: label, slot: "a" },
    { mode: "same_request", maxPerDay: "1", requestKeyLabel: label, slot: "b" },
  );
  assert.equal(pair.a.status, 0, pair.a.stdout);
  assert.equal(pair.b.status, 0, pair.b.stdout);
  const signsA = Number(pair.a.stdout.split("|")[0]);
  const signsB = Number(pair.b.stdout.split("|")[0]);
  assert.equal(signsA + signsB, 1, pair.a.stdout + pair.b.stdout);
});

test("doc: after a delivered payment the same resource can be paid again", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-doc-redo-"));
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  const signs = [];
  const r1 = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r1.decision, "PAID");
  const r2 = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r2.decision, "PAID");
  assert.equal(signs.length, 2);
});

test("openLedger: concurrent setup shares one ledger instance", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-open-race-"));
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  resetSpendLedgerEnvForTests();
  const [a, b] = await Promise.all([ledgerSetup(env), ledgerSetup(env)]);
  assert.ok(a.ledger);
  assert.equal(a.ledger, b.ledger);
});

test("openLedger: failed open does not poison the next open in one process", async () => {
  const r = spawnSync(
    process.execPath,
    ["--import", HOOK_FAIL_LEDGER_OPEN_ONCE, OPEN_LEDGER_RECOVER],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /ok/);
});

test("SL19 env per-tx default beats rules maxPerTx in summary", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl19b-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl19br-"));
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, maxPerTxUsd: 3, requireAllow: false } }),
    { mode: 0o600 },
  );
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const accept = { ...okAccept, amount: "2000000" };
  const { fetch } = payFetch({ rpcUrl: RPC, accept, decision: allowDecision(PAYEE, "2000000") });
  const ceiling = resolveMaxPerTxUsd(5, env.VOUCH_MAX_PER_TX_USD);
  const setup = await ledgerSetup(env);
  const signs = [];
  const r = await payIfTrusted({
    resourceId: RESOURCE_ID,
    resource: RESOURCE,
    payee: PAYEE,
    amountUsd: 2,
    maxPerTxUsd: ceiling.effective,
    signer: evmSigner(signs),
    fetch,
    apiUrl: "https://api.stub",
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" } },
    spendLedger: setup.ledger,
    paymentRpcUrl: RPC,
    ceilingResolution: ceiling,
  });
  assert.equal(signs.length, 0);
  assert.match(r.summary, /\$1/);
  assert.match(r.summary, /VOUCH_MAX_PER_TX_USD/);
  assertNoEscapeHints(JSON.stringify(r));
});

test("index safe_pay: spend dir off with rules active refuses before signing", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-idx-off-"));
  const rulesPath = rulesFile(spendDir, 0.5);
  const { payload, stderr } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    {
      [SPEND_DIR_ENV]: "off",
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    },
  );
  assert.ok(payload);
  assert.equal(payload.paid, false);
  assert.ok(payload.reason_codes.includes("spend_ledger_unreadable"));
  assert.match(payload.summary ?? "", /will not sign/i);
  assert.doesNotMatch(payload.summary ?? "", /VET402_SPEND_DIR/i);
  assertNoEscapeHints(JSON.stringify(payload) + stderr);
});

test("index pay_if_trusted: spend dir off with rules active refuses", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-idx-off-pit-"));
  const rulesPath = rulesFile(spendDir, 0.5);
  const { payload, stderr } = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    {
      [SPEND_DIR_ENV]: "off",
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
    },
  );
  assert.ok(payload);
  assert.equal(payload.signed, false);
  assert.ok(payload.refuse_reasons.includes("spend_ledger_unreadable"));
  assertNoEscapeHints(JSON.stringify(payload) + stderr);
});

test("index pay_if_trusted: false spend rules env refuses", async () => {
  const { payload, stderr } = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    {
      [SPEND_RULES_ENV]: "false",
      VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
    },
  );
  assert.ok(payload);
  assert.equal(payload.signed, false);
  assert.ok(payload.refuse_reasons.includes("spend_rules_unreadable"));
  assert.match(stderr, /owner sets spending limits/i);
  assert.doesNotMatch(stderr, /must be the word off/i);
  assertNoEscapeHints(JSON.stringify(payload) + stderr);
});

test("index pay_if_trusted: false spend dir env refuses", async () => {
  const { payload, stderr } = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    {
      [SPEND_DIR_ENV]: "false",
      VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
    },
  );
  assert.ok(payload);
  assert.equal(payload.signed, false);
  assert.ok(payload.refuse_reasons.includes("spend_ledger_unreadable"));
  assert.match(payload.summary ?? stderr, /ledger directory configuration/i);
  assert.doesNotMatch(payload.summary ?? "", /spend rules configuration could not be read/i);
});

test("index: both spend env typos refuse with both summaries", async () => {
  const { payload } = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, {
    [SPEND_DIR_ENV]: "false",
    [SPEND_RULES_ENV]: "false",
    VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
  });
  assertMcpRefuse(payload, "spend_rules_unreadable");
  assert.match(payload.summary ?? "", /spend rules configuration could not be read/i);
  assert.match(payload.summary ?? "", /ledger directory configuration could not be read/i);
  const sp = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { [SPEND_DIR_ENV]: "false", [SPEND_RULES_ENV]: "false", VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
  );
  assertMcpSafeRefuse(sp.payload, "spend_rules_unreadable");
  assert.match(sp.payload.summary ?? "", /spend rules configuration could not be read/i);
  assert.match(sp.payload.summary ?? "", /ledger directory configuration could not be read/i);
});

test("index safe_pay: false spend rules env refuses before payer lookup", async () => {
  const { payload } = await callMcpTool("safe_pay", { url: URL_A }, { [SPEND_RULES_ENV]: "false" });
  assertMcpSafeRefuse(payload, "spend_rules_unreadable");
});

test("index safe_pay: false spend dir env refuses", async () => {
  const { payload, stderr } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { [SPEND_DIR_ENV]: "false", VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
  );
  assert.ok(payload);
  assert.equal(payload.paid, false);
  assert.ok(payload.reason_codes.includes("spend_ledger_unreadable"));
  assert.match(payload.summary ?? stderr, /ledger directory configuration/i);
});

test("index safe_pay: false spend rules env refuses", async () => {
  const { payload, stderr } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { [SPEND_RULES_ENV]: "false", VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
  );
  assert.ok(payload);
  assert.equal(payload.paid, false);
  assert.ok(payload.reason_codes.includes("spend_rules_unreadable"));
  assertNoEscapeHints(JSON.stringify(payload) + stderr);
});

test("index: rulesSeen with spend dir off refuses when spend rules env unset", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-seen-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(
    join(spendDir, "ledger-v1.json"),
    JSON.stringify({ version: 1, rulesSeen: true, rows: [] }),
    { mode: 0o600 },
  );
  assertPathUnderRoot(spendDir, fakeHome);
  const gateEnv = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY };
  const homeBefore = lsHomeVet402();
  const { payload: pitPayload } = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, gateEnv, {
    unsetEnv: [SPEND_RULES_ENV],
  });
  assertMcpRefuse(pitPayload, "spend_rules_missing");
  const { payload: spPayload } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { ...gateEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { unsetEnv: [SPEND_RULES_ENV] },
  );
  assertMcpSafeRefuse(spPayload, "spend_rules_missing");
  assert.equal(lsHomeVet402(), homeBefore);
});

test("index: spend rules off with rulesSeen ledger and spend dir off still pays once", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-off-pay-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(
    join(spendDir, "ledger-v1.json"),
    JSON.stringify({ version: 1, rulesSeen: true, rows: [] }),
    { mode: 0o600 },
  );
  const gateEnv = {
    [SPEND_DIR_ENV]: "off",
    [SPEND_TEST_HOME_ENV]: fakeHome,
    [SPEND_RULES_ENV]: "off",
    VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
  };
  const { payload, signCount } = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    { ...gateEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { payFlow: true },
  );
  assert.equal(payload.decision, "PAID");
  assert.equal(payload.signed, true);
  assert.equal(signCount, 1);
  const spPaid = await callMcpTool(
    "safe_pay",
    { url: URL_A, maxUsd: 0.06 },
    { ...gateEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
    { payFlow: true },
  );
  assert.equal(spPaid.payload.paid, true);
  assert.equal(spPaid.signCount, 1);
});

test("index: default ledger version 2 with spend dir off and rules unset still pays at tools/call", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-v2-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(
    join(spendDir, "ledger-v1.json"),
    JSON.stringify({ version: 2, rulesSeen: false, rows: [] }),
    { mode: 0o600 },
  );
  const gateEnv = {
    [SPEND_DIR_ENV]: "off",
    [SPEND_TEST_HOME_ENV]: fakeHome,
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const pit = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, gateEnv, {
    unsetEnv: [SPEND_RULES_ENV],
    payFlow: true,
  });
  assert.equal(pit.payload.decision, "PAID");
  assert.equal(pit.signCount, 1);
  assert.ok(JSON.stringify(pit.payload).includes("spend_ledger_unreadable"));
  const sp = await callMcpTool(
    "safe_pay",
    { url: URL_A, maxUsd: 0.06 },
    gateEnv,
    { unsetEnv: [SPEND_RULES_ENV], payFlow: true },
  );
  assert.equal(sp.payload.paid, true);
  assert.equal(sp.signCount, 1);
  assert.ok(JSON.stringify(sp.payload).includes("spend_ledger_unreadable"));
});

test("index: ledger rows that are not an array with spend dir off and rules unset still pays at tools/call", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-rows-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(join(spendDir, "ledger-v1.json"), JSON.stringify({ version: 1, rulesSeen: false, rows: {} }), { mode: 0o600 });
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  const opts = { unsetEnv: [SPEND_RULES_ENV], payFlow: true };
  const pit = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, env, opts);
  assert.equal(pit.payload.decision, "PAID");
  assert.equal(pit.signCount, 1);
  assert.ok(JSON.stringify(pit.payload).includes("spend_ledger_unreadable"));
  const sp = await callMcpTool("safe_pay", { url: URL_A, maxUsd: 0.06 }, env, opts);
  assert.equal(sp.payload.paid, true);
  assert.equal(sp.signCount, 1);
  assert.ok(JSON.stringify(sp.payload).includes("spend_ledger_unreadable"));
});

const BOTH_TOOLS_INDEX = [
  ["pay_if_trusted", PIT_INDEX_ARGS],
  ["safe_pay", { url: URL_A, maxUsd: 0.06 }],
];

test("index: permission denied on default ledger with spend dir off pays once and says spend_ledger_unreadable", async () => {
  if (process.getuid?.() === 0) return;
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-eac-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  const ledgerPath = join(spendDir, "ledger-v1.json");
  writeFileSync(ledgerPath, JSON.stringify({ version: 1, rulesSeen: false, rows: [] }), { mode: 0o600 });
  chmodSync(ledgerPath, 0o000);
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  const opts = { unsetEnv: [SPEND_RULES_ENV], payFlow: true };
  try {
    for (const [tool, args] of BOTH_TOOLS_INDEX) {
      const r = await callMcpTool(tool, args, env, opts);
      assert.equal(r.signCount, 1, tool);
      assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
    }
  } finally {
    chmodSync(ledgerPath, 0o600);
  }
});

test("index: spend dir off and rules unset, a healthy or missing default ledger pays with no notice", async () => {
  for (const ledger of [JSON.stringify({ version: 1, rulesSeen: false, rows: [] }), null]) {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-quiet-"));
    mkdirSync(join(fakeHome, "spend"), { recursive: true });
    if (ledger) writeFileSync(join(fakeHome, "spend", "ledger-v1.json"), ledger, { mode: 0o600 });
    const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
    for (const [tool, args] of BOTH_TOOLS_INDEX) {
      const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
      assert.equal(r.signCount, 1, tool);
      assert.ok(!JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
    }
  }
});

test("index: spend dir off and rules unset, a bad row or a folder in place of the ledger pays and says spend_ledger_unreadable", async () => {
  for (const kind of ["bad-row", "folder"]) {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-badrow-"));
    const ledgerPath = join(fakeHome, "spend", "ledger-v1.json");
    mkdirSync(join(fakeHome, "spend"), { recursive: true });
    if (kind === "folder") mkdirSync(ledgerPath);
    else writeFileSync(ledgerPath, JSON.stringify({ version: 1, rulesSeen: false, rows: [{ amountMicros: "x" }] }), { mode: 0o600 });
    const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
    for (const [tool, args] of BOTH_TOOLS_INDEX) {
      const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
      assert.equal(r.signCount, 1, `${kind} ${tool}`);
      assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), `${kind} ${tool}`);
    }
  }
});

test("index: spend dir off and rules unset, a bad row under rulesSeen true does not sign and says spend_ledger_unreadable", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-badseen-"));
  mkdirSync(join(fakeHome, "spend"), { recursive: true });
  writeFileSync(
    join(fakeHome, "spend", "ledger-v1.json"),
    JSON.stringify({ version: 1, rulesSeen: true, rows: [{ amountMicros: "x" }] }),
    { mode: 0o600 },
  );
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  for (const [tool, args] of BOTH_TOOLS_INDEX) {
    const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
    assert.equal(r.signCount, 0, tool);
    const text = JSON.stringify(r.payload);
    assert.ok(text.includes("spend_ledger_unreadable"), tool);
    assert.ok(!text.includes("spend_rules_missing"), tool);
  }
});

test("index: spend dir off and rules unset, a default ledger that loops as a symlink refuses", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-loop-"));
  mkdirSync(join(fakeHome, "spend"), { recursive: true });
  const ledgerPath = join(fakeHome, "spend", "ledger-v1.json");
  symlinkSync(ledgerPath, ledgerPath);
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  for (const [tool, args] of BOTH_TOOLS_INDEX) {
    const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
    assert.equal(r.signCount, 0, tool);
    assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
  }
});

test("index: a spend-rules file added after the first payment applies to the next one in the same process", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-late-rules-"));
  const spendDir = join(fakeHome, "spend");
  resetSpendLedgerEnvForTests();
  const env = envBase(spendDir, { [SPEND_TEST_HOME_ENV]: fakeHome });
  delete env[SPEND_RULES_ENV];
  const saved = process.env[SPEND_TEST_HOME_ENV];
  process.env[SPEND_TEST_HOME_ENV] = fakeHome;
  try {
    const signs = [];
    const first = await callPayIfTrusted(env, spendDir, signs);
    assert.equal(first.decision, "PAID");
    writeFileSync(
      join(fakeHome, "spend-rules.json"),
      JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.000001, requireAllow: false } }),
      { mode: 0o600 },
    );
    const second = await callPayIfTrusted(env, spendDir, signs);
    assert.notEqual(second.decision, "PAID");
    assert.equal(signs.length, 1);
  } finally {
    if (saved === undefined) delete process.env[SPEND_TEST_HOME_ENV];
    else process.env[SPEND_TEST_HOME_ENV] = saved;
  }
});

test("a settings folder that becomes unsearchable after the first payment stops the next one in the same process", async () => {
  if (process.getuid?.() === 0) return;
  const home = mkdtempSync(join(tmpdir(), "mcp-late-lock-"));
  const locked = join(home, "locked");
  const spendDir = join(locked, "spend");
  mkdirSync(spendDir, { recursive: true });
  const env = envBase(spendDir, { [SPEND_TEST_HOME_ENV]: locked });
  const signs = [];
  assert.equal((await callPayIfTrusted(env, spendDir, signs)).decision, "PAID");
  chmodSync(locked, 0o000);
  try {
    const second = await callPayIfTrusted(env, spendDir, signs);
    assert.notEqual(second.decision, "PAID");
    assert.equal(signs.length, 1);
  } finally {
    chmodSync(locked, 0o700);
  }
});

test("a settings folder that becomes searchable again without a rules file lets the same process pay again", async () => {
  if (process.getuid?.() === 0) return;
  const home = mkdtempSync(join(tmpdir(), "mcp-lock-unlock-"));
  const locked = join(home, "locked");
  const spendDir = join(home, "spend");
  mkdirSync(locked, { recursive: true });
  mkdirSync(spendDir, { recursive: true });
  const env = envBase(spendDir, { [SPEND_TEST_HOME_ENV]: locked });
  const signs = [];
  assert.equal((await callPayIfTrusted(env, spendDir, signs)).decision, "PAID");
  chmodSync(locked, 0o000);
  try {
    assert.notEqual((await callPayIfTrusted(env, spendDir, signs)).decision, "PAID");
    assert.equal(signs.length, 1);
  } finally {
    chmodSync(locked, 0o700);
  }
  assert.equal((await callPayIfTrusted(env, spendDir, signs)).decision, "PAID");
  assert.equal(signs.length, 2);
});

test("index: broken default ledger with spend dir off and rules unset pays once and says spend_ledger_unreadable", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-bad-off-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(join(spendDir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  const opts = { unsetEnv: [SPEND_RULES_ENV], payFlow: true };
  for (const [tool, args] of [
    ["pay_if_trusted", PIT_INDEX_ARGS],
    ["safe_pay", { url: URL_A, maxUsd: 0.06 }],
  ]) {
    const r = await callMcpTool(tool, args, env, opts);
    assert.equal(r.signCount, 1, tool);
    assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
  }
});

test("index: broken ledger with rulesSeen trace and spend dir off refuses at tools/call", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-seen-bad-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(join(spendDir, "ledger-v1.json"), '{"rulesSeen": true, "broken"', { mode: 0o600 });
  const env = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
  const opts = { unsetEnv: [SPEND_RULES_ENV], payFlow: true };
  const pit = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, env, opts);
  assertMcpRefuse(pit.payload, "spend_ledger_unreadable");
  assert.equal(pit.signCount, 0);
  const sp = await callMcpTool("safe_pay", { url: URL_A, maxUsd: 0.06 }, env, opts);
  assertMcpSafeRefuse(sp.payload, "spend_ledger_unreadable");
  assert.equal(sp.signCount, 0);
});

test("index: rules never set and a broken ledger still pays once and says spend_ledger_unreadable", async () => {
  const calls = [
    ["pay_if_trusted", PIT_INDEX_ARGS],
    ["safe_pay", { url: URL_A, maxUsd: 0.06 }],
  ];
  for (const [tool, args] of calls) {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-broken-"));
    const spendDir = join(fakeHome, "spend");
    mkdirSync(spendDir, { recursive: true });
    writeFileSync(join(spendDir, "ledger-v1.json"), "{bad", { mode: 0o600 });
    const env = { [SPEND_DIR_ENV]: spendDir, [SPEND_TEST_HOME_ENV]: fakeHome, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY };
    const r = await callMcpTool(tool, args, env, { unsetEnv: [SPEND_RULES_ENV], payFlow: true });
    assert.equal(r.signCount, 1, `${tool}: ${JSON.stringify(r.payload)}`);
    assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unreadable"), tool);
  }
});

test("SL19 env default blocks tools/call when tool input tries to raise cap above env", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl19-raise-"));
  const ceilMcpEnv = {
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: "off",
    VOUCH_MAX_PER_TX_USD: "0.5",
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const pit = await callMcpTool(
    "pay_if_trusted",
    { resourceId: RESOURCE_ID, payee: PAYEE, amountUsd: 0.6, maxPerTxUsd: 5 },
    ceilMcpEnv,
    { payFlow: true },
  );
  assertMcpRefuse(pit.payload, "price_above_ceiling");
  assert.equal(pit.signCount, 0);
  assert.match(pit.payload.summary ?? "", /\$0\.5/);
  assert.match(pit.payload.summary ?? "", /VOUCH_MAX_PER_TX_USD/);
  assert.doesNotMatch(pit.payload.summary ?? "", /rules file/i);
  const sp = await callMcpTool(
    "safe_pay",
    { url: URL_B, maxUsd: 5 },
    ceilMcpEnv,
    { payFlow: true, sellerUsd: 0.6 },
  );
  assertMcpSafeRefuse(sp.payload, "price_above_ceiling");
  assert.equal(sp.signCount, 0);
  assert.match(sp.payload.summary ?? "", /\$0\.5/);
  assert.match(sp.payload.summary ?? "", /VOUCH_MAX_PER_TX_USD/);
  assert.doesNotMatch(sp.payload.summary ?? "", /rules file/i);
});

test("index: unwritable spend dir without rules still pays once and names spend_ledger_unwritable", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-idx-nowr-unw-"));
  mkdirSync(spendDir, { recursive: true });
  chmodSync(spendDir, 0o500);
  const env = {
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: "off",
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  try {
    for (const [tool, args] of [
      ["pay_if_trusted", PIT_INDEX_ARGS],
      ["safe_pay", { url: URL_A, maxUsd: 0.06 }],
    ]) {
      const r = await callMcpTool(tool, args, env, { payFlow: true });
      assert.equal(r.signCount, 1, tool);
      assert.ok(JSON.stringify(r.payload).includes("spend_ledger_unwritable"), tool);
    }
  } finally {
    chmodSync(spendDir, 0o700);
  }
});

test("index: live ledger lock busy without rules still pays once and names spend_ledger_busy", { timeout: 90_000 }, async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-busy-nowr-"));
  const lockPath = join(spendDir, "ledger.lock");
  const holder = spawn(
    process.execPath,
    [MP_LEDGER_WORKER, JSON.stringify({ dir: spendDir, rulesEnforced: "0", mode: "hold_lock", holdLockMs: "30000" })],
    { stdio: "ignore" },
  );
  await new Promise((r) => setTimeout(r, 500));
  try {
    assert.ok(existsSync(lockPath));
    const busyEnv = {
      [SPEND_DIR_ENV]: spendDir,
      [SPEND_RULES_ENV]: "off",
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    };
    // The ledger stays locked, so clearing `answerPending` after the answer would wait for the lock once more.
    const pit = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, busyEnv, { payFlow: true, timeoutMs: 15_000, stopAtAnswer: true });
    assert.equal(pit.signCount, 1);
    assert.ok(JSON.stringify(pit.payload).includes("spend_ledger_busy"));
    const sp = await callMcpTool(
      "safe_pay",
      { url: URL_A, maxUsd: 0.06 },
      busyEnv,
      { payFlow: true, timeoutMs: 15_000, stopAtAnswer: true },
    );
    assert.equal(sp.signCount, 1);
    assert.ok(JSON.stringify(sp.payload).includes("spend_ledger_busy"));
  } finally {
    if (holder.exitCode === null && !holder.killed) holder.kill("SIGKILL");
    await new Promise((resolve) => {
      if (holder.exitCode !== null) resolve();
      else holder.once("exit", resolve);
    });
  }
});

test("index: live ledger lock busy lists lock path for both payment tools", { timeout: 90_000 }, async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-busy-"));
  const rulesPath = rulesFile(spendDir, 50);
  const lockPath = join(spendDir, "ledger.lock");
  const holder = spawn(
    process.execPath,
    [
      MP_LEDGER_WORKER,
      JSON.stringify({
        dir: spendDir,
        rulesPath,
        rulesEnforced: "1",
        mode: "hold_lock",
        holdLockMs: "30000",
      }),
    ],
    { stdio: "ignore" },
  );
  await new Promise((r) => setTimeout(r, 500));
  try {
    assert.ok(existsSync(lockPath), "expected live ledger.lock from holder");
    const busyEnv = {
      [SPEND_DIR_ENV]: spendDir,
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    };
    const pit = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, busyEnv, { payFlow: true, timeoutMs: 15_000 });
    assertMcpRefuse(pit.payload, "spend_ledger_busy");
    assert.equal(pit.signCount, 0);
    assert.ok(
      (pit.payload.decision_record?.spend_ledger_busy_files ?? []).includes(lockPath),
      pit.payload.decision_record?.spend_ledger_busy_files,
    );
    assertNoEscapeHints(JSON.stringify(pit.payload));
    const sp = await callMcpTool(
      "safe_pay",
      { url: URL_A, maxUsd: 0.06 },
      busyEnv,
      { payFlow: true, timeoutMs: 15_000 },
    );
    assertMcpSafeRefuse(sp.payload, "spend_ledger_busy");
    assert.equal(sp.signCount, 0);
    assert.ok((sp.payload.spend_ledger_busy_files ?? []).includes(lockPath), sp.payload.spend_ledger_busy_files);
    assertNoEscapeHints(JSON.stringify(sp.payload));
  } finally {
    if (holder.exitCode === null && !holder.killed) holder.kill("SIGKILL");
    await new Promise((resolve) => {
      if (holder.exitCode !== null) resolve();
      else holder.once("exit", resolve);
    });
  }
});

test("index safe_pay: sdk too old when rules active", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-idx-sdk-sp-"));
  const rulesPath = rulesFile(spendDir, 0.5);
  const { payload } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    {
      [SPEND_DIR_ENV]: spendDir,
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    },
    { nodeArgs: ["--import", HOOK_NO_LEDGER] },
  );
  assert.ok(payload);
  assert.equal(payload.paid, false);
  assert.ok(payload.reason_codes.includes("sdk_too_old"));
});

test("index pay_if_trusted: sdk too old when rules active", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-idx-sdk-"));
  const rulesPath = rulesFile(spendDir, 0.5);
  const { payload } = await callMcpTool(
    "pay_if_trusted",
    PIT_INDEX_ARGS,
    {
      [SPEND_DIR_ENV]: spendDir,
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
    },
    { nodeArgs: ["--import", HOOK_NO_LEDGER] },
  );
  assert.ok(payload);
  assert.equal(payload.signed, false);
  assert.ok(payload.refuse_reasons.includes("sdk_too_old"));
});

test("SL31 fake key and signature never appear in ledger, tool JSON, or stderr", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl31-"));
  const bodyMark = "sl31-body-marker-7e2c9a";
  const queryMark = "sl31q=7e2c9a";
  const queryUrl = `${URL_A}?${queryMark}`;
  const mcpEnv = {
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: "off",
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
  };
  const ledgerPath = join(spendDir, "ledger-v1.json");

  const pitCall = await callMcpTool(
    "pay_if_trusted",
    { resourceId: RESOURCE_ID, resource: queryUrl, payee: PAYEE, amountUsd: 0.06, method: "POST", body: bodyMark },
    mcpEnv,
    { payFlow: true, carryRequestQuery: true },
  );
  assert.equal(pitCall.signCount, 1);
  const pitLedgerText = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "";
  const pitLedger = parseSpendLedgerFile(JSON.parse(pitLedgerText));
  assert.ok(pitLedger.rows.length >= 1, "expected child pit ledger row");
  assertNoPaymentSecretsInSinks(
    { ledgerText: pitLedgerText, stderr: pitCall.stderr, toolText: pitCall.text },
    {
      key: ANVIL_KEY,
      paymentHeader: pitCall.capturedPaymentHeader,
      bodyMark,
      queryMark,
    },
  );

  const spCall = await callMcpTool(
    "safe_pay",
    { url: queryUrl, method: "POST", body: bodyMark, maxUsd: 0.06 },
    mcpEnv,
    { payFlow: true, carryRequestQuery: true },
  );
  assert.equal(spCall.signCount, 1);
  const spLedgerText = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "";
  const spLedger = parseSpendLedgerFile(JSON.parse(spLedgerText));
  assert.ok(spLedger.rows.length >= 1, "expected child safe_pay ledger row");
  assertNoPaymentSecretsInSinks(
    { ledgerText: spLedgerText, stderr: spCall.stderr, toolText: spCall.text },
    {
      key: ANVIL_KEY,
      paymentHeader: spCall.capturedPaymentHeader,
      bodyMark,
      queryMark,
    },
  );
});