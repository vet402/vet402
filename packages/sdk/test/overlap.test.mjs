// Two calls for one request that run at the same time are one purchase on a shared spend ledger.
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buyFindAndBuy, createFindAndPaySignatureStore, findAndPay, pay, payChecked, payOrRefuse, quoteFindAndBuy, safePay, spendLedgerCallStart } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { finishedPaymentsOnLedger } from "../dist/spend-ledger.js";
import { earlierPaymentWorld, ledgerRows, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "data" };

function buyers(t, rail = "evm") {
  const folder = tempFolder(t);
  const w = Object.assign(earlierPaymentWorld({ rail }), { seller: "ok" });
  const ledger = () => createFileSpendLedger({ dir: folder.spend, rulesPath: null });
  const common = (over) => ({ fetch: w.fetch, spendLedger: ledger(), ...over });
  const evm = (over) => common({ account: w.account, maxUsd: 0.01, ...over });
  let checks = 0;
  const by = {
    payOrRefuse: (over = {}) => payOrRefuse({ payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, ...common(over) }),
    pay: (over = {}) => pay(URL_A, undefined, evm(over)),
    safePay: (over = {}) => safePay(URL_A, undefined, evm(over)),
    findAndPay: (over = {}) => findAndPay(JOB, undefined, evm({ signatureStore: createFindAndPaySignatureStore(), ...over })),
    buyFindAndBuy: (over = {}) => buyFindAndBuy(JOB, evm({ spendDir: folder.spend, ...over })),
    payChecked: (over = {}) => payChecked({
      url: URL_A, amountUsd: 0.01, payTo: w.payee, rules: { maxPerTxUsd: 0.01 }, account: w.account,
      store: join(folder.dir, `decisions-${(checks += 1)}.jsonl`), ...common(over),
    }),
  };
  /** A second process: it starts first, and its first request waits until the other call has finished. */
  const overlapped = async (buy, over = {}, whileWaiting = () => {}, other = buy) => {
    let release, reached;
    const gate = new Promise((r) => (release = r));
    const started = new Promise((r) => (reached = r));
    const second = buy({ ...over, fetch: async (...a) => { reached(); await gate; return w.fetch(...a); } });
    await started;
    whileWaiting();
    const first = await other();
    resetPaymentGuardForTests();
    release();
    return [first, await second];
  };
  return { w, by, overlapped, folder, ledger };
}

const codes = (r) => (r.reasonCodes ?? r.decision?.reason_codes ?? []).join();

for (const name of ["payOrRefuse", "pay", "safePay", "findAndPay", "buyFindAndBuy", "payChecked"]) {
  test(`${name}: a call that started before the same request was paid does not pay it again`, async (t) => {
    const { w, by, overlapped } = buyers(t);
    for (let round = 1; round <= (name === "buyFindAndBuy" ? 1 : 5); round += 1) {
      const [first, second] = await overlapped(by[name]);
      assert.equal(first.paymentState, "paid", codes(first));
      assert.equal(w.signs, round, codes(second));
      assert.notEqual(second.paymentState, "may_have_paid", codes(second));
      if (name !== "payChecked") assert.match(codes(second), /previous_payment_settled/);
      if (name !== "payChecked") assert.doesNotMatch(codes(second), /answer_not_delivered/);
    }
  });
}

test("the refused call says that the request is paid and names the payment", async (t) => {
  const { by, overlapped, folder } = buyers(t);
  for (const name of ["payOrRefuse", "pay", "safePay"]) {
    const [, second] = await overlapped(by[name]);
    assert.deepEqual([second.signed ?? false, second.paymentState], [false, "paid"], name);
    assert.equal(second.previousPayment.nonce, ledgerRows(folder.spend).at(-1).evm.nonce, name);
  }
});

test("two functions that pay the same URL overlap too", async (t) => {
  const { w, by, overlapped } = buyers(t);
  await overlapped(by.safePay, {}, undefined, by.payOrRefuse);
  assert.equal(w.signs, 1);
  await overlapped(by.findAndPay, {}, undefined, by.safePay);
  assert.equal(w.signs, 2);
});

test("two buys of one job are one purchase, with one quote and with a quote each", async (t) => {
  for (const quotes of [1, 2]) {
    const { w, by, overlapped, folder } = buyers(t);
    const quote = async () => (await quoteFindAndBuy(JOB, { account: w.account, spendDir: folder.spend, maxUsd: 0.01, fetch: w.fetch })).quoteId;
    const ids = [await quote()];
    ids.push(quotes === 1 ? ids[0] : await quote());
    const both = await overlapped(by.buyFindAndBuy, { quoteId: ids[0] }, undefined, () => by.buyFindAndBuy({ quoteId: ids[1] }));
    assert.equal(w.signs, 1, both.map(codes).join(" | "));
    assert.ok(both.some((r) => r.status === "paid"), both.map(codes).join(" | "));
  }
});

test("on Solana the overlapping call signs nothing either", async (t) => {
  const { w, by, overlapped } = buyers(t, "svm");
  const [first, second] = await overlapped(by.payOrRefuse);
  assert.deepEqual([first.paymentState, second.paymentState, w.signs], ["paid", "paid", 1], codes(second));
});

test("allowRepeatPayment does not pay when another call settled during this one", async (t) => {
  const { w, by, overlapped } = buyers(t);
  const [, second] = await overlapped(by.payOrRefuse, { allowRepeatPayment: true });
  assert.equal(w.signs, 1, codes(second));
  assert.ok(second.decision.reason_codes.includes("previous_payment_settled"), codes(second));
});

test("a call that starts after the answer arrived buys again, also in the same millisecond", async (t) => {
  const { w, by } = buyers(t);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const name of ["payOrRefuse", "pay", "safePay", "findAndPay"]) {
    const before = w.signs;
    for (let i = 1; i <= 2; i += 1) {
      const r = await by[name]();
      resetPaymentGuardForTests();
      assert.deepEqual([r.status, w.signs], ["paid", before + i], `${name} ${codes(r)}`);
    }
  }
});

test("a clock that is set back an hour changes neither answer", async (t) => {
  const { w, by, overlapped } = buyers(t);
  const real = Date.now;
  let shift = 0;
  t.mock.method(Date, "now", () => real() + shift);
  const [first, second] = await overlapped(by.safePay, {}, () => { shift = -3_600_000; });
  assert.deepEqual([first.status, w.signs], ["paid", 1], codes(second));
  shift = -7_200_000;
  resetPaymentGuardForTests();
  const later = await by.safePay();
  assert.deepEqual([later.status, w.signs], ["paid", 2], codes(later));
});

test("a clock that is set back does not make a quote newer than a payment that finished during the buy", async (t) => {
  const { w, by, overlapped, folder } = buyers(t);
  const real = Date.now;
  let shift = 0;
  t.mock.method(Date, "now", () => real() + shift);
  const quote = async () => (await quoteFindAndBuy(JOB, { account: w.account, spendDir: folder.spend, maxUsd: 0.01, fetch: w.fetch })).quoteId;
  const [one, two] = [await quote(), await quote()];
  const [first, second] = await overlapped(by.buyFindAndBuy, { quoteId: one }, () => { shift = -60_000; }, () => by.buyFindAndBuy({ quoteId: two }));
  assert.deepEqual([first.status, w.signs], ["paid", 1], codes(second));
});

test("a payment whose answer was still on its way when the call started holds the call", async (t) => {
  const { w, by, overlapped, ledger, folder } = buyers(t);
  await by.payOrRefuse({ holdUntilAcknowledged: true });
  resetPaymentGuardForTests();
  const acknowledge = () => ledger().acknowledgeAnswer({ nonce: ledgerRows(folder.spend)[0].evm.nonce });
  await overlapped(by.payOrRefuse, {}, undefined, acknowledge);
  assert.equal(w.signs, 1);
  const next = await by.payOrRefuse();
  assert.deepEqual([next.status, w.signs], ["paid", 2], codes(next));
});

test("a ledger that cannot list its finished payments is compared by time, and the same millisecond stops", async (t) => {
  const { w, by, overlapped, ledger } = buyers(t);
  const old = () => ({ ...ledger(), listFinishedPayments: undefined });
  assert.equal((await spendLedgerCallStart(old())).finishedIds, null);
  const throws = { ...ledger(), listFinishedPayments: async () => { throw new Error("no"); } };
  assert.equal((await spendLedgerCallStart(throws)).finishedIds, null);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  await overlapped(by.payOrRefuse, { spendLedger: old() });
  assert.equal(w.signs, 1);
  clock.mock.restore();
  await new Promise((r) => setTimeout(r, 5));
  const next = await by.payOrRefuse({ spendLedger: old() });
  assert.deepEqual([next.status, w.signs], ["paid", 2], codes(next));
});

test("only a payment that is settled counts as finished when a call starts", () => {
  const now = Date.now(), row = { kind: "pay", at: now, updatedAt: now, sent: false, delivered: true };
  const rows = [{ ...row, id: "paid", state: "settled" }, { ...row, id: "signed only", state: "unknown" }];
  assert.deepEqual(finishedPaymentsOnLedger(rows, now), ["paid"]);
});

test("safePay: a payment that finished while the call was reading its record holds it", async (t) => {
  const { w, by } = buyers(t);
  let paid = false;
  // Each process has its own record here, and only the ledger is shared.
  const record = { put: async () => {}, get: async () => {
    if (!paid) {
      paid = true;
      await by.safePay({ idempotencyKey: "job-1", paymentJournal: { get: async () => null, put: async () => {} } });
      resetPaymentGuardForTests();
    }
    return null;
  } };
  const second = await by.safePay({ idempotencyKey: "job-1", paymentJournal: record });
  assert.deepEqual([paid, w.signs], [true, 1], codes(second));
});

test("a start the caller took earlier is the one that counts", async (t) => {
  const { w, by, ledger } = buyers(t);
  for (const name of Object.keys(by)) {
    const callStart = await spendLedgerCallStart(ledger());
    // The job of buyFindAndBuy is bought once a day, so another function makes the payment.
    await by.payOrRefuse();
    resetPaymentGuardForTests();
    const signs = w.signs;
    await by[name]({ callStart });
    resetPaymentGuardForTests();
    assert.equal(w.signs, signs, name);
  }
});

test("two processes that start together pay once, 20 times out of 20", { timeout: 120_000 }, async (t) => {
  const folder = tempFolder(t);
  const child = fileURLToPath(new URL("./overlap-child.mjs", import.meta.url));
  const start = () => {
    const p = spawn(process.execPath, [child, folder.spend, folder.dir], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => p.kill());
    let text = "";
    const waiting = [];
    p.stdout.on("data", (c) => {
      text += c;
      for (let at; (at = text.indexOf("\n")) >= 0; text = text.slice(at + 1)) waiting.shift()?.(JSON.parse(text.slice(0, at)));
    });
    return () => new Promise((r) => waiting.push(r));
  };
  const lines = [start(), start()];
  await Promise.all(lines.map((next) => next()));
  for (let round = 0; round < 20; round += 1) {
    const results = lines.map((next) => next());
    writeFileSync(join(folder.dir, `go-${round}`), "");
    const got = await Promise.all(results);
    assert.equal(got[0].signs + got[1].signs, 1, JSON.stringify(got));
  }
});
