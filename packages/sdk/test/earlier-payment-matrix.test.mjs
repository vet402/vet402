// What the second call for a job does about an earlier payment whose result was unclear, for every way to pay,
// every chain and every place the record can live. One table: signatures made in total, and what the call says
// happened to the money. A new signature is made only after the chain shows the first payment expired unused.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createFindAndPaySignatureStore, findAndPay, payChecked, payOrRefuse } from "../dist/index.js";
import { buyFindAndBuy, quoteFindAndBuy } from "../dist/find-and-buy.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { CHAIN_STATES, earlierPaymentWorld, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "weather" };
const RULES = { requireAllow: true };
const withLedger = (c) => (c.ledger === undefined ? {} : { spendLedger: c.ledger });
const buyOptions = (c) => ({ account: c.w.account, fetch: c.w.fetch, spendDir: c.folder.spend, spendLedger: c.ledger, maxUsd: 0.05 });

/** One entry per way to pay. `rails`: the chains it can pay on. */
const ENTRIES = {
  payOrRefuse: {
    rails: ["evm", "svm"],
    call: (c) => payOrRefuse({ payee: c.w.payee, resource: URL_A, amountUsd: 0.01, ...c.w.payer, fetch: c.w.fetch, chainCheckMs: 0, ...withLedger(c) }),
  },
  payChecked: {
    rails: ["evm", "svm"],
    call: (c) => payChecked({ url: URL_A, amountUsd: 0.01, rules: RULES, ...c.w.payer, fetch: c.w.fetch, chainCheckMs: 0, store: c.folder.store, ...withLedger(c) }),
  },
  "payChecked with a name": {
    rails: ["evm", "svm"],
    // The answer under a name is the saved result of that payment, so an expired one reads not_paid and is not paid again.
    expired: { signs: 1, state: "not_paid" },
    call: (c) => payChecked({ url: URL_A, amountUsd: 0.01, rules: RULES, ...c.w.payer, fetch: c.w.fetch, chainCheckMs: 0, store: c.folder.store, idempotencyKey: "job-1", ...withLedger(c) }),
  },
  findAndPay: {
    rails: ["evm"],
    call: (c) => findAndPay(JOB, undefined, { account: c.w.account, fetch: c.w.fetch, chainCheckMs: 0, signatureStore: c.memory, ...withLedger(c) }),
  },
  "buy without a quote": {
    rails: ["evm"], ledgerOnly: true,
    call: (c) => buyFindAndBuy(JOB, buyOptions(c)),
  },
  "buy with a quote": {
    rails: ["evm"], ledgerOnly: true,
    call: async (c) => {
      const quote = await quoteFindAndBuy(JOB, buyOptions(c));
      assert.notEqual(quote.quoteId, "", JSON.stringify(quote));
      return buyFindAndBuy(JOB, { ...buyOptions(c), quoteId: quote.quoteId });
    },
  },
};

const EXPECTED = {
  expired: { signs: 2, state: "paid" },
  used: { signs: 1, state: "paid" },
  live: { signs: 1, state: "may_have_paid" },
  broken: { signs: 1, state: "may_have_paid" },
};

for (const [name, entry] of Object.entries(ENTRIES)) {
  for (const rail of entry.rails) {
    for (const kept of ["no ledger", "ledger", "ledger after a restart"]) {
      if (entry.ledgerOnly && kept === "no ledger") continue;
      for (const chain of CHAIN_STATES) {
        const want = chain === "expired" && entry.expired ? entry.expired : EXPECTED[chain];
        test(`${name}, ${rail}, ${kept}, earlier payment ${chain}: ${want.signs} signature(s), ${want.state}`, async (t) => {
          const folder = tempFolder(t);
          const open = () => createFileSpendLedger({ dir: folder.spend, rulesPath: null });
          const c = { w: earlierPaymentWorld({ rail }), folder, memory: createFindAndPaySignatureStore(), ledger: kept === "no ledger" ? undefined : open() };
          const first = await entry.call(c);
          assert.equal(first.paymentState, "may_have_paid", JSON.stringify(first.reasonCodes ?? first));
          assert.equal(c.w.signs, 1);
          if (kept === "ledger after a restart") {
            resetPaymentGuardForTests();
            c.memory = createFindAndPaySignatureStore();
            c.ledger = open();
          }
          c.w.chain = chain;
          c.w.seller = "ok";
          const second = await entry.call(c);
          assert.deepEqual({ signs: c.w.signs, state: second.paymentState }, want, JSON.stringify(second.reasonCodes ?? second.decision?.reason_codes ?? second));
        });
      }
    }
  }
}

test("a buy without a spend ledger signs nothing", async (t) => {
  const w = earlierPaymentWorld();
  const r = await buyFindAndBuy(JOB, { account: w.account, fetch: w.fetch, spendDir: tempFolder(t).spend, maxUsd: 0.05 });
  assert.deepEqual([r.paymentState, r.reasonCodes, w.signs], ["not_paid", ["spend_ledger_unreadable"], 0]);
});
