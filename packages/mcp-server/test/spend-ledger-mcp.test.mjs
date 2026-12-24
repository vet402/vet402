// MCP spend ledger: acceptance tests 14–20 (MCP side) and recording paths.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { payIfTrusted } from "../dist/pay-if-trusted.js";
import { runSafePayTool } from "../dist/safe-pay-tool.js";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resolveMaxPerTxUsd } from "../dist/ceiling.js";
import {
  getSpendLedgerSetup,
  resetSpendLedgerEnvForTests,
  setSpendRulesEnforcementForProcess,
  SPEND_DIR_ENV,
  SPEND_RULES_ENV,
} from "../dist/spend-ledger-env.js";
import {
  payFetch,
  PAYEE,
  RESOURCE,
  RESOURCE_ID,
  PAYER_ADDR,
  okAccept,
  rulesFile,
} from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { world, payToOf } from "../../sdk/test/_safe-pay-harness.mjs";
import { parseSpendLedgerFile, sumLedgerMicrosInDay } from "../../sdk/dist/spend-ledger.js";
import { lsHomeVet402 } from "./helpers/spend-ledger-home.mjs";

const RPC = "http://127.0.0.1:9/rpc";
const FAKE_KEY = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const FAKE_SIG = `0x${"11".repeat(65)}`;
const URL_A = "https://ledger-mcp-a.example/v1/q";
const URL_B = "https://ledger-mcp-b.example/v1/q";
const HASH = "c".repeat(64);

let homeSnap;

test.before(() => {
  homeSnap = lsHomeVet402();
});

test.after(() => {
  assert.equal(lsHomeVet402(), homeSnap, "real ~/.vet402 must be unchanged");
});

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

async function callPayIfTrusted(env, spendDir, signs, resource = RESOURCE, amountUsd = 0.06) {
  const { fetch } = pitFetch(String(Math.round(amountUsd * 1_000_000)));
  const ceiling = resolveMaxPerTxUsd(1, env.VOUCH_MAX_PER_TX_USD);
  const setup = await getSpendLedgerSetup(env);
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

test("SL15 corrupt ledger without rules still pays and names spend_ledger_unreadable", async () => {
  setSpendRulesEnforcementForProcess(false);
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl15-"));
  writeFileSync(join(spendDir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r.decision, "PAID", JSON.stringify(r));
  assert.equal(signs.length, 1);
  assert.ok(r.summary.includes("spend_ledger_unreadable") || r.refuse_reasons.includes("spend_ledger_unreadable") || (r.decision_record?.reason_codes ?? []).includes("spend_ledger_unreadable"));
  assert.doesNotMatch(JSON.stringify(r), new RegExp(FAKE_KEY.slice(2, 20)));
});

test("SL record pay_if_trusted then safe_pay leaves two rows and matching micros total", async () => {
  setSpendRulesEnforcementForProcess(false);
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-rec-"));
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: "off" });
  const signsPit = [];
  const r1 = await callPayIfTrusted(env, spendDir, signsPit, RESOURCE, 0.06);
  assert.equal(r1.decision, "PAID");
  const w = world({
    [URL_A]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(0), hash: HASH },
    [URL_B]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(1), hash: HASH },
  });
  const setup = await getSpendLedgerSetup(env);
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
  setSpendRulesEnforcementForProcess(true);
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
  const setup = await getSpendLedgerSetup(env);
  const r2 = await runSafePayTool(
    { url: URL_B, maxUsd: 0.06 },
    { env, signer: w.signer, fetch: w.fetchImpl, spendLedger: setup.ledger },
  );
  assert.equal(r2.payment_state, "not_paid");
  assert.ok(r2.reason_codes.includes("spend_rule_refused"));
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(signs.length, 1);
});

test("SL20 reverse order: safe_pay then pay_if_trusted with same cap", async () => {
  setSpendRulesEnforcementForProcess(true);
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl20b-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl20br-"));
  const rulesPath = rulesFile(rulesDir, 0.1);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const w = world({
    [URL_A]: { verdict: "ALLOW", amount: "60000", payTo: payToOf(0), hash: HASH },
  });
  const setup = await getSpendLedgerSetup(env);
  const r1 = await runSafePayTool({ url: URL_A, maxUsd: 0.06 }, { env, signer: w.signer, fetch: w.fetchImpl, spendLedger: setup.ledger });
  assert.equal(r1.status, "paid");
  const signs = [];
  const r2 = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(r2.decision, "REFUSE");
  assert.equal(signs.length, 0);
});

test("SL17 invalid rules file variants refuse before signing", async () => {
  setSpendRulesEnforcementForProcess(true);
  const cases = [
    ["unreadable", (p) => chmodSync(p, 0o000)],
    ["not-json", (p) => writeFileSync(p, "not json", { mode: 0o600 })],
    ["maxPerDayUSD typo", (p) => writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerDayUSD: 1 } }), { mode: 0o600 })],
    ["negative maxPerDayUsd", (p) => writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerDayUsd: -1 } }), { mode: 0o600 })],
    ["missing maxPerDayUsd", (p) => writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerTxUsd: 1 } }), { mode: 0o600 })],
    ["world-writable", (p) => chmodSync(p, 0o666)],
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
  }
});

test("SL18 lowering maxPerDayUsd takes effect on the next payment", async () => {
  setSpendRulesEnforcementForProcess(true);
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl18-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl18r-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs = [];
  await callPayIfTrusted(env, spendDir, signs);
  assert.equal(signs.length, 1);
  writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.05, requireAllow: false } }), { mode: 0o600 });
  resetSpendLedgerEnvForTests();
  const signs2 = [];
  const r2 = await callPayIfTrusted(env, spendDir, signs2);
  assert.equal(r2.decision, "REFUSE");
  assert.equal(signs2.length, 0);
});

test("SL14 corrupt ledger with enforced rules refuses and does not mutate bytes", async () => {
  setSpendRulesEnforcementForProcess(true);
  const spendDir = mkdtempSync(join(tmpdir(), "mcp-sl14-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "mcp-sl14r-"));
  const rulesPath = rulesFile(rulesDir, 5);
  const ledgerPath = join(spendDir, "ledger-v1.json");
  writeFileSync(ledgerPath, "{broken", { mode: 0o600 });
  const before = readFileSync(ledgerPath);
  const env = envBase(spendDir, { [SPEND_RULES_ENV]: rulesPath });
  const signs = [];
  const r = await callPayIfTrusted(env, spendDir, signs);
  assert.equal(signs.length, 0);
  assert.equal(r.decision, "REFUSE");
  assert.ok((r.decision_record?.reason_codes ?? r.refuse_reasons).includes("spend_ledger_unreadable"));
  assert.equal(readFileSync(ledgerPath).equals(before), true);
});

test("SL16 unwritable spend dir with rules refuses", async () => {
  setSpendRulesEnforcementForProcess(true);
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

test("SL17 missing explicit rules path and rules deleted after rulesSeen refuse", async () => {
  setSpendRulesEnforcementForProcess(true);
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
  resetSpendLedgerEnvForTests();
  const signs2 = [];
  const r2 = await callPayIfTrusted(env2, spendDir, signs2);
  assert.equal(signs2.length, 0);
  assert.ok((r2.decision_record?.reason_codes ?? r2.refuse_reasons).includes("spend_rules_missing"));
});

test("SL31 fake key and signature never appear in ledger or tool JSON", async () => {
  setSpendRulesEnforcementForProcess(false);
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
});