import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { payOrRefuse, pay, safePay, createVet402Fetch, findAndPay, payChecked, wrapFetchWithSafePay } from "../dist/index.js";
import { parseSpendLedgerFile, sumLedgerMicrosInDay } from "../dist/spend-ledger.js";
import { SpendLedgerRefusal } from "../dist/payment-guard.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  RESOURCE,
  PAYEE,
  PAYER_ADDR,
  USDC,
  RESOURCE_ID,
  okAccept,
  allowDecision,
  createTestSpendLedger,
  countedEvmAccount,
  paidPolicy,
  payFetch,
  requestKeySalt,
} from "./_spend-ledger-pay-harness.mjs";
import { allowlistFetch, decisionFreshness, defaultVerifiedTerms, withAutoResolve } from "./_pay-or-refuse-harness.mjs";
import { world, payToOf, API } from "./_safe-pay-harness.mjs";
import { createFindAndPaySignatureStore } from "../dist/index.js";
import { keypairFromSeedFill } from "./_solana-keypair.mjs";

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

function runWorker(settings, timeoutMs = 30_000) {
  return spawnSync(process.execPath, [worker, JSON.stringify(settings)], { encoding: "utf8", timeout: timeoutMs });
}

/** Wait for a stdout marker (10s), SIGKILL the child, then wait for exit. */
async function spawnKillAtMarker(settings, marker) {
  let child;
  try {
    return await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [worker, JSON.stringify(settings)], { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let killed = false;
      const waitMarker = setTimeout(() => {
        if (!killed) reject(new Error(`marker timeout: ${marker}`));
      }, 10_000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (!killed && stdout.includes(marker)) {
          killed = true;
          clearTimeout(waitMarker);
          child.kill("SIGKILL");
        }
      });
      child.stderr.on("data", () => {});
      child.on("error", reject);
      child.on("exit", (code, signal) => {
        clearTimeout(waitMarker);
        resolve({ stdout, code, signal });
      });
    });
  } finally {
    if (child && child.exitCode === null && !child.killed) child.kill("SIGKILL");
  }
}

const RPC_TEST = "https://rpc.test.invalid";
const SAFE_A = "https://a.example/v1/q";
const SAFE_B = "https://b.example/v1/q";
const SAFE_H = "f".repeat(64);
const allowSeller = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: SAFE_H, ...over });
const blockWithAlt = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: SAFE_H, alternatives: alts });

test("§7 test 1: two processes different requests cap $0.10 → one signature per round ×50", async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp1-");
    const a = runWorker({
      mode: "diff_request",
      dir,
      maxPerDay: "0.10",
      round: String(round),
      slot: "a",
    });
    const b = runWorker({
      mode: "diff_request",
      dir,
      maxPerDay: "0.10",
      round: String(round),
      slot: "b",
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
      mode: "same_request",
      dir,
      maxPerDay: "1",
      requestKeyLabel: `same-${round}`,
    });
    const b = runWorker({
      mode: "same_request",
      dir,
      maxPerDay: "1",
      requestKeyLabel: `same-${round}`,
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
    rpcUrl: RPC_TEST,
  });
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.length, 1);
});

test("§7 test 4: SIGKILL after reserve (wallet called) → retry same request signs 0", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp4-");
  const label = "kill-after-reserve";
  await spawnKillAtMarker({ mode: "hang_at_wallet", dir, requestKeyLabel: label }, "MARKER_WALLET\n");
  const retry = runWorker({ mode: "after_kill_retry", dir, requestKeyLabel: label });
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(Number(retry.stdout.split("|")[0]), 0);
  assert.equal(retry.stdout.split("|")[1], "0");
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()) > 0n, true);
});

test("§7 test 5: SIGKILL after sign before send → retry signs 0", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp5-");
  const label = "kill-after-sign";
  await spawnKillAtMarker({ mode: "hang_after_sign", dir, requestKeyLabel: label }, "MARKER_SIGNED\n");
  const retry = runWorker({ mode: "after_kill_retry", dir, requestKeyLabel: label });
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(Number(retry.stdout.split("|")[0]), 0);
});

test("§7 test 6: SIGKILL after send with chain used → previous_payment_settled", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp6-");
  const label = "kill-after-send";
  await spawnKillAtMarker({ mode: "hang_after_send", dir, requestKeyLabel: label, rpcUrl: RPC_TEST }, "MARKER_SENT\n");
  const signs = [];
  const ledger = createTestSpendLedger(dir, 5);
  const idem = requestKeySalt(label);
  const { fetch } = payFetch({ rpcUrl: RPC_TEST, rpcHandler: async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "eth_getLogs") {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: [{ transactionHash: "0x" + "44".repeat(32) }] }), headers: new Map() };
    }
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x" + (1_000_000).toString(16) }), headers: new Map() };
  } });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(signs.length, 0);
  const blocked = r.decision.reason_codes.some((c) => c === "previous_payment_settled" || c === "previous_payment_pending");
  assert.equal(blocked, true);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()) > 0n, true);
});

test("§7 test 7: after kill-at-wallet, expired unused on chain → one signature", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp7-");
  const label = "expire-then-pay";
  const shortAccept = { ...okAccept, maxTimeoutSeconds: 2 };
  await spawnKillAtMarker(
    { mode: "hang_at_wallet", dir, requestKeyLabel: label, accept: shortAccept },
    "MARKER_WALLET\n",
  );
  const idem = requestKeySalt(label);
  let useExpired = false;
  const evmRpc = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const method = body.method;
    if (method === "eth_getBlockByNumber") {
      const ts = useExpired ? Math.floor(Date.now() / 1000 + 60) : Math.floor(Date.now() / 1000);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { timestamp: `0x${ts.toString(16)}`, number: "0x100" },
        }),
        headers: new Map(),
      };
    }
    if (method === "eth_call") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(64)}` }),
        headers: new Map(),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }),
      headers: new Map(),
    };
  };
  const { fetch } = payFetch({ rpcUrl: RPC_TEST, accept: shortAccept, rpcHandler: evmRpc });
  const ledger = createTestSpendLedger(dir, 5, { nowMs: () => Date.now() });
  const signs = [];
  resetPaymentGuardForTests();
  await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(signs.length, 0);
  await delay(2_500);
  useExpired = true;
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(signs.length, 1);
  assert.equal(r.signed, true);
});

test("§7 test 21: safePay alt seller truncated answer → restart reversed → signs 0", async () => {
  const ledgerDir = freshDir("slp21-");
  const ledger = createTestSpendLedger(ledgerDir, 5);
  const w = world({ [SAFE_A]: blockWithAlt([{ url: SAFE_B, hash: SAFE_H }]), [SAFE_B]: allowSeller(1, { paid: "fail500" }) });
  resetPaymentGuardForTests();
  await safePay(SAFE_A, undefined, {
    account: w.signer,
    fetch: w.fetchImpl,
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(w.seen.eip3009.length, 1);
  const fileAfterPay = parseSpendLedgerFile(JSON.parse(readFileSync(join(ledgerDir, "ledger-v1.json"), "utf8")));
  assert.equal(fileAfterPay.rows.some((row) => row.jobKeys.length > 0), true);
  resetPaymentGuardForTests();
  const w2 = world({
    [SAFE_A]: blockWithAlt([{ url: SAFE_B, hash: SAFE_H }]),
    [SAFE_B]: allowSeller(1),
  });
  const again = await safePay(SAFE_A, undefined, {
    account: w2.signer,
    fetch: w2.fetchImpl,
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(w2.seen.eip3009.length, 0);
  assert.equal(again.reasonCodes.includes("previous_payment_pending"), true, JSON.stringify(again.reasonCodes));
});

test("§7 test 22: Solana with rules enforced and unwritable ledger → wallet never called", async () => {
  const dir = freshDir("slp22-");
  const ledger = createTestSpendLedger(dir, 5, { rulesEnforced: true, testing: { failLockTmpWriteWithCode: "ENOSPC" } });
  const SVM_PAYER = (await keypairFromSeedFill(1)).publicKey.toBase58();
  const SVM_PAYEE = (await keypairFromSeedFill(7)).publicKey.toBase58();
  const FEE_PAYER = (await keypairFromSeedFill(9)).publicKey.toBase58();
  const BLOCKHASH = (await keypairFromSeedFill(3)).publicKey.toBase58();
  const SVM_RESOURCE = "https://sol-seller.example/api/v1/price/sol";
  const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const solAccept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: SVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  const accessed = [];
  const payer = await keypairFromSeedFill(1);
  const account = new Proxy(
    {
      address: SVM_PAYER,
      signTransaction: async (tx) => {
        await tx.sign([payer]);
        return tx;
      },
    },
    { get(t, p) { accessed.push(String(p)); return Reflect.get(t, p); } },
  );
  const fetch = withAutoResolve(async (url, init) => {
    const u = String(url);
    if (u.includes("/decision")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          subject: { type: "resource", id: RESOURCE_ID },
          role: "payer",
          recommendation: "ALLOW",
          reason_codes: ["l0_pass"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
          evidence: [],
          degraded: false,
          policy: "allow_only",
          rules_version: "2026-09-02.1",
          ...decisionFreshness(),
          verified_terms: defaultVerifiedTerms(SVM_PAYEE, "20000", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOLANA_MAINNET),
        }),
        headers: new Map(),
      };
    }
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u === "https://rpc.solana.example/") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 } } }),
        headers: new Map(),
      };
    }
    if (u.startsWith(SVM_RESOURCE)) {
      return {
        ok: false,
        status: 402,
        json: async () => ({}),
        headers: new Map([["payment-required", Buffer.from(JSON.stringify({ x402Version: 2, accepts: [solAccept] })).toString("base64")]]),
      };
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: SVM_PAYEE,
    resource: SVM_RESOURCE,
    amountUsd: 0.02,
    svm: { account, rpcUrl: "https://rpc.solana.example/" },
    fetch,
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" }, skipVerifiedTermsCheck: true },
    spendLedger: ledger,
    idempotencyKey: "svm-unwritable-ledger",
    rpcUrl: "https://rpc.solana.example/",
  });
  assert.equal(r.status, "refused");
  assert.equal(r.signed, false);
  assert.deepEqual(accessed.filter((k) => k.startsWith("sign")), []);
});

test("§7 test 23: Solana sign then truncated answer → restart same request signs 0", async () => {
  const dir = freshDir("slp23-");
  const ledger = createTestSpendLedger(dir, 5);
  const payer = await keypairFromSeedFill(2);
  const SVM_PAYEE = (await keypairFromSeedFill(8)).publicKey.toBase58();
  const FEE_PAYER = (await keypairFromSeedFill(10)).publicKey.toBase58();
  const BLOCKHASH = (await keypairFromSeedFill(4)).publicKey.toBase58();
  const SVM_RESOURCE = "https://sol-cut.example/api/v1/x";
  const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const solAccept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: SVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  const idem = requestKeySalt("svm-restart");
  const fetch = withAutoResolve(async (url, init) => {
    const u = String(url);
    if (u.includes("/decision")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          subject: { type: "resource", id: RESOURCE_ID },
          role: "payer",
          recommendation: "ALLOW",
          reason_codes: ["l0_pass"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
          evidence: [],
          degraded: false,
          policy: "allow_only",
          rules_version: "2026-09-02.1",
          ...decisionFreshness(),
          verified_terms: defaultVerifiedTerms(SVM_PAYEE, "20000", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOLANA_MAINNET),
        }),
        headers: new Map(),
      };
    }
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u === "https://rpc.solana.example/") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 } } }),
        headers: new Map(),
      };
    }
    if (u.startsWith(SVM_RESOURCE)) {
      const raw = (init?.headers ?? {})["PAYMENT-SIGNATURE"];
      if (!raw) {
        return {
          ok: false,
          status: 402,
          json: async () => ({}),
          headers: new Map([["payment-required", Buffer.from(JSON.stringify({ x402Version: 2, accepts: [solAccept] })).toString("base64")]]),
        };
      }
      return undefined;
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
  const signs = [];
  const account = {
    address: payer.publicKey.toBase58(),
    signTransaction: async (tx) => {
      signs.push("signed");
      await tx.sign([payer]);
      return tx;
    },
  };
  resetPaymentGuardForTests();
  await payOrRefuse({
    payee: SVM_PAYEE,
    resource: SVM_RESOURCE,
    amountUsd: 0.02,
    svm: { account, rpcUrl: "https://rpc.solana.example/" },
    fetch,
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" }, skipVerifiedTermsCheck: true },
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: "https://rpc.solana.example/",
  });
  assert.equal(signs.length, 1);
  resetPaymentGuardForTests();
  const r2 = await payOrRefuse({
    payee: SVM_PAYEE,
    resource: SVM_RESOURCE,
    amountUsd: 0.02,
    svm: { account, rpcUrl: "https://rpc.solana.example/" },
    fetch,
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" }, skipVerifiedTermsCheck: true },
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: "https://rpc.solana.example/",
  });
  assert.equal(signs.length, 1);
  assert.equal(r2.signed, false);
});

test("entry pay writes one ledger row", async () => {
  const dir = freshDir("slp-entry-pay-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [SAFE_A]: allowSeller(0) });
  resetPaymentGuardForTests();
  const r = await pay(SAFE_A, undefined, {
    account: w.signer,
    fetch: w.fetchImpl,
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
    allowWarn: true,
  });
  assert.equal(r.signed, true);
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

test("entry safePay writes one ledger row", async () => {
  const dir = freshDir("slp-entry-sp-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [SAFE_A]: allowSeller(0) });
  resetPaymentGuardForTests();
  await safePay(SAFE_A, undefined, { account: w.signer, fetch: w.fetchImpl, spendLedger: ledger, rpcUrl: RPC_TEST, chainCheckMs: 0 });
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

test("entry wrapFetchWithSafePay writes one ledger row", async () => {
  const dir = freshDir("slp-entry-wf-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [SAFE_A]: allowSeller(0) });
  resetPaymentGuardForTests();
  const f = wrapFetchWithSafePay(w.fetchImpl, w.signer, { spendLedger: ledger, rpcUrl: RPC_TEST, chainCheckMs: 0 });
  await f(SAFE_A);
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

test("entry createVet402Fetch writes one ledger row", async () => {
  const dir = freshDir("slp-entry-vf-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [SAFE_A]: allowSeller(0) });
  resetPaymentGuardForTests();
  const f = createVet402Fetch({ account: w.signer, fetch: w.fetchImpl, spendLedger: ledger, rpcUrl: RPC_TEST, chainCheckMs: 0, apiUrl: API });
  await f(SAFE_A);
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

test("entry findAndPay writes one ledger row", async () => {
  const dir = freshDir("slp-entry-fap-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [SAFE_A]: allowSeller(0) });
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: [{ url: SAFE_A }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return w.fetchImpl(input, init);
  };
  resetPaymentGuardForTests();
  await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: fetchImpl, signatureStore: createFindAndPaySignatureStore(), spendLedger: ledger, rpcUrl: RPC_TEST, chainCheckMs: 0 });
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

test("entry payChecked writes one ledger row", async () => {
  const dir = freshDir("slp-entry-pc-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const host = new URL(RESOURCE).hostname;
  const sellerStub = (url, init) => {
    const h = init?.headers ?? {};
    if (!(h["PAYMENT-SIGNATURE"] ?? h["payment-signature"])) {
      return {
        status: 402,
        body: {},
        headers: { "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, accepts: [okAccept] })).toString("base64") },
      };
    }
    return {
      status: 200,
      body: { ok: true },
      headers: {
        "payment-response": Buffer.from(
          JSON.stringify({ success: true, transaction: "0x" + "55".repeat(32), network: "eip155:8453", payer: PAYER_ADDR }),
        ).toString("base64"),
      },
    };
  };
  const f = allowlistFetch(["/resolve", "/decision", host, "payments/x402"], {
    "/resolve": {
      status: 200,
      body: {
        resource: { resource_id: RESOURCE_ID, payee_id: `eip155:8453:${PAYEE}`, canonical_url: RESOURCE },
      },
    },
    "/decision": { status: 200, body: decisionBodyForPayChecked() },
    [host]: sellerStub,
    "payments/x402": { status: 200, body: { ok: true } },
  });
  const store = join(freshDir("slp-pc-store-"), "decisions.jsonl");
  resetPaymentGuardForTests();
  const r = await payChecked({
    url: RESOURCE,
    amountUsd: 0.06,
    account: countedEvmAccount(signs),
    fetch: f.fetch,
    spendLedger: ledger,
    rules: { maxPerTxUsd: 1, requireAllow: false, minDeliveryRate: 0 },
    store,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(r.paid, true);
  assert.equal(parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"))).rows.length, 1);
});

function decisionBodyForPayChecked() {
  return {
    subject: { type: "resource", id: RESOURCE_ID },
    role: "payer",
    recommendation: "ALLOW",
    reason_codes: ["l0_pass", "l1_delivered"],
    facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3, n_inconclusive: 0 }, l2: { status: "undeclared" } },
    evidence: [{ level: "L1", source: "vet402", purchase_id: "eip155:8453:0xabc", url: "https://vet402.com/observatory/e/x" }],
    degraded: false,
    policy: "allow_only",
    rules_version: "2026-09-02.1",
    ...decisionFreshness(),
    verified_terms: defaultVerifiedTerms(PAYEE, okAccept.amount),
  };
}