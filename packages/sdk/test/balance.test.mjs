// With checkBalance, a wallet that cannot cover the payment is not asked to sign, and the same call works once it can.
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VersionedTransaction } from "@solana/web3.js";
import {
  buyFindAndBuy, createFilePaymentJournal, createFindAndPaySignatureStore, findAndPay, PAY_REFUSE_REASONS, pay, payOrRefuse, quoteFindAndBuy, safePay,
} from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { BASE, DEVNET_GENESIS, earlierPaymentWorld, EVM_PAYEE, ledgerRows, SOLANA, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "data" };
const PRICE = 10_000;
const codes = (r) => r.reasonCodes ?? r.decision.reason_codes;
const shortOf = (r) => (r.decision ?? r).balance_shortfall;

function buyers(t, { rail = "evm", rules = null, fetch, ...world } = {}) {
  const folder = tempFolder(t);
  const w = Object.assign(earlierPaymentWorld({ rail }), { seller: "ok", ...world });
  if (rules !== null) writeFileSync(join(folder.dir, "rules.json"), JSON.stringify(rules), { mode: 0o600 });
  const spendLedger = createFileSpendLedger({ dir: folder.spend, rulesPath: rules === null ? null : join(folder.dir, "rules.json") });
  const common = (over) => ({ fetch: fetch === undefined ? w.fetch : fetch(w), spendLedger, checkBalance: true, ...over });
  const evm = (over) => common({ account: w.account, maxUsd: 0.01, ...over });
  const by = {
    payOrRefuse: (over = {}) => payOrRefuse({ payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, ...common(over) }),
    pay: (over = {}) => pay(URL_A, undefined, evm(over)),
    safePay: (over = {}) => safePay(URL_A, undefined, evm(over)),
    findAndPay: (over = {}) => findAndPay(JOB, undefined, evm({ signatureStore: createFindAndPaySignatureStore(), ...over })),
    buyFindAndBuy: (over = {}) => buyFindAndBuy(JOB, evm({ spendDir: folder.spend, ...over })),
  };
  const rows = () => (existsSync(join(folder.spend, "ledger-v1.json")) ? ledgerRows(folder.spend) : []);
  return { w, by, rows, folder };
}

for (const name of ["payOrRefuse", "pay", "safePay", "findAndPay", "buyFindAndBuy"]) {
  test(`${name}: too little USDC signs nothing and leaves no row, and the same call pays right after USDC was added`, async (t) => {
    const { w, by, rows } = buyers(t);
    for (const [balance, shown] of [[0, "0.00"], [PRICE - 1, "0.009999"]]) {
      w.balance = balance;
      const r = await by[name]();
      assert.deepEqual([r.status, r.paymentState, w.signs, rows().length], ["refused", "not_paid", 0, 0], codes(r).join());
      assert.ok(codes(r).includes("payer_insufficient_balance"), codes(r).join());
      assert.deepEqual(shortOf(r), {
        network: BASE, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", address: w.account.address,
        balance_usdc: shown, held_usdc: "0.00", required_usdc: "0.01",
      });
    }
    assert.deepEqual(w.balanceOf, { token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", owner: w.account.address });
    w.balance = PRICE;
    const paid = await by[name]();
    assert.deepEqual([paid.status, paid.paymentState, w.signs, rows().length], ["paid", "paid", 1, 1], codes(paid).join());
    assert.equal(shortOf(paid), undefined);
    assert.ok(!codes(paid).includes("balance_unchecked"));
  });
}

test("a balance that cannot be read, or belongs to another chain, does not stop the payment, and the result says so", async (t) => {
  for (const name of ["payOrRefuse", "pay", "safePay", "findAndPay", "buyFindAndBuy"]) {
    for (const world of [{}, { balance: 0, chainId: "0x1" }]) {
      const { w, by } = buyers(t, world);
      const r = await by[name]();
      assert.deepEqual([r.status, w.signs], ["paid", 1], `${name} ${codes(r)}`);
      assert.ok(codes(r).includes("balance_unchecked"), `${name} ${codes(r)}`);
      resetPaymentGuardForTests();
    }
  }
  const { w, by } = buyers(t, { balance: 0 });
  const r = await by.pay({ rpcUrl: null });
  assert.deepEqual([r.status, w.signs, codes(r).includes("balance_unchecked")], ["paid", 1, true]);
});

test("an RPC that does not answer is waited for 3 seconds", async (t) => {
  // The fetch of payOrRefuse is the caller's own, and this one does not listen to the abort signal.
  for (const [name, rail] of [["pay", "evm"], ["payOrRefuse", "evm"], ["payOrRefuse", "svm"]]) {
    const { w, by } = buyers(t, { rail, balance: "slow" });
    const from = performance.now();
    const r = await Promise.race([by[name](), new Promise((done) => setTimeout(done, 6_000, null))]);
    const took = performance.now() - from;
    assert.ok(took > 2_900 && took < 4_500, `${name} ${rail} ${took}`);
    assert.deepEqual([r.status, w.signs], ["paid", 1], codes(r).join());
    assert.ok(codes(r).includes("balance_unchecked"));
    resetPaymentGuardForTests();
  }
});

test("without checkBalance the balance is not read", async (t) => {
  const { w, by } = buyers(t, { balance: 0 });
  const r = await by.pay({ checkBalance: undefined });
  assert.deepEqual([r.status, w.signs, w.balanceOf, codes(r)], ["paid", 1, undefined, codes(r).filter((c) => c !== "balance_unchecked")]);
});

test("the balance is read once, after the seller and vet402 were asked", async (t) => {
  const { w, by } = buyers(t, { balance: PRICE });
  await by.safePay();
  assert.deepEqual(w.rpc.filter((c) => c.method === "eth_chainId").length, 1);
  const other = buyers(t, { balance: 0, limit: { on: "decision", status: 503, error: "x" } });
  await other.by.safePay();
  assert.equal(other.w.rpc.length, 0);
});

test("a spending limit is named before the balance", async (t) => {
  const { by, w } = buyers(t, { balance: 0, rules: { version: 1, rules: { maxPerTxUsd: 0.005, maxPerDayUsd: 1 } } });
  const r = await by.pay();
  assert.deepEqual([r.spend_rule, shortOf(r), w.signs], ["max_per_tx", undefined, 0], codes(r).join());
  assert.ok(codes(r).includes("spend_rule_refused"));
});

test("without a ledger the balance is compared too, and a journal keeps no payment", async (t) => {
  const { w, by, folder } = buyers(t, { balance: 0 });
  const dir = join(folder.dir, "payments");
  const over = { spendLedger: undefined, paymentJournal: createFilePaymentJournal(dir) };
  const r = await by.pay(over);
  assert.deepEqual([r.status, w.signs, existsSync(dir) ? readdirSync(dir).length : 0], ["refused", 0, 0], codes(r).join());
  w.balance = PRICE;
  assert.equal((await by.pay(over)).status, "paid");
  // A ledger that cannot be read, where no rules apply, does not stop a payment either. The balance still does.
  const broken = buyers(t, { balance: 0 });
  writeFileSync(join(broken.folder.spend, "ledger-v1.json"), "{", { mode: 0o600 });
  const second = await broken.by.pay();
  assert.deepEqual([second.status, broken.w.signs, codes(second).includes("payer_insufficient_balance")], ["refused", 0, true], codes(second).join());
});

test("a payment that has not finished is taken off the balance, until it can no longer settle", async (t) => {
  const { w, by, rows } = buyers(t, { balance: PRICE, seller: "lost", chain: "live" });
  const first = await by.pay({ idempotencyKey: "one", chainCheckMs: 0 });
  assert.equal(first.paymentState, "may_have_paid", codes(first).join());
  w.seller = "ok";
  const second = await by.pay({ idempotencyKey: "two" });
  assert.deepEqual([second.status, second.paymentState, w.signs, rows().length], ["refused", "not_paid", 1, 1], codes(second).join());
  assert.deepEqual([shortOf(second).balance_usdc, shortOf(second).held_usdc], ["0.01", "0.01"]);
  w.balance = 2 * PRICE;
  assert.equal((await by.pay({ idempotencyKey: "two" })).status, "paid");
  // The first one expires and is not counted any more.
  const until = Number(rows()[0].evm.validBefore) * 1000 + 1_000;
  w.balance = PRICE;
  t.mock.method(Date, "now", () => until);
  const late = await by.pay({ idempotencyKey: "three" });
  assert.equal(late.status, "paid", codes(late).join());
});

test("two purchases at the same time with USDC for one: one is signed", async (t) => {
  const { w, by, rows } = buyers(t, { balance: PRICE });
  const both = await Promise.all(["one", "two"].map((idempotencyKey) => by.pay({ idempotencyKey })));
  assert.deepEqual([both.map((r) => r.status).sort(), w.signs, rows().length], [["paid", "refused"], 1, 1], both.map(codes).join(" | "));
  assert.ok(codes(both.find((r) => r.status === "refused")).includes("payer_insufficient_balance"));
});

test("a payment that finished after the balance was read is taken off it", async (t) => {
  let hold = null;
  const { w, by } = buyers(t, {
    balance: PRICE,
    fetch: (world) => async (url, init) => {
      const answer = await world.fetch(url, init);
      if (hold !== null && String(init?.body).includes("0x70a08231")) { const wait = hold; hold = null; await wait(); }
      return answer;
    },
  });
  hold = async () => { assert.equal((await by.pay({ idempotencyKey: "one" })).status, "paid"); };
  const second = await by.pay({ idempotencyKey: "two" });
  assert.deepEqual([second.status, w.signs, shortOf(second)?.held_usdc], ["refused", 1, "0.01"], codes(second).join());
});

test("rows of another wallet, chain or token, a payment that was not sent and an approval hold take nothing off", async (t) => {
  const { by, w, rows, folder } = buyers(t, { balance: PRICE, seller: "lost", chain: "live" });
  await by.pay({ idempotencyKey: "one", chainCheckMs: 0 });
  const [row] = rows();
  const file = join(folder.spend, "ledger-v1.json");
  w.seller = "ok";
  let n = 0;
  const statusWith = async (change) => {
    resetPaymentGuardForTests();
    writeFileSync(file, JSON.stringify({ version: 1, rulesSeen: false, rows: [{ ...row, ...change }] }), { mode: 0o600 });
    return (await by.pay({ idempotencyKey: `other ${(n += 1)}` })).status;
  };
  assert.equal(await statusWith({}), "refused");
  assert.equal(await statusWith({ payer: row.payer.toUpperCase().replace("0X", "0x") }), "refused");
  for (const change of [
    { payer: EVM_PAYEE }, { network: "eip155:84532" }, { asset: EVM_PAYEE }, { state: "unknown", sent: false }, { state: "released" },
    { state: "settled", delivered: true }, { kind: "approval_hold", amountMicros: "0" },
  ]) assert.equal(await statusWith(change), "paid", JSON.stringify(change));
});

test("on Solana the token account of the wallet is read", async (t) => {
  for (const balance of ["none", 0, PRICE - 1]) {
    const { w, by, rows } = buyers(t, { rail: "svm", balance });
    const r = await by.payOrRefuse();
    assert.deepEqual([r.status, w.signs, rows().length], ["refused", 0, 0], codes(r).join());
    assert.deepEqual([shortOf(r).network, shortOf(r).address], [SOLANA, w.svm.account.address]);
    assert.notEqual(w.tokenAccount, w.svm.account.address);
    w.balance = PRICE;
    const paid = await by.payOrRefuse();
    assert.deepEqual([paid.status, w.signs], ["paid", 1], codes(paid).join());
    // The payment leaves from the account that was read.
    const { message } = VersionedTransaction.deserialize(Buffer.from(w.sent[0], "base64"));
    const transfer = message.compiledInstructions.find((i) => i.accountKeyIndexes.length === 4);
    assert.equal(message.staticAccountKeys[transfer.accountKeyIndexes[0]].toBase58(), w.tokenAccount);
    resetPaymentGuardForTests();
  }
  const { w, by } = buyers(t, { rail: "svm", balance: 0 });
  w.sol.genesis = DEVNET_GENESIS;
  const r = await by.payOrRefuse();
  assert.deepEqual([r.status, codes(r).includes("balance_unchecked")], ["paid", true], codes(r).join());
});

test("on Solana the balance is compared without a ledger too", async (t) => {
  const { w, by } = buyers(t, { rail: "svm", balance: PRICE - 1 });
  const r = await by.payOrRefuse({ spendLedger: undefined });
  assert.deepEqual([r.status, w.signs, shortOf(r)?.address], ["refused", 0, w.svm.account.address], codes(r).join());
  w.balance = PRICE;
  assert.equal((await by.payOrRefuse({ spendLedger: undefined })).status, "paid");
});

test("an unfinished Solana payment is taken off the balance for two minutes", async (t) => {
  const { w, by } = buyers(t, { rail: "svm", balance: PRICE, seller: "lost" });
  await by.payOrRefuse({ idempotencyKey: "one" });
  w.seller = "ok";
  assert.equal((await by.payOrRefuse({ idempotencyKey: "two" })).status, "refused");
  const later = Date.now() + 121_000;
  t.mock.method(Date, "now", () => later);
  const r = await by.payOrRefuse({ idempotencyKey: "two" });
  assert.equal(r.status, "paid", codes(r).join());
});

const URL_B = "https://cheap.test/api/data";
/** URL_B is a second seller. It answers like the first one, and every request to it is counted. */
const withSecondSeller = (seen, edit) => (w) => async (input, init) => {
  const url = String(input);
  if (url === URL_B) { seen.push(url); return w.fetch(URL_A, init); }
  const res = await w.fetch(input, init);
  const body = edit(url);
  return body === null ? res : new Response(JSON.stringify({ ...(await res.json()), ...body }), { status: 200, headers: { "content-type": "application/json" } });
};

test("findAndPay and buyFindAndBuy do not go on to another seller when the wallet cannot cover the first", async (t) => {
  const rows = [URL_A, URL_B].map((url) => ({ url, host: new URL(url).host }));
  for (const name of ["findAndPay", "buyFindAndBuy"]) {
    const seen = [];
    const { w, by } = buyers(t, { balance: 0, fetch: withSecondSeller(seen, (url) => (url.includes("/find?") ? { alternatives: rows } : null)) });
    const r = await by[name]();
    assert.deepEqual([r.status, w.signs, seen, shortOf(r)?.required_usdc], ["refused", 0, [], "0.01"], `${name} ${codes(r)}`);
  }
});

test("safePay does not go on to an alternative when the wallet cannot cover the seller", async (t) => {
  const HASH = "a".repeat(64);
  const alternatives = [URL_B, `${URL_B}/2`].map((resourceUrl) => ({ resourceUrl, network: BASE, inputShapeHash: HASH, deliveredCount: 3 }));
  const run = async (recommendation, allowWarn) => {
    const seen = [];
    const edit = (url) => (url.includes("/resources/") ? { alternatives, inputShapeHash: HASH, recommendation: seen.length === 0 ? recommendation : "ALLOW" } : null);
    const { w, by } = buyers(t, { balance: 0, fetch: withSecondSeller(seen, edit) });
    const r = await by.safePay({ allowWarn, maxUsd: 0.05, maxAttempts: 5, fallback: "same-use" });
    assert.deepEqual([r.status, w.signs], ["refused", 0], codes(r).join());
    return { r, seen };
  };
  const warned = await run("WARN", true);
  assert.deepEqual([warned.seen, warned.r.attempts.length, shortOf(warned.r)?.balance_usdc], [[], 1, "0.00"], codes(warned.r).join());
  // The first seller is blocked, so the next one is tried. It cannot be covered, so the one after it is not.
  const blocked = await run("BLOCK", false);
  assert.deepEqual([blocked.r.attempts.length, shortOf(blocked.r)?.balance_usdc], [2, "0.00"], codes(blocked.r).join());
});

test("a quote stays good after the refusal", async (t) => {
  const { w, by, folder } = buyers(t, { balance: 0 });
  const { quoteId } = await quoteFindAndBuy(JOB, { account: w.account, spendDir: folder.spend, maxUsd: 0.01, fetch: w.fetch });
  const r = await by.buyFindAndBuy({ quoteId });
  assert.ok(codes(r).includes("payer_insufficient_balance"), codes(r).join());
  w.balance = PRICE;
  const paid = await by.buyFindAndBuy({ quoteId });
  assert.deepEqual([paid.status, w.signs], ["paid", 1], codes(paid).join());
});

test("a payment that finished before the balance was read is not taken off it, also when its clock ran ahead", async (t) => {
  const { by, w, rows, folder } = buyers(t, { balance: PRICE });
  await by.pay({ idempotencyKey: "one" });
  const [row] = rows();
  let n = 0;
  for (const [ahead, status] of [[3_600_000, "paid"], [25 * 3_600_000, "paid"], [30_000, "refused"]]) {
    resetPaymentGuardForTests();
    const at = Date.now() + ahead;
    writeFileSync(join(folder.spend, "ledger-v1.json"), JSON.stringify({ version: 1, rulesSeen: false, rows: [{ ...row, at, updatedAt: at }] }), { mode: 0o600 });
    const r = await by.pay({ idempotencyKey: `ahead ${(n += 1)}` });
    assert.equal(r.status, status, `${ahead} ${codes(r)}`);
  }
  assert.equal(w.signs, 3);
});

test("a refused repeat leaves the earlier payment remembered, without a ledger and a journal too", async (t) => {
  const refusals = {
    balance: [(w) => { w.balance = 0; }, (w) => { w.balance = 5 * PRICE; }],
    wallet: [(w) => { w.wallet = "decline"; }, (w) => { w.wallet = "sign"; }],
    verdict: [(w) => { w.decisionDown = true; }, (w) => { w.decisionDown = false; }],
    seller: [(w) => { w.sellerDown = true; }, (w) => { w.sellerDown = false; }],
  };
  for (const name of ["payOrRefuse", "pay", "safePay"]) {
    for (const [why, [refuse, undo]] of Object.entries(refusals)) {
      const { w, by } = buyers(t, { balance: 5 * PRICE, seller: "lost", chain: "used" });
      const buy = (over) => by[name]({ spendLedger: undefined, chainCheckMs: 0, ...over });
      await buy();
      w.seller = "ok";
      refuse(w);
      await buy({ allowRepeatPayment: true }).catch(() => null);
      undo(w);
      const again = await buy();
      assert.deepEqual([w.signs, again.paymentState], [1, "paid"], `${name} ${why} ${codes(again)}`);
      assert.ok(codes(again).includes("previous_payment_settled"), `${name} ${why} ${codes(again)}`);
      assert.equal((await buy({ allowRepeatPayment: true })).paymentState, "paid");
      assert.equal(w.signs, 2, `${name} ${why}`);
      resetPaymentGuardForTests();
    }
  }
});

test("the reason is one of the refuse reasons", () => {
  assert.ok(PAY_REFUSE_REASONS.includes("payer_insufficient_balance"));
});
