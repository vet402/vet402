import "./_fresh-guard.mjs";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  payOrRefuse,
  pay,
  safePay,
  createVet402Fetch,
  findAndPay,
  payChecked,
  wrapFetchWithSafePay,
} from "../dist/index.js";
import { paymentRequestKey } from "../dist/payment-guard.js";
import { spendLedgerRequestKey } from "../dist/pay-or-refuse.js";
import { SOLANA_DEVNET_NETWORK } from "../dist/spend-ledger.js";
import { parseSpendLedgerFile, sumLedgerMicrosInDay } from "../dist/spend-ledger.js";
import { SpendLedgerRefusal } from "../dist/payment-guard.js";
import { resetPaymentGuardForTests, DEFAULT_PAYMENT_RPC_URLS } from "../dist/payment-guard.js";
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
  rulesFile,
} from "./_spend-ledger-pay-harness.mjs";
import { allowlistFetch, decisionFreshness, defaultVerifiedTerms, withAutoResolve } from "./_pay-or-refuse-harness.mjs";
import { world, payToOf, API } from "./_safe-pay-harness.mjs";
import { createFindAndPaySignatureStore } from "../dist/index.js";
import { keypairFromSeedFill } from "./_solana-keypair.mjs";
import { waitForLockFile } from "./_lock-held.mjs";
import { LOCK_BASENAME } from "../dist/file-spend-ledger.js";

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, "spend-ledger-pay-worker.mjs");
const mpWorker = join(here, "spend-ledger-multiprocess-worker.mjs");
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
/** Two workers: both emit READY, parent sends GO, waits for both to exit (30s). */
async function runConcurrentWorkers(dir, settingsA, settingsB, timeoutMs = 30_000, staggerMs = 0) {
  const peerDone = join(dir, "peer-done");
  let childA;
  let childB;
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("concurrent worker timeout")), timeoutMs);
      let outA = "";
      let outB = "";
      let done = 0;
      let statusA = null;
      let statusB = null;
      const goPath = join(dir, "go");
      const readyPoll = setInterval(() => {
        if (existsSync(join(dir, "ready-a")) && existsSync(join(dir, "ready-b"))) {
          clearInterval(readyPoll);
          writeFileSync(goPath, "1");
        }
      }, 5);
      const allDone = () => {
        if (done < 2) return;
        clearInterval(readyPoll);
        clearTimeout(timer);
        resolve({ a: { stdout: outA, status: statusA }, b: { stdout: outB, status: statusB } });
      };
      const wire = (child, onStdout, onExit) => {
        child.stdout.on("data", onStdout);
        child.stderr.on("data", () => {});
        child.on("exit", onExit);
        child.on("error", reject);
      };
      childA = spawn(process.execPath, [worker, JSON.stringify({ ...settingsA, dir, waitForGo: true })], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      wire(
        childA,
        (chunk) => {
          outA += chunk;
        },
        (code) => {
          statusA = code;
          done += 1;
          allDone();
        },
      );
      const spawnB = () => {
        childB = spawn(process.execPath, [worker, JSON.stringify({ ...settingsB, dir, waitForGo: true })], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        wire(
          childB,
          (chunk) => {
            outB += chunk;
          },
          (code) => {
            statusB = code;
            if (code === 0) {
              try {
                writeFileSync(peerDone, "1");
              } catch {
                // ignore
              }
            }
            done += 1;
            allDone();
          },
        );
      };
      if (staggerMs > 0) {
        setTimeout(spawnB, staggerMs).unref();
      } else {
        spawnB();
      }
    });
  } finally {
    for (const c of [childA, childB]) {
      if (c && c.exitCode === null && !c.killed) c.kill("SIGKILL");
    }
  }
}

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
const SAFE_C = "https://c.example/v1/q";
const SAFE_H = "f".repeat(64);
const allowSeller = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: SAFE_H, ...over });
const blockWithAlt = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: SAFE_H, alternatives: alts });

test("§7 test 1: two processes different requests cap $0.10 → one signature per round ×50", { timeout: 120_000 }, async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp1-");
    const pair = await runConcurrentWorkers(
      dir,
      { mode: "diff_request", maxPerDay: "0.10", round: String(round), slot: "a" },
      { mode: "diff_request", maxPerDay: "0.10", round: String(round), slot: "b" },
    );
    assert.equal(pair.a.status, 0);
    assert.equal(pair.b.status, 0);
    const signsA = Number(pair.a.stdout.split("|")[0]);
    const signsB = Number(pair.b.stdout.split("|")[0]);
    assert.equal(signsA + signsB, 1, `round ${round}`);
  }
});

test("§7 test 2 concurrent go: two processes same request from before reserve → one signature ×50", { timeout: 120_000 }, async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp2go-");
    const label = `same-go-${round}`;
    const pair = await runConcurrentWorkers(
      dir,
      { mode: "same_request", maxPerDay: "1", requestKeyLabel: label, slot: "a" },
      { mode: "same_request", maxPerDay: "1", requestKeyLabel: label, slot: "b" },
    );
    assert.equal(pair.a.status, 0, `round ${round} a: ${pair.a.stdout}`);
    assert.equal(pair.b.status, 0, `round ${round} b: ${pair.b.stdout}`);
    const signsA = Number(pair.a.stdout.split("|")[0]);
    const signsB = Number(pair.b.stdout.split("|")[0]);
    const reasonsA = pair.a.stdout.split("|")[2] ?? "";
    const reasonsB = pair.b.stdout.split("|")[2] ?? "";
    assert.equal(signsA + signsB, 1, `round ${round}`);
    assert.ok(
      reasonsA.includes("previous_payment_pending") || reasonsB.includes("previous_payment_pending"),
      `round ${round}: ${reasonsA} / ${reasonsB}`,
    );
  }
});

test("§7 test 2: two processes same request → one signature per round ×50", { timeout: 120_000 }, async () => {
  for (let round = 0; round < 50; round += 1) {
    const dir = freshDir("slp2-");
    const label = `same-${round}`;
    const stallPath = join(dir, "stall-at-sign");
    const peerPath = join(dir, "peer-pending");
    let childA;
    const pair = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`test 2 timeout round ${round}`)), 25_000);
      childA = spawn(process.execPath, [worker, JSON.stringify({ mode: "same_request_stall", maxPerDay: "1", requestKeyLabel: label, dir, slot: "a" })], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let outA = "";
      childA.stdout.on("data", (c) => {
        outA += c;
      });
      childA.stderr.on("data", () => {});
      childA.on("error", reject);
      const poll = setInterval(() => {
        if (!existsSync(stallPath)) return;
        clearInterval(poll);
        const b = runWorker({ mode: "same_request", maxPerDay: "1", requestKeyLabel: label, dir, slot: "b" });
        const reasonsB = (b.stdout.split("|")[2] ?? "");
        if (!reasonsB.includes("previous_payment_pending")) {
          clearTimeout(timer);
          reject(new Error(`round ${round}: expected previous_payment_pending, got ${reasonsB}`));
          return;
        }
        writeFileSync(peerPath, "1");
        childA.on("exit", (code) => {
          clearTimeout(timer);
          resolve({ a: { stdout: outA, status: code }, b: { stdout: b.stdout, status: b.status } });
        });
      }, 10);
    }).finally(() => {
      if (childA && childA.exitCode === null && !childA.killed) childA.kill("SIGKILL");
    });
    assert.equal(pair.a.status, 0, `round ${round} a: ${pair.a.stdout}`);
    assert.equal(pair.b.status, 0, `round ${round} b: ${pair.b.stdout}`);
    const partsA = pair.a.stdout.split("|");
    const partsB = pair.b.stdout.split("|");
    const signsA = Number(partsA[0]);
    const signsB = Number(partsB[0]);
    const reasonsA = partsA[2] ?? "";
    const reasonsB = partsB[2] ?? "";
    assert.equal(signsA + signsB, 1, `round ${round}`);
    assert.ok(
      reasonsA.includes("previous_payment_pending") || reasonsB.includes("previous_payment_pending"),
      `round ${round}: ${reasonsA} / ${reasonsB}`,
    );
  }
});

test("§7 test 25: wallet refuses → released row, cap unchanged", async () => {
  const dir = freshDir("slp25-");
  const ledger = createTestSpendLedger(dir, 1);
  const signs = [];
  let walletCalls = 0;
  const account = countedEvmAccount(signs);
  account.signTypedData = async () => {
    walletCalls += 1;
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
  assert.equal(walletCalls, 1);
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
  const home = freshDir("slp-home-");
  const spendDir = join(home, ".vet402", "spend");
  const child = spawn(process.execPath, [worker, JSON.stringify({ mode: "por_no_ledger", dir: spendDir })], {
    env: { ...process.env, HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  const code = await new Promise((resolve, reject) => {
    child.on("exit", resolve);
    child.on("error", reject);
  });
  assert.equal(code, 0);
  const parsed = JSON.parse(out.trim());
  assert.equal(parsed.signed, true);
  assert.equal(existsSync(join(spendDir, "ledger-v1.json")), false);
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
  assert.equal(r.signed, parsed.signed);
  assert.deepEqual([...r.decision.reason_codes].sort(), [...parsed.reason_codes].sort());
});

test("§7 test 24: finish write failure still returns paid body", async () => {
  const dir = freshDir("slp24-");
  const ledger = createTestSpendLedger(dir, 5, { testing: { failFinishLedgerWriteWithCode: "ENOSPC" } });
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
    spendLedger: ledger,
    idempotencyKey: "finish-fail",
    rpcUrl: "https://rpc.test.invalid",
    chainCheckMs: 0,
  });
  assert.equal(r.signed, true);
  assert.equal(r.status, "paid");
  assert.ok(r.response !== null && r.response !== undefined);
  const body = await r.response.json();
  assert.deepEqual(body, { ok: true });
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.length, 1);
  assert.equal(file.rows[0].state, "reserved");
  assert.ok(sumLedgerMicrosInDay(file.rows, Date.now()) >= 60_000n);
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
  const cap = { maxPerDay: "5" };
  await spawnKillAtMarker({ mode: "hang_at_wallet", dir, requestKeyLabel: label, ...cap }, "MARKER_WALLET\n");
  const retry = runWorker({ mode: "after_kill_retry", dir, requestKeyLabel: label, ...cap });
  assert.equal(retry.status, 0, retry.stderr);
  const retryParts = retry.stdout.split("|");
  assert.equal(Number(retryParts[0]), 0);
  assert.equal(retryParts[1], "0");
  assert.ok(retryParts[2]?.includes("previous_payment_pending"), retryParts[2]);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.some((row) => row.state === "reserved"), true);
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()) > 0n, true);
});

test("§7 test 5: SIGKILL after sign before send → retry signs 0", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp5-");
  const label = "kill-after-sign";
  await spawnKillAtMarker({ mode: "hang_after_sign", dir, requestKeyLabel: label }, "MARKER_SIGNED\n");
  const retry = runWorker({ mode: "after_kill_retry", dir, requestKeyLabel: label });
  assert.equal(retry.status, 0, retry.stderr);
  const retryParts = retry.stdout.split("|");
  assert.equal(Number(retryParts[0]), 0);
  assert.equal(retryParts[1], "0");
  assert.ok(retryParts[2]?.includes("previous_payment_pending"), retryParts[2]);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.some((row) => row.state === "reserved" || row.state === "unknown"), true);
  assert.equal(file.rows.some((row) => row.state === "released"), false);
  assert.ok(sumLedgerMicrosInDay(file.rows, Date.now()) > 0n);
});

test("§7 EVM sign send then truncated answer → restart signs 0, row unknown", async () => {
  const dir = freshDir("slp-evm-trunc-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const idem = requestKeySalt("evm-trunc");
  const { fetch } = payFetch({ rpcUrl: RPC_TEST });
  const wrapped = withAutoResolve(async (url, init) => {
    const headers = init?.headers ?? {};
    const paid = headers["PAYMENT-SIGNATURE"] ?? headers["payment-signature"];
    if (paid && String(url).startsWith(RESOURCE)) {
      const base = await fetch(url, init);
      return {
        ok: base.ok,
        status: base.status,
        headers: base.headers,
        text: async () => "truncated-body-too-long",
        json: async () => {
          throw new Error("no json");
        },
      };
    }
    return fetch(url, init);
  });
  resetPaymentGuardForTests();
  await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch: wrapped,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
    maxResponseBytes: 4,
  });
  assert.equal(signs.length, 1);
  const file1 = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file1.rows.some((row) => row.state === "unknown"), true);
  resetPaymentGuardForTests();
  const r2 = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch: wrapped,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
    maxResponseBytes: 4,
  });
  assert.equal(signs.length, 1);
  assert.equal(r2.signed, false);
  assert.equal(r2.paymentState, "may_have_paid");
  assert.equal(r2.nonce, null);
  assert.ok(r2.previousPayment);
  assert.equal(r2.previousPayment.nonce, signs[0]);
});

test("§7 test 6: SIGKILL after send with chain used → previous_payment_settled", { timeout: 30_000 }, async () => {
  const dir = freshDir("slp6-");
  const label = "kill-after-send";
  await spawnKillAtMarker({ mode: "hang_after_send", dir, requestKeyLabel: label, rpcUrl: RPC_TEST }, "MARKER_SENT\n");
  const signs = [];
  const ledger = createTestSpendLedger(dir, 5);
  const idem = requestKeySalt(label);
  const evmUsedRpc = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const method = body.method;
    if (method === "eth_getLogs") {
      const topics = Array.isArray(body.params?.[0]?.topics) ? body.params[0].topics : [];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: [{ transactionHash: "0x" + "44".repeat(32), topics }],
        }),
        headers: new Map(),
      };
    }
    if (method === "eth_getBlockByNumber") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, number: "0x100" },
        }),
        headers: new Map(),
      };
    }
    if (method === "eth_call") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(63)}1` }),
        headers: new Map(),
      };
    }
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }), headers: new Map() };
  };
  const { fetch } = payFetch({ rpcUrl: RPC_TEST, rpcHandler: evmUsedRpc });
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
  assert.equal(r.signed, false);
  assert.equal(r.paymentState, "paid");
  assert.equal(r.nonce, null);
  assert.equal(r.decision.reason_codes.includes("previous_payment_settled"), true);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  const row = file.rows.find((r) => r.state === "settled");
  assert.ok(row);
  assert.equal(row.delivered, false);
  assert.ok(r.previousPayment);
  assert.equal(r.previousPayment.nonce, row.evm.nonce);
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()) > 0n, true);
});

test("safePay maps ledger previous_payment_settled to already_paid", async () => {
  const dir = freshDir("slp-sp-settled-");
  const ledger = createTestSpendLedger(dir, 5);
  const w = world({ [RESOURCE]: allowSeller(0) });
  const payer = String(w.signer.address);
  const idem = requestKeySalt("sp-settled");
  const requestKey = await paymentRequestKey({
    idempotencyKey: idem,
    network: "eip155:8453",
    payer,
    resource: RESOURCE,
    request: { method: "GET", body: null },
  });
  const ledgerKey = await spendLedgerRequestKey(requestKey, true, "eip155:8453", payer);
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "settled",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "10000",
          network: "eip155:8453",
          testnet: false,
          payer,
          payTo: payToOf(0),
          asset: USDC,
          host: new URL(RESOURCE).hostname,
          resourceId: "a".repeat(64),
          requestKey: ledgerKey,
          named: true,
          jobKeys: [],
          evm: { nonce: "0x" + "ee".repeat(32), validAfter: "0", validBefore: "9999999999" },
          svm: null,
          txHash: "0x" + "55".repeat(32),
          delivered: false,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  resetPaymentGuardForTests();
  const sp = await safePay(RESOURCE, undefined, {
    account: w.signer,
    fetch: w.fetchImpl,
    spendLedger: ledger,
    idempotencyKey: idem,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(sp.status, "already_paid");
  assert.equal(sp.paymentState, "paid");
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
  let rpcReadable = false;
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
      if (!rpcReadable) {
        return { ok: false, status: 503, json: async () => ({}), headers: new Map() };
      }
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
  await delay(2_500);
  resetPaymentGuardForTests();
  const blocked = await payOrRefuse({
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
  assert.equal(blocked.signed, false);
  rpcReadable = true;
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

for (const [label, paid, limits] of [
  ["truncated answer", undefined, { maxResponseBytes: 4 }],
  ["500 answer", "fail500", {}],
]) test(`§7 test 21: safePay alt seller ${label} → restart reversed → signs 0`, async () => {
  const ledgerDir = freshDir("slp21-");
  const ledger = createTestSpendLedger(ledgerDir, 5);
  const w = world({
    [SAFE_A]: blockWithAlt([
      { url: SAFE_B, hash: SAFE_H },
      { url: SAFE_C, hash: SAFE_H },
    ]),
    [SAFE_B]: allowSeller(1, paid === undefined ? {} : { paid }),
    [SAFE_C]: allowSeller(2),
  });
  resetPaymentGuardForTests();
  const first = await safePay(SAFE_A, undefined, {
    ...limits,
    account: w.signer,
    fetch: w.fetchImpl,
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(w.seen.eip3009.length, 1);
  assert.notEqual(first.status, "paid");
  const origKey = await paymentRequestKey({
    network: "eip155:8453",
    payer: String(w.signer.address),
    resource: SAFE_A,
    request: { method: "GET", body: null },
  });
  const expectedJobKey = await spendLedgerRequestKey(origKey, false, "eip155:8453", String(w.signer.address));
  const fileAfterPay = parseSpendLedgerFile(JSON.parse(readFileSync(join(ledgerDir, "ledger-v1.json"), "utf8")));
  assert.equal(fileAfterPay.rows.some((row) => row.jobKeys.includes(expectedJobKey)), true);
  assert.equal(fileAfterPay.rows.some((row) => row.state === "released"), false);
  const retry = runWorker({ mode: "safe_pay_round2", dir: ledgerDir, rpcUrl: RPC_TEST });
  assert.equal(retry.status, 0, retry.stderr);
  const retry21 = retry.stdout.split("|");
  assert.equal(Number(retry21[0]), 0);
  assert.ok(retry21[2]?.includes("previous_payment_pending"), retry21[2]);
  assert.equal(retry21[3], "authorization_pending");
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
  assert.equal(r2.nonce, null);
  assert.equal(r2.previousPayment, null);
  assert.equal(r2.paymentState, "may_have_paid");
  assert.ok(r2.decision.reason_codes.includes("previous_payment_pending"));
});

test("Solana ledger settled refusal: paid state without nonce or previousPayment", async () => {
  const dir = freshDir("slp-svm-settled-");
  const ledger = createTestSpendLedger(dir, 5);
  const payer = await keypairFromSeedFill(3);
  const SVM_PAYEE = (await keypairFromSeedFill(8)).publicKey.toBase58();
  const FEE_PAYER = (await keypairFromSeedFill(10)).publicKey.toBase58();
  const BLOCKHASH = (await keypairFromSeedFill(4)).publicKey.toBase58();
  const SVM_RESOURCE = "https://sol-settled-ledger.example/api/v1/x";
  const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const idem = requestKeySalt("svm-settled-ledger");
  const payerAddr = payer.publicKey.toBase58();
  const requestKey = await paymentRequestKey({
    idempotencyKey: idem,
    network: SOLANA_MAINNET,
    payer: payerAddr,
    resource: SVM_RESOURCE,
    request: { method: "GET", body: null },
  });
  const ledgerKey = await spendLedgerRequestKey(requestKey, true, SOLANA_MAINNET, payerAddr);
  const svmMemo = "memo-settled-ledger-test";
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "settled",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "20000",
          network: SOLANA_MAINNET,
          testnet: false,
          payer: payer.publicKey.toBase58(),
          payTo: SVM_PAYEE,
          asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          host: "sol-settled-ledger.example",
          resourceId: RESOURCE_ID,
          requestKey: ledgerKey,
          named: false,
          jobKeys: [],
          evm: null,
          svm: {
            memo: svmMemo,
            messageB64: "dGVzdA==",
            lastValidBlockHeight: 100,
            signedSlot: 1,
          },
          txHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
          delivered: false,
          sent: true,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  const solAccept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: SVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  const signs = [];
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
          verified_terms: defaultVerifiedTerms(SVM_PAYEE, "20000", solAccept.asset, SOLANA_MAINNET),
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
  const account = {
    address: payer.publicKey.toBase58(),
    signTransaction: async (tx) => {
      signs.push("signed");
      await tx.sign([payer]);
      return tx;
    },
  };
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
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
  assert.equal(signs.length, 0);
  assert.equal(r.signed, false);
  assert.equal(r.nonce, null);
  assert.equal(r.previousPayment, null);
  assert.equal(r.paymentState, "paid");
  assert.ok(r.decision.reason_codes.includes("previous_payment_settled"));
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

test("same unnamed request after delivered can pay again", async () => {
  const dir = freshDir("slp-rebuy-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const account = countedEvmAccount(signs);
  const { fetch } = payFetch({});
  const unnamedKey = await paymentRequestKey({
    network: "eip155:8453",
    payer: PAYER_ADDR,
    resource: RESOURCE,
    request: { method: "GET", body: null },
  });
  const unnamedLedgerKey = await spendLedgerRequestKey(unnamedKey, false, "eip155:8453", PAYER_ADDR);
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "settled",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "60000",
          network: "eip155:8453",
          testnet: false,
          payer: PAYER_ADDR,
          payTo: PAYEE,
          asset: USDC,
          host: "ledger-pay.test",
          resourceId: RESOURCE_ID,
          requestKey: unnamedLedgerKey,
          named: false,
          jobKeys: [],
          evm: null,
          svm: null,
          txHash: "0x" + "77".repeat(32),
          delivered: true,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  resetPaymentGuardForTests();
  await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    policy: paidPolicy(),
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(signs.length, 1);
});

test("allowRepeatPayment crosses settled delivered false only", async () => {
  const dir = freshDir("slp-repeat-");
  const ledger = createTestSpendLedger(dir, 5);
  const signs = [];
  const account = countedEvmAccount(signs);
  const { fetch } = payFetch({ rpcUrl: RPC_TEST });
  const idem = requestKeySalt("repeat-settled");
  const requestKey = await paymentRequestKey({
    idempotencyKey: idem,
    network: "eip155:8453",
    payer: PAYER_ADDR,
    resource: RESOURCE,
    request: { method: "GET", body: null },
  });
  const ledgerKey = await spendLedgerRequestKey(requestKey, true, "eip155:8453", PAYER_ADDR);
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "settled",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "60000",
          network: "eip155:8453",
          testnet: false,
          payer: PAYER_ADDR,
          payTo: PAYEE,
          asset: USDC,
          host: "ledger-pay.test",
          resourceId: RESOURCE_ID,
          requestKey: ledgerKey,
          named: true,
          jobKeys: [],
          evm: { nonce: "0x01", validAfter: "0", validBefore: "9999999999" },
          svm: null,
          txHash: "0x" + "33".repeat(32),
          delivered: false,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  resetPaymentGuardForTests();
  const again = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: idem,
    allowRepeatPayment: true,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(again.signed, true);
  assert.equal(signs.length, 1);
  const afterRepeat = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(afterRepeat.rows.length, 2);
  assert.equal(sumLedgerMicrosInDay(afterRepeat.rows, Date.now()), 120_000n);
  const stillSettled = afterRepeat.rows.filter((row) => row.state === "settled" && row.delivered === false);
  assert.equal(stillSettled.length, 1);
  assert.equal(stillSettled[0].txHash, `0x${"33".repeat(32)}`);
});

test("allowRepeatPayment does not cross reserved rows", async () => {
  const dir = freshDir("slp-repeat-res-");
  const ledger = createTestSpendLedger(dir, 5);
  const label = "repeat-reserved";
  await spawnKillAtMarker({ mode: "hang_at_wallet", dir, requestKeyLabel: label }, "MARKER_WALLET\n");
  const signs = [];
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch: payFetch({}).fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: requestKeySalt(label),
    allowRepeatPayment: true,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
});

test("findAndPay B signs truncated → restart only C still signs 0 with jobKeys", async () => {
  const ledgerDir = freshDir("slp-fap-keys-");
  const ledger = createTestSpendLedger(ledgerDir, 5);
  const w = world({
    [SAFE_A]: allowSeller(0, { paid: "fail500" }),
    [SAFE_B]: allowSeller(1, { paid: "fail500" }),
    [SAFE_C]: allowSeller(2),
  });
  const findFetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: [{ url: SAFE_B }, { url: SAFE_C }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return w.fetchImpl(input, init);
  };
  const signatureStore = createFindAndPaySignatureStore();
  resetPaymentGuardForTests();
  await findAndPay({ q: "ledger-job" }, undefined, {
    account: w.signer,
    fetch: findFetch,
    signatureStore,
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
    apiUrl: API,
  });
  assert.equal(w.seen.eip3009.length, 1);
  const sellersBefore = w.seen.seller.length;
  const afterFirst = parseSpendLedgerFile(JSON.parse(readFileSync(join(ledgerDir, "ledger-v1.json"), "utf8")));
  assert.ok(afterFirst.rows.some((row) => row.jobKeys.length > 0), "find job key must be stored on the ledger row");
  const retry = runWorker({ mode: "find_and_pay_round2", dir: ledgerDir, maxPerDay: "5" });
  assert.equal(retry.status, 0, retry.stderr);
  const retryFap = retry.stdout.split("|");
  assert.equal(Number(retryFap[0]), 0, "wallet must not sign again");
  assert.ok(retryFap[2]?.includes("previous_payment_pending"), retryFap[2]);
  assert.equal(retryFap[3], "paid_outcome_unknown", "findAndPay maps held job to paid_outcome_unknown");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.seller.length, sellersBefore, "first process must not fetch C after B");
});

test("findAndPay jobKeys empty mutation would allow second seller (baseline)", async () => {
  const ledgerDir = freshDir("slp-fap-keys-mut-");
  const ledger = createTestSpendLedger(ledgerDir, 5);
  const w = world({
    [SAFE_A]: allowSeller(0, { paid: "fail500" }),
    [SAFE_B]: allowSeller(1, { paid: "fail500" }),
    [SAFE_C]: allowSeller(2),
  });
  const findFetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: [{ url: SAFE_B }, { url: SAFE_C }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return w.fetchImpl(input, init);
  };
  resetPaymentGuardForTests();
  await findAndPay({ q: "ledger-job-mut" }, undefined, {
    account: w.signer,
    fetch: findFetch,
    signatureStore: createFindAndPaySignatureStore(),
    spendLedger: ledger,
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
    apiUrl: API,
  });
  const afterFirst = parseSpendLedgerFile(JSON.parse(readFileSync(join(ledgerDir, "ledger-v1.json"), "utf8")));
  for (const row of afterFirst.rows) row.jobKeys = [];
  writeFileSync(join(ledgerDir, "ledger-v1.json"), JSON.stringify(afterFirst), { mode: 0o600 });
  const retry = runWorker({ mode: "find_and_pay_round2", dir: ledgerDir, maxPerDay: "5", q: "ledger-job-mut" });
  assert.equal(retry.status, 0, retry.stderr);
  const parts = retry.stdout.split("|");
  assert.ok(Number(parts[0]) >= 1, "empty jobKeys should allow another signature attempt");
});

function wrapFetchWithRpcLog(inner) {
  const rpcLog = [];
  const fetch = async (url, init) => {
    const body = init?.body;
    if (body !== undefined && body !== null) {
      try {
        const parsed = JSON.parse(String(body));
        if (typeof parsed?.method === "string") rpcLog.push({ url: String(url), method: parsed.method });
      } catch {
        /* not json-rpc */
      }
    }
    return inner(url, init);
  };
  return { fetch, rpcLog };
}

const BASE_DEFAULT_RPC = DEFAULT_PAYMENT_RPC_URLS.base;
const SVM_JSONRPC_METHODS = new Set(["getEpochInfo", "getSignaturesForAddress", "getTransaction", "getLatestBlockhash"]);
const EVM_JSONRPC_METHODS = new Set([
  "eth_call",
  "eth_getBlockByNumber",
  "eth_blockNumber",
  "eth_getLogs",
  "eth_getTransactionReceipt",
]);

test("reconcile ignores wrong-chain rpc for foreign pending row", async () => {
  const dir = freshDir("slp-net-x-");
  const ledger = createTestSpendLedger(dir, 5);
  const ledgerKey = await spendLedgerRequestKey(requestKeySalt("base-pending"), false, "eip155:8453", PAYER_ADDR);
  const vb = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "reserved",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "60000",
          network: "eip155:8453",
          testnet: false,
          payer: PAYER_ADDR,
          payTo: PAYEE,
          asset: USDC,
          host: "ledger-pay.test",
          resourceId: RESOURCE_ID,
          requestKey: ledgerKey,
          named: false,
          jobKeys: [],
          evm: { nonce: `0x${"01".repeat(32)}`, validAfter: "0", validBefore: String(vb) },
          svm: null,
          txHash: null,
          delivered: null,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  const signs = [];
  const evmReconcileRpc = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "eth_getBlockByNumber") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, number: "0x100" },
        }),
        headers: new Map(),
      };
    }
    if (body.method === "eth_getLogs") {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: [] }), headers: new Map() };
    }
    if (body.method === "eth_call") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(64)}` }),
        headers: new Map(),
      };
    }
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }), headers: new Map() };
  };
  const { fetch: baseFetch } = payFetch({ rpcUrl: RPC_TEST, rpcHandler: evmReconcileRpc });
  const payer = await keypairFromSeedFill(12);
  const payee = (await keypairFromSeedFill(13)).publicKey.toBase58();
  const feePayer = (await keypairFromSeedFill(14)).publicKey.toBase58();
  const blockhash = (await keypairFromSeedFill(4)).publicKey.toBase58();
  const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const solAccept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: payee,
    maxTimeoutSeconds: 60,
    extra: { feePayer },
  };
  const svmResource = "https://sol-dev.test/api";
  const wrongRpc = "https://rpc.wrong.example/";
  const innerFetch = withAutoResolve(async (url, init) => {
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
          verified_terms: defaultVerifiedTerms(payee, "20000", solAccept.asset, SOLANA_MAINNET),
        }),
        headers: new Map(),
      };
    }
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u === wrongRpc) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { context: { slot: 1 }, value: { blockhash, lastValidBlockHeight: 100 } },
        }),
        headers: new Map(),
      };
    }
    if (u === BASE_DEFAULT_RPC) return evmReconcileRpc(url, init);
    if (u.startsWith(svmResource)) {
      const h = init?.headers ?? {};
      if (!(h["PAYMENT-SIGNATURE"] ?? h["payment-signature"])) {
        return {
          ok: false,
          status: 402,
          json: async () => ({}),
          headers: new Map([["payment-required", Buffer.from(JSON.stringify({ x402Version: 2, accepts: [solAccept] })).toString("base64")]]),
        };
      }
    }
    return baseFetch(url, init);
  });
  const { fetch, rpcLog } = wrapFetchWithRpcLog(innerFetch);
  const account = {
    address: payer.publicKey.toBase58(),
    signTransaction: async (tx) => {
      signs.push("s");
      await tx.sign([payer]);
      return tx;
    },
  };
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee,
    resource: svmResource,
    amountUsd: 0.02,
    svm: { account, rpcUrl: wrongRpc },
    fetch,
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" }, skipVerifiedTermsCheck: true },
    spendLedger: ledger,
    jobKeys: [ledgerKey],
    idempotencyKey: "svm-cross",
    rpcUrl: wrongRpc,
  });
  assert.equal(signs.length, 0);
  assert.equal(r.signed, false);
  assert.ok(r.decision?.reason_codes?.includes("previous_payment_pending"), r.decision?.reason_codes);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.some((row) => row.state === "reserved"), true);
  const evmOnSolRpc = rpcLog.filter((c) => c.url === wrongRpc && EVM_JSONRPC_METHODS.has(c.method));
  assert.equal(evmOnSolRpc.length, 0, JSON.stringify(rpcLog));
  const ethOnBaseDefault = rpcLog.filter((c) => c.method === "eth_call" && c.url === BASE_DEFAULT_RPC);
  assert.ok(ethOnBaseDefault.length >= 1, JSON.stringify(rpcLog));
});

test("reconcile ignores wrong-chain rpc for foreign svm pending row", async () => {
  const dir = freshDir("slp-net-x-svm-");
  const ledger = createTestSpendLedger(dir, 5);
  const svmPayer = (await keypairFromSeedFill(20)).publicKey.toBase58();
  const ledgerKey = await spendLedgerRequestKey(requestKeySalt("svm-pending"), false, SOLANA_DEVNET_NETWORK, svmPayer);
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "reserved",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "20000",
          network: SOLANA_DEVNET_NETWORK,
          testnet: true,
          payer: svmPayer,
          payTo: (await keypairFromSeedFill(21)).publicKey.toBase58(),
          asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          host: "sol-dev.test",
          resourceId: RESOURCE_ID,
          requestKey: ledgerKey,
          named: false,
          jobKeys: [],
          evm: null,
          svm: { memo: "cross-net", messageB64: "aGk=", lastValidBlockHeight: 1, signedSlot: 2 },
          txHash: null,
          delivered: null,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  const signs = [];
  const { fetch: evmPayFetch } = payFetch({ rpcUrl: RPC_TEST });
  const { fetch, rpcLog } = wrapFetchWithRpcLog(evmPayFetch);
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    jobKeys: [ledgerKey],
    idempotencyKey: "evm-cross",
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(signs.length, 0);
  assert.equal(r.signed, false);
  assert.ok(r.decision?.reason_codes?.includes("previous_payment_pending"), r.decision?.reason_codes);
  const svmOnEvmRpc = rpcLog.filter((c) => c.url === RPC_TEST && SVM_JSONRPC_METHODS.has(c.method));
  assert.equal(svmOnEvmRpc.length, 0, JSON.stringify(rpcLog));
});

test("Solana devnet network marks testnet rows excluded from mainnet total", async () => {
  const dir = freshDir("slp-sol-dev-");
  const ledger = createTestSpendLedger(dir, 10);
  const { ledgerTestnetForNetwork } = await import("../dist/spend-ledger.js");
  assert.equal(ledgerTestnetForNetwork(SOLANA_DEVNET_NETWORK), true);
  writeFileSync(
    join(dir, "ledger-v1.json"),
    JSON.stringify({
      version: 1,
      rulesSeen: true,
      rows: [
        {
          id: crypto.randomUUID(),
          state: "reserved",
          kind: "payment",
          at: Date.now(),
          updatedAt: Date.now(),
          amountMicros: "60000",
          network: SOLANA_DEVNET_NETWORK,
          testnet: true,
          payer: PAYER_ADDR,
          payTo: PAYEE,
          asset: USDC,
          host: "ledger-pay.test",
          resourceId: RESOURCE_ID,
          requestKey: await spendLedgerRequestKey(requestKeySalt("svm-dev"), false, SOLANA_DEVNET_NETWORK, PAYER_ADDR),
          named: false,
          jobKeys: [],
          evm: null,
          svm: null,
          txHash: null,
          delivered: null,
          tool: null,
        },
      ],
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "initialized"), `${Date.now()}\n`, { mode: 0o600 });
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows[0].testnet, true);
  assert.equal(sumLedgerMicrosInDay(file.rows, Date.now()), 0n);
});

test("auth-capture held null return merges spend ledger notices", async () => {
  const dir = freshDir("slp-ac-ledger-");
  const ledger = createTestSpendLedger(dir, 5, { testing: { failFinishLedgerWriteWithCode: "ENOSPC" } });
  const signs = [];
  const sepUsdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
  const acSeller = PAYEE;
  const t = Math.floor(Date.now() / 1000);
  const acAccept = {
    scheme: "auth-capture",
    network: "eip155:84532",
    amount: "60000",
    asset: sepUsdc,
    payTo: acSeller,
    maxTimeoutSeconds: 60,
    extra: {
      name: "USDC",
      version: "2",
      authCaptureEscrow: "0xf96815976523E00e65Be8f34cA5e64b4f41EB19c",
      captureAuthorizer: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      operatorType: "delegated",
      receiverAuthorizer: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
      paymentFlow: "escrow",
      captureDeadline: t + 1200,
      refundDeadline: t + 2400,
      minFeeBps: 0,
      maxFeeBps: 0,
      feeRecipient: "0x0000000000000000000000000000000000000000",
      assetTransferMethod: "eip3009",
    },
  };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
  const fetch = withAutoResolve(async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u.includes("/decision")) {
      return allowDecision(acSeller, "60000", sepUsdc, "eip155:84532", "auth-capture");
    }
    if (u.includes("/payments/x402")) return { ok: true, status: 200, json: async () => ({}), headers: new Map() };
    if (!u.startsWith(RESOURCE)) throw new Error(`unexpected ${u}`);
    const h = init.headers ?? {};
    const raw = h["PAYMENT-SIGNATURE"] ?? h["payment-signature"];
    if (!raw) {
      return {
        ok: false,
        status: 402,
        json: async () => ({}),
        headers: new Map([["payment-required", b64({ x402Version: 2, accepts: [acAccept] })]]),
      };
    }
    throw new Error("ECONNRESET");
  });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: acSeller,
    resource: RESOURCE,
    amountUsd: 0.06,
    network: "base-sepolia",
    account: countedEvmAccount(signs),
    fetch,
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: requestKeySalt("ac-held-null"),
    rpcUrl: RPC_TEST,
    authCapture: {},
  });
  assert.equal(signs.length, 1);
  assert.equal(r.signed, true);
  assert.equal(r.decision.reason_codes.includes("spend_ledger_unwritable"), true, JSON.stringify(r.decision.reason_codes));
});

for (const sameRequestExpired of [false, true]) test(`max_per_day refusal reconciles expired reserved row on chain${sameRequestExpired ? ", also after the same request was released" : ""}`, async () => {
  const dir = freshDir("slp-max-recon-");
  let ledger = createTestSpendLedger(dir, 5);
  const vbPast = String(Math.floor(Date.now() / 1000) - 10);
  const expiredKey = await spendLedgerRequestKey(requestKeySalt("expired-cap"), false, "eip155:8453", PAYER_ADDR);
  const row = {
    nowMs: Date.now() - 1000,
    amountMicros: "60000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER_ADDR,
    payTo: PAYEE,
    asset: USDC,
    host: "ledger-pay.test",
    resourceId: RESOURCE_ID,
    requestKey: expiredKey,
    named: false,
    jobKeys: [],
    evm: { nonce: "0x" + "99".repeat(32), validAfter: "0", validBefore: vbPast },
    svm: null,
    tool: null,
    intent: {
      payTo: PAYEE,
      host: "ledger-pay.test",
      resourceId: RESOURCE_ID,
      recommendation: "ALLOW",
      deliveryRate: 1,
    },
  };
  assert.equal((await ledger.reservePayment(row)).ok, true);
  if (sameRequestExpired) {
    const sameKey = await spendLedgerRequestKey(requestKeySalt("after-recon"), true, "eip155:8453", PAYER_ADDR);
    const same = await ledger.reservePayment({ ...row, requestKey: sameKey, named: true, evm: { ...row.evm, nonce: "0x" + "98".repeat(32) } });
    assert.equal(same.ok, true);
  }
  ledger = createTestSpendLedger(dir, 0.1);
  const signs = [];
  const { fetch } = payFetch({
    rpcUrl: RPC_TEST,
    rpcHandler: async (url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.method === "eth_getBlockByNumber") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jsonrpc: "2.0",
            id: 1,
            result: { timestamp: `0x${Math.floor(Date.now() / 1000 + 120).toString(16)}`, number: "0x100" },
          }),
          headers: new Map(),
        };
      }
      if (body.method === "eth_call") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(64)}` }),
          headers: new Map(),
        };
      }
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }), headers: new Map() };
    },
  });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: requestKeySalt("after-recon"),
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(r.signed, true);
  assert.equal(signs.length, 1);
  const file = parseSpendLedgerFile(JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")));
  assert.equal(file.rows.filter((row) => row.state === "released").length, sameRequestExpired ? 2 : 1);
});

test("max_per_day reconcile keeps pending when chain rpc is down", async () => {
  const dir = freshDir("slp-max-recon-rpc-");
  const ledger = createTestSpendLedger(dir, 0.1);
  const vbPast = String(Math.floor(Date.now() / 1000) - 10);
  const expiredKey = await spendLedgerRequestKey(requestKeySalt("expired-rpc"), false, "eip155:8453", PAYER_ADDR);
  const reserved = await ledger.reservePayment({
    nowMs: Date.now() - 1000,
    amountMicros: "60000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER_ADDR,
    payTo: PAYEE,
    asset: USDC,
    host: "ledger-pay.test",
    resourceId: RESOURCE_ID,
    requestKey: expiredKey,
    named: false,
    jobKeys: [],
    evm: { nonce: "0x" + "ab".repeat(32), validAfter: "0", validBefore: vbPast },
    svm: null,
    tool: null,
    intent: {
      payTo: PAYEE,
      host: "ledger-pay.test",
      resourceId: RESOURCE_ID,
      recommendation: "ALLOW",
      deliveryRate: 1,
    },
  });
  assert.equal(reserved.ok, true);
  const signs = [];
  const { fetch } = payFetch({
    rpcUrl: RPC_TEST,
    rpcHandler: async () => ({ ok: false, status: 503, json: async () => ({}), headers: new Map() }),
  });
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: requestKeySalt("after-recon-rpc"),
    rpcUrl: RPC_TEST,
    chainCheckMs: 0,
  });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.equal(r.paymentState, "not_paid");
  assert.equal(r.previousPayment, null);
  assert.ok(r.decision?.reason_codes?.includes("spend_rule_refused"), JSON.stringify(r.decision?.reason_codes));
  const kept = JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"));
  assert.deepEqual(kept.rows.map((row) => row.state), ["reserved"]);
});

function ledgerFileSha256(dir) {
  const path = join(dir, "ledger-v1.json");
  if (!existsSync(path)) return null;
  return crypto.createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function payOrRefuseLedgerFaultCase({ dir, ledger, corruptLedger, extraPay = {} }) {
  if (corruptLedger !== undefined) corruptLedger(dir);
  const shaBefore = ledgerFileSha256(dir);
  const signs = [];
  const { fetch } = payFetch({});
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: requestKeySalt("ledger-fault"),
    rpcUrl: RPC_TEST,
    ...extraPay,
  });
  return { r, signs, shaBefore, shaAfter: ledgerFileSha256(dir) };
}

test("§2.6 ledger unreadable with enforced rules → sign 0, ledger bytes unchanged", async () => {
  const dir = freshDir("slp26-en-unreadable-");
  const ledger = createTestSpendLedger(dir, 5, { rulesEnforced: true });
  writeFileSync(join(dir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const { r, signs, shaBefore, shaAfter } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.equal(r.status, "refused");
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unreadable"));
  assert.equal(shaBefore, shaAfter);
});

test("§2.6 ledger unreadable without rules → sign 1, paid, notice, ledger bytes unchanged", async () => {
  const dir = freshDir("slp26-no-unreadable-");
  const ledger = createTestSpendLedger(dir, 5, { rulesPath: null, rulesEnforced: false });
  writeFileSync(join(dir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const { r, signs, shaBefore, shaAfter } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, true);
  assert.equal(signs.length, 1);
  assert.equal(r.status, "paid");
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unreadable"));
  assert.equal(shaBefore, shaAfter);
});

test("§2.6 optional rules path without file: corrupt ledger without rulesSeen pays", async () => {
  const dir = freshDir("slp26-opt-unreadable-");
  const rulesPath = join(dir, "optional-missing.json");
  const ledger = createTestSpendLedger(dir, 5, { rulesPath, rulesEnforced: false });
  writeFileSync(join(dir, "ledger-v1.json"), "{bad", { mode: 0o600 });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, true);
  assert.equal(signs.length, 1);
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unreadable"));
});

test("§2.6 optional rules path without file: corrupt ledger with rulesSeen in raw refuses", async () => {
  const dir = freshDir("slp26-opt-seen-");
  const rulesPath = join(dir, "optional-missing.json");
  const ledger = createTestSpendLedger(dir, 5, { rulesPath, rulesEnforced: false });
  const bad = '{"rulesSeen": true, broken';
  writeFileSync(join(dir, "ledger-v1.json"), bad, { mode: 0o600 });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unreadable"));
});

test("§2.6 ledger unwritable with enforced rules → sign 0", async () => {
  const dir = freshDir("slp26-en-unwritable-");
  const ledger = createTestSpendLedger(dir, 5, {
    rulesEnforced: true,
    testing: { failLockTmpWriteWithCode: "ENOSPC" },
  });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unwritable"));
});

test("§2.6 ledger unwritable without rules → sign 1, paid, notice", async () => {
  const dir = freshDir("slp26-no-unwritable-");
  const ledger = createTestSpendLedger(dir, 5, {
    rulesPath: null,
    rulesEnforced: false,
    testing: { failLockTmpWriteWithCode: "ENOSPC" },
  });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  assert.equal(r.signed, true);
  assert.equal(signs.length, 1);
  assert.equal(r.status, "paid");
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unwritable"));
});

test("§2.6 ledger busy with enforced rules → sign 0", async () => {
  const dir = freshDir("slp26-en-busy-");
  const rulesPath = rulesFile(dir, 5);
  const holder = spawn(process.execPath, [
    mpWorker,
    JSON.stringify({ dir, rulesPath, rulesEnforced: "1", mode: "hold_lock", holdLockMs: "4000" }),
  ], { stdio: "ignore" });
  await waitForLockFile(join(dir, LOCK_BASENAME));
  const ledger = createTestSpendLedger(dir, 5, { rulesEnforced: true, testing: { lockWaitMs: 300 } });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.on("exit", resolve));
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.ok(r.decision.reason_codes.includes("spend_ledger_busy"));
});

test("§2.6 ledger busy without rules → sign 1, paid, notice", async () => {
  const dir = freshDir("slp26-no-busy-");
  const holder = spawn(process.execPath, [
    mpWorker,
    JSON.stringify({ dir, rulesEnforced: "0", mode: "hold_lock", holdLockMs: "4000" }),
  ], { stdio: "ignore" });
  await waitForLockFile(join(dir, LOCK_BASENAME));
  const ledger = createTestSpendLedger(dir, 5, {
    rulesPath: null,
    rulesEnforced: false,
    testing: { lockWaitMs: 300 },
  });
  const { r, signs } = await payOrRefuseLedgerFaultCase({ dir, ledger });
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.on("exit", resolve));
  assert.equal(r.signed, true);
  assert.equal(signs.length, 1);
  assert.equal(r.status, "paid");
  assert.ok(r.decision.reason_codes.includes("spend_ledger_busy"));
});

test("spend_ledger_unreadable: paymentState is may_have_paid and previousPayment is null", async () => {
  const dir = freshDir("slp-unreadable-");
  const ledger = createTestSpendLedger(dir, 5, { rulesEnforced: true });
  writeFileSync(join(dir, "ledger-v1.json"), "{not-valid-json", { mode: 0o600 });
  const signs = [];
  const { fetch } = payFetch({});
  resetPaymentGuardForTests();
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount(signs),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: "ledger-unreadable",
    rpcUrl: RPC_TEST,
  });
  assert.equal(r.signed, false);
  assert.equal(signs.length, 0);
  assert.equal(r.paymentState, "may_have_paid");
  assert.equal(r.previousPayment, null);
  assert.ok(r.decision.reason_codes.includes("spend_ledger_unreadable"));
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