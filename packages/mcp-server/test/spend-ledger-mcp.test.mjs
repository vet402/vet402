// MCP spend ledger: acceptance tests 14–20 (MCP side) and recording paths.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  unlinkSync,
  existsSync,
  rmSync,
} from "node:fs";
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

const RPC = "http://127.0.0.1:9/rpc";
const FAKE_KEY = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c800";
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
    if (existsSync(rulesPath)) chmodSync(rulesPath, 0o600);
    assertNoEscapeHints(JSON.stringify(r));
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
  const homeBefore = lsHomeVet402();
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl19-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl19r-"));
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.2, maxPerTxUsd: 0.08, requireAllow: false } }),
    { mode: 0o600 },
  );
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath, VOUCH_MAX_PER_TX_USD: "0.5" });
  assertPathUnderRoot(spendDir, tmpdir());
  const signs = [];
  const amountMicros = String(Math.round(0.12 * 1_000_000));
  const accept = { ...okAccept, amount: amountMicros };
  const { fetch } = payFetch({ rpcUrl: RPC, accept, decision: allowDecision(PAYEE, amountMicros) });
  const ceiling = resolveMaxPerTxUsd(999, env.VOUCH_MAX_PER_TX_USD);
  const setup = await ledgerSetup(env);
  const r = await payIfTrusted({
    resourceId: RESOURCE_ID,
    resource: RESOURCE,
    payee: PAYEE,
    amountUsd: 0.12,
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
  assert.equal(r.decision, "REFUSE");
  const { payload: pitPayload } = await callMcpTool(
    "pay_if_trusted",
    { ...PIT_INDEX_ARGS, amountUsd: 0.12, maxPerTxUsd: 999 },
    { [SPEND_DIR_ENV]: spendDir, [SPEND_RULES_ENV]: rulesPath, VOUCH_MAX_PER_TX_USD: "0.5", VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY },
  );
  assert.equal(pitPayload.signed, false);
  assert.equal(pitPayload.decision, "REFUSE");
  assert.ok(
    (r.decision_record?.reason_codes ?? r.refuse_reasons).some(
      (c) => c === "spend_rule_refused" || c === "price_above_ceiling",
    ),
  );
  const rulesDir2 = mkdtempSync(join(tmpdir(), "mcp-sl19sr-"));
  const rulesPath2 = join(rulesDir2, "spend-rules.json");
  writeFileSync(
    rulesPath2,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.2, maxPerTxUsd: 0.08, requireAllow: false } }),
    { mode: 0o600 },
  );
  const spendDir2 = mkdtempSync(join(tmpdir(), "mcp-sl19s-"));
  const setupSafe = await ledgerSetup(envBase(spendDir2, { [SPEND_RULES_ENV]: rulesPath2, VOUCH_MAX_PER_TX_USD: "0.5" }));
  const w = world({
    [URL_A]: { verdict: "ALLOW", amount: "120000", payTo: payToOf(0), hash: HASH },
  });
  const spDirect = await runSafePayTool(
    { url: URL_A, maxUsd: 999 },
    {
      env: envBase(spendDir2, { [SPEND_RULES_ENV]: rulesPath2, VOUCH_MAX_PER_TX_USD: "0.5" }),
      signer: w.signer,
      fetch: w.fetchImpl,
      spendLedger: setupSafe.ledger,
    },
  );
  assert.equal(spDirect.paid, false);
  assert.ok(
    spDirect.reason_codes.some((c) => c === "spend_rule_refused" || c === "price_above_ceiling"),
    spDirect.reason_codes.join(","),
  );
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

test("index: rulesSeen with spend dir off refuses before signing", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "mcp-idx-seen-"));
  const spendDir = join(fakeHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  writeFileSync(
    join(spendDir, "ledger-v1.json"),
    JSON.stringify({ version: 1, rulesSeen: true, rows: [] }),
    { mode: 0o600 },
  );
  assertPathUnderRoot(spendDir, fakeHome);
  const gateEnv = { [SPEND_DIR_ENV]: "off", [SPEND_TEST_HOME_ENV]: fakeHome };
  const homeBefore = lsHomeVet402();
  const { payload: pitPayload } = await callMcpTool("pay_if_trusted", PIT_INDEX_ARGS, {
    ...gateEnv,
    VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY,
  });
  assert.equal(pitPayload.signed, false);
  assert.ok(pitPayload.refuse_reasons.includes("spend_rules_missing"));
  const { payload: spPayload } = await callMcpTool(
    "safe_pay",
    { url: URL_A },
    { ...gateEnv, VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY },
  );
  assert.equal(spPayload.paid, false);
  assert.ok(spPayload.reason_codes.includes("spend_rules_missing"));
  assert.equal(lsHomeVet402(), homeBefore);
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
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  process.env.VOUCH_PAYER_PRIVATE_KEY = FAKE_KEY;
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  const ledgerText = existsSync(join(spendDir, "ledger-v1.json")) ? readFileSync(join(spendDir, "ledger-v1.json"), "utf8") : "";
  const blob = JSON.stringify(r) + ledgerText + (r.summary ?? "");
  assert.ok(!blob.includes(FAKE_KEY));
  assert.ok(!blob.includes(FAKE_SIG));
  delete process.env.VOUCH_PAYER_PRIVATE_KEY;

  const { text, stderr } = await callMcpTool(
    "pay_if_trusted",
    { resourceId: RESOURCE_ID },
    { [SPEND_DIR_ENV]: spendDir, [SPEND_RULES_ENV]: "off", VOUCH_PAYER_PRIVATE_KEY: FAKE_KEY },
  );
  const blob2 = text + stderr;
  assert.ok(!blob2.includes(FAKE_KEY));
  assert.ok(!blob2.includes(FAKE_SIG));
});