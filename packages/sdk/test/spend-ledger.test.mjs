import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  DAY_MS,
  ledgerRowsToSpendRecords,
  parseSpendLedgerFile,
  pruneSpendLedgerRows,
  reservePaymentOnLedger,
  finishPaymentOnLedger,
  sumLedgerMicrosInDay,
  validateSpendLedgerRow,
  emptySpendLedgerFile,
} from "../dist/spend-ledger.js";
import { evaluateSpendRules } from "../dist/spend-rules.js";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const PAY_TO = `0x${"11".repeat(20)}`;

function row(over = {}) {
  return {
    id: "id-1",
    state: "reserved",
    kind: "payment",
    at: NOW - 60_000,
    updatedAt: NOW - 60_000,
    amountMicros: "60000",
    network: "eip155:8453",
    testnet: false,
    payer: `0x${"aa".repeat(20)}`,
    payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    host: "api.example.com",
    resourceId: "r1",
    requestKey: "req-1",
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    txHash: null,
    delivered: null,
    tool: "test",
    ...over,
  };
}

test("ledger row validation rejects secrets and non-numeric amountMicros", () => {
  assert.ok(validateSpendLedgerRow(row()));
  assert.equal(validateSpendLedgerRow(row({ signature: "0xsig" })), null);
  assert.equal(validateSpendLedgerRow(row({ body: "secret" })), null);
  assert.equal(validateSpendLedgerRow(row({ amountMicros: "1.5" })), null);
  assert.equal(validateSpendLedgerRow(row({ amountMicros: "nope" })), null);
  assert.equal(validateSpendLedgerRow(row({ extra: true })), null);
});

test("parseSpendLedgerFile rejects version 2 and broken rows", () => {
  assert.equal(parseSpendLedgerFile({ version: 2, rulesSeen: false, rows: [] }), null);
  assert.equal(parseSpendLedgerFile({ version: 1, rulesSeen: false, rows: [row({ amountMicros: "x" })] }), null);
});

test("24h window: exactly 24h ago counts, 1ms before does not (spend-rules parity)", () => {
  const ledger = {
    version: 1,
    rulesSeen: false,
    rows: [
      row({ at: NOW - DAY_MS, amountMicros: "600000" }),
      row({ id: "id-2", at: NOW - DAY_MS - 1, amountMicros: "600000", requestKey: "req-2" }),
    ],
  };
  const history = ledgerRowsToSpendRecords(ledger.rows, NOW);
  assert.equal(history.length, 1);
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 600000n);
  const rules = { maxPerDayUsd: 1 };
  const decision = evaluateSpendRules(
    rules,
    { payTo: PAY_TO, host: "api.example.com", resourceId: "r1", amountUsd: 0.5, recommendation: "ALLOW", deliveryRate: 1 },
    history,
    NOW,
  );
  assert.equal(decision.allow, false);
  assert.equal(decision.refusedBy, "max_per_day");
});

test("clock moved back: future-dated rows still count toward totals", () => {
  const future = NOW + 2 * DAY_MS;
  const ledger = emptySpendLedgerFile();
  ledger.rows = [row({ at: future, amountMicros: "100000" })];
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 100000n);
});

test("finish keeps unknown and reserved rows through prune", () => {
  let ledger = emptySpendLedgerFile();
  const base = reservePaymentOnLedger(ledger, {
    nowMs: NOW,
    amountMicros: "10000",
    network: "eip155:8453",
    testnet: false,
    payer: `0x${"aa".repeat(20)}`,
    payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    host: "api.example.com",
    resourceId: "r1",
    requestKey: "req-x",
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: null,
    intent: { payTo: PAY_TO, host: "api.example.com", resourceId: "r1", amountUsd: 0.01, recommendation: "ALLOW", deliveryRate: 1 },
    rules: null,
    rulesEnforced: false,
  });
  assert.equal(base.ok, true);
  ledger = base.ledger;
  const finished = finishPaymentOnLedger(ledger, { nowMs: NOW, rowId: base.row.id, outcome: "unknown" });
  assert.equal(finished.ok, true);
  const pruned = pruneSpendLedgerRows(finished.ledger.rows, NOW);
  assert.equal(pruned.some((r) => r.state === "unknown"), true);
  assert.equal(finishPaymentOnLedger(finished.ledger, { nowMs: NOW, rowId: base.row.id, outcome: "released" }).ok, true);
});

test("bigint sum does not use float for micro-dollars", () => {
  const rows = [
    row({ amountMicros: "9007199254740992" }),
    row({ id: "id-2", requestKey: "r2", amountMicros: "1" }),
  ];
  assert.equal(sumLedgerMicrosInDay(rows, NOW), 9007199254740993n);
});