import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createFileSpendLedger, LOCK_BASENAME, LOCK_RECLAIM_BASENAME, LEDGER_BASENAME } from "../dist/file-spend-ledger.js";

const worker = fileURLToPath(new URL("./spend-ledger-multiprocess-worker.mjs", import.meta.url));
const tmpDirs = [];
test.after(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function tempDir() {
  const d = mkdtempSync(join(tmpdir(), "vet402-spend-ledger-"));
  tmpDirs.push(d);
  return d;
}

function rulesFile(dir, rules) {
  const p = join(dir, "spend-rules.json");
  writeFileSync(p, JSON.stringify({ version: 1, rules }), { mode: 0o600 });
  return p;
}

const PAY_TO = `0x${"bb".repeat(20)}`;
const PAYER = `0x${"aa".repeat(20)}`;

function reserve(over = {}) {
  return {
    nowMs: Date.now(),
    amountMicros: "60000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER,
    payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    host: "api.example.com",
    resourceId: "r1",
    requestKey: `req-${Math.random().toString(16).slice(2)}`,
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "test",
    intent: {
      payTo: PAY_TO,
      host: "api.example.com",
      resourceId: "r1",
      amountUsd: 0.06,
      recommendation: "ALLOW",
      deliveryRate: 0.99,
    },
    ...over,
  };
}

test("empty ledger file is unreadable and untouched", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  writeFileSync(ledgerPath, "", { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unreadable");
  assert.equal(readFileSync(ledgerPath, "utf8"), "");
});

test("corrupt ledger bytes stay unchanged when rules are enforced", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  const bad = "{ not-json";
  writeFileSync(ledgerPath, bad, { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unreadable");
  assert.equal(readFileSync(ledgerPath, "utf8"), bad);
});

test("version 2 ledger is unreadable and file is untouched", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  const body = JSON.stringify({ version: 2, rulesSeen: false, rows: [] });
  writeFileSync(ledgerPath, body, { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(readFileSync(ledgerPath, "utf8"), body);
});

test("live lock holder causes spend_ledger_busy with short wait", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  writeFileSync(ledgerPath, JSON.stringify({ version: 1, rulesSeen: true, rows: [] }), { mode: 0o600 });
  const lockPath = join(dir, LOCK_BASENAME);
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, hostname: "vet402-test-host", token: "t" }), { mode: 0o600 });
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    hostname: "vet402-test-host",
    testing: { lockWaitMs: 80, holdLockMs: 200 },
  });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");
});

test("reclaim marker or wrong hostname returns busy with file hints", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  writeFileSync(join(dir, LOCK_RECLAIM_BASENAME), "{}", { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true, testing: { lockWaitMs: 50 } });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");

  const dir2 = tempDir();
  const rules2 = rulesFile(dir2, { maxPerDayUsd: 10 });
  writeFileSync(
    join(dir2, LOCK_BASENAME),
    JSON.stringify({ pid: 999_999, hostname: "other-host", token: "x" }),
    { mode: 0o600 },
  );
  const ledger2 = createFileSpendLedger({ dir: dir2, rulesPath: rules2, rulesEnforced: true, hostname: "local-host" });
  const r2 = await ledger2.reservePayment(reserve());
  assert.equal(r2.ok, false);
  assert.equal(r2.refusal.code, "spend_ledger_busy");
});

test("rules re-read picks up a lowered maxPerDayUsd", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 1 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const first = await ledger.reservePayment(reserve({ amountMicros: "500000", intent: { payTo: PAY_TO, host: "api.example.com", resourceId: "r1", amountUsd: 0.5, recommendation: "ALLOW", deliveryRate: 1 } }));
  assert.equal(first.ok, true);
  writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.1 } }), { mode: 0o600 });
  const second = await ledger.reservePayment(reserve());
  assert.equal(second.ok, false);
  assert.equal(second.refusal.code, "spend_rule_refused");
});

test("unwritable spend directory returns spend_ledger_unwritable without truncating ledger", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  const good = JSON.stringify({ version: 1, rulesSeen: false, rows: [] });
  writeFileSync(ledgerPath, good, { mode: 0o600 });
  chmodSync(dir, 0o500);
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unwritable");
  assert.equal(readFileSync(ledgerPath, "utf8"), good);
  chmodSync(dir, 0o700);
});

test("8 processes × 20 reserves yield 160 distinct rows", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 1000 });
  const envBase = { ...process.env, VET402_SPEND_DIR: dir, VET402_SPEND_RULES_PATH: rulesPath, VET402_SPEND_RULES_ENFORCED: "1", VET402_SPEND_COUNT: "20", VET402_SPEND_WORKER_MODE: "reserve_batch" };
  const runs = await Promise.all(
    Array.from({ length: 8 }, () =>
      new Promise((resolve, reject) => {
        const c = spawn(process.execPath, [worker], { env: envBase, encoding: "utf8" });
        let out = "";
        c.stdout.on("data", (chunk) => {
          out += chunk;
        });
        c.on("error", reject);
        c.on("exit", (code) => resolve({ code, out, stderr: "" }));
      }),
    ),
  );
  for (const c of runs) {
    assert.equal(c.code, 0);
    assert.equal(c.out.trim(), "20");
  }
  const parsed = JSON.parse(readFileSync(join(dir, LEDGER_BASENAME), "utf8"));
  assert.equal(parsed.rows.length, 160);
  const ids = new Set(parsed.rows.map((r) => r.id));
  assert.equal(ids.size, 160);
});

test("two-process race: $0.10 daily cap and $0.06 each leaves one winner per round", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 0.1 });
  let wins = 0;
  for (let round = 0; round < 50; round += 1) {
    writeFileSync(
      join(dir, LEDGER_BASENAME),
      JSON.stringify({ version: 1, rulesSeen: true, rows: [] }),
      { mode: 0o600 },
    );
    rmSync(join(dir, "ledger.lock"), { force: true });
    const env = {
      ...process.env,
      VET402_SPEND_DIR: dir,
      VET402_SPEND_RULES_PATH: rulesPath,
      VET402_SPEND_RULES_ENFORCED: "1",
      VET402_SPEND_WORKER_MODE: "race_two",
      VET402_SPEND_ROUND: String(round),
    };
    const runSlot = (slot) =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [worker], { env: { ...env, VET402_SPEND_SLOT: slot }, encoding: "utf8" });
        let out = "";
        c.stdout.on("data", (chunk) => {
          out += chunk;
        });
        c.on("exit", (code) => resolve({ code, out }));
      });
    const [a, b] = await Promise.all([runSlot("a"), runSlot("b")]);
    assert.equal(a.code, 0);
    assert.equal(b.code, 0);
    wins += Number(a.out) + Number(b.out);
  }
  assert.equal(wins, 50);
});

test("SIGKILL with lock: two reclaimers serialize via reclaim gate", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const gate = join(dir, "reclaim-continue");
  const env = {
    ...process.env,
    VET402_SPEND_DIR: dir,
    VET402_SPEND_RULES_PATH: rulesPath,
    VET402_SPEND_RULES_ENFORCED: "1",
    VET402_SPEND_WORKER_MODE: "hold_lock",
    VET402_SPEND_HOLD_LOCK_MS: "5000",
    VET402_SPEND_LOCK_WAIT_MS: "8000",
    VET402_SPEND_RECLAIM_CONTINUE: gate,
  };
  const holder = spawn(process.execPath, [worker], { env, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  holder.kill("SIGKILL");
  await new Promise((r) => {
    holder.on("exit", r);
  });
  const waitReclaim = () =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [worker], {
        env: { ...env, VET402_SPEND_WORKER_MODE: "reclaim_wait" },
        encoding: "utf8",
      });
      let out = "";
      c.stdout.on("data", (chunk) => {
        out += chunk;
      });
      c.on("exit", (code) => resolve({ code, out }));
    });
  const w1p = waitReclaim();
  const w2p = waitReclaim();
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(gate, "go");
  const [w1, w2] = await Promise.all([w1p, w2p]);
  assert.equal(w1.code, 0);
  assert.equal(w2.code, 0);
  assert.equal(w1.out.trim(), "1");
  assert.equal(w2.out.trim(), "1");
});