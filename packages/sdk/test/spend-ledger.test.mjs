import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  DAY_MS,
  ledgerRowsToSpendRecords,
  parseSpendLedgerFile,
  pruneSpendLedgerRows,
  APPROVAL_HOLD_TTL_MS,
  isApprovalHoldActive,
  reservePaymentOnLedger,
  finishPaymentOnLedger,
  sumLedgerMicrosInDay,
  validateSpendLedgerRow,
  emptySpendLedgerFile,
  findPendingCollision,
  findFindBuyJobBlock,
  isSpendRowPending,
  usdCapToMicros,
  pickExpiredPendingForReconcile,
  ledgerRawTextImpliesRulesSeen,
  classifyLedgerPeekWhenRulesOptional,
  ledgerInfraShouldBlockWhenRulesOptional,
  spendRulesAreActive,
} from "../dist/spend-ledger.js";
import { evaluateSpendRules } from "../dist/spend-rules.js";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const PAY_TO = `0x${"11".repeat(20)}`;

function rk(label) {
  return createHash("sha256").update(String(label)).digest("hex");
}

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
    requestKey: rk("req-1"),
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

function ruleCtx(over = {}) {
  return {
    payTo: PAY_TO,
    host: "api.example.com",
    resourceId: "r1",
    recommendation: "ALLOW",
    deliveryRate: 1,
    ...over,
  };
}

function reserveInput(over = {}) {
  return {
    nowMs: NOW,
    amountMicros: "10000",
    network: "eip155:8453",
    testnet: false,
    payer: `0x${"aa".repeat(20)}`,
    payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    host: "api.example.com",
    resourceId: "r1",
    requestKey: rk("reserve-default"),
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: null,
    intent: ruleCtx(),
    rules: null,
    rulesEnforced: false,
    ...over,
  };
}

test("ledger row validation rejects secrets and non-numeric amountMicros", () => {
  assert.ok(validateSpendLedgerRow(row()));
  assert.equal(validateSpendLedgerRow(row({ signature: "0xsig" })), null);
  assert.equal(validateSpendLedgerRow(row({ body: "secret" })), null);
  assert.equal(validateSpendLedgerRow(row({ amountMicros: "1.5" })), null);
  assert.equal(validateSpendLedgerRow(row({ amountMicros: "nope" })), null);
  assert.deepEqual(validateSpendLedgerRow(row({ extra: true })), validateSpendLedgerRow(row()));
});

test("ledger row validation rejects URL hosts, short request keys, and query approval URLs", () => {
  assert.equal(validateSpendLedgerRow(row({ host: "https://api.example/?token=x" })), null);
  assert.equal(validateSpendLedgerRow(row({ requestKey: "not-64-hex" })), null);
  assert.equal(validateSpendLedgerRow(row({ approvalUrl: "https://x.example/p?q=1" })), null);
  assert.equal(validateSpendLedgerRow(row({ evm: { nonce: "0x1", validAfter: "0", validBefore: "0", signature: "0xdead" } })), null);
});

test("parseSpendLedgerFile rejects version 2 and broken rows", () => {
  assert.equal(parseSpendLedgerFile({ version: 2, rulesSeen: false, rows: [] }), null);
  assert.equal(parseSpendLedgerFile({ version: 1, rulesSeen: false, rows: [row({ amountMicros: "x" })] }), null);
});

test("ledgerRawTextImpliesRulesSeen tolerates whitespace", () => {
  assert.equal(ledgerRawTextImpliesRulesSeen('{"rulesSeen":true}'), true);
  assert.equal(ledgerRawTextImpliesRulesSeen('{"rulesSeen" : true, "x":1}'), true);
  assert.equal(ledgerRawTextImpliesRulesSeen("{bad"), false);
  assert.equal(ledgerRawTextImpliesRulesSeen('{"rulesSeen": false}'), false);
});

test("classifyLedgerPeekWhenRulesOptional matches spend-dir-off gate", () => {
  assert.equal(
    classifyLedgerPeekWhenRulesOptional(JSON.stringify({ version: 1, rulesSeen: true, rows: [] })),
    "rules_missing",
  );
  assert.equal(
    classifyLedgerPeekWhenRulesOptional(JSON.stringify({ version: 2, rulesSeen: false, rows: [] })),
    "allow_with_notice",
  );
  assert.equal(
    classifyLedgerPeekWhenRulesOptional(JSON.stringify({ version: 1, rulesSeen: false, rows: {} })),
    "allow_with_notice",
  );
  assert.equal(classifyLedgerPeekWhenRulesOptional("{bad"), "allow_with_notice");
  assert.equal(
    classifyLedgerPeekWhenRulesOptional(JSON.stringify({ version: 1, rulesSeen: false, rows: [] })),
    "allow",
  );
  assert.equal(classifyLedgerPeekWhenRulesOptional('{"rulesSeen": true, "broken"'), "unreadable_refuse");
  const badRows = (rulesSeen) => JSON.stringify({ version: 1, rulesSeen, rows: [{ amountMicros: "x" }] });
  assert.equal(classifyLedgerPeekWhenRulesOptional(badRows(true)), "unreadable_refuse");
  assert.equal(classifyLedgerPeekWhenRulesOptional(badRows(false)), "allow_with_notice");
});

test("ledgerInfraShouldBlockWhenRulesOptional honors optional rules and rulesSeen bytes", () => {
  assert.equal(ledgerInfraShouldBlockWhenRulesOptional(false, false, undefined), false);
  assert.equal(ledgerInfraShouldBlockWhenRulesOptional(false, false, "{bad"), false);
  assert.equal(ledgerInfraShouldBlockWhenRulesOptional(false, false, '{"rulesSeen": true'), true);
  assert.equal(spendRulesAreActive(false, true), true);
});

test("24h window: exactly 24h ago counts, 1ms before does not (spend-rules parity)", () => {
  const ledger = {
    version: 1,
    rulesSeen: false,
    rows: [
      row({ at: NOW - DAY_MS, amountMicros: "600000" }),
      row({ id: "id-2", at: NOW - DAY_MS - 1, amountMicros: "600000", requestKey: rk("req-2") }),
    ],
  };
  const history = ledgerRowsToSpendRecords(ledger.rows, NOW);
  assert.equal(history.length, 1);
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 600000n);
  const rules = { maxPerDayUsd: 1 };
  const decision = evaluateSpendRules(
    rules,
    { ...ruleCtx(), amountUsd: 0.5 },
    history,
    NOW,
  );
  assert.equal(decision.allow, false);
  assert.equal(decision.refusedBy, "max_per_day");
});

test("clock moved back: future-dated rows still count toward totals and enforced reserve", () => {
  const future = NOW + 2 * DAY_MS;
  const ledger = emptySpendLedgerFile();
  ledger.rows = [row({ at: future, amountMicros: "100000" })];
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 100000n);
  const rules = { maxPerDayUsd: 0.05 };
  const denied = reservePaymentOnLedger(ledger, {
    ...reserveInput({ amountMicros: "10000", requestKey: rk("future-next") }),
    rules,
    rulesEnforced: true,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.refusal.code, "spend_rule_refused");
  assert.equal(denied.refusal.spendRule, "max_per_day");
});

test("pickExpiredPendingForReconcile includes SVM rows with lastValidBlockHeight", () => {
  const now = NOW;
  const picked = pickExpiredPendingForReconcile(
    [
      row({
        evm: null,
        svm: { memo: "m", messageB64: "aGk=", lastValidBlockHeight: 50, signedSlot: 10 },
      }),
      row({
        id: "evm-exp",
        requestKey: rk("evm-exp"),
        evm: { nonce: "0x1", validAfter: "0", validBefore: String(Math.floor(now / 1000) - 5) },
      }),
    ],
    now,
    5,
  );
  assert.equal(picked.length, 2);
  assert.equal(picked.some((r) => r.svm !== null), true);
});

test("pickExpiredPendingForReconcile prefers expired EVM over SVM when cap is full", () => {
  const now = NOW;
  const vbExpired = String(Math.floor(now / 1000) - 5);
  const svmRows = [];
  for (let i = 0; i < 5; i += 1) {
    svmRows.push(
      row({
        id: `svm-${i}`,
        requestKey: rk(`svm-${i}`),
        at: NOW - (5 - i) * 1000,
        updatedAt: NOW - (5 - i) * 1000,
        evm: null,
        svm: { memo: `m${i}`, messageB64: "aGk=", lastValidBlockHeight: 50 + i, signedSlot: 10 + i },
      }),
    );
  }
  const expiredEvm = row({
    id: "evm-must-pick",
    requestKey: rk("evm-must-pick"),
    evm: { nonce: "0x2", validAfter: "0", validBefore: vbExpired },
  });
  const picked = pickExpiredPendingForReconcile([...svmRows, expiredEvm], now, 5);
  assert.equal(picked.length, 5);
  assert.ok(picked.some((r) => r.id === "evm-must-pick"), "expired EVM row must fit in the reconcile batch");
});

test("usdCapToMicros matches decimal micro-dollars and never rounds caps upward", () => {
  for (let micros = 1; micros <= 1_000_000; micros += micros < 10_000 ? 1 : micros < 100_000 ? 137 : 11_017) {
    const usd = micros / 1_000_000;
    assert.equal(usdCapToMicros(usd), BigInt(micros), `usd=${usd}`);
  }
  assert.equal(usdCapToMicros(0.07), 70000n);
  assert.equal(usdCapToMicros(0.1 + 0.2), 300000n);
  const ledger = emptySpendLedgerFile();
  const rules = { maxPerDayUsd: 0.07 };
  const slip = reservePaymentOnLedger(ledger, {
    ...reserveInput({ amountMicros: "70001", requestKey: rk("slip") }),
    rules,
    rulesEnforced: true,
  });
  assert.equal(slip.ok, false);
  assert.equal(slip.refusal.spendRule, "max_per_day");
});

test("rules use amountMicros only (declared amountUsd in caller cannot bypass caps)", () => {
  const ledger = emptySpendLedgerFile();
  const rules = { maxPerDayUsd: 0.1 };
  const r = reservePaymentOnLedger(ledger, {
    ...reserveInput({ amountMicros: "1000000", requestKey: rk("high1") }),
    rules,
    rulesEnforced: true,
  });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, "spend_rule_refused");
});

test("testnet row flag does not drop mainnet-profile spend from totals", () => {
  const ledger = emptySpendLedgerFile();
  ledger.rows = [row({ network: "eip155:8453", testnet: true, amountMicros: "1000000", state: "reserved" })];
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 1000000n);
  const rules = { maxPerDayUsd: 0.1 };
  const r = reservePaymentOnLedger(ledger, {
    ...reserveInput({ amountMicros: "60000", requestKey: rk("after-testnet-flag") }),
    rules,
    rulesEnforced: true,
  });
  assert.equal(r.ok, false);
});

test("unknown sent false counts in totals but does not block the same requestKey", () => {
  const ledger = emptySpendLedgerFile();
  ledger.rows = [
    row({ state: "unknown", sent: false, requestKey: rk("same"), amountMicros: "500000", at: NOW - 1000 }),
  ];
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 500000n);
  assert.equal(isSpendRowPending(ledger.rows[0], NOW), false);
  assert.equal(findPendingCollision(ledger.rows, rk("same"), [], NOW), null);
});

test("finish keeps unknown and reserved rows through prune", () => {
  let ledger = emptySpendLedgerFile();
  const base = reservePaymentOnLedger(ledger, reserveInput({ requestKey: rk("req-x") }));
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
    row({ id: "id-2", requestKey: rk("r2"), amountMicros: "1" }),
  ];
  assert.equal(sumLedgerMicrosInDay(rows, NOW), 9007199254740993n);
});

test("settled delivered with answerPending blocks reserve on the same requestKey", () => {
  const key = rk("undelivered-answer");
  const ledger = emptySpendLedgerFile();
  ledger.rows = [
    row({
      state: "settled",
      requestKey: key,
      delivered: true,
      answerPending: true,
      updatedAt: NOW - 1_000,
      evm: { nonce: `0x${"a".repeat(64)}`, validAfter: "0", validBefore: "9999999999" },
    }),
  ];
  const denied = reservePaymentOnLedger(ledger, reserveInput({ requestKey: key }));
  assert.equal(denied.ok, false);
  assert.equal(denied.refusal.code, "previous_payment_settled");
});

test("§10 high1 settled delivered false blocks repeat find-buy without quote", () => {
  const jobKey = rk("job-weather");
  const ledger = emptySpendLedgerFile();
  ledger.rows = [
    row({
      state: "settled",
      delivered: false,
      jobKeys: [jobKey],
      updatedAt: NOW - 3_600_000,
      at: NOW - 3_600_000,
    }),
  ];
  const block = findFindBuyJobBlock(ledger.rows, jobKey, NOW);
  assert.ok(block);
  const denied = reservePaymentOnLedger(ledger, {
    ...reserveInput({ requestKey: rk("retry"), jobKeys: [jobKey] }),
    findBuy: { jobKey },
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.refusal.code, "previous_payment_settled");
});

test("§10 high1 settled delivered null blocks repeat find-buy", () => {
  const jobKey = rk("job-null-delivered");
  const ledger = emptySpendLedgerFile();
  ledger.rows = [
    row({
      state: "settled",
      delivered: null,
      jobKeys: [jobKey],
      updatedAt: NOW - 1_000,
    }),
  ];
  assert.ok(findFindBuyJobBlock(ledger.rows, jobKey, NOW));
});

test("§10 high2 quote older than newest settled row is blocked", () => {
  const jobKey = rk("job-two-settled");
  const ledger = emptySpendLedgerFile();
  const tOld = NOW - 5_000;
  const tNew = NOW - 2_000;
  const quoteMid = NOW - 3_500;
  ledger.rows = [
    row({
      id: "old",
      state: "settled",
      delivered: true,
      jobKeys: [jobKey],
      updatedAt: tOld,
      at: tOld,
      requestKey: rk("old-req"),
    }),
    row({
      id: "new",
      state: "settled",
      delivered: true,
      jobKeys: [jobKey],
      updatedAt: tNew,
      at: tNew,
      requestKey: rk("new-req"),
    }),
  ];
  const block = findFindBuyJobBlock(ledger.rows, jobKey, NOW, quoteMid);
  assert.ok(block);
  assert.equal(block.updatedAt, tNew);
  assert.equal(findFindBuyJobBlock(ledger.rows, jobKey, NOW, NOW - 1_000), null);
});

test("§10 high1 unknown outcome blocks even with fresh quote", () => {
  const jobKey = rk("job-unknown");
  const ledger = emptySpendLedgerFile();
  ledger.rows = [row({ state: "unknown", sent: true, jobKeys: [jobKey], updatedAt: NOW - 500 })];
  assert.ok(findFindBuyJobBlock(ledger.rows, jobKey, NOW, NOW));
});

test("bigint ledger totals block reservePaymentOnLedger enforced caps", () => {
  const ledger = emptySpendLedgerFile();
  ledger.rows = [
    row({ amountMicros: "9007199254740992" }),
    row({ id: "id-2", requestKey: rk("r2"), amountMicros: "1" }),
  ];
  assert.equal(sumLedgerMicrosInDay(ledger.rows, NOW), 9007199254740993n);
  const rules = { maxPerDayUsd: 9007199254741002 / 1_000_000 };
  const denied = reservePaymentOnLedger(ledger, {
    ...reserveInput({ amountMicros: "10000", requestKey: rk("bigint-cap") }),
    rules,
    rulesEnforced: true,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.refusal.code, "spend_rule_refused");
  assert.equal(denied.refusal.spendRule, "max_per_day");
});

test("pruneSpendLedgerRows drops expired approval_hold at 25m boundary", () => {
  const hold = row({
    kind: "approval_hold",
    amountMicros: "0",
    at: NOW - APPROVAL_HOLD_TTL_MS - 1,
  });
  const paymentReserved = row({ id: "pay-r", at: NOW - APPROVAL_HOLD_TTL_MS - 1 });
  assert.equal(isApprovalHoldActive(hold, NOW), false);
  assert.equal(isApprovalHoldActive(row({ ...hold, at: NOW - APPROVAL_HOLD_TTL_MS }), NOW), true);
  assert.equal(isApprovalHoldActive(row({ ...hold, at: NOW - APPROVAL_HOLD_TTL_MS + 1000 }), NOW), true);
  const pruned = pruneSpendLedgerRows([hold, paymentReserved], NOW);
  assert.equal(pruned.some((r) => r.kind === "approval_hold"), false);
  assert.equal(pruned.some((r) => r.id === "pay-r"), true);
});