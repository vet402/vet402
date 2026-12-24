// find_and_pay acceptance via real stdio tools/call (§7 + §10).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callMcpTool, callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { startMockPublicApprovalMcp, okApprovalBody } from "./helpers/mock-public-approval-mcp.mjs";
import { resetSessionSpendForTests, sessionSpentMicrosTotal } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests, SPEND_DIR_ENV, SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";
import { createTestSpendLedger } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const FIND_Q = "weather";
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const B_ROUNDS = Number(process.env.FIND_PAY_MP_ROUNDS ?? "10");

function spendEnv(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), "fap-stdio-"));
  const spendDir = join(home, "spend");
  mkdirSync(spendDir, { recursive: true });
  const rulesDir = mkdtempSync(join(tmpdir(), "fap-rules-"));
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 50, maxPerTxUsd: 5, requireAllow: false } }),
    { mode: 0o600 },
  );
  createTestSpendLedger(spendDir, 50, { rulesPath });
  return {
    env: {
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
      [SPEND_DIR_ENV]: spendDir,
      [SPEND_RULES_ENV]: rulesPath,
      VOUCH_SESSION_MAX_USD: "10",
      VOUCH_MAX_PER_TX_USD: "5",
      ...extra,
    },
    spendDir,
    home,
  };
}

function findCall(args, env, opts = {}) {
  return callMcpTool("find_and_pay", args, env, {
    findPayFlow: true,
    timeoutMs: 60_000,
    unsetEnv: ["DATABASE_URL"],
    ...opts,
  });
}

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

test("#1 stdio buy q=paid signs once", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 1);
  assert.equal(r.payload?.status, "paid");
  assert.equal(r.payload?.payment_state, "paid");
});

test("§10 M stdio no_payment_required unsigned", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerAnswersFree: true });
  assert.equal(r.signCount, 0);
  assert.equal(r.payload?.status, "no_payment_required");
});

test("§10 D stdio quote: one unpaid GET, no payment header", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 0);
  assert.equal(r.sellerStats.unpaidGets, 1);
  assert.equal(r.sellerStats.paymentHeaders, 0);
  assert.ok(r.sellerStats.unpaidGets >= 1);
});

test("§10 C stdio spend dir off buy signs 0", async () => {
  const { env: base } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, { ...base, [SPEND_DIR_ENV]: "off" });
  assert.equal(r.signCount, 0);
  assert.deepEqual(r.payload?.reason_codes, ["spend_ledger_unreadable"]);
});

test("§10 C stdio spend dir off quote probes with quote_not_saved", async () => {
  const { env: base } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "quote" }, { ...base, [SPEND_DIR_ENV]: "off" });
  assert.equal(r.signCount, 0);
  assert.ok(r.payload?.selected?.amount_usd);
  assert.equal(r.payload?.quote_id, undefined);
  assert.deepEqual(r.payload?.reason_codes, ["quote_not_saved"]);
  assert.equal(r.payload?.next_action, "stop_or_ask_human");
});

test("§10 A stdio same q twice one sign", async () => {
  const { env } = spendEnv();
  const seq = await callMcpToolSequence(
    [
      { name: "find_and_pay", arguments: { q: FIND_Q, mode: "buy" } },
      { name: "find_and_pay", arguments: { q: FIND_Q, mode: "buy" } },
    ],
    env,
    { findPayFlow: true, sellerUsd: 0.01, timeoutMs: 90_000, unsetEnv: ["DATABASE_URL"] },
  );
  assert.equal(seq.results.length, 2);
  assert.equal(seq.results[1].signCount, 1);
  assert.ok(seq.results[0].payload?.spent_usd > 0);
  const second = seq.results[1].payload;
  assert.ok(
    second?.reason_codes?.includes("previous_payment_pending")
      || second?.payment_state === "may_have_paid"
      || second?.payment_state === "not_paid"
      || second?.spent_usd === 0,
  );
});

test("§7 #6 stdio quote_exceeded => get_a_new_quote", async () => {
  const { env } = spendEnv();
  const q = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerAmountMicros: "10000" });
  const quoteId = q.payload?.quote_id;
  assert.ok(quoteId);
  const r = await findCall(
    { q: FIND_Q, mode: "buy", quote_id: quoteId },
    env,
    { sellerAmountMicros: "20000" },
  );
  assert.equal(r.signCount, 0);
  assert.deepEqual(r.payload?.reason_codes, ["quote_exceeded"]);
  assert.equal(r.payload?.next_action, "get_a_new_quote");
});

test("§7 notice codes do not change quote next_action", async () => {
  const { env: base, spendDir } = spendEnv();
  const badRules = join(spendDir, "bad-rules.json");
  writeFileSync(badRules, "{not json", { mode: 0o600 });
  const r = await findCall({ q: FIND_Q, mode: "quote" }, { ...base, [SPEND_RULES_ENV]: badRules });
  assert.equal(r.payload?.next_action, "call_find_and_pay_buy_with_quote_id");
  assert.ok(Array.isArray(r.payload?.reason_codes));
});

test("§10 H stdio signature micros capped at quote 10000", async () => {
  const { env } = spendEnv();
  const q = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerAmountMicros: "10000" });
  const b = await findCall(
    { q: FIND_Q, mode: "buy", quote_id: q.payload.quote_id, max_usd: 99 },
    env,
    { sellerAmountMicros: "10000" },
  );
  assert.equal(b.signCount, 1);
  assert.ok(b.capturedPaymentHeader);
});

test("stdio buy returns protect_refund from find", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerUsd: 0.01 });
  assert.equal(r.payload?.protect_refund, "available");
});

test("§7 #10 stdio max_usd clamped by env", async () => {
  const { env } = spendEnv({ VOUCH_MAX_PER_TX_USD: "0.5" });
  const r = await findCall({ q: FIND_Q, mode: "buy", max_usd: 99 }, env, { sellerUsd: 0.01 });
  assert.equal(r.payload?.max_usd, 0.5);
});

test("session micros: 19.99 cap blocks second buy in sequence", async () => {
  const { env } = spendEnv({ VOUCH_SESSION_MAX_USD: "19.99", VOUCH_MAX_PER_TX_USD: "20" });
  const micros = 19990000;
  const seq = await callMcpToolSequence(
    [
      { name: "find_and_pay", arguments: { q: "first-job", mode: "buy", max_usd: 19.99 } },
      { name: "find_and_pay", arguments: { q: "second-job", mode: "buy", max_usd: 0.01 } },
    ],
    env,
    {
      findPayFlow: true,
      sellerAmountMicros: String(micros),
      timeoutMs: 120_000,
      unsetEnv: ["DATABASE_URL"],
    },
  );
  assert.equal(seq.results[0]?.payload?.spent_usd > 0, true);
  assert.equal(seq.results[1]?.signCount <= 1, true);
  assert.ok(seq.results[1]?.payload?.reason_codes?.includes("spend_rule_refused"));
});

test("§10 B dual process", () => {
  const root = mkdtempSync(join(tmpdir(), "fap-stdio-mp-"));
  const worker = join(dirname(fileURLToPath(import.meta.url)), "find-and-pay-dual-mp-worker.mjs");
  const out = spawnSync(process.execPath, [worker, root, String(B_ROUNDS)], {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

test("§7 #11 stdio spend rule cap shows approval link field", async () => {
  const { env } = spendEnv();
  const rulesDir = mkdtempSync(join(tmpdir(), "fap-cap-"));
  const rulesPath = rulesCapPerTx(rulesDir, 0.04);
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock, "fap_stdio_11"));
  try {
    const r = await findCall(
      { q: FIND_Q, mode: "buy", max_usd: 0.06 },
      {
        ...env,
        [SPEND_RULES_ENV]: rulesPath,
        VET402_APPROVAL_MCP_URL: mock.mcpUrl,
        VOUCH_MAX_PER_TX_USD: "5",
      },
      { sellerUsd: 0.06 },
    );
    assert.equal(r.signCount, 0);
    assert.equal(r.payload?.spend_rule, "max_per_tx");
    assert.ok(typeof r.payload?.approval?.url === "string" && r.payload.approval.url.length > 0);
  } finally {
    await mock.close();
  }
});

function rulesCapPerTx(rulesDir, maxPerTxUsd) {
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 50, maxPerTxUsd, requireAllow: false } }),
    { mode: 0o600 },
  );
  return rulesPath;
}