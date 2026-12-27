import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createFileSpendLedger, LOCK_BASENAME, LOCK_RECLAIM_BASENAME, LEDGER_BASENAME, INITIALIZED_MARKER } from "../dist/file-spend-ledger.js";
import { waitForLockFile } from "./_lock-held.mjs";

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

function rk(label) {
  return createHash("sha256").update(String(label)).digest("hex");
}

function mkfifo(path, mode = 0o600) {
  execFileSync("mkfifo", ["-m", mode.toString(8), path]);
}

function rulesFile(dir, rules) {
  const p = join(dir, "spend-rules.json");
  writeFileSync(p, JSON.stringify({ version: 1, rules }), { mode: 0o600 });
  return p;
}

const PAY_TO = `0x${"bb".repeat(20)}`;
const PAYER = `0x${"aa".repeat(20)}`;
const SHARED_REQUEST_KEY = rk("shared-reclaim");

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
    requestKey: rk(`req-${Math.random()}`),
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "test",
    intent: {
      payTo: PAY_TO,
      host: "api.example.com",
      resourceId: "r1",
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
  assert.equal(r.refusal.code, "spend_ledger_unreadable");
  assert.equal(readFileSync(ledgerPath, "utf8"), body);
});

test("child holds lock live: busy and lock token unchanged (not stolen on timeout)", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const settings = {
    dir,
    rulesPath,
    rulesEnforced: "1",
    mode: "hold_lock",
    holdLockMs: "2000",
    requestKey: SHARED_REQUEST_KEY,
  };
  const holder = spawn(process.execPath, [worker, JSON.stringify(settings)], { stdio: "ignore" });
  const lockPath = join(dir, LOCK_BASENAME);
  await waitForLockFile(lockPath);
  const before = readFileSync(lockPath, "utf8");
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: { lockWaitMs: 120 },
  });
  const r = await ledger.reservePayment(reserve({ requestKey: rk("other") }));
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");
  assert.ok(r.refusal.busyFiles?.includes(lockPath));
  assert.equal(readFileSync(lockPath, "utf8"), before);
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.on("exit", resolve));
});

test("unparseable lock returns spend_ledger_busy with ledger.lock path", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  writeFileSync(join(dir, LEDGER_BASENAME), JSON.stringify({ version: 1, rulesSeen: true, rows: [] }), { mode: 0o600 });
  const lockPath = join(dir, LOCK_BASENAME);
  writeFileSync(lockPath, "{ ", { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true, testing: { lockWaitMs: 50 } });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");
  assert.ok(r.refusal.busyFiles?.includes(lockPath));
  assert.equal(readFileSync(lockPath, "utf8"), "{ ");
});

test("reclaim marker or wrong hostname returns busy with file hints", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const reclaimPath = join(dir, LOCK_RECLAIM_BASENAME);
  writeFileSync(reclaimPath, "{}", { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true, testing: { lockWaitMs: 50 } });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");
  assert.ok(r.refusal.busyFiles?.includes(reclaimPath));

  const dir2 = tempDir();
  const rules2 = rulesFile(dir2, { maxPerDayUsd: 10 });
  const lockPath = join(dir2, LOCK_BASENAME);
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999_999, hostname: "other-host", token: "x" }),
    { mode: 0o600 },
  );
  const ledger2 = createFileSpendLedger({ dir: dir2, rulesPath: rules2, rulesEnforced: true, hostname: "local-host" });
  const r2 = await ledger2.reservePayment(reserve());
  assert.equal(r2.ok, false);
  assert.equal(r2.refusal.code, "spend_ledger_busy");
  assert.deepEqual(r2.refusal.busyFiles, [lockPath]);
});

test("initialized marker access failure does not create empty ledger", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const marker = join(dir, INITIALIZED_MARKER);
  symlinkSync(marker, marker);
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unreadable");
  assert.throws(() => readFileSync(join(dir, LEDGER_BASENAME)), { code: "ENOENT" });
});

test("rules re-read picks up a lowered maxPerDayUsd", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 1 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const first = await ledger.reservePayment(reserve({ amountMicros: "500000" }));
  assert.equal(first.ok, true);
  writeFileSync(rulesPath, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 0.1 } }), { mode: 0o600 });
  const second = await ledger.reservePayment(reserve());
  assert.equal(second.ok, false);
  assert.equal(second.refusal.code, "spend_rule_refused");
});

test("reclaim re-confirm after pause refuses to delete a live replacement lock", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  writeFileSync(
    join(dir, LEDGER_BASENAME),
    JSON.stringify({ version: 1, rulesSeen: true, rows: [] }),
    { mode: 0o600 },
  );
  const lockPath = join(dir, LOCK_BASENAME);
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999_999, hostname: hostname(), token: "dead-token" }),
    { mode: 0o600 },
  );
  const holder = spawn(process.execPath, ["-e", "setInterval(()=>{},1e9)"], { stdio: "ignore" });
  const livePid = holder.pid;
  const liveLock = JSON.stringify({
    pid: livePid,
    hostname: hostname(),
    token: "live-opponent-token",
  });
  let reclaimAborted = false;
  let lockAfterAbort;
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: {
      lockWaitMs: 3000,
      pauseAfterReclaimConfirmMs: 50,
      replaceLockAfterReclaimConfirm: liveLock,
      onReclaimAborted: () => {
        reclaimAborted = true;
        lockAfterAbort = JSON.parse(readFileSync(lockPath, "utf8"));
        try {
          process.kill(livePid, "SIGKILL");
        } catch {
          // holder already exited
        }
      },
    },
  });
  try {
    const r = await ledger.reservePayment(reserve());
    assert.equal(reclaimAborted, true);
    assert.equal(r.ok, true);
    assert.ok(lockAfterAbort);
    assert.equal(lockAfterAbort.token, "live-opponent-token");
    assert.equal(lockAfterAbort.pid, livePid);
    if (existsSync(lockPath)) {
      const remaining = JSON.parse(readFileSync(lockPath, "utf8"));
      assert.equal(remaining.token, "live-opponent-token");
      assert.equal(remaining.pid, livePid);
    }
  } finally {
    try {
      process.kill(livePid, "SIGKILL");
    } catch {
      // holder already exited
    }
  }
});

test("init marker failure after rename still returns rowId; finishPayment releases cap", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 0.1 });
  const requestKey = SHARED_REQUEST_KEY;
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: { failInitMarkerWithCode: "EIO" },
  });
  const first = await ledger.reservePayment(reserve({ requestKey, amountMicros: "60000" }));
  assert.equal(first.ok, true);
  assert.ok(typeof first.rowId === "string");
  const onDisk = JSON.parse(readFileSync(join(dir, LEDGER_BASENAME), "utf8"));
  assert.equal(onDisk.rows.length, 1);
  assert.equal(onDisk.rows[0].state, "reserved");
  const blocked = await ledger.reservePayment(reserve({ requestKey: rk("other-key"), amountMicros: "60000" }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.refusal.code, "spend_rule_refused");
  const released = await ledger.finishPayment({ nowMs: Date.now(), rowId: first.rowId, outcome: "released" });
  assert.equal(released.ok, true);
  const retry = await ledger.reservePayment(reserve({ requestKey, amountMicros: "60000" }));
  assert.equal(retry.ok, true);
});

test("dir fsync failure after rename still returns rowId; finishPayment releases cap", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 0.1 });
  const requestKey = SHARED_REQUEST_KEY;
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: { failDirFsyncWithCode: "EIO" },
  });
  const first = await ledger.reservePayment(reserve({ requestKey, amountMicros: "60000" }));
  assert.equal(first.ok, true);
  assert.ok(typeof first.rowId === "string");
  const onDisk = JSON.parse(readFileSync(join(dir, LEDGER_BASENAME), "utf8"));
  assert.equal(onDisk.rows.length, 1);
  assert.equal(onDisk.rows[0].state, "reserved");
  const blocked = await ledger.reservePayment(reserve({ requestKey: rk("other-key"), amountMicros: "60000" }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.refusal.code, "spend_rule_refused");
  const released = await ledger.finishPayment({ nowMs: Date.now(), rowId: first.rowId, outcome: "released" });
  assert.equal(released.ok, true);
  const retry = await ledger.reservePayment(reserve({ requestKey, amountMicros: "60000" }));
  assert.equal(retry.ok, true);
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

for (const [step, method, nextHolder] of [
  ["the file type check", "lstatSync", false],
  ["the read", "readFileSync", false],
  ["the read, and another live process takes the lock", "readFileSync", true],
]) {
  test(`lock released between the exists check and ${step}: waits and reserves, no busy refusal`, async () => {
    const dir = tempDir();
    const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
    const lockPath = join(dir, LOCK_BASENAME);
    const lock = (token) => JSON.stringify({ pid: process.pid, hostname: hostname(), token });
    writeFileSync(lockPath, lock("first-holder"), { mode: 0o600 });
    const fs = createRequire(import.meta.url)("node:fs");
    const original = fs[method];
    let released = 0;
    fs[method] = function (path, ...rest) {
      if (path !== lockPath || released > 0) return original.call(this, path, ...rest);
      released += 1;
      fs.unlinkSync(lockPath);
      try {
        return original.call(this, path, ...rest);
      } finally {
        if (nextHolder) {
          fs.writeFileSync(lockPath, lock("next-holder"), { mode: 0o600 });
          setTimeout(() => rmSync(lockPath, { force: true }), 100);
        }
      }
    };
    syncBuiltinESMExports();
    try {
      const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
      const r = await ledger.reservePayment(reserve());
      assert.equal(released, 1);
      assert.equal(r.ok, true, r.ok ? "" : r.refusal.code);
    } finally {
      fs[method] = original;
      syncBuiltinESMExports();
    }
    assert.equal(JSON.parse(readFileSync(join(dir, LEDGER_BASENAME), "utf8")).rows.length, 1);
    assert.equal(existsSync(lockPath), false);
  });
}

test("8 processes × 20 reserves yield 160 distinct rows", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 1000 });
  const settings = { dir, rulesPath, rulesEnforced: "1", count: "20", mode: "reserve_batch" };
  const runs = await Promise.all(
    Array.from({ length: 8 }, () =>
      new Promise((resolve, reject) => {
        const c = spawn(process.execPath, [worker, JSON.stringify(settings)], { encoding: "utf8" });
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
    const settings = {
      dir,
      rulesPath,
      rulesEnforced: "1",
      mode: "race_two",
      round: String(round),
    };
    const runSlot = (slot) =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [worker, JSON.stringify({ ...settings, slot })], { encoding: "utf8" });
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

test("SIGKILL with lock: two reclaimers serialize; only one reserve with shared requestKey", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const gate = join(dir, "reclaim-continue");
  const lockPath = join(dir, LOCK_BASENAME);
  const reclaimPath = join(dir, LOCK_RECLAIM_BASENAME);
  const settings = {
    dir,
    rulesPath,
    rulesEnforced: "1",
    mode: "hold_lock",
    holdLockMs: "5000",
    lockWaitMs: "8000",
    reclaimContinueFile: gate,
    pauseAfterReclaimConfirmMs: "4000",
    requestKey: SHARED_REQUEST_KEY,
  };
  const holder = spawn(process.execPath, [worker, JSON.stringify(settings)], { stdio: "ignore" });
  await waitForLockFile(lockPath);
  holder.kill("SIGKILL");
  await new Promise((r) => {
    holder.on("exit", r);
  });
  const deadLock = JSON.parse(readFileSync(lockPath, "utf8"));
  const waitReclaim = () =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [worker, JSON.stringify({ ...settings, mode: "reclaim_wait" })], {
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
  await waitForLockFile(reclaimPath);
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(existsSync(reclaimPath));
  const pausedLock = JSON.parse(readFileSync(lockPath, "utf8"));
  assert.equal(pausedLock.token, deadLock.token);
  const oppHolder = spawn(process.execPath, ["-e", "setInterval(()=>{},1e9)"], { stdio: "ignore" });
  const liveLock = JSON.stringify({
    pid: oppHolder.pid,
    hostname: hostname(),
    token: "live-during-pause",
  });
  writeFileSync(lockPath, liveLock, { mode: 0o600 });
  assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).token, "live-during-pause");
  writeFileSync(lockPath, JSON.stringify(pausedLock), { mode: 0o600 });
  oppHolder.kill("SIGKILL");
  await new Promise((resolve) => {
    oppHolder.on("exit", resolve);
  });
  writeFileSync(gate, "go");
  const [w1, w2] = await Promise.all([w1p, w2p]);
  assert.equal(w1.code, 0);
  assert.equal(w2.code, 0);
  assert.equal(Number(w1.out) + Number(w2.out), 1);
});

test("FIFO lock path returns spend_ledger_busy without hanging", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const lockPath = join(dir, LOCK_BASENAME);
  mkfifo(lockPath);
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true, testing: { lockWaitMs: 300 } });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_busy");
  assert.ok(r.refusal.busyFiles?.includes(lockPath));
});

test("FIFO ledger file is unreadable without hanging", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledgerPath = join(dir, LEDGER_BASENAME);
  mkfifo(ledgerPath);
  writeFileSync(join(dir, INITIALIZED_MARKER), `${Date.now()}\n`, { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unreadable");
});

test("lock tmp ENOSPC returns spend_ledger_unwritable", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: { failLockTmpWriteWithCode: "ENOSPC" },
  });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_ledger_unwritable");
});

test("lock tmp unlink failure after link still acquires lock", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledger = createFileSpendLedger({
    dir,
    rulesPath,
    rulesEnforced: true,
    testing: { failLockTmpUnlink: true },
  });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, true);
});

test("optional rules path without file allows pay when rulesSeen is false", async () => {
  const dir = tempDir();
  const rulesPath = join(dir, "optional-rules.json");
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: false });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, true);
});

test("rulesSeen with deleted rules file returns spend_rules_missing", async () => {
  const dir = tempDir();
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  writeFileSync(join(dir, LEDGER_BASENAME), JSON.stringify({ version: 1, rulesSeen: true, rows: [] }), { mode: 0o600 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  rmSync(rulesPath);
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_rules_missing");
});

test("world-writable spend directory is chmod 0700 before use", async () => {
  const dir = tempDir();
  chmodSync(dir, 0o777);
  const rulesPath = rulesFile(dir, { maxPerDayUsd: 10 });
  const ledger = createFileSpendLedger({ dir, rulesPath, rulesEnforced: true });
  const r = await ledger.reservePayment(reserve());
  assert.equal(r.ok, true);
  const { statSync } = await import("node:fs");
  assert.equal(statSync(dir).mode & 0o022, 0);
});