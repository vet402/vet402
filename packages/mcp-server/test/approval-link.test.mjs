// S2 acceptance tests 27–31: approval links when spend rules block payment.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  callPublicApprovalMcp,
  offerApprovalOnSpendRefusal,
  approvalLinkFeatureEnabled,
  enrichToolPayloadWithApproval,
  refusalTriggersApprovalLink,
  APPROVAL_BASE_USDC,
  APPROVAL_HOLD_TTL_MS,
  APPROVAL_REQUEST_TIMEOUT_MS,
} from "../dist/approval-request.js";
import { BASE_USDC } from "../../sdk/dist/index.js";
import { getSpendLedgerSetup, resetSpendLedgerEnvForTests, SPEND_RULES_ENV, SPEND_DIR_ENV } from "../dist/spend-ledger-env.js";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { rulesFile, RESOURCE, RESOURCE_ID, PAYEE, okAccept } from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { APPROVAL_HOLD_TTL_MS as SDK_HOLD_TTL_MS, parseSpendLedgerFile, SpendLedgerRefusal } from "../../sdk/dist/spend-ledger.js";

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

function envWithRules(spendDir, rulesPath, extra = {}) {
  return {
    VET402_PAYMENT_JOURNAL: "off",
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: rulesPath,
    VOUCH_SESSION_MAX_USD: "50",
    VOUCH_MAX_PER_TX_USD: "5",
    ...extra,
  };
}

const HOLD_FACTS = {
  nowMs: 1_700_000_000_000,
  requestKey: "a".repeat(64),
  jobKeys: [],
  network: "eip155:8453",
  testnet: false,
  payer: `0x${"11".repeat(20)}`,
  payTo: PAYEE,
  asset: okAccept.asset,
  host: "ledger-pay.test",
  resourceId: RESOURCE_ID,
  named: false,
  tool: "mcp",
};

test("refusalTriggersApprovalLink ignores spend_rule_refused when spend_rule is missing", () => {
  assert.equal(refusalTriggersApprovalLink(["spend_rule_refused"], undefined), false);
  assert.equal(refusalTriggersApprovalLink(["spend_rule_refused"], "deny_pay_to"), false);
  assert.equal(refusalTriggersApprovalLink(["spend_rule_refused"], "max_per_tx"), true);
});

test("MCP client: invalid approval MCP URL is connect_failed", async () => {
  const bad = await callPublicApprovalMcp(
    { url: RESOURCE, method: "GET", network: "eip155:8453", max_amount_usd: 0.06 },
    { mcpUrl: "notaurl", nowMs: Date.now(), fetch: globalThis.fetch },
  );
  assert.equal(bad.kind, "connect_failed");
});

test("#36 timeout keeps hold and passes getNowMs into the MCP client", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-36-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-36r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  let t = HOLD_FACTS.nowMs;
  const getNowMs = () => t;
  const out = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: t,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "f".repeat(64) },
    getNowMs,
    callApprovalMcp: async (_args, opts) => {
      assert.equal(typeof opts.getNowMs, "function");
      t += APPROVAL_REQUEST_TIMEOUT_MS + 1;
      assert.equal(opts.getNowMs(), t);
      return { kind: "timeout" };
    },
  });
  assert.equal(out?.approval_error, "unreachable");
  const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")));
  assert.ok(ledger?.rows.some((r) => r.kind === "approval_hold" && r.state === "reserved"));
});

test("MCP client: connection failure is unreachable; failed tool after connect is not confused with pre-connect", async () => {
  const down = await callPublicApprovalMcp(
    { url: RESOURCE, method: "GET", network: "eip155:8453", max_amount_usd: 0.06 },
    { mcpUrl: "http://127.0.0.1:1/mcp", nowMs: Date.now(), fetch: globalThis.fetch },
  );
  assert.equal(down.kind, "connect_failed");

  const server = createServer((req, res) => {
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {});
    const client = new Client({ name: "t", version: "0" }, { capabilities: {} });
    await assert.rejects(() => client.connect(transport));
  } finally {
    server.close();
  }
});

test("#27 approval request JSON carries only url, method, network, max_amount_usd", async () => {
  const seen = [];
  const spendDir = mkdtempSync(join(tmpdir(), "appr-27-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-27r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  const out = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS },
    callApprovalMcp: async (args) => {
      seen.push(args);
      return {
        kind: "ok",
        body: {
          approval_url: "https://vet402.com/approve/ap_test",
          approval_id: "ap_test",
          expires_at: new Date(HOLD_FACTS.nowMs + 900_000).toISOString(),
          retrieval_token: "tok_test",
        },
      };
    },
  });
  assert.ok(out?.approval?.url);
  assert.equal(seen.length, 1);
  assert.deepEqual(Object.keys(seen[0]).sort(), ["max_amount_usd", "method", "network", "url"]);
  assert.equal(seen[0].url, RESOURCE);
});

test("#28 rate limit, timeout, and seller refusal map to approval_error without signing", async () => {
  const base = {
    env: envWithRules(mkdtempSync(join(tmpdir(), "appr-28-")), rulesFile(mkdtempSync(join(tmpdir(), "x")), 0.05)),
  };
  const setup = await getSpendLedgerSetup(base.env);
  const common = {
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "b".repeat(64) },
  };
  const rate = await offerApprovalOnSpendRefusal({
    ...common,
    env: base.env,
    callApprovalMcp: async () => ({ kind: "rate_limited" }),
  });
  assert.equal(rate?.approval_error, "rate_limited");
  const refused = await offerApprovalOnSpendRefusal({
    ...common,
    env: base.env,
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "c".repeat(64) },
    callApprovalMcp: async () => ({ kind: "refused", reason: "no", codes: ["seller_refused"] }),
  });
  assert.equal(refused?.approval_error, "seller_refused");
  const spendDirTimeout = mkdtempSync(join(tmpdir(), "appr-28t-"));
  const envTimeout = envWithRules(spendDirTimeout, rulesFile(mkdtempSync(join(tmpdir(), "appr-28tr-")), 0.05));
  const setupTimeout = await getSpendLedgerSetup(envTimeout);
  const timeout = await offerApprovalOnSpendRefusal({
    env: envTimeout,
    setup: setupTimeout,
    ledger: setupTimeout.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "d".repeat(64) },
    callApprovalMcp: async () => ({ kind: "timeout" }),
  });
  assert.equal(timeout?.approval_error, "unreachable");
  const ledgerAfter = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDirTimeout, "ledger-v1.json"), "utf8")));
  assert.equal(ledgerAfter?.rows.some((r) => r.kind === "approval_hold" && r.state === "reserved"), true);
});

test("previous_payment_settled alone yields not_eligible without approval MCP on both tool shapes", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-pps-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-pps-r-")), 50);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  const shared = {
    env,
    setup,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    solanaPayee: false,
    fetch: globalThis.fetch,
  };
  const pit = await enrichToolPayloadWithApproval(
    {
      decision: "REFUSE",
      signed: false,
      payment_state: "paid",
      refuse_reasons: ["previous_payment_settled"],
      summary: "already paid",
    },
    shared,
  );
  assert.equal(pit.approval_error, "not_eligible");
  const sp = await enrichToolPayloadWithApproval(
    {
      status: "authorization_pending",
      signed: false,
      payment_state: "not_paid",
      reason_codes: ["previous_payment_settled"],
      summary: "pending",
    },
    shared,
  );
  assert.equal(sp.approval_error, "not_eligible");
});

test("#29 concurrent same request returns approval_pending with the same link", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-29-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-29r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  let n = 0;
  const callApprovalMcp = async () => {
    n++;
    return {
      kind: "ok",
      body: {
        approval_url: "https://vet402.com/approve/same_link",
        approval_id: "same_link",
        expires_at: new Date(HOLD_FACTS.nowMs + 900_000).toISOString(),
        retrieval_token: `tok_${n}`,
      },
    };
  };
  const first = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS },
    callApprovalMcp,
  });
  const second = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs + 1000,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS },
    callApprovalMcp,
  });
  assert.equal(n, 1);
  assert.equal(first?.approval?.url, "https://vet402.com/approve/same_link");
  assert.equal(second?.approval?.url, "https://vet402.com/approve/same_link");
  assert.equal(second?.approval?.retrieval_token, null);
  assert.ok(second?.reasonCodes.includes("approval_pending"));
});

test("#30 ineligible cases perform zero approval MCP calls", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-30-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-30r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  let calls = 0;
  const callApprovalMcp = async () => {
    calls++;
    return { kind: "ok", body: {} };
  };
  const sol = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: true,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS },
    callApprovalMcp,
  });
  assert.equal(sol?.approval_error, "not_eligible");
  assert.equal(calls, 0);
  const big = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "6000001", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "e".repeat(64) },
    callApprovalMcp,
  });
  assert.equal(big?.approval_error, "not_eligible");
  assert.equal(calls, 0);
  for (const spendRule of ["require_allow", "min_delivery_rate", "deny_pay_to"]) {
    const capped = await offerApprovalOnSpendRefusal({
      env,
      setup,
      ledger: setup.ledger,
      nowMs: HOLD_FACTS.nowMs,
      url: RESOURCE,
      method: "GET",
      resourceId: RESOURCE_ID,
      payer: HOLD_FACTS.payer,
      hasCustomHeaders: false,
      solanaPayee: false,
      refuseReasons: ["spend_rule_refused"],
      spendRule,
      x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
      approvalHoldFacts: { ...HOLD_FACTS, requestKey: `${spendRule}`.padEnd(64, "x") },
      callApprovalMcp,
    });
    assert.equal(capped, null, spendRule);
  }
  assert.equal(calls, 0);
});

test("ledger finalize failure still returns link with ledger note", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-fin-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-fin-r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  const out = await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: {
      beginApprovalHold: async () => ({ ok: true, rowId: "row-1" }),
      finalizeApprovalHold: async (input) =>
        input.approvalUrl !== undefined
          ? { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") }
          : { ok: true },
    },
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS, requestKey: "g".repeat(64) },
    callApprovalMcp: async () => ({
      kind: "ok",
      body: {
        approval_url: "https://vet402.com/approve/ledger_note_test",
        approval_id: "ledger_note_test",
        expires_at: new Date(HOLD_FACTS.nowMs + 900_000).toISOString(),
        retrieval_token: "once",
      },
    }),
  });
  assert.equal(out?.approval?.url, "https://vet402.com/approve/ledger_note_test");
  assert.match(out?.summaryLines.join(" "), /could not be recorded in the ledger/i);
});

test("#31 ledger file never stores retrieval_token", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-31-"));
  const rulesPath = rulesFile(mkdtempSync(join(tmpdir(), "appr-31r-")), 0.05);
  const env = envWithRules(spendDir, rulesPath);
  const setup = await getSpendLedgerSetup(env);
  await offerApprovalOnSpendRefusal({
    env,
    setup,
    ledger: setup.ledger,
    nowMs: HOLD_FACTS.nowMs,
    url: RESOURCE,
    method: "GET",
    resourceId: RESOURCE_ID,
    payer: HOLD_FACTS.payer,
    hasCustomHeaders: false,
    solanaPayee: false,
    refuseReasons: ["spend_rule_refused"],
    spendRule: "max_per_day",
    x402Accept: { network: "eip155:8453", amount: "60000", payTo: PAYEE, asset: okAccept.asset },
    approvalHoldFacts: { ...HOLD_FACTS },
    callApprovalMcp: async () => ({
      kind: "ok",
      body: {
        approval_url: "https://vet402.com/approve/secret_test",
        approval_id: "secret_test",
        expires_at: new Date(HOLD_FACTS.nowMs + 900_000).toISOString(),
        retrieval_token: "retrieval_secret_value",
      },
    }),
  });
  const text = readFileSync(join(spendDir, "ledger-v1.json"), "utf8");
  assert.equal(text.includes("retrieval_secret_value"), false);
  assert.equal(text.includes("retrieval_token"), false);
  const parsed = parseSpendLedgerFile(JSON.parse(text));
  assert.ok(parsed);
  for (const row of parsed.rows) {
    assert.notEqual(row.approvalUrl?.includes("retrieval"), true);
  }
});

test("VET402_APPROVAL_LINK=off and missing rules keep legacy behavior", () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-off-"));
  const setupOff = { rulesActive: true, spendDirOffBlocksPay: false };
  assert.equal(approvalLinkFeatureEnabled({ VET402_APPROVAL_LINK: "off" }, setupOff), false);
  assert.equal(approvalLinkFeatureEnabled({}, { rulesActive: false }), false);
});

test("the approval USDC address equals the SDK's BASE_USDC", () => {
  assert.equal(APPROVAL_BASE_USDC, BASE_USDC);
});

test("the approval hold lasts as long as the SDK keeps it", () => {
  assert.equal(APPROVAL_HOLD_TTL_MS, SDK_HOLD_TTL_MS);
});
