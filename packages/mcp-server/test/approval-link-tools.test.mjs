// S2 acceptance tests 32–41: approval links via tools/call (safe_pay + pay_if_trusted).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests, SPEND_DIR_ENV, SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";
import { createServer as createHttpsServer } from "node:https";
import { execSync } from "node:child_process";
import { callMcpTool, callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { startMockPublicApprovalMcp, okApprovalBody } from "./helpers/mock-public-approval-mcp.mjs";
import { rulesFile, RESOURCE_ID, PAYEE, PAYER_ADDR, okAccept } from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { parseSpendLedgerFile, sumLedgerMicrosInDay, APPROVAL_HOLD_TTL_MS } from "../../sdk/dist/spend-ledger.js";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const SHARED_URL = "https://approval-tools.example/v1/item";
const PIT_ARGS = { resourceId: RESOURCE_ID, resource: SHARED_URL, payee: PAYEE, amountUsd: 0.06 };
const SECRET = "retrieval_secret_should_not_leak";
const APPROVAL_ENV_KEYS = ["approval", "approval_error", "approval_note"];
const INTERNAL_APPROVAL_KEYS = ["x402_accept", "approval_hold_facts", ...APPROVAL_ENV_KEYS];

function assertLegacyToolShape(payload) {
  for (const k of INTERNAL_APPROVAL_KEYS) assert.equal(k in payload, false, `legacy field ${k}`);
  assert.equal(payload.signed ?? false, false);
}
const HOLD_HOOK = new URL("./helpers/hook-fail-approval-hold-write.mjs", import.meta.url).pathname;
function startPinnedSeller() {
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
    const accept = { ...okAccept, amount: "60000" };
    if (!paid) {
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
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      sellerBase = `https://127.0.0.1:${server.address().port}/seller`;
      resolve({
        sellerUrl: sellerBase,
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
    const seller = await startPinnedSeller();
    const pitEnv = { ...env, VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl };
    const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, pitEnv, { payFlow: true, sellerUsd: 5.000001 });
    const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 10 }, env, { payFlow: true, sellerUsd: 5.000001 });
    assert.equal(mock.state.calls, 0);
    assert.equal("approval" in pit.payload, false);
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
    assert.equal(args.max_amount_usd, 0.1);
    return okApprovalBody(mock, "pit_micro");
  });
  const seller = await startPinnedSeller();
  const env = {
    ...baseEnv(spendDir, rulesPath, mock),
    VOUCH_TEST_CANONICAL_SELLER_URL: seller.sellerUrl,
  };
  try {
    const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, sellerUsd: 0.1 });
    assert.equal(mock.state.calls, 1);
    assert.equal(pit.signCount, 0);
  } finally {
    await seller.close();
    await mock.close();
  }
});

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
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "deny_pay_to" });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      writeFileSync(rulesPath, "not-json", { mode: 0o600 });
      cases.push({ env: baseEnv(spendDir, rulesPath, mock), reason: "invalid_rules" });
    }
    {
      const { spendDir, rulesPath } = spendLayout();
      cases.push({
        env: baseEnv(spendDir, rulesPath, mock),
        reason: "ledger_unwritable",
        nodeArgs: ["--import", HOLD_HOOK],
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
      });
    }
    for (const c of cases) {
      mock.state.calls = 0;
      const pitArgs = c.pitArgs ?? PIT_ARGS;
      const spArgs = c.spArgs ?? { url: SHARED_URL, maxUsd: 0.06 };
      const nodeArgs = c.nodeArgs ?? [];
      const pit = await callMcpTool("pay_if_trusted", pitArgs, c.env, { payFlow: true, sellerUsd: 0.06, nodeArgs });
      const sp = await callMcpTool("safe_pay", spArgs, c.env, { payFlow: true, sellerUsd: 0.06, nodeArgs });
      assert.equal(mock.state.calls, 0, c.reason);
      assert.equal(pit.signCount, 0, c.reason);
      assert.equal(sp.signCount, 0, c.reason);
      const expectedError = c.reason === "ledger_unwritable" ? "hold_unwritable" : "not_eligible";
      assert.equal(pit.payload.approval_error, expectedError, c.reason);
      assert.equal(sp.payload.approval_error, expectedError, c.reason);
    }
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
  const { spendDir, rulesPath } = spendLayout();
  const mock = await startMockPublicApprovalMcp(async () => okApprovalBody(mock));
  const env = baseEnv(spendDir, rulesPath, mock);
  const nodeArgs = ["--import", HOLD_HOOK];
  try {
    const pit = await callMcpTool("pay_if_trusted", PIT_ARGS, env, { payFlow: true, nodeArgs });
    const sp = await callMcpTool("safe_pay", { url: SHARED_URL, maxUsd: 0.06 }, env, { payFlow: true, nodeArgs });
    assert.equal(mock.state.calls, 0);
    assert.equal(pit.payload.approval_error, "hold_unwritable");
    assert.equal(sp.payload.approval_error, "hold_unwritable");
    assert.equal(pit.signCount, 0);
    assert.equal(sp.signCount, 0);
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