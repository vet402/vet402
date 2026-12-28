// S2 acceptance tests 32–41: approval links via tools/call (safe_pay + pay_if_trusted).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests, SPEND_DIR_ENV, SPEND_RULES_ENV, SPEND_TEST_HOME_ENV } from "../dist/spend-ledger-env.js";
import { createServer as createHttpsServer } from "node:https";
import { execSync } from "node:child_process";
import { callMcpTool, callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { startMockPublicApprovalMcp, okApprovalBody } from "./helpers/mock-public-approval-mcp.mjs";
import { rulesFile, RESOURCE_ID, PAYEE, PAYER_ADDR, okAccept } from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { parseSpendLedgerFile, sumLedgerMicrosInDay, APPROVAL_HOLD_TTL_MS } from "../../sdk/dist/spend-ledger.js";
import { keypairFromSeedFill } from "./_solana-keypair.mjs";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const ANVIL_PAYER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const SHARED_URL = "https://approval-tools.example/v1/item";
const PIT_ARGS = { resourceId: RESOURCE_ID, resource: SHARED_URL, payee: PAYEE, amountUsd: 0.06 };
const SECRET = "retrieval_secret_should_not_leak";
const APPROVAL_ENV_KEYS = ["approval", "approval_error", "approval_note"];
const INTERNAL_APPROVAL_KEYS = ["x402_accept", "approval_hold_facts", ...APPROVAL_ENV_KEYS];

function assertLegacyToolShape(payload) {
  for (const k of INTERNAL_APPROVAL_KEYS) assert.equal(k in payload, false, `legacy field ${k}`);
  assert.equal(payload.signed ?? false, false);
}
const FINALIZE_HOOK = new URL("./helpers/hook-fail-finalize-approval-hold.mjs", import.meta.url).pathname;
const SHORT_TIMEOUT_HOOK = new URL("./helpers/hook-approval-short-timeout.mjs", import.meta.url).pathname;
const WRONG_BASE_ASSET = "0x1111111111111111111111111111111111111111";
/** Filled by #35 previous_payment_settled tools/call case for the final report. */
let previousPaymentSettledToolsCallShape = null;
function startPinnedSeller(amountAtomic = "60000", asset = okAccept.asset) {
  const dir = mkdtempSync(join(tmpdir(), "appr-seller-"));
  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${dir}/key.pem" -out "${dir}/cert.pem" -days 1 -nodes -subj /CN=localhost`,
    { stdio: "ignore" },
  );
  const key = readFileSync(join(dir, "key.pem"));
  const cert = readFileSync(join(dir, "cert.pem"));
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
  const server = createHttpsServer({ key, cert }, (req, res) => {
    const url = req.url ?? "";
    if (!url.startsWith("/seller")) {
      res.writeHead(404);
      res.end("");
      return;
    }
    const paid = req.headers["payment-signature"] ?? req.headers["PAYMENT-SIGNATURE"];
    const accept = { ...okAccept, asset, amount: amountAtomic };
    if (!paid) {
      unpaidRequests += 1;
      res.writeHead(402, {
        "payment-required": b64({ x402Version: 2, resource: { url: sellerBase }, accepts: [accept] }),
      });
      res.end("");
      return;
    }
    res.writeHead(200, { "payment-response": b64({ success: true, transaction: `0x${"11".repeat(32)}`, network: "eip155:8453", payer: PAYER_ADDR }) });
    res.end("{}");
  });
  let sellerBase = "";
  let unpaidRequests = 0;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      sellerBase = `https://127.0.0.1:${server.address().port}/seller`;
      resolve({
        sellerUrl: sellerBase,
        unpaidRequests: () => unpaidRequests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

function spendLayout() {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-tools-"));
  const rulesDir = mkdtempSync(join(tmpdir(), "appr-tools-r-"));
  const rulesPath = rulesCapPerTx(rulesDir, 0.04);
  return { spendDir, rulesPath };
}

function rulesCapPerTx(rulesDir, maxPerTxUsd) {
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 50, maxPerTxUsd, requireAllow: false } }),
    { mode: 0o600 },
  );
  return rulesPath;
}

function baseEnv(spendDir, rulesPath, mock, extra = {}) {
  return {
    [SPEND_DIR_ENV]: spendDir,
    [SPEND_RULES_ENV]: rulesPath,
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    VOUCH_MAX_PER_TX_USD: "5",
    VET402_APPROVAL_MCP_URL: mock.mcpUrl,
    ...extra,
  };
}

function assertNoApprovalCommunication(mock, payload, { signCount = 0 } = {}) {
  assert.equal(mock.state.calls, 0);
  assert.equal(signCount, 0);
  assert.equal(payload.payment_state ?? "not_paid", "not_paid");
  for (const k of APPROVAL_ENV_KEYS) assert.equal(k in payload, false, `unexpected ${k}`);
}

async function refuseBothTools(env, mock, { sellerUsd = 0.06, allowRepeat } = {}) {
  const pitExtra = allowRepeat === true ? { allow_repeat_payment: true } : {};
  const spExtra = allowRepeat === true ? { allow_repeat_payment: true } : {};
  const pit = await callMcpTool("pay_if_trusted", { ...PIT_ARGS, ...pitExtra }, env, { payFlow: true, sellerUsd });
  const sp = await callMcpTool(
    "safe_pay",
    { url: SHARED_URL, maxUsd: sellerUsd, ...spExtra },
    env,
    { payFlow: true, sellerUsd },
  );
  return { pit, sp };
}

test("#32 premise: safe_pay then pay_if_trusted share one approval MCP call and link", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const seller = await startPinnedSeller();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock, "shared_hold", SECRET));
  const env = { ...baseEnv(spendDir, rulesPath, mock), VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
  try {
    const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true });
    assert.equal(mock.state.calls, 1);
    assert.equal(sp.payload.approval?.url, mock.approveId("shared_hold"));
    assert.equal("x402_accept" in sp.payload, false);
    assert.equal("approval_hold_facts" in sp.payload, false);
    assert.ok(sp.payload.reason_codes.includes("spend_rule_refused"));
    const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true });
    assert.equal(mock.state.calls, 1);
    assert.equal(pit.payload.approval?.url, mock.approveId("shared_hold"));
    assert.equal(pit.payload.approval?.retrieval_token, null);
    assert.ok(pit.payload.refuse_reasons.includes("approval_pending"));
  } finally {
    await seller.close();
    await mock.close();
  }
});

test("#33 VET402_APPROVAL_LINK=off and no rules keep legacy JSON byte-stable on both tools", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  const envOff = baseEnv(spendDir, rulesPath, mock, { VET402_APPROVAL_LINK: "off" });
  try {
    const { pit, sp } = await refuseBothTools(envOff, mock);
    assert.equal(mock.state.calls, 0);
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    assertLegacyToolShape(pit.payload);
    assertLegacyToolShape(sp.payload);
    assert.ok(pit.payload.refuse_reasons.includes("spend_rule_refused"));
    assert.ok(sp.payload.reason_codes.includes("spend_rule_refused"));

    const noRulesDir = mkdtempSync(join(tmpdir(), "appr-norules-"));
    const noRulesEnv = {
      [SPEND_DIR_ENV]: noRulesDir,
      VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
      VOUCH_MAX_PER_TX_USD: "0.05",
    };
    const pitNr = await callMcpTool("pay_if_trusted", PIT_ARGS, noRulesEnv, { payFlow: true, sellerUsd: 0.06 });
    const spNr = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.05 }, noRulesEnv, { payFlow: true, sellerUsd: 0.06 });
    assert.equal(mock.state.calls, 0);
    assertLegacyToolShape(pitNr.payload);
    assertLegacyToolShape(spNr.payload);
    assert.ok(pitNr.payload.refuse_reasons.includes("price_above_ceiling"));
    assert.ok(spNr.payload.reason_codes.includes("price_above_ceiling"));
  } finally {
    await mock.close();
  }
});

test("pre-connect approval MCP failure drops hold row without approval_pending", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  const env = baseEnv(spendDir, rulesPath, mock, { VET402_APPROVAL_MCP_URL: "notaurl" });
  try {
    const { pit, sp } = await refuseBothTools(env, mock);
    assert.equal(mock.state.calls, 0);
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    assert.equal(pit.payload.approval, null);
    assert.equal(sp.payload.approval, null);
    assert.equal(pit.payload.approval_error, "unreachable");
    assert.equal(sp.payload.approval_error, "unreachable");
    const ledgerPath = join(spendDir, "ledger-v1.json");
    if (existsSync(ledgerPath)) {
      const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(ledgerPath, "utf8")));
      assert.equal(ledger.rows.some((r) => r.kind === "approval_hold"), false);
    }
    const again = await refuseBothTools(env, mock);
    assert.equal(again.pit.payload.approval_error, "unreachable");
    assert.equal(again.sp.payload.approval_error, "unreachable");
    assert.equal(again.pit.payload.approval, null);
    assert.equal(again.sp.payload.approval, null);
  } finally {
    await mock.close();
  }
});

test("#34 max_amount_usd tracks micros; 5.000001 is not_eligible with zero MCP calls", async () => {
  const cases = [
    { micros: 1, usd: 0.000001 },
    { micros: 100_000, usd: 0.1 },
    { micros: 4_999_999, usd: 4.999999 },
    { micros: 5_000_000, usd: 5 },
  ];
  for (const { micros, usd } of cases) {
    const rulesPath = rulesCapPerTx(mkdtempSync(join(tmpdir(), "appr-micro-r-")), Math.max(usd / 2, 1e-9));
    const mock = await startMockPublicApprovalMcp(async (args) => {
      assert.equal(args.max_amount_usd, usd);
      return okApprovalBody(mock, `cap_${micros}`);
    });
    try {
      const sellerUsd = micros / 1_000_000;
      const spEnv = baseEnv(mkdtempSync(join(tmpdir(), "appr-micro-")), rulesPath, mock);
      const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: sellerUsd }, spEnv, { payFlow: true, sellerUsd });
      assert.equal(mock.state.calls, 1);
      assert.deepEqual(Object.keys(mock.state.lastArgs).sort(), ["max_amount_usd", "method", "network", "url"]);
      assert.equal(sp.signCount, 0);
    } finally {
      await mock.close();
    }
  }
  const spendDir = mkdtempSync(join(tmpdir(), "appr-cap-"));
  const rulesPath = rulesCapPerTx(mkdtempSync(join(tmpdir(), "appr-cap-r-")), 5);
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  const env = baseEnv(spendDir, rulesPath, mock);
  try {
    const seller = await startPinnedSeller("5000001");
    const pitEnv = { ...env, VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
    const pit = await callMcpTool(
      "pay_if_trusted",
      { ...PIT_ARGS, amountUsd: 5.000001 },
      pitEnv,
      { payFlow: true, sellerUsd: 5.000001 },
    );
    const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 10 }, env, { payFlow: true, sellerUsd: 5.000001 });
    assert.equal(mock.state.calls, 0);
    assert.equal(pit.payload.approval, null);
    assert.equal(pit.payload.approval_error, "not_eligible");
    assert.equal(sp.payload.approval_error, "not_eligible");
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    await seller.close();
  } finally {
    await mock.close();
  }
});

test("#34 pay_if_trusted sends max_amount_usd for a capped refusal", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-pit34-"));
  const rulesPath = rulesCapPerTx(mkdtempSync(join(tmpdir(), "appr-pit34-r-")), 0.03);
  const mock = await startMockPublicApprovalMcp(async (args) => {
    assert.equal(args.max_amount_usd, 0.06);
    return okApprovalBody(mock, "pit_micro");
  });
  const seller = await startPinnedSeller("60000");
  const env = {
    ...baseEnv(spendDir, rulesPath, mock),
    VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl,
  };
  try {
    const pit = await callMcpTool(
      "pay_if_trusted",
      { ...PIT_ARGS, amountUsd: 0.06 },
      env,
      { payFlow: true, sellerUsd: 0.06 },
    );
    assert.equal(mock.state.calls, 1);
    assert.equal(pit.signCount, 0);
  } finally {
    await seller.close();
    await mock.close();
  }
});

function assertSingleReason(payload, field, code, label) {
  const reasons = payload[field];
  assert.ok(Array.isArray(reasons), label);
  assert.deepEqual(reasons, [code], label);
}

function rulesOpenMaxTx(rulesDir) {
  const rulesPath = join(rulesDir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 50, maxPerTxUsd: 50, requireAllow: false } }),
    { mode: 0o600 },
  );
  return rulesPath;
}

async function bootstrapPaidPaymentRow(spendDir, env, toolName, toolArgs) {
  const openRules = rulesOpenMaxTx(mkdtempSync(join(tmpdir(), "appr-boot-r-")));
  const paid = await callMcpTool(toolName, toolArgs, { ...env, [SPEND_RULES_ENV]: openRules }, { payFlow: true });
  if (toolName === "pay_if_trusted") {
    assert.equal(paid.payload.decision, "PAID");
  } else {
    assert.equal(paid.payload.paid, true);
  }
  const ledgerPath = join(spendDir, "ledger-v1.json");
  assert.equal(existsSync(ledgerPath), true);
  return ledgerPath;
}

function mutateLedgerPaymentRow(ledgerPath, mutate) {
  const raw = JSON.parse(readFileSync(ledgerPath, "utf8"));
  const row = raw.rows.find((r) => r.kind === "payment");
  assert.ok(row);
  // The bootstrap call got its answer, so its server must have finished the row before a test rewrites it.
  assert.deepEqual([row.state, row.delivered, row.answerPending], ["settled", true, false], "the bootstrap payment row is not finished");
  mutate(row);
  writeFileSync(ledgerPath, JSON.stringify(raw), { mode: 0o600 });
}

function assertNoApprovalLink(payload) {
  assert.equal(payload.approval == null, true);
  assert.equal(typeof payload.approval?.url, "undefined");
}

test("#35 ineligible refusals perform zero approval MCP calls", async () => {
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  try {
    const cases = [];
    {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(
        rulesPath,
        JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, requireAllow: false, denyPayTo: [PAYEE] } }),
        { mode: 0o600 },
      );
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "deny_pay_to", reasonField: "refuse_reasons", code: "spend_rule_refused" });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(rulesPath, "not-json", { mode: 0o600 });
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "invalid_rules", reasonField: "refuse_reasons", code: "spend_rules_unreadable" });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(
        rulesPath,
        JSON.stringify({
          version: 1,
          rules: { maxPerDayUsd: 10, requireAllow: false, maxPerTxUsd: 5, expiresAt: "2020-01-01T00:00:00.000Z" },
        }),
        { mode: 0o600 },
      );
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "rules_expired", reasonField: "refuse_reasons", code: "spend_rule_refused" });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(rulesPath, JSON.stringify({ version: 0, rules: {} }), { mode: 0o600 });
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "invalid_rules_shape", reasonField: "refuse_reasons", code: "spend_rules_invalid" });
    }
    {
      const spendDir = mkdtempSync(join(tmpdir(), "appr-35uw-"));
      chmodSync(spendDir, 0o500);
      const rulesPath = rulesCapPerTx(mkdtempSync(join(tmpdir(), "appr-35uw-r-")), 0.04);
      cases.push({
        env: baseEnv(spendDir, rulesPath, mock),
        reason: "ledger_unwritable",
        reasonField: "refuse_reasons",
        code: "spend_ledger_unwritable",
        after: () => chmodSync(spendDir, 0o700),
      });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      const pitEnv = baseEnv(spendDir, rulesPath, mock);
      cases.push({
        env: pitEnv,
        reason: "post_body",
        pitArgs: { ...PIT_ARGS, method: "POST", body: "{}" },
        spArgs: { url: SHARED_URL, maxUsd: 0.06, method: "POST", body: "{}" },
        reasonField: "refuse_reasons",
        code: "spend_rule_refused",
      });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      cases.push({
        env: baseEnv(spendDir, rulesPath, mock),
        reason: "custom_headers",
        pitArgs: { ...PIT_ARGS, headers: { "X-Test": "1" } },
        spArgs: { url: SHARED_URL, maxUsd: 0.06, headers: { "X-Test": "1" } },
        reasonField: "refuse_reasons",
        code: "spend_rule_refused",
      });
    }
    for (const c of cases) {
      mock.state.calls = 0;
      const pitArgs = c.pitArgs ?? PIT_ARGS;
      const spArgs = c.spArgs ?? { url: SHARED_URL, maxUsd: 0.06 };
      const flowOpts = { payFlow: true, sellerUsd: 0.06, ...(c.callOpts ?? {}) };
      const pit = await callMcpTool("pay_if_trusted", pitArgs, c.env, flowOpts);
      const sp = await callMcpTool("safe_pay", spArgs, c.env, flowOpts);
      assert.equal(mock.state.calls, 0, c.reason);
      assert.equal(pit.signCount, 0, c.reason);
      assert.equal(sp.signCount, 0, c.reason);
      const expectedError = "not_eligible";
      assert.equal(pit.payload.approval_error, expectedError, c.reason);
      assert.equal(sp.payload.approval_error, expectedError, c.reason);
      assertNoApprovalLink(pit.payload);
      assertNoApprovalLink(sp.payload);
      if (c.reason !== "ledger_unwritable") {
        const spField = c.reasonField === "refuse_reasons" ? "reason_codes" : c.reasonField;
        assertSingleReason(pit.payload, c.reasonField, c.code, `${c.reason} pit`);
        assertSingleReason(sp.payload, spField, c.code, `${c.reason} sp`);
      }
      c.after?.();
    }

    for (const [reason, rulesExtra, decisionProfile, spendRule, envExtra] of [
      [
        "require_allow",
        { requireAllow: true, maxPerDayUsd: 50, maxPerTxUsd: 0.1 },
        "block",
        "require_allow",
        { VOUCH_ALLOW_WAIVE_VET402: "true", VOUCH_MIN_L1_DELIVERIES: "1" },
      ],
      [
        "min_delivery_rate",
        { minDeliveryRate: 0.9, maxPerDayUsd: 50, maxPerTxUsd: 0.1 },
        "low_delivery",
        "min_delivery_rate",
        {},
      ],
    ]) {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: rulesExtra }), { mode: 0o600 });
      const seller = await startPinnedSeller();
      const env = {
        ...baseEnv(spendDir, rulesPath, mock),
        VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl,
        ...envExtra,
      };
      try {
        mock.state.calls = 0;
        const flowOpts = { payFlow: true, decisionProfile };
        const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, env, flowOpts);
        assert.equal(mock.state.calls, 0, reason);
        assert.equal(pit.signCount, 0, reason);
        assert.equal(pit.payload.approval_error, "not_eligible", reason);
        assertNoApprovalLink(pit.payload);
        assert.ok(pit.payload.refuse_reasons.includes("spend_rule_refused"), reason);
        assert.equal(pit.payload.decision_record?.spend_rule, spendRule, reason);
        if (reason !== "require_allow") {
          const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, flowOpts);
          assert.equal(sp.signCount, 0, reason);
          assert.equal(sp.payload.approval_error, "not_eligible", reason);
          assertNoApprovalLink(sp.payload);
          assert.ok(sp.payload.reason_codes.includes("spend_rule_refused"), reason);
          assert.equal(sp.payload.spend_rule, spendRule, reason);
        } else {
          // safe_pay stops at the seller check before the spend rule is read, so there is no spend refusal to explain.
          const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, flowOpts);
          assert.equal(sp.signCount, 0, reason);
          assert.equal(sp.payload.approval_error, undefined, reason);
          assert.ok(sp.payload.reason_codes.includes("payee_recommendation_not_allow"), reason);
          assertNoApprovalLink(sp.payload);
        }
        assert.equal(mock.state.calls, 0, `${reason} after safe_pay`);
      } finally {
        await seller.close();
      }
    }

    const sellerSeed = await startPinnedSeller();
    try {
      const pinEnv = (spendDir, rulesPath) => ({
        ...baseEnv(spendDir, rulesPath, mock),
        VOUCH_TEST_CANONICAL_SELLER_URL: sellerSeed.sellerUrl,
      });
      for (const spec of [
        {
          reason: "previous_payment_reserved",
          code: "previous_payment_pending",
          mutate: (row) => {
            row.state = "reserved";
            row.txHash = null;
            row.delivered = null;
            row.evm = null;
          },
        },
        {
          reason: "previous_payment_unknown",
          code: "previous_payment_pending",
          mutate: (row) => {
            row.state = "unknown";
            row.sent = true;
            row.txHash = `0x${"22".repeat(32)}`;
          },
        },
        {
          reason: "previous_payment_settled",
          code: "previous_payment_settled",
          mutate: (row) => {
            row.delivered = false;
          },
        },
      ]) {
        const tools =
          spec.reason === "previous_payment_unknown"
            ? [["pay_if_trusted", PIT_ARGS, "refuse_reasons"]]
            : [
                ["pay_if_trusted", PIT_ARGS, "refuse_reasons"],
                ["safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, "reason_codes"],
              ];
        for (const [toolName, args, field] of tools) {
          const { spendDir, rulesPath } = spendLayout();
          const env = pinEnv(spendDir, rulesPath);
          const ledgerPath = await bootstrapPaidPaymentRow(spendDir, env, toolName, args);
          mutateLedgerPaymentRow(ledgerPath, spec.mutate);
          mock.state.calls = 0;
          const out = await callMcpTool(toolName, args, env, { payFlow: true });
          const label = `${spec.reason}-${toolName}`;
          assert.equal(mock.state.calls, 0, label);
          assert.equal(out.signCount, 0, label);
          assertNoApprovalLink(out.payload);
          assertSingleReason(out.payload, field, spec.code, label);
          if (toolName === "pay_if_trusted") {
            assert.equal(out.payload.approval_error, "not_eligible", label);
          } else if (out.payload.approval_error !== undefined) {
            assert.equal(out.payload.approval_error, "not_eligible", label);
          }
          if (spec.reason === "previous_payment_settled") {
            previousPaymentSettledToolsCallShape ??= {};
            previousPaymentSettledToolsCallShape[toolName] = out.payload;
          }
        }
      }
    } finally {
      await sellerSeed.close();
    }

    const sellerWrongAsset = await startPinnedSeller("60000", WRONG_BASE_ASSET);
    const { spendDir: spendDirAsset, rulesPath: rulesPathAsset } = spendLayout();
    const envWrongAsset = {
      ...baseEnv(spendDirAsset, rulesPathAsset, mock),
      VOUCH_TEST_CANONICAL_SELLER_URL: sellerWrongAsset.sellerUrl,
    };
    try {
      mock.state.calls = 0;
      const flowOpts = { payFlow: true };
      const pitWa = await callMcpTool("pay_if_trusted", PIT_ARGS, envWrongAsset, flowOpts);
      const spWa = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envWrongAsset, flowOpts);
      assert.equal(mock.state.calls, 0, "wrong_base_asset");
      assertNoApprovalLink(pitWa.payload);
      assertNoApprovalLink(spWa.payload);
      assert.ok(
        pitWa.payload.refuse_reasons.some((c) =>
          ["no_eligible_accept", "chain_or_asset_mismatch", "spend_rule_refused"].includes(c),
        ),
        "wrong_base_asset pit",
      );
      assert.ok(
        spWa.payload.reason_codes.some((c) =>
          ["no_eligible_accept", "chain_or_asset_mismatch", "spend_rule_refused"].includes(c),
        ),
        "wrong_base_asset sp",
      );
      if (pitWa.payload.approval_error !== undefined) {
        assert.equal(pitWa.payload.approval_error, "not_eligible", "wrong_base_asset pit");
      }
      if (spWa.payload.approval_error !== undefined) {
        assert.equal(spWa.payload.approval_error, "not_eligible", "wrong_base_asset sp");
      }
    } finally {
      await sellerWrongAsset.close();
    }

    const solPayee = (await keypairFromSeedFill(7)).publicKey.toBase58();
    const { spendDir: spendDirSol, rulesPath: rulesPathSol } = spendLayout();
    const envSol = baseEnv(spendDirSol, rulesPathSol, mock);
    mock.state.calls = 0;
    const pitSol = await callMcpTool(
      "pay_if_trusted",
      { ...PIT_ARGS, payee: solPayee, resource: "https://sol-approval.example/r" },
      envSol,
      { payFlow: true, sellerUsd: 0.06 },
    );
    assert.equal(mock.state.calls, 0, "solana_payee");
    assert.equal(pitSol.signCount, 0, "solana_payee");
    if (pitSol.payload.approval_error !== undefined && pitSol.payload.approval_error !== null) {
      assert.equal(pitSol.payload.approval_error, "not_eligible", "solana_payee");
    }
    assertNoApprovalLink(pitSol.payload);
    assertSingleReason(pitSol.payload, "refuse_reasons", "payer_not_configured", "solana_payee");
  } finally {
    await mock.close();
  }
});

test("#36 approval_error mapping for MCP failures keeps hold on timeout only", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mockRate = await startMockPublicApprovalMcp(async () => ({
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ reason: "slow down", codes: ["rate_limited"] }) }],
    structuredContent: { reason: "slow down", codes: ["rate_limited"] },
  }));
  try {
    const env = baseEnv(spendDir, rulesPath, mockRate);
    const { pit, sp } = await refuseBothTools(env, mockRate);
    assert.equal(pit.payload.approval_error, "rate_limited");
    assert.equal(sp.payload.approval_error, "rate_limited");
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")));
    assert.equal(ledger.rows.some((r) => r.kind === "approval_hold"), false);
  } finally {
    await mockRate.close();
  }

  const { spendDir: spendDirT, rulesPath: rulesPathT } = spendLayout();
  const mockTimeout = await startMockPublicApprovalMcp(() => new Promise(() => {}));
  // One seller address for both tools, so this is the same request.
  const sellerT = await startPinnedSeller();
  try {
    const envT = { ...baseEnv(spendDirT, rulesPathT, mockTimeout), VOUCH_TEST_CANONICAL_SELLER_URL: sellerT.sellerUrl };
    const timeoutOpts = {
      payFlow: true,
      sellerUsd: 0.06,
      timeoutMs: 25_000,
      nodeArgs: ["--import", SHORT_TIMEOUT_HOOK],
    };
    const pitT = await callMcpTool("pay_if_trusted", PIT_ARGS, envT, timeoutOpts);
    const spT = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envT, timeoutOpts);
    assert.equal(pitT.payload.approval_error, "unreachable");
    assert.equal(spT.payload.approval_error, "approval_pending");
    assert.deepEqual([pitT.signCount, spT.signCount], [0, 0]);
    assert.equal(mockTimeout.state.calls, 1, "the other tool must not ask again after a late answer");
    const ledgerT = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDirT, "ledger-v1.json"), "utf8")));
    assert.equal(ledgerT.rows.filter((r) => r.kind === "approval_hold" && r.state === "reserved").length, 1);
  } finally {
    await sellerT.close();
    await mockTimeout.close();
  }

  const { spendDir: spendDirF, rulesPath: rulesPathF } = spendLayout();
  const mockOk = await startMockPublicApprovalMcp(async () => okApprovalBody(mockOk));
  try {
    const envF = baseEnv(spendDirF, rulesPathF, mockOk, { VET402_APPROVAL_MCP_URL: mockOk.mcpUrl });
    const nodeArgs = ["--import", FINALIZE_HOOK];
    const pitF = await callMcpTool("pay_if_trusted", PIT_ARGS, envF, { payFlow: true, sellerUsd: 0.06, nodeArgs });
    const spF = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envF, { payFlow: true, sellerUsd: 0.06, nodeArgs });
    assert.equal(mockOk.state.calls, 2);
    assert.equal(pitF.payload.approval_error, null);
    assert.equal(spF.payload.approval_error, null);
    assert.match(pitF.payload.summary, /could not be recorded in the ledger/i);
    assert.match(spF.payload.summary, /could not be recorded in the ledger/i);
  } finally {
    await mockOk.close();
  }

  const { spendDir: spendDirD, rulesPath: rulesPathD } = spendLayout();
  const mockDrop = await startMockPublicApprovalMcp(async () => ({
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ reason: "slow down", codes: ["rate_limited"] }) }],
    structuredContent: { reason: "slow down", codes: ["rate_limited"] },
  }));
  try {
    const envD = baseEnv(spendDirD, rulesPathD, mockDrop);
    const pitD = await callMcpTool("pay_if_trusted", PIT_ARGS, envD, {
      payFlow: true,
      sellerUsd: 0.06,
      nodeArgs: ["--import", FINALIZE_HOOK],
    });
    const spD = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envD, {
      payFlow: true,
      sellerUsd: 0.06,
      nodeArgs: ["--import", FINALIZE_HOOK],
    });
    assert.equal(pitD.payload.approval_error, "hold_unwritable");
    assert.equal(spD.payload.approval_error, "hold_unwritable");
    assert.equal(pitD.payload.payment_state, "not_paid");
    assert.equal(spD.payload.payment_state, "not_paid");
    assert.match(pitD.payload.summary, /approval hold remains on disk/i);
    assert.match(spD.payload.summary, /25 minutes/i);
  } finally {
    await mockDrop.close();
  }
});

test("allow_repeat_payment with settled undelivered prior can still offer approval on spend-rule cap", async () => {
  const seller = await startPinnedSeller();
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock, "repeat_cap"));
  const env = { ...baseEnv(spendDir, rulesPath, mock), VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
  try {
    const ledgerPath = await bootstrapPaidPaymentRow(spendDir, env, "safe_pay", {
      url: SHARED_URL,
      maxUsd: 0.06,
    });
    mutateLedgerPaymentRow(ledgerPath, (row) => {
      row.delivered = false;
    });
    const sp = await callMcpTool(
      "safe_pay",
      { url: SHARED_URL, maxUsd: 0.06, allow_repeat_payment: true },
      env,
      { payFlow: true },
    );
    assert.equal(mock.state.calls, 1);
    assert.equal(sp.signCount, 0);
    assert.match(sp.payload.approval?.url ?? "", /^https:\/\//);
    assert.ok(sp.payload.reason_codes.includes("spend_rule_refused"));
  } finally {
    await seller.close();
    await mock.close();
  }
});

// The two ways an earlier payment stays open on the ledger, as the SDK writes them: hold() after a payment whose seller
// gave no answer, and complete() before the answer reached the caller. Each has its own next step for the caller.
const OPEN_PAID_ROWS = [
  {
    name: "the seller gave no answer",
    fields: { delivered: false },
    summary: /An earlier call already paid \S+, but no complete answer arrived\. The money moved\. This call signed nothing\. Do not pay for this request again\. Ask the seller for the answer or a refund/,
    not: /did not reach you/,
  },
  {
    name: "the answer did not reach the caller",
    fields: { delivered: true, answerPending: true },
    summary: /An earlier call paid \S+, and its answer did not reach you\. This call signed nothing\. To buy it again, pass allow_repeat_payment: true\./,
    not: /Do not pay for this request again/,
  },
];
for (const [tool, args] of [["pay_if_trusted", () => PIT_ARGS], ["safe_pay", () => ({ url: SHARED_URL, maxUsd: 0.06 })]]) {
  for (const open of OPEN_PAID_ROWS) {
    test(`${tool}: allow_repeat_payment above the server's own ceiling offers an approval link and says the earlier payment is paid (${open.name})`, async () => {
      const seller = await startPinnedSeller();
      const { spendDir, rulesPath } = spendLayout();
      const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock, "repeat_over_cap"));
      try {
        const env = { ...baseEnv(spendDir, rulesPath, mock), VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
        const ledgerPath = await bootstrapPaidPaymentRow(spendDir, env, tool, args());
        mutateLedgerPaymentRow(ledgerPath, (row) => Object.assign(row, open.fields));
        const out = await callMcpTool(tool, { ...args(), allow_repeat_payment: true }, { ...env, ...OVER_CAP }, { payFlow: true });
        assert.deepEqual([out.signCount, out.payload.payment_state, mock.state.calls], [0, "paid", 1], JSON.stringify(out.payload));
        assert.equal(out.payload.approval?.url, mock.approveId("repeat_over_cap"));
        assert.match(out.payload.summary, open.summary);
        assert.doesNotMatch(out.payload.summary, open.not);
      } finally {
        await seller.close();
        await mock.close();
      }
    });
  }
}

test("pay_if_trusted: above the server's own ceiling, a payment that went through asks the seller nothing unless the call asks to buy again", async () => {
  const seller = await startPinnedSeller();
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  try {
    const env = { ...baseEnv(spendDir, rulesPath, mock), VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
    const ledgerPath = await bootstrapPaidPaymentRow(spendDir, env, "pay_if_trusted", PIT_ARGS);
    mutateLedgerPaymentRow(ledgerPath, (row) => {
      row.delivered = false;
    });
    const before = seller.unpaidRequests();
    const out = await callMcpTool("pay_if_trusted", PIT_ARGS, { ...env, ...OVER_CAP }, { payFlow: true });
    assert.deepEqual([out.payload.payment_state, out.payload.approval ?? null, out.signCount, mock.state.calls], ["paid", null, 0, 0], JSON.stringify(out.payload));
    assert.equal(seller.unpaidRequests() - before, 0);
  } finally {
    await seller.close();
    await mock.close();
  }
});

test("#37 allow_repeat_payment stays approval_pending; expired hold allows a new request", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const seller = await startPinnedSeller();
  let n = 0;
  const mock = await startMockPublicApprovalMcp(async () => {
    n += 1;
    return okApprovalBody(mock, `hold_${n}`, `tok_${n}`);
  });
  const env = { ...baseEnv(spendDir, rulesPath, mock), VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
  try {
    const first = await callMcpTool(
      "safe_pay",
      { url: SHARED_URL, maxUsd: 0.06, allow_repeat_payment: true },
      env,
      { payFlow: true },
    );
    assert.equal(mock.state.calls, 1);
    const second = await callMcpTool(
      "safe_pay",
      { url: SHARED_URL, maxUsd: 0.06, allow_repeat_payment: true },
      env,
      { payFlow: true },
    );
    assert.equal(mock.state.calls, 1);
    assert.equal(second.payload.approval?.url, first.payload.approval?.url);
    assert.ok(second.payload.reason_codes.includes("approval_pending"));

    const ledgerPath = join(spendDir, "ledger-v1.json");
    const raw = JSON.parse(readFileSync(ledgerPath, "utf8"));
    const hold = raw.rows.find((r) => r.kind === "approval_hold");
    assert.ok(hold);
    hold.at = Date.now() - APPROVAL_HOLD_TTL_MS - 60_000;
    writeFileSync(ledgerPath, JSON.stringify(raw), { mode: 0o600 });
    const third = (
      await callMcpTool(
        "safe_pay",
        { url: SHARED_URL, maxUsd: 0.06, allow_repeat_payment: true },
        env,
        { payFlow: true },
      )
    ).payload;
    assert.equal(mock.state.calls, 2);
    assert.notEqual(third.approval?.id, first.payload.approval?.id);
    const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(ledgerPath, "utf8")));
    assert.equal(sumLedgerMicrosInDay(ledger.rows, Date.now()), 0n);
  } finally {
    await seller.close();
    await mock.close();
  }
});

test("#38 concurrent tools/call on the same request uses one approval MCP call", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const seller = await startPinnedSeller();
  let calls = 0;
  const mock = await startMockPublicApprovalMcp(async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 400));
    return okApprovalBody(mock, "race_once");
  });
  const env = {
    ...baseEnv(spendDir, rulesPath, mock),
    VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl,
  };
  try {
    const [a, b] = await Promise.all([
      callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true, timeoutMs: 25_000 }),
      callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, timeoutMs: 25_000 }),
    ]);
    assert.equal(calls, 1);
    const urlA = a.payload.approval?.url;
    const urlB = b.payload.approval?.url;
    assert.match(urlA ?? "", /^https:\/\//);
    assert.equal(urlA, urlB);
  } finally {
    await seller.close();
    await mock.close();
  }
});

test("#39 unreadable spend dir yields hold_unwritable without approval MCP calls", async () => {
  const spendDir = mkdtempSync(join(tmpdir(), "appr-39-"));
  chmodSync(spendDir, 0o500);
  const rulesPath = rulesCapPerTx(mkdtempSync(join(tmpdir(), "appr-39-r-")), 0.04);
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  const env = baseEnv(spendDir, rulesPath, mock);
  try {
    const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, sellerUsd: 0.06 });
    const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true, sellerUsd: 0.06 });
    assert.equal(mock.state.calls, 0);
    assert.equal(pit.payload.approval_error, "not_eligible");
    assert.equal(sp.payload.approval_error, "not_eligible");
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    const ledgerPath = join(spendDir, "ledger-v1.json");
    assert.equal(existsSync(ledgerPath), false);
  } finally {
    chmodSync(spendDir, 0o700);
    await mock.close();
  }
});

test("concurrent calls with an invalid approval MCP URL both get unreachable, sign nothing and leave no hold", async () => {
  const { spendDir, rulesPath } = spendLayout();
  let calls = 0;
  const mock = await startMockPublicApprovalMcp(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ reason: "slow down", codes: ["rate_limited"] }) }],
        structuredContent: { reason: "slow down", codes: ["rate_limited"] },
      };
    }
    return okApprovalBody(mock, "should_not_happen");
  });
  const env = baseEnv(spendDir, rulesPath, mock, { VET402_APPROVAL_MCP_URL: "notaurl" });
  try {
    const [sp, pit] = await Promise.all([
      callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true, sellerUsd: 0.06, timeoutMs: 25_000 }),
      callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, sellerUsd: 0.06, timeoutMs: 25_000 }),
    ]);
    assert.equal(calls, 0);
    assert.deepEqual([sp.signCount, pit.signCount], [0, 0]);
    for (const payload of [sp.payload, pit.payload]) {
      assert.equal(payload.approval_error, "unreachable");
      assert.equal(payload.approval, null);
      assert.match(payload.summary, /could not be reached/i);
    }
    const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")));
    assert.equal(ledger.rows.some((r) => r.kind === "approval_hold"), false);
  } finally {
    await mock.close();
  }
});

test("concurrent waiter requests approval after peer drops hold on rate limit", async () => {
  const { spendDir, rulesPath } = spendLayout();
  let calls = 0;
  const mock = await startMockPublicApprovalMcp(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ reason: "slow down", codes: ["rate_limited"] }) }],
        structuredContent: { reason: "slow down", codes: ["rate_limited"] },
      };
    }
    return okApprovalBody(mock, "waiter_ok");
  });
  const env = baseEnv(spendDir, rulesPath, mock);
  try {
    const [sp, pit] = await Promise.all([
      callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true, sellerUsd: 0.06, timeoutMs: 25_000 }),
      callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, sellerUsd: 0.06, timeoutMs: 25_000 }),
    ]);
    assert.equal(calls, 2);
    const payloads = [sp.payload, pit.payload];
    const withLink = payloads.filter((p) => typeof p.approval?.url === "string");
    assert.equal(withLink.length, 1);
    assert.match(withLink[0].approval.url, /^https:\/\//);
    const errors = payloads.map((p) => p.approval_error);
    assert.ok(errors.includes(null));
    assert.ok(errors.includes("rate_limited"));
    const ledger = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")));
    assert.ok(ledger.rows.some((r) => r.kind === "approval_hold" && r.approvalUrl));
  } finally {
    await mock.close();
  }
});


test("#40 retrieval_token never appears in ledger, stderr, or second response", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock, "leak_test", SECRET));
  const env = baseEnv(spendDir, rulesPath, mock);
  const seller = await startPinnedSeller();
  try {
    const envPinned = { ...env, VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
    const firstSp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envPinned, { payFlow: true });
    const firstPit = await callMcpTool("pay_if_trusted", PIT_ARGS, envPinned, { payFlow: true });
    const first = firstSp;
    const second = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, envPinned, { payFlow: true });
    const secondPit = await callMcpTool("pay_if_trusted", PIT_ARGS, envPinned, { payFlow: true });
    assert.equal(first.payload.approval?.retrieval_token, SECRET);
    assert.equal(first.stderr.includes(SECRET), false);
    assert.equal(second.stderr.includes(SECRET), false);
    const ledgerText = readFileSync(join(spendDir, "ledger-v1.json"), "utf8");
    assert.equal(ledgerText.includes(SECRET), false);
    assert.equal(ledgerText.includes("retrieval_token"), false);
    assert.equal(firstPit.payload.approval?.retrieval_token, null);
    assert.equal(second.payload.approval?.retrieval_token, null);
    assert.equal(secondPit.payload.approval?.retrieval_token, null);
    assert.equal(second.stderr.includes(SECRET), false);
  } finally {
    await seller.close();
    await mock.close();
  }
});

test("#41 untrusted approval_url host is treated as unreachable without returning a link", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => ({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          approval_url: "https://evil.example/approve/bad",
          approval_id: "bad",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          retrieval_token: "x",
        }),
      },
    ],
    structuredContent: {
      approval_url: "https://evil.example/approve/bad",
      approval_id: "bad",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      retrieval_token: "x",
    },
  }));
  const env = baseEnv(spendDir, rulesPath, mock);
  try {
    const { pit, sp } = await refuseBothTools(env, mock);
    assert.equal(pit.payload.approval_error, "unreachable");
    assert.equal(sp.payload.approval_error, "unreachable");
    assert.equal(pit.payload.approval, null);
    assert.equal(sp.payload.approval, null);
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
    const ledger = existsSync(join(spendDir, "ledger-v1.json"))
      ? parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")))
      : null;
    if (ledger) assert.ok(ledger.rows.some((r) => r.kind === "approval_hold" && r.state === "reserved"));
  } finally {
    await mock.close();
  }
});

const OVER_CAP = { VOUCH_MAX_PER_TX_USD: "0.05" };
const overCapTools = {
  safe_pay: (env, opts) => callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 1 }, env, { payFlow: true, sellerUsd: 0.06, ...opts }),
  pay_if_trusted: (env, opts) => callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, sellerUsd: 0.06, ...opts }),
};
for (const [tool, call] of Object.entries(overCapTools)) {
  test(`${tool}: with spend rules, a price above the server's own ceiling gets an approval link`, async () => {
    const { spendDir, rulesPath } = spendLayout();
    const mock = await startMockPublicApprovalMcp(async (args) => {
      assert.deepEqual([args.max_amount_usd, args.network], [0.06, "eip155:8453"]);
      return okApprovalBody(mock, "over_cap", SECRET);
    });
    try {
      const out = await call(baseEnv(spendDir, rulesPath, mock, OVER_CAP));
      const reasons = out.payload.refuse_reasons ?? out.payload.reason_codes;
      assert.ok(reasons.includes("price_above_ceiling"), JSON.stringify(reasons));
      assert.equal(out.payload.approval?.url, mock.approveId("over_cap"), JSON.stringify(out.payload));
      assert.deepEqual([out.payload.approval_error, out.payload.payment_state, out.signCount, mock.state.calls], [null, "not_paid", 0, 1]);
      for (const k of ["x402_accept", "approval_hold_facts"]) assert.equal(k in out.payload, false);
      const rows = parseSpendLedgerFile(JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8"))).rows;
      assert.deepEqual(rows.map((r) => [r.kind, r.approvalUrl]), [["approval_hold", mock.approveId("over_cap")]]);
    } finally {
      await mock.close();
    }
  });
}

test("find_and_pay: with spend rules, a price above the server's own ceiling gets an approval link", async () => {
  const { enrichToolPayloadWithApproval } = await import("../dist/approval-request.js");
  const { createFileSpendLedger } = await import("../../sdk/dist/file-spend-ledger.js");
  const { spendDir, rulesPath } = spendLayout();
  const accept = { network: okAccept.network, amount: "60000", payTo: PAYEE, asset: okAccept.asset };
  const out = await enrichToolPayloadWithApproval(
    { status: "refused", payment_state: "not_paid", reason_codes: ["price_above_ceiling"], summary: "", x402_accept: accept },
    {
      env: {}, setup: { rulesActive: true, ledger: createFileSpendLedger({ dir: spendDir, rulesPath }) },
      url: SHARED_URL, method: "GET", resourceId: RESOURCE_ID, payer: ANVIL_PAYER, solanaPayee: false,
      callApprovalMcp: async () => ({
        kind: "ok",
        body: {
          approval_url: "https://vet402.com/approve/over_cap", approval_id: "over_cap", retrieval_token: SECRET,
          expires_at: new Date(Date.now() + 900_000).toISOString(),
        },
      }),
    },
  );
  assert.match(out.approval?.url ?? JSON.stringify(out), /over_cap/);
});

test("pay_if_trusted: a seller vet402 does not allow gets no approval link above the ceiling", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  try {
    const out = await overCapTools.pay_if_trusted(baseEnv(spendDir, rulesPath, mock, OVER_CAP), { decisionProfile: "block" });
    assert.deepEqual([out.payload.approval ?? null, out.signCount, mock.state.calls], [null, 0, 0]);
  } finally {
    await mock.close();
  }
});

test("pay_if_trusted: when the server waives the verdict, a WARN above the ceiling still asks the seller nothing", async () => {
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  try {
    const env = baseEnv(spendDir, rulesPath, mock, { ...OVER_CAP, VOUCH_ALLOW_WAIVE_VET402: "true", VOUCH_MIN_L1_DELIVERIES: "1" });
    const out = await overCapTools.pay_if_trusted(env, { decisionProfile: "block" });
    assert.ok(out.payload.refuse_reasons.includes("price_above_ceiling"), JSON.stringify(out.payload.refuse_reasons));
    assert.deepEqual([out.sellerStats.unpaidGets, out.signCount, mock.state.calls], [0, 0, 0]);
  } finally {
    await mock.close();
  }
});

test("pay_if_trusted: without spend rules a price above the ceiling asks the seller nothing", async () => {
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  try {
    const env = { [SPEND_DIR_ENV]: mkdtempSync(join(tmpdir(), "appr-norules-")), VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY, VET402_APPROVAL_MCP_URL: mock.mcpUrl, ...OVER_CAP };
    const out = await overCapTools.pay_if_trusted(env);
    assert.ok(out.payload.refuse_reasons.includes("price_above_ceiling"));
    assert.deepEqual([out.sellerStats.unpaidGets, out.signCount, mock.state.calls], [0, 0, 0]);
  } finally {
    await mock.close();
  }
});

test("a server whose ledger setting stops every payment still reads the ledger it has before it says what happened", async () => {
  const calls = {
    pay_if_trusted: PIT_ARGS,
    safe_pay: { url: SHARED_URL, maxUsd: 1 },
    find_and_pay: { q: "weather", mode: "buy" },
  };
  for (const [ledger, state] of [[null, "not_paid"], ["{", "may_have_paid"]]) {
    const home = mkdtempSync(join(tmpdir(), "appr-home-"));
    mkdirSync(join(home, "spend"), { mode: 0o700 });
    if (ledger !== null) writeFileSync(join(home, "spend", "ledger-v1.json"), ledger, { mode: 0o600 });
    const env = { [SPEND_TEST_HOME_ENV]: home, [SPEND_DIR_ENV]: "0", VOUCH_PAYER_PRIVATE_KEY: `0x${"11".repeat(32)}` };
    for (const [tool, args] of Object.entries(calls)) {
      const out = await callMcpTool(tool, args, env, { payFlow: true, sellerUsd: 0.06 });
      assert.deepEqual([out.payload.payment_state, out.signCount], [state, 0], `${tool}: ${JSON.stringify(out.payload)}`);
    }
  }
});
