import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// MCP stdio: after a full response, the same safe_pay request may pay again (design table row 1).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests, SPEND_DIR_ENV } from "../dist/spend-ledger-env.js";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

test("safe_pay stdio: same request after the first answer signs a second payment", async () => {
  const home = testMkdtemp("ap-stdio-");
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  const env = {
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    VET402_PAYMENT_JOURNAL: journalDir,
    VET402_SPEND_DIR: "off",
    VOUCH_SESSION_MAX_USD: "5",
    VOUCH_MAX_PER_TX_USD: "1",
  };
  const job = { name: "safe_pay", arguments: { maxUsd: 0.01 } };
  const seq = await callMcpToolSequence([job, job], env, {
    payFlow: true,
    sellerUsd: 0.01,
    timeoutMs: 90_000,
    unsetEnv: ["DATABASE_URL"],
    oneAtATime: true,
  });
  assert.equal(seq.results[0].signCountAtAnswer, 1);
  assert.equal(seq.results[1].signCountAtAnswer, 2);
  assert.equal(seq.results[0].payload?.paid, true);
  assert.equal(seq.results[1].payload?.paid, true);
});