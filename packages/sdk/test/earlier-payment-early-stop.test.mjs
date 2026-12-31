// A call that stops before the payment step (the seller is down, or vet402 cannot be read) still says what happened to
// an earlier payment that only the spend ledger remembers. One table: every way to pay, chain, stop and chain state.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFindAndPaySignatureStore, createVet402Fetch, findAndPay, findEarlierPayment, pay, payChecked, payOrRefuse, safePay } from "../dist/index.js";
import { buyFindAndBuy, quoteFindAndBuy } from "../dist/find-and-buy.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { CHAIN_STATES, earlierPaymentWorld, EVM_RPC, ledgerRows, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "weather" };
const open = (folder) => createFileSpendLedger({ dir: folder.spend, rulesPath: null });
const common = (c) => ({ fetch: c.w.fetch, chainCheckMs: 0, spendLedger: c.ledger, ...(c.repeat ? { allowRepeatPayment: true } : {}), ...(c.repeatOf === undefined ? {} : { repeatOfRowId: c.repeatOf }) });
const buyer = (c) => ({ account: c.w.account, fetch: c.w.fetch, spendDir: c.folder.spend, spendLedger: c.ledger, maxUsd: 0.05 });

const ENTRIES = {
  payOrRefuse: { rails: ["evm", "svm"], call: (c) => payOrRefuse({ payee: c.w.payee, resource: URL_A, amountUsd: 0.01, ...c.w.payer, ...common(c) }) },
  pay: { rails: ["evm"], call: (c) => pay(URL_A, undefined, { account: c.w.account, maxUsd: 0.05, ...common(c) }) },
  safePay: { rails: ["evm"], call: (c) => safePay(URL_A, undefined, { account: c.w.account, maxUsd: 0.05, ...common(c) }) },
  createVet402Fetch: {
    rails: ["evm"],
    call: async (c) => {
      let result;
      await createVet402Fetch({ account: c.w.account, maxUsd: 0.05, ...common(c) })(URL_A).catch((err) => { result = err.result; });
      return result ?? { paymentState: "paid", reasonCodes: [] };
    },
  },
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

// The same stop, for a call that asks to buy again. What the ledger remembers is still told.
const REPEATABLE = ["payOrRefuse", "pay", "safePay", "createVet402Fetch", "payChecked"];
const ledgerPathOf = (c) => join(c.folder.spend, "ledger-v1.json");
function editRows(c, edit) {
  const file = JSON.parse(readFileSync(ledgerPathOf(c), "utf8"));
  file.rows = edit(file.rows);
  writeFileSync(ledgerPathOf(c), JSON.stringify(file), { mode: 0o600 });
}

for (const name of REPEATABLE) {
  const entry = ENTRIES[name];
  for (const rail of entry.rails) {
    for (const stop of ["sellerDown", "decisionDown"]) {
      for (const chain of CHAIN_STATES) {
        test(`${name}, ${rail}, ${stop}, allowRepeatPayment, earlier payment ${chain} after a restart: ${STATE[chain]}`, async (t) => {
          const c = await unclear(t, entry, rail);
          Object.assign(c.w, { chain, [stop]: true });
          c.repeat = true;
          const r = await entry.call(c);
          assert.deepEqual({ signs: c.w.signs, state: r.paymentState }, { signs: 1, state: STATE[chain] }, JSON.stringify(reasonsOf(r)));
        });
      }
      test(`${name}, ${rail}, ${stop}, allowRepeatPayment, the ledger row is settled without an answer: paid`, async (t) => {
        const c = await unclear(t, entry, rail);
        editRows(c, (rows) => rows.map((row) => ({ ...row, state: "settled", delivered: false })));
        Object.assign(c.w, { chain: "used", [stop]: true });
        c.repeat = true;
        const r = await entry.call(c);
        assert.deepEqual([c.w.signs, r.paymentState], [1, "paid"], JSON.stringify(reasonsOf(r)));
      });
    }
    test(`${name}, ${rail}: allowRepeatPayment buys again after a payment that went through`, async (t) => {
      const c = await unclear(t, entry, rail);
      Object.assign(c.w, { chain: "used", seller: "ok" });
      c.repeat = true;
      const r = await entry.call(c);
      assert.deepEqual([c.w.signs, r.paymentState], [2, "paid"], JSON.stringify(reasonsOf(r)));
    });
  }
}

// Another call is still paying when this one starts, and its payment settles before this one reserves.
for (const name of REPEATABLE) {
  for (const rail of ENTRIES[name].rails) {
    for (const named of [false, true]) {
      test(`${name}, ${rail}: a payment settles during a repeat purchase, ${named ? "and repeatOfRowId names it: bought again" : "stopped"}`, async (t) => {
        const c = await unclear(t, ENTRIES[name], rail);
        editRows(c, (rows) => rows.map((row) => ({ ...row, state: "reserved" })));
        const [{ id }] = ledgerRows(c.folder.spend);
        const inner = c.w.fetch;
        let settled = false;
        c.w.fetch = async (input, init) => {
          if (!settled) {
            settled = true;
            editRows(c, (rows) => rows.map((row) => ({ ...row, state: "settled", delivered: true })));
          }
          return inner(input, init);
        };
        Object.assign(c.w, { chain: "used", seller: "ok" });
        c.repeat = true;
        if (named) c.repeatOf = id;
        const r = await ENTRIES[name].call(c);
        assert.equal(settled, true);
        assert.equal(c.w.signs, named ? 2 : 1, JSON.stringify(reasonsOf(r)));
      });
    }
  }
}

// A payment that went through is open in one of two ways, and every way to pay with reason codes says which one.
// payChecked has no reason codes: its refusedBy is already_paid for both.
const ANSWERS = {
  "the seller gave no answer": { fields: { delivered: false, answerPending: false }, missed: false },
  "the answer did not reach the caller": { fields: { delivered: true, answerPending: true, answerSavedPath: "/tmp/answer.bin" }, missed: true },
};
for (const [name, entry] of Object.entries(ENTRIES).filter(([name]) => name !== "payChecked")) {
  for (const rail of entry.rails) {
    for (const [answer, { fields, missed }] of Object.entries(ANSWERS)) {
      for (const stop of [null, "sellerDown"]) {
        test(`${name}, ${rail}, ${stop ?? "no other stop"}, ${answer}: the reason codes or the record say so`, async (t) => {
          const c = await unclear(t, entry, rail);
          editRows(c, (rows) => rows.map((row) => ({ ...row, state: "settled", ...fields })));
          Object.assign(c.w, { chain: "used", seller: "ok", ...(stop === null ? {} : { [stop]: true }) });
          const r = await entry.call(c);
          const codes = reasonsOf(r).join(" ");
          assert.deepEqual([c.w.signs, r.paymentState], [1, "paid"], codes);
          assert.equal(codes.includes("answer_not_delivered") || r.previousPayment?.answerPending === true, missed, codes);
          if (stop === null) assert.equal(codes.includes("answer_not_delivered"), missed, codes);
          if (r.previousPayment) assert.equal(r.previousPayment.answerSavedPath, fields.answerSavedPath);
        });
      }
    }
  }
}

for (const hold of [true, false]) {
  test(`payOrRefuse without a spend ledger, answer ${hold ? "not delivered" : "delivered"}`, async (t) => {
    t.after(resetPaymentGuardForTests);
    resetPaymentGuardForTests();
    const w = Object.assign(earlierPaymentWorld({ rail: "evm" }), { chain: "used", seller: "ok" });
    const buy = () => payOrRefuse({ payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, fetch: w.fetch, chainCheckMs: 0, holdUntilAcknowledged: hold });
    assert.equal((await buy()).status, "paid");
    const r = await buy();
    if (!hold) return assert.deepEqual([w.signs, r.status], [2, "paid"]);
    assert.deepEqual([w.signs, r.paymentState, r.decision.reason_codes.slice(-2)], [1, "paid", ["previous_payment_settled", "answer_not_delivered"]]);
  });
}

for (const [answer, { fields, missed }] of Object.entries(ANSWERS)) {
  test(`findEarlierPayment, svm, ${answer}: the reason codes say so`, async (t) => {
    const c = await unclear(t, ENTRIES.payOrRefuse, "svm");
    editRows(c, (rows) => rows.map((row) => ({ ...row, state: "settled", ...fields })));
    const r = await findEarlierPayment({ url: URL_A, payer: null, fetch: c.w.fetch, spendLedger: c.ledger, svmRpcUrl: c.w.svm.rpcUrl });
    assert.deepEqual([r.paymentState, r.reasonCodes?.join(" ").includes("answer_not_delivered")], ["paid", missed], JSON.stringify(r));
  });
}

test("a ledger that holds only an approval request is not_paid", async (t) => {
  const c = await unclear(t, ENTRIES.payOrRefuse, "evm");
  editRows(c, ([row]) => [{ ...row, id: crypto.randomUUID(), kind: "approval_hold", state: "reserved", amountMicros: "0", evm: null }]);
  c.w.sellerDown = true;
  const r = await ENTRIES.payOrRefuse.call(c);
  assert.deepEqual([r.paymentState, c.w.signs], ["not_paid", 1], JSON.stringify(reasonsOf(r)));
});

test("an open payment past the number of rows one call reads stays may_have_paid", async (t) => {
  const c = await unclear(t, ENTRIES.payOrRefuse, "evm");
  const copies = (n) => (rows) => Array.from({ length: n }, (_, i) => ({
    ...rows[0], id: crypto.randomUUID(), at: rows[0].at - i, evm: { ...rows[0].evm, nonce: `0x${String(i + 1).repeat(64)}` },
  }));
  Object.assign(c.w, { chain: "expired", sellerDown: true });
  for (const [n, state] of [[5, "not_paid"], [6, "may_have_paid"]]) {
    editRows(c, copies(n));
    const r = await ENTRIES.payOrRefuse.call(c);
    assert.equal(r.paymentState, state, `${n} rows: ${JSON.stringify(reasonsOf(r))}`);
  }
});

test("several open payments are read on the chain side by side", async (t) => {
  const c = await unclear(t, ENTRIES.payOrRefuse, "evm");
  editRows(c, (rows) => [1, 2, 3, 4, 5].map((i) => ({ ...rows[0], id: crypto.randomUUID(), evm: { ...rows[0].evm, nonce: `0x${String(i).repeat(64)}` } })));
  Object.assign(c.w, { chain: "expired", sellerDown: true });
  const { fetch } = c.w;
  let open = 0;
  let most = 0;
  c.w.fetch = async (url, init) => {
    if (String(url) !== EVM_RPC) return fetch(url, init);
    most = Math.max(most, (open += 1));
    await new Promise((r) => setTimeout(r, 5));
    open -= 1;
    return fetch(url, init);
  };
  assert.equal((await ENTRIES.payOrRefuse.call(c)).paymentState, "not_paid");
  assert.equal(most, 5);
});

/** A request that nobody answers. It ends only through its own signal, as with a real fetch. */
const unanswered = (signal) => new Promise((_, reject) => {
  if (signal?.aborted) reject(signal.reason);
  signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
});

/** The parts of a request that never end, and when the caller gives up. */
for (const [where, silent] of Object.entries({
  "the seller and the chain are silent": (url) => url === URL_A || url === EVM_RPC,
  "vet402 and the chain are silent": (url) => url.includes("/resources/") || url === EVM_RPC,
  "only the chain is silent": (url) => url === EVM_RPC,
})) {
  test(`createVet402Fetch returns when the caller aborts: ${where}`, async (t) => {
    const c = await unclear(t, ENTRIES.pay, "evm");
    if (where.startsWith("only")) c.w.sellerDown = true;
    const { fetch } = c.w;
    c.w.fetch = (input, init) => (silent(String(input)) ? unanswered(init?.signal) : fetch(input, init));
    const controller = new AbortController();
    const started = performance.now();
    setTimeout(() => controller.abort(), 50);
    const err = await createVet402Fetch({ account: c.w.account, maxUsd: 0.05, ...common(c) })(URL_A, { signal: controller.signal }).catch((e) => e);
    assert.equal(err.name, "AbortError");
    assert.equal(err.vet402PayResult.paymentState, "may_have_paid", JSON.stringify(err.vet402PayResult.reasonCodes));
    assert.equal(c.w.signs, 1);
    assert.ok(performance.now() - started < 1_000, `${Math.round(performance.now() - started)} ms`);
  });
}

const signalOf = (input, init) => init?.signal ?? (input instanceof Request ? input.signal : undefined);
const isPaid = (init) => new Headers(init?.headers).has("payment-signature");
/** One `createVet402Fetch` call of a new job, with its ledger, a journal in memory, and a way to abort it. */
function abortable(t, over = {}) {
  const folder = tempFolder(t);
  const c = { w: Object.assign(earlierPaymentWorld(), { seller: "ok", chain: "live" }, over), folder, ledger: open(folder) };
  const kept = new Map();
  const controller = new AbortController();
  c.journal = { get: (key) => kept.get(key) ?? null, put: (key, record) => { kept.set(key, record); c.onPut?.(record); } };
  c.abort = () => controller.abort();
  const run = (init) => createVet402Fetch({ account: c.w.account, maxUsd: 0.05, paymentJournal: c.journal, ...common(c), fetch: (...a) => c.w.fetch(...a) })(URL_A, init);
  c.call = () => run({ signal: controller.signal }).catch((e) => e);
  c.again = () => run(undefined);
  return c;
}

test("createVet402Fetch: an abort just before the signature asks the wallet nothing, and the next call pays", async (t) => {
  const c = abortable(t);
  c.onPut = (record) => { if (record.state === "signing") c.abort(); };
  const err = await c.call();
  assert.equal(err.name, "AbortError");
  assert.deepEqual([c.w.signs, err.vet402PayResult.signed, err.vet402PayResult.paymentState], [0, false, "not_paid"], JSON.stringify(err.vet402PayResult.reasonCodes));
  assert.deepEqual(ledgerRows(c.folder.spend).map((r) => r.state), ["released"]);
  c.onPut = undefined;
  assert.equal((await c.again()).status, 200);
  assert.equal(c.w.signs, 1);
});

test("createVet402Fetch: an abort while the wallet signs is may_have_paid, and holds only until that payment expired unused", async (t) => {
  const c = abortable(t);
  const { signTypedData } = c.w.account;
  c.w.account.signTypedData = (typed) => { c.abort(); return signTypedData(typed); };
  const err = await c.call();
  assert.deepEqual([c.w.signs, c.w.sent.length, err.vet402PayResult.signed, err.vet402PayResult.paymentState], [1, 0, true, "may_have_paid"]);
  c.w.account.signTypedData = signTypedData;
  await assert.rejects(c.again());
  assert.equal(c.w.signs, 1);
  c.w.chain = "expired";
  assert.equal((await c.again()).status, 200);
  assert.equal(c.w.signs, 2);
});

for (const [chain, state] of [["used", "paid"], ["live", "may_have_paid"], ["broken", "may_have_paid"]]) {
  test(`createVet402Fetch: an abort after the signed request was sent, payment ${chain} on the chain: ${state}`, async (t) => {
    const c = abortable(t, { chain });
    const { fetch } = c.w;
    c.w.fetch = (input, init) => {
      if (!isPaid(init)) return fetch(input, init);
      setTimeout(c.abort, 5);
      return unanswered(signalOf(input, init));
    };
    const err = await c.call();
    assert.equal(err.name, "AbortError");
    assert.deepEqual([c.w.signs, err.vet402PayResult.signed, err.vet402PayResult.paymentState], [1, true, state], JSON.stringify(err.vet402PayResult.reasonCodes));
  });
}

test("createVet402Fetch returns when the caller aborts during the second unpaid read of the seller", async (t) => {
  const c = abortable(t);
  const { fetch } = c.w;
  let asked = 0;
  c.w.fetch = (input, init) => {
    if (String(input) !== URL_A || (asked += 1) < 2) return fetch(input, init);
    setTimeout(c.abort, 20);
    return unanswered(signalOf(input, init));
  };
  const started = performance.now();
  const err = await c.call();
  assert.equal(err.name, "AbortError");
  assert.deepEqual([asked, c.w.signs, err.vet402PayResult.paymentState], [2, 0, "not_paid"], JSON.stringify(err.vet402PayResult.reasonCodes));
  assert.ok(performance.now() - started < 1_000, `${Math.round(performance.now() - started)} ms`);
});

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
  assert.deepEqual([c.w.signs, r.status, r.paymentState, r.reasonCodes], [1, "paid_outcome_unknown", "paid", ["previous_payment_settled", "answer_not_delivered"]]);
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
