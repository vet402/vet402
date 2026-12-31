import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// find_and_pay acceptance via real stdio tools/call (§7 + §10).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callMcpTool, callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { startMockPublicApprovalMcp, okApprovalBody } from "./helpers/mock-public-approval-mcp.mjs";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests, SPEND_DIR_ENV, SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";
import { createTestSpendLedger } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const FIND_Q = "weather";
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const B_ROUNDS = Number(process.env.FIND_PAY_MP_ROUNDS ?? "10");

function serialTest(name, fn) {
  return test(name, { concurrency: false }, fn);
}

function paymentAuthorizationValue(headerB64) {
  const decoded = JSON.parse(Buffer.from(headerB64, "base64").toString("utf8"));
  return decoded.payload.authorization.value;
}

function spendEnv(extra = {}) {
  const home = testMkdtemp("fap-stdio-");
  const spendDir = join(home, "spend");
  mkdirSync(spendDir, { recursive: true });
  const rulesDir = testMkdtemp("fap-rules-");
  const rulesPath = join(rulesDir, "spend-rules.json");
  const maxPerTxRule = Number(extra.VOUCH_MAX_PER_TX_USD ?? "5");
  const maxPerDayRule = Math.max(50, maxPerTxRule);
  writeFileSync(
    rulesPath,
    JSON.stringify({
      version: 1,
      rules: { maxPerDayUsd: maxPerDayRule, maxPerTxUsd: maxPerTxRule, requireAllow: false },
    }),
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

serialTest("#1 stdio buy q=paid signs once", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 1);
  assert.equal(r.payload?.status, "paid");
  assert.equal(r.payload?.payment_state, "paid");
});

serialTest("§10 M stdio no_payment_required unsigned", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerAnswersFree: true });
  assert.equal(r.signCount, 0);
  assert.equal(r.payload?.status, "no_payment_required");
});

serialTest("§10 D stdio quote: one unpaid GET, no payment header", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 0);
  assert.equal(r.sellerStats.unpaidGets, 1);
  assert.equal(r.sellerStats.paymentHeaders, 0);
  assert.ok(r.sellerStats.unpaidGets >= 1);
});

serialTest("§10 C stdio spend dir off buy signs 0", async () => {
  const { env: base } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, { ...base, [SPEND_DIR_ENV]: "off" });
  assert.equal(r.signCount, 0);
  assert.deepEqual(r.payload?.reason_codes, ["spend_ledger_unreadable"]);
});

serialTest("§10 C stdio spend dir off quote probes with quote_not_saved", async () => {
  const { env: base } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "quote" }, { ...base, [SPEND_DIR_ENV]: "off" });
  assert.equal(r.signCount, 0);
  assert.ok(r.payload?.selected?.amount_usd);
  assert.equal(r.payload?.quote_id, undefined);
  assert.deepEqual(r.payload?.reason_codes, ["quote_not_saved"]);
  assert.equal(r.payload?.next_action, "stop_or_ask_human");
});

const SAME_JOB = { name: "find_and_pay", arguments: { q: FIND_Q, mode: "buy" } };
const answerOf = ({ payload: p }) => ({
  status: p.status, payment_state: p.payment_state, spent_usd: p.spent_usd, reason_codes: p.reason_codes, next_action: p.next_action,
});
// The RPC of this world answers no balance, so the result says that it was not checked.
const BOUGHT = { status: "paid", payment_state: "paid", spent_usd: 0.01, reason_codes: ["balance_unchecked"], next_action: "use_response" };

serialTest("§10 A stdio: the same job after the answer arrived is not signed again", async () => {
  const { env } = spendEnv();
  const seq = await callMcpToolSequence([SAME_JOB, SAME_JOB], env, {
    findPayFlow: true, sellerUsd: 0.01, timeoutMs: 90_000, unsetEnv: ["DATABASE_URL"], oneAtATime: true,
  });
  assert.deepEqual(seq.results.map((r) => r.signCountAtAnswer), [1, 1]);
  assert.deepEqual(answerOf(seq.results[0]), BOUGHT);
  assert.deepEqual(answerOf(seq.results[1]), {
    status: "paid_outcome_unknown", payment_state: "paid", spent_usd: 0, reason_codes: ["previous_payment_settled"], next_action: "stop_or_ask_human",
  });
});

serialTest("§10 A stdio: two calls for the same job at once sign once, and the other says a payment is pending", async () => {
  const { env } = spendEnv();
  const seq = await callMcpToolSequence([SAME_JOB, SAME_JOB], env, {
    findPayFlow: true, sellerUsd: 0.01, timeoutMs: 90_000, unsetEnv: ["DATABASE_URL"],
  });
  assert.equal(seq.results[1].signCount, 1);
  // Either call can be the one that pays.
  const [bought, other] = seq.results.map(answerOf).sort((a, b) => b.spent_usd - a.spent_usd);
  assert.deepEqual(bought, BOUGHT);
  assert.deepEqual(other, {
    status: "paid_outcome_unknown", payment_state: "may_have_paid", spent_usd: 0, reason_codes: ["previous_payment_pending"], next_action: "stop_or_ask_human",
  });
});

serialTest("§7 #6 stdio quote_exceeded => get_a_new_quote", async () => {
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

serialTest("§7 notice codes do not change quote next_action", async () => {
  const { env: base, spendDir } = spendEnv();
  const badRules = join(spendDir, "bad-rules.json");
  writeFileSync(badRules, "{not json", { mode: 0o600 });
  const r = await findCall({ q: FIND_Q, mode: "quote" }, { ...base, [SPEND_RULES_ENV]: badRules });
  assert.equal(r.payload?.next_action, "call_find_and_pay_buy_with_quote_id");
  assert.ok(Array.isArray(r.payload?.reason_codes));
});

serialTest("§10 H stdio signature micros capped at quote 10000", async () => {
  const { env } = spendEnv();
  const q = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerAmountMicros: "10000" });
  const b = await findCall(
    { q: FIND_Q, mode: "buy", quote_id: q.payload.quote_id, max_usd: 99 },
    env,
    { sellerAmountMicros: "10000" },
  );
  assert.equal(b.signCount, 1);
  assert.ok(b.capturedPaymentHeader);
  assert.equal(paymentAuthorizationValue(b.capturedPaymentHeader), "10000");
});

serialTest("stdio buy returns protect_refund from find", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerUsd: 0.01 });
  assert.equal(r.payload?.protect_refund, "available");
});

serialTest("§7 #10 stdio max_usd clamped by env", async () => {
  const { env } = spendEnv({ VOUCH_MAX_PER_TX_USD: "0.5" });
  const r = await findCall({ q: FIND_Q, mode: "buy", max_usd: 99 }, env, { sellerUsd: 0.01 });
  assert.equal(r.payload?.max_usd, 0.5);
});

serialTest("session micros: 19.99 cap blocks second buy in sequence", async () => {
  const { env } = spendEnv({ VOUCH_SESSION_MAX_USD: "19.99", VOUCH_MAX_PER_TX_USD: "20" });
  const second = { name: "find_and_pay", arguments: { q: "second-job", mode: "buy", max_usd: 0.01 } };
  const opts = { findPayFlow: true, timeoutMs: 120_000, unsetEnv: ["DATABASE_URL"], oneAtATime: true };
  const seq = await callMcpToolSequence(
    [{ name: "find_and_pay", arguments: { q: "first-job", mode: "buy", max_usd: 19.99 } }, second],
    env,
    { ...opts, sellerAmountMicros: ["19990000", "10000"] },
  );
  assert.deepEqual(seq.results.map((r) => r.signCountAtAnswer), [1, 1]);
  assert.equal(seq.results[0].payload.spent_usd, 19.99);
  assert.deepEqual(seq.results[1].payload.reason_codes, ["spend_rule_refused"]);
  assert.equal(seq.results[1].payload.spent_usd, 0);
  // The same second call goes through on its own, so the session total is what stopped it.
  const alone = await callMcpToolSequence([second], spendEnv({ VOUCH_SESSION_MAX_USD: "19.99" }).env, { ...opts, sellerAmountMicros: "10000" });
  assert.equal(alone.results[0].payload.status, "paid");
});

serialTest("stdio: a paid answer comes back when the server cannot write it to disk", async () => {
  const { env, home } = spendEnv();
  const notADirectory = join(home, "a-file");
  writeFileSync(notADirectory, "x");
  const r = await findCall({ q: FIND_Q, mode: "buy", max_content_chars: 1 }, { ...env, VET402_PAID_CONTENT_DIR: notADirectory }, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 1);
  assert.equal(r.payload.payment_state, "paid");
  assert.equal(r.payload.response.total_bytes, 11);
  assert.equal(r.payload.response.body_preview, '{"ok":true}');
});

serialTest("stdio: a quote without a spend directory leaves no temporary directory behind", async () => {
  const { env, home } = spendEnv();
  const temp = join(home, "tmp");
  mkdirSync(temp);
  const r = await findCall({ q: FIND_Q, mode: "quote" }, { ...env, [SPEND_DIR_ENV]: "off", TMPDIR: temp }, { sellerUsd: 0.01 });
  assert.deepEqual(r.payload.reason_codes, ["quote_not_saved"]);
  assert.deepEqual(readdirSync(temp).filter((n) => n.startsWith("find-pay-quote-")), []);
});

serialTest("§10 B dual process", () => {
  const root = testMkdtemp("fap-stdio-mp-");
  const worker = join(dirname(fileURLToPath(import.meta.url)), "find-and-pay-dual-mp-worker.mjs");
  const out = spawnSync(process.execPath, [worker, root, String(B_ROUNDS)], {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

serialTest("§7 #11 stdio spend rule cap shows approval link field", async () => {
  const { env } = spendEnv();
  const rulesDir = testMkdtemp("fap-cap-");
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

serialTest("stdio restart after paid same q: the new process signs 0", async () => {
  const { env, spendDir } = spendEnv();
  const rulesPath = env[SPEND_RULES_ENV];
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { sellerUsd: 0.01 });
  assert.equal(r.signCount, 1);
  const child = join(dirname(fileURLToPath(import.meta.url)), "find-and-pay-stdio-restart-child.mjs");
  const out = spawnSync(process.execPath, [child, spendDir, rulesPath, ANVIL_KEY, FIND_Q], {
    encoding: "utf8",
    timeout: 90_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.deepEqual(JSON.parse(out.stdout), {
    signCount: 0, reason_codes: ["previous_payment_settled"], payment_state: "paid", spent_usd: 0,
  });
});

serialTest("stdio quote then buy with quote_id paid signs once", async () => {
  const { env } = spendEnv();
  const q = await findCall({ q: FIND_Q, mode: "quote" }, env, { sellerUsd: 0.01 });
  const quoteId = q.payload?.quote_id;
  assert.ok(quoteId);
  const b = await findCall({ q: FIND_Q, mode: "buy", quote_id: quoteId }, env, { sellerUsd: 0.01 });
  assert.equal(b.signCount, 1);
  assert.equal(b.payload?.status, "paid");
  assert.equal(b.payload?.payment_state, "paid");
});

serialTest("stdio WARN seller buy signs 0 payee_recommendation_not_allow", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, {
    sellerUsd: 0.01,
    decisionProfile: "block",
  });
  assert.equal(r.signCount, 0);
  assert.deepEqual(r.payload?.reason_codes, ["payee_recommendation_warn", "payee_recommendation_not_allow"]);
});

serialTest("stdio find empty find_empty signs 0", async () => {
  const { env } = spendEnv();
  const r = await findCall({ q: FIND_Q, mode: "buy" }, env, { findUrls: [] });
  assert.equal(r.signCount, 0);
  assert.deepEqual(r.payload?.reason_codes, ["find_empty"]);
  assert.equal(r.payload?.next_action, "rephrase_job_or_paste_url");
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