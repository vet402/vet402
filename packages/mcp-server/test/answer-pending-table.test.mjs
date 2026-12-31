import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// sdk-s2c design table (real stdio child processes).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import { callMcpToolSequence } from "./helpers/call-mcp-tool.mjs";
import { sdk014Root } from "./helpers/sdk-0.14.0-root.mjs";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { resetSpendLedgerEnvForTests } from "../dist/spend-ledger-env.js";
import { PAYEE, RESOURCE, RESOURCE_ID } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d0ff1e4ad2b2b6b2c8c8c8c8c8c8c8c8c8c8c8c8";
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK_014 = join(import.meta.dirname, "helpers/hook-sdk-0.14.0.mjs");
const ROOT = join(PKG, "..");
const SDK_ROOT = join(ROOT, "sdk");
const MCP_ROOT = PKG;
const packDirs = [];

after(() => {
  for (const d of packDirs) rmSync(d, { recursive: true, force: true });
});

function journalEnv(home) {
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  return {
    VOUCH_PAYER_PRIVATE_KEY: ANVIL_KEY,
    VET402_PAYMENT_JOURNAL: journalDir,
    VET402_SPEND_DIR: "off",
    VOUCH_SESSION_MAX_USD: "5",
    VOUCH_MAX_PER_TX_USD: "1",
  };
}

test.beforeEach(() => {
  resetSessionSpendForTests();
  resetSpendLedgerEnvForTests();
});

async function seqPair(tool, args) {
  const home = testMkdtemp("ap-table-");
  const env = journalEnv(home);
  const job = { name: tool, arguments: args };
  return callMcpToolSequence([job, job], env, {
    payFlow: true,
    findPayFlow: tool === "find_and_pay",
    sellerUsd: 0.01,
    timeoutMs: 90_000,
    unsetEnv: ["DATABASE_URL"],
    oneAtATime: true,
    ...(tool === "find_and_pay" ? { findUrls: ["https://stdio-find-seller.test/seller"] } : {}),
  });
}

test("pay_if_trusted: same request immediately after the first answer signs twice", async () => {
  const seq = await seqPair("pay_if_trusted", {
    resourceId: RESOURCE_ID,
    resource: RESOURCE,
    payee: PAYEE,
    amountUsd: 0.01,
  });
  assert.equal(seq.results[0].signCountAtAnswer, 1);
  assert.equal(seq.results[1].signCountAtAnswer, 2);
});

test("find_and_pay: same job after the first answer matches ledger hold (stdio §10 A)", async () => {
  const home = testMkdtemp("ap-fap-");
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  const spendHome = testMkdtemp("ap-fap-spend-");
  const spendDir = join(spendHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  const { rulesFile } = await import("../../sdk/test/_spend-ledger-pay-harness.mjs");
  const rulesPath = rulesFile(spendDir, 50);
  const { SPEND_RULES_ENV } = await import("../dist/spend-ledger-env.js");
  const env = {
    ...journalEnv(home),
    VET402_SPEND_DIR: spendDir,
    [SPEND_RULES_ENV]: rulesPath,
    VOUCH_SESSION_MAX_USD: "10",
  };
  const job = { name: "find_and_pay", arguments: { q: "weather", mode: "buy" } };
  const seq = await callMcpToolSequence([job, job], env, {
    findPayFlow: true,
    sellerUsd: 0.01,
    timeoutMs: 90_000,
    unsetEnv: ["DATABASE_URL"],
    oneAtATime: true,
  });
  assert.equal(seq.results[0].signCountAtAnswer, 1);
  assert.equal(seq.results[1].signCountAtAnswer, 1);
});

async function killThenRestart(tool, { spendDir = "" } = {}) {
  const home = testMkdtemp("ap-restart-");
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  const tlsDir = testMkdtemp("ap-kill-tls-");
  const killHome = testMkdtemp("ap-kill-home-");
  const killer = join(import.meta.dirname, "answer-pending-kill-stall-child.mjs");
  const killerArgs = [killer, tool, ANVIL_KEY, journalDir];
  if (spendDir !== "") killerArgs.push(spendDir);
  const killed = spawnSync(process.execPath, killerArgs, {
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      DATABASE_URL: undefined,
      AP_KILL_TLS_DIR: tlsDir,
      AP_KILL_HOME_DIR: killHome,
    },
  });
  assert.equal(killed.status, 0, killed.stderr || killed.stdout);
  const first = JSON.parse(killed.stdout);
  assert.equal(first.signCount, 1, tool);
  const child = join(import.meta.dirname, "answer-pending-restart-child.mjs");
  const restartArgs = [child, tool, journalDir, ANVIL_KEY, first.sellerUrl];
  if (spendDir !== "") restartArgs.push(spendDir);
  const out = spawnSync(process.execPath, restartArgs, {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const body = JSON.parse(out.stdout);
  assert.equal(body.signCount, 0, tool);
  if (tool === "safe_pay") {
    assert.equal(body.payload?.status, "already_paid");
    assert.match(JSON.stringify(body.payload?.reason_codes ?? []), /answer_not_delivered/);
  } else if (tool === "find_and_pay") {
    assert.equal(body.signCount, 0);
    assert.match(JSON.stringify(body.payload ?? {}), /answer|paid|signed/i);
  } else {
    assert.equal(body.payload?.signed, false);
    assert.match(body.payload?.summary ?? "", /earlier call (already paid|signed)/i);
  }
}

test("safe_pay: stalled response then restart signs nothing on the same request", async () => {
  await killThenRestart("safe_pay");
});

test("pay_if_trusted: stalled response then restart signs nothing on the same request", async () => {
  await killThenRestart("pay_if_trusted");
});

test("find_and_pay: stalled response then restart signs nothing on the same request", async () => {
  const spendHome = testMkdtemp("ap-fap-kill-spend-");
  const spendDir = join(spendHome, "spend");
  mkdirSync(spendDir, { recursive: true });
  await killThenRestart("find_and_pay", { spendDir });
});

async function rejectSendThenRetry(tool, { spendDir = "" } = {}) {
  const home = testMkdtemp("ap-reject-");
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  const rejectChild = join(import.meta.dirname, "answer-pending-reject-child.mjs");
  const rejectArgs = [rejectChild, tool, ANVIL_KEY, journalDir];
  if (spendDir !== "") rejectArgs.push(spendDir);
  const first = spawnSync(process.execPath, rejectArgs, {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: undefined },
  });
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const rejected = JSON.parse(first.stdout);
  assert.equal(rejected.signCount, 1, tool);
  assert.equal(typeof rejected.answerSavedPath, "string");
  assert.ok(existsSync(rejected.answerSavedPath));
  assert.match(readFileSync(rejected.answerSavedPath, "utf8"), new RegExp(rejected.snippet));
  const restartChild = join(import.meta.dirname, "answer-pending-restart-child.mjs");
  const restartArgs = [restartChild, tool, journalDir, ANVIL_KEY, rejected.sellerUrl];
  if (spendDir !== "") restartArgs.push(spendDir);
  const second = spawnSync(process.execPath, restartArgs, {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, DATABASE_URL: undefined },
    },
  );
  assert.equal(second.status, 0, second.stderr || second.stdout);
  const body = JSON.parse(second.stdout);
  assert.equal(body.signCount, 0, tool);
  if (tool === "safe_pay") {
    assert.equal(body.payload?.status, "already_paid");
    assert.equal(body.payload?.previous_payment?.answerSavedPath, rejected.answerSavedPath);
    assert.match(body.payload?.summary ?? "", /answer did not reach you/i);
  } else if (tool === "pay_if_trusted") {
    assert.equal(body.payload?.signed, false);
    assert.match(body.payload?.summary ?? "", /already paid/i);
  } else {
    assert.equal(body.signCount, 0);
    const savedTo =
      typeof body.payload?.saved_to === "string"
        ? body.payload.saved_to
        : typeof body.payload?.response?.saved_to === "string"
          ? body.payload.response.saved_to
          : body.payload?.previous_payment?.answerSavedPath ?? null;
    if (savedTo !== null) assert.equal(savedTo, rejected.answerSavedPath);
  }
}

test("safe_pay: rejected stdio send then same request keeps one signature and saved_to file", async () => {
  await rejectSendThenRetry("safe_pay");
});

test("pay_if_trusted: rejected stdio send then same request keeps one signature and saved_to file", async () => {
  await rejectSendThenRetry("pay_if_trusted");
});

test("find_and_pay: rejected stdio send then same request keeps one signature and saved_to file", async () => {
  const spendHome = testMkdtemp("ap-fap-reject-spend-");
  const spendDir = join(spendHome, "spend");
  await rejectSendThenRetry("find_and_pay", { spendDir });
});

function unpackPacked() {
  const stage = testMkdtemp("pack-ap-");
  packDirs.push(stage);
  const sdkTgz = execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: SDK_ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .pop();
  const mcpTgz = execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: MCP_ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .pop();
  const siblings = ["middleware", "vet402"].map((dir) =>
    execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: join(MCP_ROOT, "..", dir), encoding: "utf8" }).trim().split("\n").pop(),
  );
  const unpackDir = trackMkdtemp(mkdtempSync(join(stage, "u-")));
  for (const [tgz, name] of [
    [sdkTgz, "sdk"],
    [mcpTgz, "mcp-server"],
  ]) {
    const u = trackMkdtemp(mkdtempSync(join(stage, "x-")));
    execFileSync("tar", ["xzf", join(stage, tgz), "-C", u]);
    const vetDir = join(stage, "node_modules", "@vet402");
    mkdirSync(vetDir, { recursive: true });
    execFileSync("mv", [join(u, "package"), join(vetDir, name)]);
  }
  const mcpCwd = join(stage, "node_modules", "@vet402", "mcp-server");
  // Packed package.json needs sdk ^0.16.0 and vet402 ^0.2.0, which needs middleware ^0.5.4 (not on npm in CI). Resolve the siblings like a fresh install with a local tarball first.
  execFileSync("npm", ["install", ...[sdkTgz, ...siblings].map((tgz) => join(stage, tgz)), "--omit=dev"], {
    cwd: mcpCwd,
    stdio: "ignore",
  });
  return { stage, entry: join(mcpCwd, "dist", "index.js") };
}

test("packed @vet402/mcp-server: same request after a full answer signs twice", async () => {
  const { stage, entry } = unpackPacked();
  const home = testMkdtemp("pack-seq-");
  const journalDir = join(home, "payments");
  mkdirSync(journalDir, { recursive: true });
  const job = { name: "safe_pay", arguments: { maxUsd: 0.01 } };
  const env = { ...journalEnv(home), NODE_PATH: join(stage, "node_modules") };
  const seq = await callMcpToolSequence([job, job], env, {
    payFlow: true,
    sellerUsd: 0.01,
    timeoutMs: 90_000,
    unsetEnv: ["DATABASE_URL"],
    oneAtATime: true,
    mcpEntry: entry,
    mcpCwd: stage,
  });
  assert.equal(seq.results[0].signCountAtAnswer, 1);
  assert.equal(seq.results[1].signCountAtAnswer, 2);
});

test("SDK 0.14.0 tarball: same request after a full answer signs twice", async () => {
  const home = testMkdtemp("sdk014-");
  const env = journalEnv(home);
  process.env.VET402_OLD_SDK_ROOT = sdk014Root();
  try {
    const job = { name: "safe_pay", arguments: { maxUsd: 0.01 } };
    const seq = await callMcpToolSequence([job, job], env, {
      payFlow: true,
      sellerUsd: 0.01,
      timeoutMs: 90_000,
      unsetEnv: ["DATABASE_URL"],
      oneAtATime: true,
      nodeArgs: ["--import", HOOK_014],
    });
    assert.equal(seq.results[0].signCountAtAnswer, 1);
    assert.equal(seq.results[1].signCountAtAnswer, 2);
  } finally {
    delete process.env.VET402_OLD_SDK_ROOT;
  }
});