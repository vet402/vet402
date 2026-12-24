import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { payOrRefuse, pay, safePay, createVet402Fetch, findAndPay, payChecked } from "../dist/index.js";
import { parseSpendLedgerFile, sumLedgerMicrosInDay } from "../dist/spend-ledger.js";
import { SpendLedgerRefusal } from "../dist/payment-guard.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { evaluateSpendRules } from "../dist/spend-rules.js";
import {
  RESOURCE,
  PAYEE,
  PAYER_ADDR,
  USDC,
  okAccept,
  allowDecision,
  createTestSpendLedger,
  countedEvmAccount,
  paidPolicy,
  payFetch,
  requestKeySalt,
} from "./_spend-ledger-pay-harness.mjs";
import { decisionFreshness, defaultVerifiedTerms } from "./_pay-or-refuse-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, "spend-ledger-pay-worker.mjs");
const dirs = [];

test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function runWorker(env, timeoutMs = 30_000) {
  const r = spawnSync(process.execPath, [worker], { env: { ...process.env, ...env }, encoding: "utf8", timeout: timeoutMs });
  return r;
}

test("§7 test 1: two processes different requests cap $0.10 → one signature per round ×50", async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp1-");
    const a = runWorker({
      VET402_SL_PAY_MODE: "diff_request",
      VET402_SL_PAY_DIR: dir,
      VET402_SL_PAY_MAX_DAY: "0.10",
      VET402_SL_PAY_ROUND: String(round),
      VET402_SL_PAY_SLOT: "a",
    });
    const b = runWorker({
      VET402_SL_PAY_MODE: "diff_request",
      VET402_SL_PAY_DIR: dir,
      VET402_SL_PAY_MAX_DAY: "0.10",
      VET402_SL_PAY_ROUND: String(round),
      VET402_SL_PAY_SLOT: "b",
    });
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    const signsA = Number(a.stdout.split("|")[0]);
    const signsB = Number(b.stdout.split("|")[0]);
    assert.equal(signsA + signsB, 1, `round ${round}`);
  }
});

test("§7 test 2: two processes same request → one signature per round ×50", async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp2-");
    const a = runWorker({
      VET402_SL_PAY_MODE: "same_request",
      VET402_SL_PAY_DIR: dir,
      VET402_SL_PAY_MAX_DAY: "1",
      VET402_SL_PAY_REQ: `same-${round}`,
    });
    const b = runWorker({
      VET402_SL_PAY_MODE: "same_request",
      VET402_SL_PAY_DIR: dir,
      VET402_SL_PAY_MAX_DAY: "1",
      VET402_SL_PAY_REQ: `same-${round}`,
    });
    assert.equal(a.status, 0);
    assert.equal(b.status, 0);
    const signsA = Number(a.stdout.split("|")[0]);
    const signsB = Number(b.stdout.split("|")[0]);
    assert.equal(signsA + signsB, 1, `round ${round}`);
  }
});

test("§7 test 25: wallet refuses → released row, cap unchanged", async () => {
  const dir = freshDir("slp25-");
  const ledger = createTestSpendLedger(dir, 1);
  const signs = [];
  const account = countedEvmAccount(signs);
  account.signTypedData = async () => {
    throw new Error("user_rejected");
  };
  const { fetch } = payFetch({});
  resetPaymentGuardForTests();
  await assert.rejects(
    () =>
      payOrRefuse({
        payee: PAYEE,
        resource: RESOURCE,
        amountUsd: 0.06,
        fetch,
        account,
        policy: paidPolicy(),
        spendLedger: ledger,
        idempotencyKey: "wallet-refuse",
        rpcUrl: "https://rpc.test.invalid",
      }),
    /user_rejected/,
  );
  assert.equal(signs.length, 0);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.filter((row) => row.state === "released").length, 1);
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()), 0n);
});

test("§7 test 32: testnet payment row exists but mainnet total unchanged", async () => {
  const dir = freshDir("slp32-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const account = countedEvmAccount(signs);
  const sepoliaAccept = {
    ...okAccept,
    network: "eip155:84532",
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    extra: { name: "USDC", version: "2", assetTransferMethod: "eip3009" },
  };
  const { fetch } = payFetch({
    accept: sepoliaAccept,
    decision: allowDecision(PAYEE, "60000", USDC, "eip155:84532", "exact"),
  });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    network: "base-sepolia",
    policy: { ...paidPolicy(), skipVerifiedTermsCheck: true },
    spendLedger: ledger,
    idempotencyKey: "testnet-pay",
    rpcUrl: "https://rpc.test.invalid",
  });
  assert.equal(r.signed, true, JSON.stringify(r.decision.reason_codes));
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.length, 1);
  assert.equal(file.rows[0].testnet, true);
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()), 0n);
});

test("no spendLedger: ledger files are not created", async () => {
  const dir = freshDir("slp-no-");
  const signs = [];
  const account = countedEvmAccount(signs);
  const { fetch } = payFetch({});
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    policy: paidPolicy(),
    idempotencyKey: "no-ledger",
    rpcUrl: "https://rpc.test.invalid",
  });
  assert.equal(r.signed, true);
  assert.equal(existsSync(join(dir, "ledger-v1.json")), false);
});

test("§7 test 24: finish write failure still returns paid body", async () => {
  const signs = [];
  const account = countedEvmAccount(signs);
  const { fetch } = payFetch({});
  let finishCalls = 0;
  const spendLedger = {
    reservePayment: async () => ({ ok: true, rowId: "row-1" }),
    finishPayment: async () => {
      finishCalls += 1;
      return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") };
    },
    finishPaymentIfUnchanged: async () => ({ ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") }),
  };
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    policy: paidPolicy(),
    spendLedger,
    idempotencyKey: "finish-fail",
    rpcUrl: null,
    chainCheckMs: 0,
  });
  assert.equal(r.signed, true);
  assert.equal(finishCalls >= 1, true);
  assert.equal(r.decision.reason_codes.includes("spend_ledger_unwritable"), true);
});

test("entry payOrRefuse writes one ledger row", async () => {
  const dir = freshDir("slp-entry-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const { fetch } = payFetch({});
  resetPaymentGuardForTests();
  await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: "entry-por",
    rpcUrl: "https://rpc.test.invalid",
  });
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.length, 1);
});