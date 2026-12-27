// The records around a payment: the spend ledger, the store of payChecked, the saved quote and the session budget.
// Each test states what a record says after an unclear payment, a refusal or a wallet that did not sign.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFindAndPaySignatureStore, findAndPay, payChecked, payOrRefuse } from "../dist/index.js";
import { buyFindAndBuy, createSessionSpendReserve, quoteFindAndBuy } from "../dist/find-and-buy.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import * as spendLedgerModule from "../dist/spend-ledger.js";
import { BASE, earlierPaymentWorld, ledgerRows, SOL_RPC, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "weather" };
const ledgerIn = (folder, over = {}) => createFileSpendLedger({ dir: folder.spend, rulesPath: null, ...over });
const pay = (w, over = {}) => payOrRefuse({ payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, fetch: w.fetch, chainCheckMs: 0, ...over });
const reasons = (r) => r.decision.reason_codes;

// --- The spend ledger follows what the chain shows ---

for (const rail of ["evm", "svm"]) {
  for (const [chain, row] of [["expired", { state: "released" }], ["used", { state: "settled", delivered: false }]]) {
    test(`${rail}: once the chain shows a payment ${chain}, the ledger row says so too`, async (t) => {
      const folder = tempFolder(t);
      const w = earlierPaymentWorld({ rail });
      await pay(w, { spendLedger: ledgerIn(folder) });
      assert.equal(ledgerRows(folder.spend)[0].state, "unknown");
      const id = ledgerRows(folder.spend)[0].id;
      w.chain = chain;
      // A call for the same request that carries no ledger still corrects the row of the payment it looked at.
      w.seller = "ok";
      await pay(w);
      const after = ledgerRows(folder.spend).find((r) => r.id === id);
      assert.deepEqual({ state: after.state, ...(chain === "used" ? { delivered: after.delivered } : {}) }, row);
    });
  }
}

test("a Solana payment is looked up at svm.rpcUrl, and rpcUrl is never asked about it", async (t) => {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld({ rail: "svm" });
  await pay(w, { spendLedger: ledgerIn(folder) });
  resetPaymentGuardForTests();
  w.chain = "used";
  w.rpc.length = 0;
  const r = await pay(w, { spendLedger: ledgerIn(folder), rpcUrl: "https://mainnet.base.org" });
  assert.ok(reasons(r).includes("previous_payment_settled"), JSON.stringify(reasons(r)));
  assert.deepEqual([...new Set(w.rpc.map((c) => c.url))], [SOL_RPC]);
});

test("a Base call held by a Solana row has no Solana RPC, so it stops and signs nothing", async (t) => {
  const folder = tempFolder(t);
  const job = "ab".repeat(32);
  const sol = earlierPaymentWorld({ rail: "svm" });
  await pay(sol, { spendLedger: ledgerIn(folder), jobKeys: [job] });
  const evm = earlierPaymentWorld();
  evm.chain = "expired";
  const r = await pay(evm, { spendLedger: ledgerIn(folder), jobKeys: [job] });
  assert.deepEqual([evm.signs, r.paymentState], [0, "may_have_paid"]);
  assert.deepEqual(evm.rpc, []);
});

// --- findAndPay ---

const find = (w, memory, over = {}) => findAndPay(JOB, undefined, { account: w.account, fetch: w.fetch, chainCheckMs: 0, signatureStore: memory, ...over });

test("findAndPay: two calls after an expired payment make one new signature", async () => {
  const w = earlierPaymentWorld();
  const memory = createFindAndPaySignatureStore();
  await find(w, memory);
  w.chain = "expired";
  w.seller = "ok";
  const both = await Promise.all([find(w, memory), find(w, memory)]);
  assert.equal(w.signs, 2);
  assert.equal(both.filter((r) => r.status === "paid").length, 1);
});

test("findAndPay: a payment found on the chain comes back with its transaction, without another chain read the next time", async () => {
  const w = earlierPaymentWorld();
  const memory = createFindAndPaySignatureStore();
  await find(w, memory);
  w.chain = "used";
  const r = await find(w, memory);
  assert.equal(r.paymentState, "paid");
  assert.match(r.evidence.txHash, /^0x[0-9a-f]{64}$/);
  w.chain = "broken";
  assert.equal((await find(w, memory)).paymentState, "paid");
  assert.equal(w.signs, 1);
});

test("findAndPay: a kept record without its authorization holds the job", async () => {
  const w = earlierPaymentWorld();
  const memory = createFindAndPaySignatureStore();
  const older = { get: (k) => { const r = memory.get(k); if (r === undefined) return undefined; const { authorization: _drop, ...rest } = r; return rest; }, put: memory.put };
  await find(w, older);
  w.chain = "expired";
  const r = await find(w, older);
  assert.deepEqual([w.signs, r.paymentState, r.reasonCodes], [1, "may_have_paid", ["already_signed"]]);
});

test("findAndPay: rpcUrl null reads nothing and holds the job", async () => {
  const w = earlierPaymentWorld();
  const memory = createFindAndPaySignatureStore();
  await find(w, memory);
  w.chain = "expired";
  w.rpc.length = 0;
  const r = await find(w, memory, { rpcUrl: null });
  assert.deepEqual([w.signs, r.paymentState, w.rpc.length], [1, "may_have_paid", 0]);
});

// --- A wallet that does not sign ---

const buyOptions = (w, folder, over = {}) => ({ account: w.account, fetch: w.fetch, spendDir: folder.spend, spendLedger: ledgerIn(folder), maxUsd: 0.05, ...over });

for (const quoted of [false, true]) {
  for (const code of [4001, "EACCES", "ECONNREFUSED", "ENOENT"]) {
    test(`a buy ${quoted ? "with" : "without"} a quote whose wallet throws ${code}: not paid, and everything it held is given back`, async (t) => {
      const folder = tempFolder(t);
      const w = Object.assign(earlierPaymentWorld(), { seller: "ok", wallet: "decline", walletErrorCode: code });
      const sessionSpend = createSessionSpendReserve(0.05);
      const over = { sessionSpend };
      if (quoted) over.quoteId = (await quoteFindAndBuy(JOB, buyOptions(w, folder))).quoteId;
      const r = await buyFindAndBuy(JOB, buyOptions(w, folder, over));
      assert.deepEqual([r.status, r.paymentState, r.reasonCodes, r.spentUsd], ["refused", "not_paid", ["wallet_did_not_sign"], 0]);
      assert.deepEqual(ledgerRows(folder.spend).filter((row) => row.state !== "released"), []);
      assert.equal(sessionSpend.tryReserve(50_000n), true, "the whole session budget is free");
      sessionSpend.release(50_000n);
      w.wallet = "sign";
      const again = await buyFindAndBuy(JOB, buyOptions(w, folder, over));
      assert.deepEqual([again.status, again.paymentState, w.signs], ["paid", "paid", 1], JSON.stringify(again.reasonCodes));
    });
  }
}

// --- quote then buy ---

test("a quoted buy held by an earlier payment says so and carries the record of that payment", async (t) => {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld();
  await buyFindAndBuy(JOB, buyOptions(w, folder));
  const nonce = ledgerRows(folder.spend)[0].evm.nonce;
  for (const [chain, state, code] of [["live", "may_have_paid", "previous_payment_pending"], ["used", "paid", "previous_payment_settled"]]) {
    const { quoteId } = await quoteFindAndBuy(JOB, buyOptions(w, folder));
    w.chain = chain;
    const r = await buyFindAndBuy(JOB, buyOptions(w, folder, { quoteId }));
    assert.deepEqual([r.paymentState, r.reasonCodes, r.previousPayment.nonce, w.signs], [state, [code], nonce, 1]);
    assert.notEqual(r.status, "refused");
  }
});

// --- payChecked ---

const checked = (w, folder, over = {}) =>
  payChecked({ url: URL_A, amountUsd: 0.01, rules: { requireAllow: true }, ...w.payer, fetch: w.fetch, chainCheckMs: 0, store: folder.store, ...over });
const priced = (micros) => Object.assign(earlierPaymentWorld({ amount: micros }), { seller: "ok" });

test("payChecked: the per-payment cap in the rules is the cap of the payment", async (t) => {
  const w = priced("2000000");
  const r = await checked(w, tempFolder(t), { amountUsd: 2, rules: { requireAllow: true, maxPerTxUsd: 5 } });
  assert.deepEqual([r.paid, r.paymentState, w.signs], [true, "paid", 1], JSON.stringify(r));
});

test("payChecked: without a cap in the rules a payment above 1 USD is refused with its reason", async (t) => {
  const w = priced("2000000");
  const r = await checked(w, tempFolder(t), { amountUsd: 2 });
  assert.deepEqual([r.paid, r.paymentState, r.refusedBy, w.signs], [false, "not_paid", "price_above_ceiling", 0]);
});

test("payChecked: a seller that asks for more than the cap in the rules is refused", async (t) => {
  const w = priced("6000000");
  const r = await checked(w, tempFolder(t), { amountUsd: 5, rules: { requireAllow: true, maxPerTxUsd: 5 } });
  assert.deepEqual([r.paid, w.signs], [false, 0]);
  assert.equal(typeof r.refusedBy, "string");
});

test("payChecked: a refusal by payOrRefuse names a reason that a later call can read back", async (t) => {
  const folder = tempFolder(t);
  const w = priced("2000000");
  const name = { amountUsd: 2, idempotencyKey: "over" };
  assert.equal((await checked(w, folder, name)).refusedBy, "price_above_ceiling");
  assert.equal((await checked(w, folder, name)).refusedBy, "price_above_ceiling");
});

test("payChecked: a name whose call ended before a signature can be used again", async (t) => {
  const cases = {
    decision_unavailable: { before: (w) => { w.decisionDown = true; }, after: (w) => { w.decisionDown = false; }, rules: {} },
    payment_error: { before: (w) => { w.wallet = "decline"; }, after: (w) => { w.wallet = "sign"; }, rules: { requireAllow: true } },
    require_allow: { before: (w) => { w.decisionDown = true; }, after: (w) => { w.decisionDown = false; }, rules: { requireAllow: true } },
  };
  for (const [refusedBy, c] of Object.entries(cases)) {
    const folder = tempFolder(t);
    const w = priced("10000");
    const over = { idempotencyKey: "job", rules: c.rules };
    c.before(w);
    const first = await checked(w, folder, over);
    assert.deepEqual([first.refusedBy, first.paymentState], [refusedBy, "not_paid"]);
    c.after(w);
    const second = await checked(w, folder, over);
    assert.deepEqual([second.paid, w.signs], [true, 1], `${refusedBy}: ${JSON.stringify(second)}`);
    await checked(w, folder, over);
    assert.equal(w.signs, 1, "a name that paid is not paid again");
  }
});

test("payChecked: a name stopped by a cap can pay once the cap has room", async (t) => {
  const folder = tempFolder(t);
  const w = priced("10000");
  const rules = { requireAllow: true, maxCountPerHour: 1 };
  await checked(w, folder, { rules });
  assert.equal((await checked(w, folder, { rules, idempotencyKey: "job" })).refusedBy, "max_count_per_hour");
  const lines = readFileSync(folder.store, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const l of lines) if (l.payChecked?.spend) l.payChecked.spend.at -= 2 * 3_600_000;
  writeFileSync(folder.store, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  assert.equal((await checked(w, folder, { rules, idempotencyKey: "job" })).paid, true);
});

test("payChecked: a payment on its way counts toward the caps and holds its name, also when that name was refused before", async (t) => {
  const folder = tempFolder(t);
  const w = priced("10000");
  const rules = { maxCountPerHour: 1 };
  w.decisionDown = true;
  assert.equal((await checked(w, folder, { rules, idempotencyKey: "job" })).refusedBy, "decision_unavailable");
  w.decisionDown = false;
  let open;
  const gate = new Promise((r) => { open = r; });
  let arrived;
  const atSeller = new Promise((r) => { arrived = r; });
  const slow = async (url, init) => {
    if (String(url) === URL_A && new Headers(init?.headers).has("payment-signature")) { arrived(); await gate; }
    return w.fetch(url, init);
  };
  const running = checked(w, folder, { rules, idempotencyKey: "job", fetch: slow });
  await Promise.race([atSeller, running.then((r) => assert.fail(`the payment did not reach the seller: ${JSON.stringify(r)}`))]);
  assert.equal((await checked(w, folder, { rules, idempotencyKey: "job" })).refusedBy, "payment_pending");
  assert.equal((await checked(w, folder, { rules })).refusedBy, "max_count_per_hour");
  open();
  assert.equal((await running).paid, true);
  assert.equal(w.signs, 1);
});

test("payChecked: a saved Solana result without the block facts stays may_have_paid", async (t) => {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld({ rail: "svm" });
  await checked(w, folder, { idempotencyKey: "job" });
  const lines = readFileSync(folder.store, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const l of lines) {
    const svm = l.payChecked?.result?.receipt?.retry?.svm;
    if (svm) { delete svm.lastValidBlockHeight; delete svm.signedSlot; }
  }
  writeFileSync(folder.store, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  resetPaymentGuardForTests();
  w.chain = "expired";
  const r = await checked(w, folder, { idempotencyKey: "job" });
  assert.deepEqual([r.paymentState, w.signs], ["may_have_paid", 1]);
});

// --- The ledger file ---

const NOW = Date.now();
const MIN = 60_000;
const hold = (nowMs) => ({
  nowMs, network: BASE, testnet: false, payer: `0x${"dd".repeat(20)}`, payTo: `0x${"cc".repeat(20)}`, asset: "usdc", host: "seller.test",
  resourceId: "r", requestKey: "a".repeat(64), named: false, jobKeys: [], tool: "find_and_pay",
});

test("a payment approval read back from the file ends when the approval server said", async (t) => {
  const folder = tempFolder(t);
  const first = await ledgerIn(folder).beginApprovalHold(hold(NOW));
  assert.equal(first.ok, true, JSON.stringify(first));
  const approvalExpiresAt = new Date(NOW + 15 * MIN).toISOString();
  const kept = await ledgerIn(folder).finalizeApprovalHold({ nowMs: NOW, rowId: first.rowId, approvalUrl: "https://vet402.com/approve/x", approvalExpiresAt });
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal((await ledgerIn(folder).beginApprovalHold(hold(NOW + 14 * MIN))).ok, false);
  assert.equal((await ledgerIn(folder).beginApprovalHold(hold(NOW + 16 * MIN))).ok, true);
});

const fullRow = {
  id: "row-1", state: "settled", kind: "payment", at: NOW, updatedAt: NOW, amountMicros: "10000", network: BASE, testnet: false,
  payer: "p", payTo: "x", asset: "a", host: "seller.test", resourceId: "r", requestKey: "a".repeat(64), named: false, jobKeys: [],
  evm: { nonce: "0x1", validAfter: "0", validBefore: "1" }, svm: { memo: "m", messageB64: "aGk=", lastValidBlockHeight: 1, signedSlot: 2 },
  txHash: "0x1", delivered: true, answerPending: false, answerSavedPath: "/tmp/x", sent: true, tool: "t",
  approvalUrl: "https://vet402.com/approve/x", approvalExpiresAt: new Date(NOW).toISOString(),
};

test("every field a ledger row may hold is read back", () => {
  assert.deepEqual(Object.keys(fullRow).sort(), [...spendLedgerModule.SPEND_LEDGER_ROW_FIELDS].sort());
  assert.deepEqual(spendLedgerModule.validateSpendLedgerRow(fullRow), fullRow);
});

test("an approval time that is not a date is left out, and the row is still read", () => {
  for (const bad of ["soon", "", 5, null]) {
    const row = spendLedgerModule.validateSpendLedgerRow({ ...fullRow, approvalExpiresAt: bad });
    assert.notEqual(row, null, String(bad));
    assert.equal("approvalExpiresAt" in row, false, String(bad));
  }
});

// --- A ledger that cannot be used ---

function writeLedgerFile(folder, text) {
  writeFileSync(join(folder.spend, "ledger-v1.json"), text, { mode: 0o600 });
  writeFileSync(join(folder.spend, "initialized"), "1\n", { mode: 0o600 });
}
const emptyLedger = (rulesSeen) => JSON.stringify({ version: 1, rulesSeen, rows: [] });
const TROUBLE = {
  spend_ledger_busy: (folder) => {
    writeFileSync(join(folder.spend, "ledger.lock"), JSON.stringify({ pid: process.pid, hostname: "here", token: "held" }), { mode: 0o600 });
    return () => {};
  },
  spend_ledger_unwritable: (folder) => {
    chmodSync(folder.spend, 0o500);
    return () => chmodSync(folder.spend, 0o700);
  },
};
const LEDGERS = [
  ["had spend rules", (f) => writeLedgerFile(f, emptyLedger(true)), 0],
  ["cannot be read", (f) => { writeLedgerFile(f, emptyLedger(false)); chmodSync(join(f.spend, "ledger-v1.json"), 0o000); }, 0],
  ["is not a ledger", (f) => writeLedgerFile(f, "{"), 0],
  ["never had spend rules", (f) => writeLedgerFile(f, emptyLedger(false)), 1],
  ["does not exist yet", () => {}, 1],
];
for (const [code, trouble] of Object.entries(TROUBLE)) {
  for (const [what, write, signs] of LEDGERS) {
    test(`${code} while no rules file is there and the ledger ${what}: ${signs} signature(s)`, { skip: process.getuid?.() === 0 }, async (t) => {
      const folder = tempFolder(t);
      write(folder);
      const undo = trouble(folder);
      try {
        const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
        const r = await pay(w, { spendLedger: ledgerIn(folder, { hostname: "here", testing: { lockWaitMs: 60 } }) });
        assert.equal(w.signs, signs, JSON.stringify(reasons(r)));
        assert.ok(reasons(r).includes(code), JSON.stringify(reasons(r)));
      } finally {
        undo();
      }
    });
  }
}

test("a ledger folder whose parent is a file holds no ledger: 1 signature(s) while no rules file is there", async (t) => {
  const folder = tempFolder(t);
  const parent = join(folder.dir, "home");
  writeFileSync(parent, "");
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  const r = await pay(w, { spendLedger: ledgerIn({ ...folder, spend: join(parent, ".vet402", "spend") }) });
  assert.deepEqual([r.status, w.signs], ["paid", 1], JSON.stringify(reasons(r)));
  assert.ok(reasons(r).some((word) => word.startsWith("spend_ledger_")), JSON.stringify(reasons(r)));
});
