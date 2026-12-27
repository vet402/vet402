// A call that stops before the payment step (the seller is down, or vet402 cannot be read) still says what happened to
// an earlier payment that only the spend ledger remembers. One table: every way to pay, chain, stop and chain state.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFindAndPaySignatureStore, findAndPay, findEarlierPayment, pay, payChecked, payOrRefuse, safePay } from "../dist/index.js";
import { buyFindAndBuy, quoteFindAndBuy } from "../dist/find-and-buy.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { CHAIN_STATES, earlierPaymentWorld, ledgerRows, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "weather" };
const open = (folder) => createFileSpendLedger({ dir: folder.spend, rulesPath: null });
const common = (c) => ({ fetch: c.w.fetch, chainCheckMs: 0, spendLedger: c.ledger });
const buyer = (c) => ({ account: c.w.account, fetch: c.w.fetch, spendDir: c.folder.spend, spendLedger: c.ledger, maxUsd: 0.05 });

const ENTRIES = {
  payOrRefuse: { rails: ["evm", "svm"], call: (c) => payOrRefuse({ payee: c.w.payee, resource: URL_A, amountUsd: 0.01, ...c.w.payer, ...common(c) }) },
  pay: { rails: ["evm"], call: (c) => pay(URL_A, undefined, { account: c.w.account, maxUsd: 0.05, ...common(c) }) },
  safePay: { rails: ["evm"], call: (c) => safePay(URL_A, undefined, { account: c.w.account, maxUsd: 0.05, ...common(c) }) },
  payChecked: { rails: ["evm", "svm"], call: (c) => payChecked({ url: URL_A, amountUsd: 0.01, rules: { requireAllow: true }, ...c.w.payer, store: c.folder.store, ...common(c) }) },
  findAndPay: { rails: ["evm"], call: (c) => findAndPay(JOB, undefined, { account: c.w.account, signatureStore: createFindAndPaySignatureStore(), ...common(c) }) },
  buyFindAndBuy: { rails: ["evm"], call: (c) => buyFindAndBuy(JOB, buyer(c)) },
};
const STATE = { expired: "not_paid", used: "paid", live: "may_have_paid", broken: "may_have_paid" };
const reasonsOf = (r) => r.reasonCodes ?? r.decision?.reason_codes ?? [r.refusedBy];

/** One payment whose answer was lost, then a new process. */
async function unclear(t, entry, rail) {
  const folder = tempFolder(t);
  const c = { w: earlierPaymentWorld({ rail }), folder, ledger: open(folder) };
  const first = await entry.call(c);
  assert.equal(first.paymentState, "may_have_paid", JSON.stringify(reasonsOf(first)));
  resetPaymentGuardForTests();
  c.ledger = open(folder);
  return c;
}

for (const [name, entry] of Object.entries(ENTRIES)) {
  for (const rail of entry.rails) {
    for (const stop of ["sellerDown", "decisionDown"]) {
      for (const chain of CHAIN_STATES) {
        test(`${name}, ${rail}, ${stop}, earlier payment ${chain} after a restart: ${STATE[chain]}`, async (t) => {
          const c = await unclear(t, entry, rail);
          c.w.chain = chain;
          c.w[stop] = true;
          const before = readFileSync(join(c.folder.spend, "ledger-v1.json"), "utf8");
          const r = await entry.call(c);
          assert.deepEqual({ signs: c.w.signs, state: r.paymentState }, { signs: 1, state: STATE[chain] }, JSON.stringify(reasonsOf(r)));
          if (rail === "evm" && chain !== "expired" && "previousPayment" in r) assert.equal(r.previousPayment.nonce, ledgerRows(c.folder.spend)[0].evm.nonce);
          assert.equal(readFileSync(join(c.folder.spend, "ledger-v1.json"), "utf8"), before, "the lookup writes nothing");
        });
      }
    }
    test(`${name}, ${rail}: a stop with an empty ledger is not_paid`, async (t) => {
      const folder = tempFolder(t);
      const c = { w: Object.assign(earlierPaymentWorld({ rail }), { sellerDown: true }), folder, ledger: open(folder) };
      const r = await entry.call(c);
      assert.deepEqual([c.w.signs, r.paymentState], [0, "not_paid"], JSON.stringify(reasonsOf(r)));
      assert.ok(!reasonsOf(r).includes("spend_ledger_unreadable"));
    });
    test(`${name}, ${rail}: a stop with a ledger that cannot be read is may_have_paid`, async (t) => {
      const c = await unclear(t, entry, rail);
      writeFileSync(join(c.folder.spend, "ledger-v1.json"), "{");
      c.w.sellerDown = true;
      const r = await entry.call(c);
      assert.deepEqual([c.w.signs, r.paymentState], [1, "may_have_paid"], JSON.stringify(reasonsOf(r)));
      if (name !== "payChecked") assert.ok(reasonsOf(r).includes("spend_ledger_unreadable"), JSON.stringify(reasonsOf(r)));
    });
    test(`${name}, ${rail}: a stop with a ledger that cannot list its payments is may_have_paid`, async (t) => {
      const folder = tempFolder(t);
      const { listOpenPayments: _none, ...ledger } = open(folder);
      const c = { w: Object.assign(earlierPaymentWorld({ rail }), { sellerDown: true }), folder, ledger };
      const r = await entry.call(c);
      assert.deepEqual([c.w.signs, r.paymentState], [0, "may_have_paid"], JSON.stringify(reasonsOf(r)));
      c.w.sellerDown = false;
      c.w.seller = "ok";
      const next = await entry.call(c);
      assert.deepEqual([c.w.signs, next.paymentState], [1, "paid"], JSON.stringify(reasonsOf(next)));
    });
  }
}

test("a quote that cannot be used any more says what happened to an earlier payment for the job", async (t) => {
  const c = await unclear(t, ENTRIES.buyFindAndBuy, "evm");
  for (const [chain, state] of [["live", "may_have_paid"], ["used", "paid"]]) {
    c.w.chain = chain;
    const r = await buyFindAndBuy(JOB, { ...buyer(c), quoteId: "00000000-0000-4000-8000-000000000000" });
    assert.deepEqual([r.paymentState, c.w.signs, r.status], [state, 1, "paid_outcome_unknown"], JSON.stringify(r.reasonCodes));
  }
});

test("a second quote for a job whose answer waits for its acknowledgement says paid", async (t) => {
  const folder = tempFolder(t);
  const c = { w: Object.assign(earlierPaymentWorld(), { seller: "ok" }), folder, ledger: open(folder) };
  const held = () => ({ ...buyer(c), holdUntilAcknowledged: true });
  const one = await quoteFindAndBuy(JOB, held());
  const two = await quoteFindAndBuy(JOB, held());
  assert.equal((await buyFindAndBuy(JOB, { ...held(), quoteId: one.quoteId })).paymentState, "paid");
  const r = await buyFindAndBuy(JOB, { ...held(), quoteId: two.quoteId });
  assert.deepEqual([c.w.signs, r.status, r.paymentState, r.reasonCodes], [1, "paid_outcome_unknown", "paid", ["previous_payment_settled"]]);
  assert.equal(r.previousPayment.nonce, ledgerRows(folder.spend)[0].evm.nonce);
});

test("findEarlierPayment finds a ledger row for a URL when the wallet is not known", async (t) => {
  for (const rail of ["evm", "svm"]) {
    const c = await unclear(t, ENTRIES.payOrRefuse, rail);
    c.w.chain = "used";
    const ask = (url, over = {}) => findEarlierPayment({ url, payer: null, fetch: c.w.fetch, spendLedger: c.ledger, svmRpcUrl: c.w.svm.rpcUrl, ...over });
    assert.equal((await ask(URL_A)).paymentState, "paid", rail);
    assert.equal((await ask(`${URL_A}?other=1`)).paymentState, "not_paid");
    assert.equal((await ask(URL_A, { method: "POST" })).paymentState, "not_paid");
  }
});

test("an older payment still counts when a newer one for the same request expired unused", async (t) => {
  const c = await unclear(t, ENTRIES.payOrRefuse, "evm");
  const path = join(c.folder.spend, "ledger-v1.json");
  const file = JSON.parse(readFileSync(path, "utf8"));
  const [row] = file.rows;
  const nonce = `0x${"9".repeat(64)}`;
  file.rows.push({ ...row, id: crypto.randomUUID(), at: row.at - 1000, updatedAt: row.updatedAt - 1000, state: "settled", delivered: false, txHash: null, evm: { ...row.evm, nonce } });
  writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  c.w.chain = "expired";
  c.w.sellerDown = true;
  const r = await ENTRIES.payOrRefuse.call(c);
  assert.deepEqual([r.paymentState, r.previousPayment.nonce], ["paid", nonce]);
});
