// One spend ledger used by more than one version, and a payment repeated on purpose.
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { payOrRefuse } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { parseSpendLedgerFile } from "../dist/spend-ledger.js";
import { earlierPaymentWorld, ledgerRows, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const buyer = (w, folder) => (over = {}) =>
  payOrRefuse({
    payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, fetch: w.fetch,
    spendLedger: createFileSpendLedger({ dir: folder.spend, rulesPath: null }), ...over,
  });

/** One payment without an answer, then `change` applied to its row. */
async function changedLedger(t, change) {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld();
  const buy = buyer(w, folder);
  assert.equal((await buy()).paymentState, "may_have_paid");
  const path = join(folder.spend, "ledger-v1.json");
  const file = JSON.parse(readFileSync(path, "utf8"));
  change(file.rows[0], file);
  writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  resetPaymentGuardForTests();
  w.seller = "ok";
  return { w, buy, file };
}

test("a ledger with fields this version does not know is read, and its payment still holds the request", async (t) => {
  const { w, buy, file } = await changedLedger(t, (row, whole) => {
    row.laterField = { any: 1 };
    row.evm.laterField = "x";
    whole.laterField = true;
  });
  const parsed = parseSpendLedgerFile(file);
  assert.equal(parsed?.rows.length, 1);
  assert.equal("laterField" in parsed.rows[0], false);
  assert.equal("laterField" in parsed.rows[0].evm, false);
  const again = await buy();
  assert.deepEqual([again.decision.reason_codes.includes("previous_payment_pending"), w.signs], [true, 1], again.decision.reason_codes.join());
});

const BROKEN = {
  "an amount that is not a number": (r) => { r.amountMicros = "1.5"; },
  "an unknown state": (r) => { r.state = "gone"; },
  "an unknown kind": (r) => { r.kind = "refund"; },
  "a missing request key": (r) => { delete r.requestKey; },
  "an authorization without an end": (r) => { delete r.evm.validBefore; },
  "a delivered value that is not a boolean": (r) => { r.delivered = "yes"; },
  "a signature": (r) => { r.signature = "0xsig"; },
  "a signature in the authorization": (r) => { r.evm.signature = "0xsig"; },
  "an API key": (r) => { r.apiKey = "k"; },
};
for (const [name, change] of Object.entries(BROKEN)) {
  test(`a ledger row with ${name} is not read`, async (t) => {
    const { file } = await changedLedger(t, change);
    assert.equal(parseSpendLedgerFile(file), null);
  });
}

for (const restarted of [false, true]) {
  test(`allowRepeatPayment buys again after a paid answer nobody acknowledged${restarted ? ", in a new process" : ""}`, async (t) => {
    const folder = tempFolder(t);
    const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
    const buy = buyer(w, folder);
    const hold = { holdUntilAcknowledged: true };
    assert.equal((await buy(hold)).status, "paid");
    const [row] = ledgerRows(folder.spend);
    assert.deepEqual([row.state, row.delivered, row.answerPending], ["settled", true, true]);
    if (restarted) resetPaymentGuardForTests();
    const plain = await buy(hold);
    assert.ok(plain.decision.reason_codes.includes("previous_payment_settled"), plain.decision.reason_codes.join());
    assert.equal(w.signs, 1);
    const repeat = await buy({ ...hold, allowRepeatPayment: true });
    assert.deepEqual([repeat.status, w.signs], ["paid", 2], repeat.decision.reason_codes.join());
  });
}

test("allowRepeatPayment does not sign while the earlier payment can still settle", async (t) => {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld();
  const buy = buyer(w, folder);
  await buy();
  resetPaymentGuardForTests();
  Object.assign(w, { seller: "ok", chain: "live" });
  const again = await buy({ allowRepeatPayment: true });
  assert.ok(again.decision.reason_codes.includes("previous_payment_pending"));
  assert.equal(w.signs, 1);
});
