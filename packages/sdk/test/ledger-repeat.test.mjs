// allowRepeatPayment and payments that settle while another call is still running.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { payOrRefuse, safePay } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { reservePaymentOnLedger, spendLedgerCallStart } from "../dist/spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { earlierPaymentWorld, tempFolder, URL_A } from "./_earlier-payment-world.mjs";
import { stores } from "./_cross-network.mjs";

const NOW = Date.parse("2026-12-31T03:00:00.000Z");
const PAY_TO = `0x${"11".repeat(20)}`;
const PAYER = `0x${"aa".repeat(20)}`;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function rk(label) {
  return createHash("sha256").update(String(label)).digest("hex");
}

function ruleIntent() {
  return {
    payTo: PAY_TO,
    host: "seller.test",
    resourceId: "d".repeat(64),
    recommendation: "ALLOW",
    deliveryRate: 1,
  };
}

function reserveBase(over = {}) {
  return {
    nowMs: NOW,
    amountMicros: "10000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER,
    payTo: PAY_TO,
    asset: USDC,
    host: "seller.test",
    resourceId: "d".repeat(64),
    requestKey: rk("ledger-repeat-req"),
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "test",
    intent: ruleIntent(),
    rules: null,
    rulesEnforced: false,
    ...over,
  };
}

function settledRow(id, requestKey, over = {}) {
  return {
    id,
    state: "settled",
    kind: "payment",
    at: NOW - 60_000,
    updatedAt: NOW,
    amountMicros: "10000",
    network: "eip155:8453",
    testnet: false,
    payer: PAYER,
    payTo: PAY_TO,
    asset: USDC,
    host: "seller.test",
    resourceId: "d".repeat(64),
    requestKey,
    named: false,
    jobKeys: [],
    evm: { nonce: `0x${"a".repeat(64)}`, validAfter: "0", validBefore: "9999999999" },
    svm: null,
    txHash: `0x${"b".repeat(64)}`,
    delivered: true,
    tool: "test",
    ...over,
  };
}

function ledgerWithRows(rows) {
  return { version: 1, rulesSeen: false, rows };
}

function reserveOnFile(dir, input) {
  const ledger = createFileSpendLedger({ dir, rulesPath: null });
  return ledger.reservePayment(input);
}

test("A: settled before call start passes with allowRepeatPayment", async () => {
  const { spend } = stores();
  const requestKey = rk("A");
  const rowId = "11111111-1111-4111-8111-111111111111";
  writeFileSync(join(spend, "ledger-v1.json"), JSON.stringify(ledgerWithRows([settledRow(rowId, requestKey, { updatedAt: NOW - 10_000 })])), { mode: 0o600 });
  writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
  const callStart = { atMs: NOW, finishedIds: [rowId] };
  const r = await reserveOnFile(spend, { ...reserveBase({ requestKey }), allowRepeatPayment: true, callStart });
  assert.equal(r.ok, true);
});

test("B: settled during call blocks with allowRepeatPayment", async () => {
  const { spend } = stores();
  const requestKey = rk("B");
  const rowId = "22222222-2222-4222-8222-222222222222";
  writeFileSync(join(spend, "ledger-v1.json"), JSON.stringify(ledgerWithRows([settledRow(rowId, requestKey)])), { mode: 0o600 });
  writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
  const callStart = { atMs: NOW - 1, finishedIds: [] };
  const r = await reserveOnFile(spend, { ...reserveBase({ requestKey }), allowRepeatPayment: true, callStart });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "previous_payment_settled");
});

test("C: repeatOfRowId allows the row that settled during call", async () => {
  const { spend } = stores();
  const requestKey = rk("C");
  const rowId = "33333333-3333-4333-8333-333333333333";
  writeFileSync(join(spend, "ledger-v1.json"), JSON.stringify(ledgerWithRows([settledRow(rowId, requestKey)])), { mode: 0o600 });
  writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
  const callStart = { atMs: NOW - 1, finishedIds: [] };
  const r = await reserveOnFile(spend, {
    ...reserveBase({ requestKey }),
    allowRepeatPayment: true,
    callStart,
    repeatOfRowId: rowId,
  });
  assert.equal(r.ok, true);
});

test("D: repeatOfRowId does not skip unknown or reserved rows", async () => {
  for (const state of ["unknown", "reserved"]) {
    const { spend } = stores();
    const requestKey = rk(`D-${state}`);
    const rowId = "44444444-4444-4444-8444-444444444444";
    const row = settledRow(rowId, requestKey, { state, updatedAt: NOW - 500 });
    writeFileSync(join(spend, "ledger-v1.json"), JSON.stringify(ledgerWithRows([row])), { mode: 0o600 });
    writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
    const r = await reserveOnFile(spend, {
      ...reserveBase({ requestKey }),
      allowRepeatPayment: true,
      callStart: { atMs: NOW, finishedIds: [] },
      repeatOfRowId: rowId,
    });
    assert.equal(r.ok, false, state);
    assert.equal(r.refusal.code, "previous_payment_pending", state);
  }
});

test("E: repeatOfRowId skips one settled row but not another that settled during call", async () => {
  const { spend } = stores();
  const requestKey = rk("E");
  const repeatId = "55555555-5555-4555-8555-555555555555";
  const otherId = "55555555-5555-4555-8555-555555555556";
  const jobKey = rk("E-job");
  writeFileSync(
    join(spend, "ledger-v1.json"),
    JSON.stringify(
      ledgerWithRows([
        settledRow(repeatId, rk("E-other-req"), { jobKeys: [jobKey], requestKey: rk("E-other-req") }),
        settledRow(otherId, requestKey, { updatedAt: NOW }),
      ]),
    ),
    { mode: 0o600 },
  );
  writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
  const r = await reserveOnFile(spend, {
    ...reserveBase({ requestKey, jobKeys: [jobKey] }),
    allowRepeatPayment: true,
    callStart: { atMs: NOW - 1, finishedIds: [] },
    repeatOfRowId: repeatId,
  });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "previous_payment_settled");
});

test("F: without callStart, allowRepeatPayment still crosses settled rows", () => {
  const requestKey = rk("F");
  const rowId = "66666666-6666-4666-8666-666666666666";
  const ledger = ledgerWithRows([settledRow(rowId, requestKey)]);
  const r = reservePaymentOnLedger(ledger, { ...reserveBase({ requestKey }), allowRepeatPayment: true });
  assert.equal(r.ok, true);
});

test("G: repeatOfRowId without allowRepeatPayment is ignored", () => {
  const requestKey = rk("G");
  const rowId = "77777777-7777-4777-8777-777777777777";
  const ledger = ledgerWithRows([settledRow(rowId, requestKey)]);
  const r = reservePaymentOnLedger(ledger, {
    ...reserveBase({ requestKey }),
    repeatOfRowId: rowId,
    callStart: { atMs: NOW - 1, finishedIds: [] },
  });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "previous_payment_settled");
});

test("H: finishedIds null compares atMs and blocks settlement after call start", async () => {
  const { spend } = stores();
  const requestKey = rk("H");
  const rowId = "88888888-8888-4888-8888-888888888888";
  writeFileSync(join(spend, "ledger-v1.json"), JSON.stringify(ledgerWithRows([settledRow(rowId, requestKey)])), { mode: 0o600 });
  writeFileSync(join(spend, "initialized"), `${NOW}\n`, { mode: 0o600 });
  const r = await reserveOnFile(spend, {
    ...reserveBase({ requestKey }),
    allowRepeatPayment: true,
    callStart: { atMs: NOW - 1, finishedIds: null },
  });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "previous_payment_settled");
});

test("I: two processes with safePay and allowRepeatPayment sign once", { timeout: 120_000 }, async (t) => {
  const folder = tempFolder(t);
  const spend = folder.spend;
  const signal = join(folder.dir, "peer-settled");
  const child = fileURLToPath(new URL("./ledger-repeat-child.mjs", import.meta.url));
  const start = (slot) => {
    const p = spawn(process.execPath, [child, spend, folder.dir, slot], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => p.kill());
    let text = "";
    const waiting = [];
    p.stdout.on("data", (c) => {
      text += c;
      for (let at; (at = text.indexOf("\n")) >= 0; text = text.slice(at + 1)) waiting.shift()?.(JSON.parse(text.slice(0, at)));
    });
    return () => new Promise((r) => waiting.push(r));
  };
  const fast = start("fast");
  const slow = start("slow");
  await Promise.all([fast(), slow()]);
  writeFileSync(join(folder.dir, "go"), "");
  const [a, z] = await Promise.all([fast(), slow()]);
  assert.equal(a.signs + z.signs, 1, JSON.stringify({ a, z, signal: existsSync(signal) }));
});

test("J: invalid repeatOfRowId refuses without signing", async (t) => {
  const folder = tempFolder(t);
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  const ledger = createFileSpendLedger({ dir: folder.spend, rulesPath: null });
  for (const repeatOfRowId of ["", 12]) {
    resetPaymentGuardForTests();
    w.signs = 0;
    const call = payOrRefuse({
      payee: w.payee,
      resource: URL_A,
      amountUsd: 0.01,
      ...w.payer,
      fetch: w.fetch,
      spendLedger: ledger,
      allowRepeatPayment: true,
      repeatOfRowId,
      rpcUrl: null,
      chainCheckMs: 0,
      policy: { maxPerTxUsd: 1 },
    });
    await assert.rejects(call, /^Error: invalid_repeat_of_row_id/);
    assert.equal(w.signs, 0, String(repeatOfRowId));
    const direct = reservePaymentOnLedger(ledgerWithRows([]), { ...reserveBase(), allowRepeatPayment: true, repeatOfRowId });
    assert.equal(direct.ok, false, String(repeatOfRowId));
  }
});

// What counts is which payments the call saw when it started, so these start from a real ledger and not from hand-made ids.
const inFile = (dir, rows) => {
  writeFileSync(join(dir, "ledger-v1.json"), JSON.stringify(ledgerWithRows(rows)), { mode: 0o600 });
  writeFileSync(join(dir, "initialized"), `${NOW}\n`, { mode: 0o600 });
};
const today = (id, key, over) => settledRow(id, key, { at: Date.now(), updatedAt: Date.now(), ...over });
for (const [name, before, passes] of [
  ["had ended without a known result", { state: "unknown" }, true],
  ["had settled without an answer", { state: "settled", delivered: false }, true],
  ["had an answer nobody acknowledged", { state: "settled", delivered: true, answerPending: true }, true],
  ["was still reserved by a call that may be running", { state: "reserved" }, false],
]) {
  for (const hour of [0, -3_600_000]) {
    test(`K: the earlier payment ${name}, then settles${hour === 0 ? "" : ", with the clock set back an hour"}: ${passes ? "bought again" : "stopped"}`, async () => {
      const { spend } = stores();
      const key = rk("K");
      const id = "99999999-9999-4999-8999-999999999999";
      const at = Date.now();
      inFile(spend, [today(id, key, before)]);
      const callStart = await spendLedgerCallStart(createFileSpendLedger({ dir: spend, rulesPath: null }));
      inFile(spend, [today(id, key, { state: "settled", delivered: true, updatedAt: at + hour })]);
      const r = await reserveOnFile(spend, { ...reserveBase({ requestKey: key, nowMs: at + 1000 }), allowRepeatPayment: true, callStart });
      assert.equal(r.ok, passes);
      if (!passes) assert.equal(r.refusal.code, "previous_payment_settled");
    });
  }
}

test("D2: a payment that can still settle stops a repeat purchase, although its call was over at the start", async () => {
  const { spend } = stores();
  const key = rk("D2");
  const id = "44444444-4444-4444-8444-444444444445";
  inFile(spend, [today(id, key, { state: "unknown" })]);
  const callStart = await spendLedgerCallStart(createFileSpendLedger({ dir: spend, rulesPath: null }));
  assert.deepEqual(callStart.heldIds, [id]);
  const r = await reserveOnFile(spend, { ...reserveBase({ requestKey: key, nowMs: Date.now() }), allowRepeatPayment: true, callStart, repeatOfRowId: id });
  assert.equal(r.refusal?.code, "previous_payment_pending");
});

test("E2: a row that shares only a job key and settled during the call stops", async () => {
  const { spend } = stores();
  const requestKey = rk("E2");
  const jobKey = rk("E2-job");
  const repeatId = "55555555-5555-4555-8555-555555555557";
  inFile(spend, [settledRow(repeatId, requestKey), settledRow("55555555-5555-4555-8555-555555555558", rk("E2-other"), { jobKeys: [jobKey] })]);
  const r = await reserveOnFile(spend, {
    ...reserveBase({ requestKey, jobKeys: [jobKey] }),
    allowRepeatPayment: true,
    callStart: { atMs: NOW - 1, finishedIds: [] },
    repeatOfRowId: repeatId,
  });
  assert.equal(r.refusal?.code, "previous_payment_settled");
});

test("H2: finishedIds null and a payment that settled before the call passes", async () => {
  const { spend } = stores();
  const requestKey = rk("H2");
  inFile(spend, [settledRow("88888888-8888-4888-8888-888888888889", requestKey, { updatedAt: NOW - 10_000 })]);
  const r = await reserveOnFile(spend, { ...reserveBase({ requestKey }), allowRepeatPayment: true, callStart: { atMs: NOW, finishedIds: null } });
  assert.equal(r.ok, true);
});
