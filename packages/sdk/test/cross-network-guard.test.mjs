// The same request on Base and on Celo is one purchase. This release does not pay on Celo. These tests hold the rules a
// payment there will need: a signed payment on one chain holds the request on the other, in memory, in the journal and
// on the spend ledger. The Celo side calls the guard directly, because every paying function refuses that chain.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { CHAIN_PROFILES, profileFor } from "../dist/chain-profile.js";
import { findBuyJobKeySha256, findBuyJobMaterial } from "../dist/find-buy-job.js";
import {
  buyFindAndBuy, createMemoryPaymentJournal, findAndPay, findEarlierPayment, pay, payOrRefuse, quoteFindAndBuy, safePay, siblingRequestKeys,
} from "../dist/index.js";
import { checkEvmPayment, resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { AUTHORIZATION_USED_TOPIC, checkJournalRecord } from "../dist/safe-pay-journal.js";
import { ledgerTestnetForNetwork, SpendLedgerRefusal } from "../dist/spend-ledger.js";
import { BASE, begin, CELO, fetchOf, nextNonce, PAY_TO, PAYER, rpcOf, signs, stores, tempDir, URL_ } from "./_cross-network.mjs";
import { explore } from "./_interleavings.mjs";
import { FIND_JOB, basicSeller, findBuyWorld, SELLER_A } from "./_find-and-buy-harness.mjs";
import { payToOf, world } from "./_safe-pay-harness.mjs";
import { rulesFile } from "./_spend-ledger-pay-harness.mjs";

const PAIRS = [[BASE, CELO], [CELO, BASE]];
const BASE_RPC = "https://mainnet.base.org";
const CELO_RPC = "https://forno.celo.org";
const nowSec = () => Math.floor(Date.now() / 1000);

/** Another process that shares the disk: nothing is remembered in memory. */
// It also starts in a later millisecond. A purchase that starts in the millisecond of a delivery counts as one that ran
// at the same time, so without this the tests would depend on how fast the machine is.
const otherProcess = () => {
  resetPaymentGuardForTests();
  const before = Date.now();
  while (Date.now() === before) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
};

/** Signs, and ends without an answer from the seller. */
async function leaveOpen(profile, options) {
  const call = await begin(profile, options);
  assert.equal(await call.sign(), true, `${profile.name} signs the first payment`);
  await call.claim.hold({ settled: false, txHash: null });
  return call;
}
async function deliver(profile, options) {
  const call = await begin(profile, options);
  assert.equal(await call.sign(), true, `${profile.name} signs`);
  await call.claim.complete(null);
  return call;
}

/** Base through a paying function, with a fake seller and a fake vet402. The RPC does not answer. */
function basePurchase({ journal, ledger, named, url = URL_, ...rest }) {
  const w = world({ [url]: basicSeller() });
  return {
    signs: () => w.seen.eip3009.length,
    run: () => payOrRefuse({
      payee: payToOf(0), resource: url, amountUsd: 0.01, account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, policy: { maxPerTxUsd: 1 },
      ...(journal === undefined ? {} : { paymentJournal: journal }), ...(ledger === undefined ? {} : { spendLedger: ledger }),
      ...(named === undefined ? {} : { idempotencyKey: named }), ...rest,
    }),
  };
}

// ---------- G0: the door ----------

test("G0 celo is not payable yet", async () => {
  let requests = 0;
  let wallet = 0;
  const account = { address: PAYER, signTypedData: async () => { wallet += 1; return `0x${"ab".repeat(65)}`; } };
  const fetch = async () => { requests += 1; return new Response("{}", { status: 402 }); };
  const common = { account, fetch, network: "celo", maxUsd: 1 };
  await assert.rejects(pay(URL_, undefined, common), /invalid_network/);
  await assert.rejects(safePay(URL_, undefined, common), /invalid_network/);
  await assert.rejects(payOrRefuse({ ...common, payee: PAY_TO, resource: URL_, amountUsd: 0.01 }), /invalid_network/);
  await assert.rejects(findAndPay({ url: URL_ }, undefined, { ...common, fetch: async () => {
    return Response.json({ call: "plain_get", alternatives: [{ url: URL_, host: "seller-a.test" }] });
  } }), /invalid_network/);
  assert.equal(requests, 0);
  assert.equal(wallet, 0);
  assert.throws(() => profileFor("celo"), /invalid_network/);
  assert.equal(CHAIN_PROFILES.celo.payable, false);
});

// ---------- G1: one request on two chains ----------

test("siblingRequestKeys: the other mainnets of a request, none for a testnet or a Solana wallet", async () => {
  const request = { network: BASE.network, payer: PAYER, resource: URL_, request: { method: "GET" } };
  const [celo, ...rest] = await siblingRequestKeys(request);
  assert.deepEqual(rest, []);
  assert.equal(celo.profile, CELO);
  assert.match(celo.key, /^vet402:request:/);
  assert.match(celo.ledgerKey, /^[0-9a-f]{64}$/);
  assert.equal(celo.markKey, `done:${celo.ledgerKey}`);
  assert.deepEqual((await siblingRequestKeys({ ...request, network: CELO.network })).map((s) => s.profile), [BASE]);
  assert.deepEqual(await siblingRequestKeys({ ...request, network: CHAIN_PROFILES["base-sepolia"].network }), []);
  assert.deepEqual(await siblingRequestKeys({ ...request, network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", payer: "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT" }), []);
  const [named] = await siblingRequestKeys({ ...request, idempotencyKey: "order-1" });
  assert.equal(named.key, "order-1");
  assert.notEqual(named.ledgerKey, celo.ledgerKey);
});

for (const [first, second] of PAIRS) {
  const title = first === BASE ? "open Base payment holds Celo" : "open Celo payment holds Base";

  test(`G1 memory: ${title}`, async () => {
    // Two journals and two ledgers, so only memory can tell. `scope` is what makes it one job.
    const a = stores();
    const scopeless = { journal: null, ledger: null };
    if (first === BASE) await leaveOpen(first, scopeless);
    else await leaveOpen(first, { ...a, journal: null, keptIn: a.journal });
    const b = stores();
    const call = await begin(second, second === CELO ? { ...b, journal: null, keptIn: b.journal } : scopeless);
    assert.equal(call.earlier.ok, false);
    assert.equal(call.earlier.reason, "previous_payment_pending");
    assert.equal(call.claim, null);
  });

  test(`G1 journal: ${title}`, async () => {
    const a = stores();
    const open = await leaveOpen(first, { ...a, ...(first === BASE ? { ledger: null } : {}) });
    otherProcess();
    // A ledger without the first payment, so only the journal can tell.
    const call = await begin(second, { journal: a.journal, ledger: stores().ledger });
    assert.equal(call.earlier.ok, false);
    assert.equal(call.earlier.reason, "previous_payment_pending");
    assert.equal(call.earlier.record.nonce, open.nonce);
  });

  test(`G1 a delivered ${first.name} payment lets a later ${second.name} purchase through`, async () => {
    const a = stores();
    await deliver(first, a);
    otherProcess();
    assert.equal(await signs(second, a), true);
  });
}

test("G1 journal: a payment that is open on Celo stops payOrRefuse on Base, and is named", async () => {
  const a = stores();
  const open = await leaveOpen(CELO, a);
  otherProcess();
  const base = basePurchase({ journal: a.journal });
  const result = await base.run();
  assert.equal(base.signs(), 0);
  assert.equal(result.status, "refused");
  assert.equal(result.paymentState, "may_have_paid");
  assert.equal(result.previousPayment.nonce, open.nonce);
  assert.equal(result.previousPayment.chainId, 42220);
});

test("G1 a call that stops early still tells of the payment on the other chain", async () => {
  const down = { fetch: async () => { throw new TypeError("fetch failed"); }, rpcUrl: null };
  const account = { address: PAYER, signTypedData: async () => assert.fail("asked the wallet") };
  const byJournal = stores();
  const open = await leaveOpen(CELO, byJournal);
  otherProcess();
  const one = await pay(URL_, undefined, { account, ...down, paymentJournal: byJournal.journal });
  assert.equal(one.paymentState, "may_have_paid");
  assert.equal(one.previousPayment.nonce, open.nonce);
  const two = await safePay(URL_, undefined, { account, ...down, paymentJournal: byJournal.journal });
  assert.equal(two.status, "authorization_pending");
  // Only the ledger knows.
  const byLedger = stores();
  await leaveOpen(CELO, { ...byLedger, journal: null, keptIn: byLedger.journal });
  otherProcess();
  const three = await pay(URL_, undefined, { account, ...down, spendLedger: byLedger.ledger });
  assert.equal(three.paymentState, "may_have_paid");
  const four = await payOrRefuse({
    payee: PAY_TO, resource: URL_, amountUsd: 5, account, ...down, spendLedger: byLedger.ledger, policy: { maxPerTxUsd: 1 },
  });
  assert.equal(four.status, "refused");
  assert.equal(four.paymentState, "may_have_paid");
});

test("G1 a call that stops early reads the record under the other chain's own key", async () => {
  const down = { fetch: async () => { throw new TypeError("fetch failed"); }, rpcUrl: null };
  const account = { address: PAYER, signTypedData: async () => assert.fail("asked the wallet") };
  const a = stores();
  const open = await leaveOpen(CELO, a);
  // The copy under the Base key is not there, as when the process ended right after the wallet answered.
  const [{ key: baseKey }] = open.crossChain.siblings;
  await a.journal.put(baseKey, { ...(await a.journal.get(baseKey)), state: "unsigned" });
  const common = { account, ...down, paymentJournal: a.journal };
  for (const [name, run] of [
    ["pay", () => pay(URL_, undefined, common)],
    ["safePay", () => safePay(URL_, undefined, common)],
    ["payOrRefuse", () => payOrRefuse({ ...common, payee: PAY_TO, resource: URL_, amountUsd: 5, policy: { maxPerTxUsd: 1 } })],
  ]) {
    otherProcess();
    const result = await run();
    assert.equal(result.paymentState, "may_have_paid", name);
    assert.equal(result.previousPayment.nonce, open.nonce, name);
  }
});

test("G1 delivered while the seller is asked, by a machine whose clock is behind", async () => {
  const [celo] = await siblingRequestKeys({ network: BASE.network, payer: PAYER, resource: URL_, request: { method: "GET" } });
  for (const [name, run] of [
    ["pay", (o) => pay(URL_, undefined, o)],
    ["safePay", (o) => safePay(URL_, undefined, o)],
    ["payOrRefuse", (o) => payOrRefuse({ ...o, payee: payToOf(0), resource: URL_, amountUsd: 0.01, policy: { maxPerTxUsd: 1 } })],
  ]) {
    const { journal } = stores();
    const w = world({ [URL_]: basicSeller() });
    const mark = {
      idempotencyKey: celo.markKey, resource: URL_, network: CELO.network, chainId: CELO.chainId, payer: PAYER, payTo: PAY_TO, asset: CELO.asset, amount: "10000",
      nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() + 60), recordedAt: new Date(Date.now() - 3_600_000).toISOString(), state: "paid", delivered: true, txHash: null,
    };
    const fetch = async (url, init) => {
      if (String(url) === URL_) await journal.put(celo.markKey, mark);
      return w.fetchImpl(url, init);
    };
    const options = { account: w.signer, fetch, rpcUrl: null, chainCheckMs: 0, paymentJournal: journal };
    const result = await run(options);
    assert.equal(w.seen.eip3009.length, 0, name);
    assert.equal(result.paymentState, "paid", name);
    otherProcess();
    // The next call finds the mark at its start, so it is a new purchase.
    await run(options);
    assert.equal(w.seen.eip3009.length, 1, name);
    otherProcess();
  }
});

test("a damaged mark stops a call until the time a request is held for has passed", async () => {
  const a = stores();
  const done = await deliver(CELO, a);
  const [own] = done.crossChain.ownMarks;
  const dir = join(a.root, "payments");
  const [file] = readdirSync(dir).filter((f) => readFileSync(join(dir, f), "utf8").includes(own));
  writeFileSync(join(dir, file), "{", { mode: 0o600 });
  await assert.rejects(a.journal.get(own));
  const old = new Date(Date.now() - 400 * 24 * 3_600_000);
  utimesSync(join(dir, file), old, old);
  assert.equal(await a.journal.get(own), null);
});

test("delivery marks do not pile up: one per request, and none older than a day", async () => {
  const a = stores();
  const dir = join(a.root, "payments");
  const buy = async (resource) => {
    await deliver(BASE, { journal: a.journal, resource });
    otherProcess();
    return readdirSync(dir).filter((f) => f.startsWith("done-"));
  };
  const [first, ...rest] = await buy(URL_);
  assert.deepEqual(rest, []);
  for (let i = 0; i < 5; i += 1) assert.deepEqual(await buy(URL_), [first], "the same request writes over its mark");
  assert.equal((await buy("https://seller-b.test/a?token=secret")).length, 2);
  const open = await leaveOpen(BASE, { journal: a.journal, resource: "https://seller-c.test/a" });
  otherProcess();
  for (const file of readdirSync(dir)) {
    assert.equal(readFileSync(join(dir, file), "utf8").includes("secret"), false);
    const old = new Date(Date.now() - 25 * 3_600_000);
    utimesSync(join(dir, file), old, old);
  }
  const left = await buy("https://seller-d.test/a");
  assert.equal(left.length, 1, "only the new mark is left");
  assert.equal(left.includes(first), false);
  assert.equal((await a.journal.get(open.key)).nonce, open.nonce, "an open payment is not touched");
  assert.equal(readdirSync(dir).length, 2);
});

test("delivery marks: one that is written during the clean-up stays", async () => {
  const day = 25 * 3_600_000;
  // The other process writes after the age was read, after the old file was moved, or both times.
  for (const moments of [["stat"], ["rename"], ["stat", "rename"]]) {
    const at = moments.join(" and ");
    const a = stores();
    const dir = join(a.root, "payments");
    const done = await deliver(BASE, { journal: a.journal });
    otherProcess();
    const [key] = done.crossChain.ownMarks;
    const [name] = readdirSync(dir);
    const path = join(dir, name);
    const text = readFileSync(path, "utf8");
    const old = new Date(Date.now() - day);
    utimesSync(path, old, old);
    let nonce = null;
    const todo = new Set(moments);
    const real = { stat: fsPromises.stat, rename: fsPromises.rename };
    // The age is read once to find the file and once more before it is moved. The second one decides.
    let looks = 0;
    for (const moment of moments) {
      fsPromises[moment] = async (target, ...rest) => {
        const result = await real[moment](target, ...rest);
        if (target === path && (moment !== "stat" || (looks += 1) === 2) && todo.delete(moment)) {
          nonce = nextNonce();
          writeFileSync(path, text.replace(done.nonce, nonce), { mode: 0o600 });
        }
        return result;
      };
    }
    syncBuiltinESMExports();
    try {
      await deliver(BASE, { journal: a.journal, resource: "https://seller-d.test/a" });
    } finally {
      Object.assign(fsPromises, real);
      syncBuiltinESMExports();
    }
    otherProcess();
    assert.equal(todo.size, 0, at);
    assert.equal((await a.journal.get(key)).nonce, nonce, at);
    assert.equal(readdirSync(dir).length, 2, `${at}: nothing is left behind`);
  }
});

test("delivery marks: a file that a stopped process left goes after a day", async () => {
  const a = stores();
  const dir = join(a.root, "payments");
  await deliver(BASE, { journal: a.journal });
  otherProcess();
  const [name] = readdirSync(dir);
  for (const [suffix, age] of [["77.a1b2", 25], ["78.a1b2", 1]]) {
    writeFileSync(join(dir, `${name}.${suffix}`), "{", { mode: 0o600 });
    const at = new Date(Date.now() - age * 3_600_000);
    utimesSync(join(dir, `${name}.${suffix}`), at, at);
  }
  await deliver(BASE, { journal: a.journal });
  assert.deepEqual(readdirSync(dir).sort(), [name, `${name}.78.a1b2`]);
});

test("a delivery mark in a journal of your own does not answer for another URL", async () => {
  const rows = new Map();
  // Lists all it holds, the marks too, as a journal over a database would.
  const journal = { get: async (key) => rows.get(key) ?? null, put: async (key, record) => { rows.set(key, record); }, list: async () => [...rows.values()] };
  const buyer = basePurchase({ journal });
  const paid = await buyer.run();
  assert.equal(paid.paymentState, "paid");
  otherProcess();
  assert.equal([...rows.keys()].filter((key) => key.startsWith("done:")).length, 1);
  for (const url of ["https://seller-b.test/other", (seen) => seen === "https://seller-b.test/other"]) {
    const other = await findEarlierPayment({ url, payer: null, paymentJournal: journal, rpcUrl: null });
    assert.deepEqual([other.paymentState, other.unreadable], ["not_paid", false]);
  }
});

test("G1 ledger: both directions, and a 0.16.0 row", async () => {
  // A row of 0.16.0 has no key of another chain. `dropJobKeys` writes the row such a version would have written.
  const dropJobKeys = (spend) => {
    const path = join(spend, "ledger-v1.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    for (const row of file.rows) row.jobKeys = [];
    writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  };
  for (const old of [false, true]) {
    const a = stores();
    const w = world({ [URL_]: basicSeller(0, "10000", { paid: "fail500" }) });
    const paid = await payOrRefuse({
      payee: payToOf(0), resource: URL_, amountUsd: 0.01, account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, spendLedger: a.ledger,
    });
    assert.equal(paid.paymentState, "may_have_paid");
    if (old) dropJobKeys(a.spend);
    otherProcess();
    const celo = await begin(CELO, { ledger: a.ledger, journal: stores().journal });
    assert.equal(celo.earlier.ok, true, "the journal does not know");
    assert.equal(await celo.sign(), false);
    assert.equal(celo.refusal.code, "previous_payment_pending");

    const b = stores();
    await leaveOpen(CELO, b);
    if (old) dropJobKeys(b.spend);
    otherProcess();
    const back = basePurchase({ ledger: b.ledger });
    const result = await back.run();
    assert.equal(back.signs(), 0);
    assert.equal(result.paymentState, "may_have_paid");
    assert.equal(result.previousPayment.network, CELO.network);
  }
});

test("G1 ledger: the row of a Base payment names the same request on Celo", async () => {
  const a = stores();
  await basePurchase({ ledger: a.ledger, jobKeys: ["f".repeat(64)] }).run();
  const [celo] = await siblingRequestKeys({ network: BASE.network, payer: PAYER, resource: URL_, request: { method: "GET" } });
  const [row] = JSON.parse(readFileSync(join(a.spend, "ledger-v1.json"), "utf8")).rows;
  assert.deepEqual(row.jobKeys, ["f".repeat(64), celo.ledgerKey]);
});

test("G1 same process, both chains at once", async () => {
  // Memory alone: two ledgers and no common journal.
  const a = stores();
  const calls = await Promise.all([
    begin(BASE, { journal: null }), begin(CELO, { ledger: a.ledger, journal: null, keptIn: a.journal }),
  ]);
  const signed = await Promise.all(calls.map((c) => c.sign()));
  assert.deepEqual(signed.filter(Boolean).length, 1);

  const b = stores();
  const both = await Promise.all([begin(BASE, b), begin(CELO, b)]);
  assert.equal((await Promise.all(both.map((c) => c.sign()))).filter(Boolean).length, 1);
});

test("G1 same process: whichever of two calls takes the request first, the other one waits for it", async () => {
  const { claimPayment } = await import("../dist/payment-guard.js");
  const contexts = [];
  for (const profile of [BASE, CELO]) {
    const made = await begin(profile, { journal: null });
    await made.claim.release();
    contexts.push({
      key: made.key, profile, rpcUrl: null, fetch: fetchOf({}), journal: null, scope: null, named: false, allowRepeatPayment: false, crossChain: made.crossChain,
      spendLedger: null, ledgerFacts: null,
    });
  }
  for (const order of [[0, 1], [1, 0]]) {
    for (let ticks = 0; ticks <= 12; ticks += 1) {
      otherProcess();
      const [first, second] = order.map((i) => contexts[i]);
      const one = claimPayment(first);
      for (let i = 0; i < ticks; i += 1) await null;
      const claims = await Promise.all([one, claimPayment(second)]);
      assert.equal(claims.filter((c) => c.claim !== null).length, 1, `${first.profile.name} first, ${ticks} ticks ahead`);
    }
  }
});

test("G1 same process: a finished call frees the request on both chains, a refused one leaves the earlier payment", async () => {
  for (const [first, second] of PAIRS) {
    const a = stores();
    const refused = await begin(first, { ...a, wallet: () => { throw new Error("User rejected the request."); } });
    assert.equal(await refused.sign(), false);
    const next = await begin(second, a);
    assert.equal(next.earlier.ok, true, `${second.name} after ${first.name} was refused by the wallet`);
    assert.equal(await next.sign(), true);
    await next.claim.dead();
    const fetch = fetchOf({ "https://base.example": rpcOf(BASE, { headAheadSec: 120 }), "https://celo.example": rpcOf(CELO, { headAheadSec: 120 }) });
    const urls = { base: "https://base.example", celo: "https://celo.example" };
    assert.equal(await signs(first, { ...a, fetch, rpcUrl: urls[first.name], rpcUrls: urls }), true, `${first.name} after a payment that can never settle`);
    otherProcess();
  }
});

const base = { chain: "base", row: true };
const baseWithoutRow = { chain: "base", row: false };
const celo = { chain: "celo" };
for (const [title, calls, options] of [
  ["Base and Celo", [base, celo], { failures: true }],
  ["Base without a ledger row, and Celo", [baseWithoutRow, celo], { failures: true }],
  ["Celo twice", [celo, celo], { failures: true }],
  ["one name on Base and Celo", [base, celo], { named: true }],
  ["Base, and Celo twice", [base, celo, celo], {}],
  ["Base twice, and Celo", [base, base, celo], {}],
  ["Base without a ledger row, and Celo twice", [baseWithoutRow, celo, celo], {}],
]) {
  // With a journal of the caller's own that has only `get` and `put`, and with one that also has `create` and `swap`.
  for (const once of [false, true]) test(`G1 journal order: every interleaving signs at most once (${title}, ${once ? "conditional writes" : "get and put"})`, async () => {
    const seen = await explore(calls, { ...options, once });
    assert.deepEqual(seen.double.slice(0, 1), [], `${seen.double.length} of ${seen.states} states: two signatures for one request`);
    assert.deepEqual(seen.lost.slice(0, 1), [], `${seen.lost.length} of ${seen.states} states: a signature in no record`);
    assert.ok(seen.states > 200, `only ${seen.states} states`);
    // Buying again after an answer stays possible.
    if (options.named !== true) assert.ok(seen.twiceBought > 0);
  });
}

test("G1 copy never erases a Base record", async () => {
  const a = stores();
  let baseCall;
  const celo = await begin(CELO, {
    ...a,
    // While the Celo wallet is asked, a Base call of another process writes its record.
    wallet: async () => {
      baseCall = await a.journal.get(baseKey);
      await a.journal.put(baseKey, open);
      throw new Error("User rejected the request.");
    },
  });
  const [{ key: baseKey }] = celo.crossChain.siblings;
  const open = {
    idempotencyKey: baseKey, resource: URL_, network: BASE.network, chainId: BASE.chainId, payer: PAYER, payTo: PAY_TO, asset: BASE.asset, amount: "10000",
    nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() + 60), recordedAt: new Date().toISOString(), state: "signing", txHash: null,
  };
  assert.equal(await celo.sign(), false);
  assert.equal(baseCall, null, "nothing is written under the Base key before the wallet answers");
  assert.deepEqual(await a.journal.get(baseKey), open);
});

for (const conditional of [false, true]) test(`G1 a sent Celo payment is also found under the Base key, and only its own copy goes away (${conditional ? "conditional writes" : "get and put"})`, async () => {
  const kept = () => {
    const s = stores();
    return conditional ? s : { ...s, journal: { ...s.journal, create: undefined, swap: undefined } };
  };
  const a = kept();
  const call = await begin(CELO, a);
  assert.equal(await call.sign(), true);
  const [{ key: baseKey }] = call.crossChain.siblings;
  const copy = await a.journal.get(baseKey);
  assert.equal(copy.nonce, call.nonce);
  assert.equal(copy.network, CELO.network);
  assert.equal(copy.idempotencyKey, baseKey);
  const other = { ...copy, nonce: nextNonce() };
  await a.journal.put(baseKey, other);
  await call.claim.complete(null);
  assert.deepEqual(await a.journal.get(baseKey), other);

  const b = kept();
  const done = await deliver(CELO, b);
  assert.equal(await b.journal.get(baseKey), null);
  assert.equal(await b.journal.get(done.key), null);
});

test("G1 delivered during the other call", async () => {
  for (const [slow, quick, quickLedger] of [[CELO, BASE, false], [BASE, CELO, true]]) {
    const a = stores();
    // The ledger of the quick payment is another one, so only the mark can tell.
    const slowCall = await begin(slow, { journal: a.journal, ledger: slow === CELO ? a.ledger : null });
    assert.equal(slowCall.earlier.ok, true);
    const memory = await import("../dist/payment-guard.js?process=quick");
    await deliver(quick, { journal: a.journal, ledger: quickLedger ? stores().ledger : null, guard: memory });
    assert.equal(await slowCall.sign(), false, `${slow.name} stops`);
    assert.equal(slowCall.refusal.code, "previous_payment_settled");
    memory.resetPaymentGuardForTests();
    otherProcess();
  }
});

test("G1 a delivery after the call started, seen at the first look", async () => {
  const a = stores();
  const callStart = { atMs: Date.now() - 1_000, finishedIds: [] };
  await deliver(BASE, { journal: a.journal });
  otherProcess();
  const call = await begin(CELO, { ...a, callStart });
  assert.equal(call.earlier.ok, false);
  assert.equal(call.earlier.reason, "previous_payment_settled");
  // The same for a function that looked for a seller first and hands its start down.
  const b = stores();
  await deliver(CELO, b);
  otherProcess();
  const w = basePurchase({ journal: b.journal, ledger: stores().ledger, callStart });
  const result = await w.run();
  assert.equal(w.signs(), 0);
  assert.equal(result.paymentState, "paid");
  assert.equal(result.previousPayment.network, CELO.network);
});

test("G1 a delivery in the millisecond a call starts counts as one during the call", async () => {
  for (const [atMs, signed] of [[0, false], [-1, true]]) {
    const a = stores();
    const done = await deliver(CELO, a);
    const [own] = done.crossChain.ownMarks;
    otherProcess();
    const callStart = { atMs: Date.now(), finishedIds: [] };
    await a.journal.put(own, { ...(await a.journal.get(own)), recordedAt: new Date(callStart.atMs + atMs).toISOString() });
    const w = basePurchase({ journal: a.journal, ledger: stores().ledger, callStart });
    await w.run();
    assert.equal(w.signs() === 1, signed, String(atMs));
    otherProcess();
  }
});

test("G1 a mark from a clock that ran ahead does not hold a new purchase", async () => {
  const a = stores();
  const done = await deliver(CELO, a);
  const [own] = done.crossChain.ownMarks;
  await a.journal.put(own, { ...(await a.journal.get(own)), recordedAt: new Date(Date.now() + 3_600_000).toISOString() });
  otherProcess();
  assert.equal(await signs(BASE, a), true);
});

test("G1 mark failure keeps the record", async () => {
  const a = stores();
  const noMark = { ...a.journal, put: async (key, record) => { if (key.startsWith("done:")) throw new Error("disk full"); return a.journal.put(key, record); } };
  for (const [quick, slow] of PAIRS) {
    const call = await deliver(quick, { journal: noMark, ledger: quick === CELO ? a.ledger : null });
    assert.equal((await a.journal.get(call.key)).nonce, call.nonce);
    otherProcess();
    const next = await begin(slow, { journal: a.journal, ledger: stores().ledger });
    assert.equal(next.earlier.ok, false);
    await a.journal.put(call.key, { ...(await a.journal.get(call.key)), state: "unsigned" });
    otherProcess();
  }
});

test("G1 delivered before the call can be bought again", async () => {
  for (const [first, second] of PAIRS) {
    const a = stores();
    await deliver(first, { ...a, ...(first === BASE ? { ledger: null } : {}) });
    otherProcess();
    assert.equal(await signs(second, a), true);
    otherProcess();
  }
});

test("G1 a mark or a record of the other chain that cannot be read stops the call", async () => {
  const a = stores();
  for (const failing of ["done:", "vet402:request:"]) {
    for (const profile of [BASE, CELO]) {
      const siblings = await siblingRequestKeys({ network: profile.network, payer: PAYER, resource: URL_, request: { method: "GET" } });
      const bad = siblings.map((s) => (failing === "done:" ? s.markKey : s.key));
      let reads = 0;
      const journal = (after) => ({ ...a.journal, get: async (key) => {
        if (bad.includes(key) && (reads += 1) > after) throw new Error("disk error");
        return a.journal.get(key);
      } });
      const atStart = await begin(profile, { journal: journal(0), ledger: a.ledger });
      assert.equal(atStart.earlier.ok, false, `${profile.name} ${failing}`);
      assert.equal(atStart.earlier.detail, "journal_unreadable");
      reads = 0;
      const later = await begin(profile, { journal: journal(1), ledger: a.ledger });
      assert.equal(await later.sign(), false);
      assert.equal(later.asked, false);
      assert.match(later.refusal.message, /payment_journal_unreadable/);
      otherProcess();
      // Something is there, and it is not a record.
      if (failing === "done:") continue;
      reads = 0;
      const odd = { ...a.journal, get: async (key) => (bad.includes(key) && (reads += 1) > 1 ? { something: "else" } : a.journal.get(key)) };
      const unclear = await begin(profile, { journal: odd, ledger: a.ledger });
      assert.equal(await unclear.sign(), false, `${profile.name}, not a record`);
      assert.equal(unclear.asked, false);
      otherProcess();
    }
  }
});

test("G1 named key does not stop on itself", async () => {
  for (const profile of [BASE, CELO]) {
    const a = stores();
    assert.equal(await signs(profile, { ...a, named: "order-1" }), true);
    assert.equal((await a.journal.get("order-1")).network, profile.network);
    otherProcess();
  }
  // safePay writes the record of a named job itself.
  const a = stores();
  const w = world({ [URL_]: basicSeller() });
  const paid = await safePay(URL_, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: null, paymentJournal: a.journal, spendLedger: a.ledger, idempotencyKey: "order-1" });
  assert.equal(paid.status, "paid");
  assert.equal(w.seen.eip3009.length, 1);
});

test("G1 named key: a payment of the other chain that appears before the wallet is asked stops the call", async () => {
  const other = (profile, state) => ({
    idempotencyKey: "order-1", resource: URL_, network: profile.network, chainId: profile.chainId, payer: PAYER, payTo: PAY_TO, asset: profile.asset, amount: "10000",
    nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() + 60), recordedAt: new Date().toISOString(), state, txHash: null,
  });
  /** Puts `record` under the name right before read number `at`. */
  const appearsAt = (journal, at, record) => {
    let reads = 0;
    return { ...journal, get: async (key) => {
      if (key === "order-1" && (reads += 1) === at) await journal.put(key, record);
      return journal.get(key);
    } };
  };
  for (const [mine, theirs] of PAIRS) for (const at of [2, 3]) {
    const a = stores();
    const record = other(theirs, "signing");
    const call = await begin(mine, { journal: appearsAt(a.journal, at, record), ledger: a.ledger, named: "order-1" });
    assert.equal(await call.sign(), false, `${mine.name}, read ${at}`);
    assert.equal(call.asked, false);
    assert.equal(call.refusal.code, "previous_payment_pending");
    assert.deepEqual(await a.journal.get("order-1"), record, "the record of the other payment stays");
    otherProcess();
  }
  for (const at of [2, 3]) {
    const a = stores();
    const record = other(CELO, "signing");
    const w = world({ [URL_]: basicSeller() });
    const result = await safePay(URL_, undefined, {
      account: w.signer, fetch: w.fetchImpl, rpcUrl: null, paymentJournal: appearsAt(a.journal, at, record), idempotencyKey: "order-1",
    });
    assert.equal(w.seen.eip3009.length, 0, `safePay, read ${at}`);
    assert.equal(result.status, "authorization_pending");
    assert.equal(result.previousPayment.nonce, record.nonce);
    assert.deepEqual(await a.journal.get("order-1"), record);
    otherProcess();
  }
  // The wallet refuses, and by then the name belongs to another payment.
  const a = stores();
  const record = other(CELO, "signing");
  const w = world({ [URL_]: basicSeller() });
  const refusing = { address: w.signer.address, signTypedData: async () => { await a.journal.put("order-1", record); throw new Error("User rejected the request."); } };
  await assert.rejects(safePay(URL_, undefined, { account: refusing, fetch: w.fetchImpl, rpcUrl: null, paymentJournal: a.journal, idempotencyKey: "order-1" }), /User rejected/);
  assert.deepEqual(await a.journal.get("order-1"), record);
  otherProcess();
  const b = stores();
  const call = await begin(CELO, { ...b, named: "order-1", wallet: async () => { await b.journal.put("order-1", other(BASE, "signing")); throw new Error("User rejected the request."); } });
  assert.equal(await call.sign(), false);
  assert.equal((await b.journal.get("order-1")).network, BASE.network);
});

test("G1 alternative seller keeps the original request's keys", async () => {
  const ORIGINAL = "https://seller-a.test/api/original";
  const siblingsOf = (network, resource) => siblingRequestKeys({ network, payer: PAYER, resource, request: { method: "GET" } });
  // Celo pays another seller for the job. The original request then stays held on Base: ledger, journal and mark.
  const a = stores();
  const keys = await begin(CELO, { resource: ORIGINAL, journal: a.journal, ledger: a.ledger });
  await keys.claim.release();
  const call = await begin(CELO, { ...a, also: keys.crossChain });
  assert.equal(await call.sign(), true);
  const originalOnBase = (await siblingsOf(CELO.network, ORIGINAL))[0];
  const targetOnBase = (await siblingsOf(CELO.network, URL_))[0];
  const [row] = JSON.parse(readFileSync(join(a.spend, "ledger-v1.json"), "utf8")).rows.filter((r) => r.state === "reserved");
  assert.deepEqual([...row.jobKeys].sort(), [originalOnBase.ledgerKey, targetOnBase.ledgerKey].sort());
  for (const { key } of [originalOnBase, targetOnBase]) assert.equal((await a.journal.get(key)).nonce, call.nonce);
  otherProcess();
  const byLedger = basePurchase({ ledger: a.ledger, url: ORIGINAL });
  assert.equal((await byLedger.run()).paymentState, "may_have_paid");
  assert.equal(byLedger.signs(), 0);
  await call.claim.complete(null);
  const marks = [(await siblingsOf(BASE.network, ORIGINAL))[0].markKey, (await siblingsOf(BASE.network, URL_))[0].markKey];
  for (const mark of marks) assert.equal((await a.journal.get(mark)).nonce, call.nonce);
  for (const { key } of [originalOnBase, targetOnBase]) assert.equal(await a.journal.get(key), null);

  // safePay on Base pays the alternative: its row names both requests on Celo.
  otherProcess();
  const b = stores();
  const hash = "9".repeat(64);
  const w = world({
    [ORIGINAL]: basicSeller(0, "10000", { verdict: "BLOCK", hash, alternatives: [{ url: URL_, hash }] }), [URL_]: basicSeller(1, "10000", { hash, paid: "fail500" }),
  });
  await safePay(ORIGINAL, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, paymentJournal: b.journal, spendLedger: b.ledger });
  assert.equal(w.seen.eip3009.length, 1);
  otherProcess();
  for (const resource of [ORIGINAL, URL_]) {
    const celo = await begin(CELO, { resource, journal: stores().journal, ledger: b.ledger });
    assert.equal(await celo.sign(), false, `Celo for ${resource}`);
    assert.equal(celo.refusal.code, "previous_payment_pending");
  }
});

test("G1 release keeps the other chain's record", async () => {
  for (const [mine, theirs] of PAIRS) {
    const a = stores();
    const open = await leaveOpen(theirs, { ...a, ...(theirs === BASE ? { ledger: null } : {}) });
    const files = () => readdirSync(join(a.root, "payments")).sort().map((f) => [f, readFileSync(join(a.root, "payments", f), "utf8")]);
    const before = files();
    otherProcess();
    const call = await begin(mine, { journal: a.journal, ledger: stores().ledger });
    assert.equal(call.earlier.ok, false);
    assert.deepEqual(files(), before);
    assert.equal((await a.journal.get(open.key)).nonce, open.nonce);
    otherProcess();
  }
});

test("G1 an earlier purchase that is repeated keeps its record when the wallet refuses", async () => {
  // A journal that keeps answered payments, as a database would.
  const journal = { ...createMemoryPaymentJournal(), durable: () => true };
  const { ledger } = stores();
  const first = await deliver(CELO, { journal, ledger });
  otherProcess();
  const again = await begin(CELO, { journal, ledger, allowRepeatPayment: true, wallet: () => { throw new Error("User rejected the request."); } });
  assert.equal(await again.sign(), false);
  assert.equal((await journal.get(first.key)).nonce, first.nonce);
  otherProcess();
  assert.equal(await signs(BASE, { journal, ledger, allowRepeatPayment: true }), true, "a repeat may be paid on the other chain");
});

test("G1 the answer waits for its reader: the mark is written, the copy goes, the record stays", async () => {
  const a = stores();
  const call = await begin(CELO, { ...a, holdUntilAcknowledged: true });
  assert.equal(await call.sign(), true);
  await call.claim.complete(null);
  const kept = await a.journal.get(call.key);
  assert.equal(kept.answerPending, true);
  const mark = await a.journal.get(call.crossChain.ownMarks[0]);
  assert.equal(mark.nonce, call.nonce);
  assert.equal(Object.hasOwn(mark, "answerPending"), false);
  assert.equal(await a.journal.get(call.crossChain.siblings[0].key), null);
  assert.deepEqual((await a.journal.list()).map((r) => r.idempotencyKey), [call.key], "a mark is not a payment");
});

// ---------- G2: the name of a job ----------

test("G2 find-and-buy job key has no chain", async () => {
  assert.equal(findBuyJobMaterial(PAYER, { q: "weather" }), `${PAYER.toLowerCase()}\nq\nweather\nGET\nbase`);
  assert.equal(await findBuyJobKeySha256(PAYER, { q: "weather" }), "30271836b12e5c7d1fca9bc335453ad4beec6c6e86c25e021db105dee4f1b844");
});

// ---------- G3: one limit for both chains ----------

test("G3 celo row counts in the 24 h total", async () => {
  assert.equal(ledgerTestnetForNetwork(CELO.network), false);
  assert.equal(ledgerTestnetForNetwork(CHAIN_PROFILES["base-sepolia"].network), true);
  const a = stores({ rulesPath: rulesFile(tempDir(), 1) });
  await deliver(CELO, { ...a, amount: "600000" });
  otherProcess();
  const other = await begin(BASE, { ledger: a.ledger, resource: "https://seller-b.test/other", amount: "600000" });
  assert.equal(await other.sign(), false);
  assert.equal(other.refusal.code, "spend_rule_refused");
});

// ---------- G4: each record on its own chain ----------

const expired = (profile, over = {}) => ({
  idempotencyKey: "order-1", resource: URL_, network: profile.network, chainId: profile.chainId, payer: PAYER, payTo: PAY_TO, asset: profile.asset, amount: "10000",
  nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() - 60), recordedAt: new Date(Date.now() - 120_000).toISOString(), state: "failed", txHash: null, ...over,
});

test("G4 wrong-chain RPC never frees a Celo record", async () => {
  const check = (profile, rpc) => checkJournalRecord(expired(profile), { network: profile.name, rpc: async (m, p) => rpc.answer(m, p) });
  assert.deepEqual(await check(CELO, rpcOf(CELO, { chainId: 8453 })), { kind: "unverified", reason: "journal_rpc_unreadable" });
  assert.deepEqual(await check(CELO, { answer: (m, p) => { if (m === "eth_chainId") throw new Error("not served"); return rpcOf(CELO).answer(m, p); } }), { kind: "unverified", reason: "journal_rpc_unreadable" });
  assert.deepEqual(await check(CELO, rpcOf(CELO)), { kind: "expired_unused" });
  const base = rpcOf(BASE);
  assert.deepEqual(await check(BASE, base), { kind: "expired_unused" });
  assert.equal(base.calls.some((c) => c.method === "eth_chainId"), false, "a Base record is read as before");
});

test("G4 named key reads the record's chain", async () => {
  const a = stores();
  await a.journal.put("order-1", expired(BASE));
  const rpcs = { [BASE_RPC]: rpcOf(BASE), "https://celo.example": rpcOf(CELO) };
  assert.equal(await signs(CELO, { ...a, named: "order-1", rpcUrl: "https://celo.example", fetch: fetchOf(rpcs) }), true);
  assert.equal(rpcs["https://celo.example"].calls.length, 0);
  otherProcess();

  // safePay on Base, with a record of Celo under the name: open holds the job, expired unused lets it go.
  for (const [validBefore, status, asked] of [[nowSec() + 600, "authorization_pending", 0], [nowSec() - 60, "paid", 1]]) {
    const b = stores();
    await b.journal.put("order-1", expired(CELO, { validBefore: String(validBefore) }));
    const w = world({ [URL_]: basicSeller() });
    const named = { [BASE_RPC]: rpcOf(BASE), "https://my-celo.example": rpcOf(CELO) };
    const rpc = fetchOf(named);
    const fetch = async (url, init) => (Object.hasOwn(named, String(url)) ? rpc(url, init) : w.fetchImpl(url, init));
    const result = await safePay(URL_, undefined, { account: w.signer, fetch, paymentJournal: b.journal, idempotencyKey: "order-1", rpcUrls: { celo: "https://my-celo.example" } });
    assert.equal(result.status, status);
    assert.equal(w.seen.eip3009.length, asked);
    assert.ok(named["https://my-celo.example"].calls.length > 0);
    otherProcess();
  }
});

test("G4 findEarlierPayment uses one RPC per chain", async () => {
  const request = { url: URL_, payer: PAYER };
  for (const how of ["journal", "ledger", "memory", "any wallet"]) {
    const a = stores();
    const open = await leaveOpen(CELO, a);
    if (how !== "memory") otherProcess();
    const rpcs = { "https://base.example": rpcOf(BASE), "https://celo.example": rpcOf(CELO), [CELO_RPC]: rpcOf(CELO) };
    const where = {
      ...(how === "ledger" ? { spendLedger: a.ledger } : how === "memory" ? { journalScope: a.journal } : { paymentJournal: a.journal }),
      ...request, ...(how === "any wallet" ? { payer: null } : {}), rpcUrl: "https://base.example", fetch: fetchOf(rpcs),
    };
    const own = await findEarlierPayment({ ...where, rpcUrls: { celo: "https://celo.example" } });
    assert.equal(own.paymentState, "may_have_paid", how);
    assert.equal(own.previousPayment.nonce, open.nonce);
    assert.equal(rpcs["https://base.example"].calls.length, 0, `${how}: the RPC of Base is not asked about Celo`);
    assert.ok(rpcs["https://celo.example"].calls.length > 0);
    const publicOne = await findEarlierPayment(where);
    assert.equal(publicOne.paymentState, "may_have_paid");
    assert.ok(rpcs[CELO_RPC].calls.length > 0, `${how}: the public RPC without an entry`);
    const onBase = await findEarlierPayment({ ...where, network: "base" });
    assert.equal(onBase.paymentState, "may_have_paid", "a question about Base tells of the payment on Celo");
    let reads = 0;
    const none = await findEarlierPayment({ ...where, rpcUrl: null, fetch: async () => { reads += 1; throw new TypeError("fetch failed"); } });
    assert.equal(none.paymentState, "may_have_paid");
    assert.equal(reads, 0, `${how}: null reads no chain`);
    otherProcess();
  }
});

test("G4 rpcUrls takes http(s) URLs under chain names", async () => {
  const account = { address: PAYER, signTypedData: async () => assert.fail("asked the wallet") };
  const fetch = async () => assert.fail("sent a request");
  for (const rpcUrls of [null, "https://x.example", { mars: "https://x.example" }, { celo: "ftp://x.example" }, { celo: 1 }]) {
    const options = { account, fetch, rpcUrls };
    await assert.rejects(pay(URL_, undefined, options), /invalid_rpc_urls/);
    await assert.rejects(safePay(URL_, undefined, options), /invalid_rpc_urls/);
    await assert.rejects(findAndPay({ q: "weather" }, undefined, options), /invalid_rpc_urls/);
    await assert.rejects(payOrRefuse({ ...options, payee: PAY_TO, resource: URL_, amountUsd: 0.01 }), /invalid_rpc_urls/);
  }
});

// ---------- G5: finding the settlement ----------

test("G5 finds a Celo settlement 900 blocks back and chunks Base getLogs at 2000", async () => {
  const txHash = `0x${"7".repeat(64)}`;
  const head = 1_000_000n;
  const record = (profile, ageSec) => expired(profile, { recordedAt: new Date(Date.now() - ageSec * 1000).toISOString() });
  const lookup = async (profile, ageSec, blocksBack) => {
    const r = record(profile, ageSec);
    const ranges = [];
    const rpc = rpcOf(profile, { used: [r.nonce], logs: (q) => {
      const from = typeof q.fromBlock === "string" ? BigInt(q.fromBlock) : BigInt(q.fromBlock);
      const to = q.toBlock === "latest" ? head : typeof q.toBlock === "string" ? BigInt(q.toBlock) : BigInt(q.toBlock);
      ranges.push({ fromBlock: from, toBlock: to });
      assert.equal(q.topics[0], AUTHORIZATION_USED_TOPIC);
      const hitFrom = head - BigInt(blocksBack);
      return hitFrom >= from && hitFrom <= to ? [{ transactionHash: txHash, topics: q.topics }] : [];
    } });
    const seen = await checkEvmPayment({ record: r, profile, rpcUrl: "https://rpc.example", fetch: fetchOf({ "https://rpc.example": rpc }) });
    ranges.sort((a, b) => (a.fromBlock < b.fromBlock ? -1 : a.fromBlock > b.fromBlock ? 1 : 0));
    const blocks = ranges.reduce((sum, range) => sum + Number(range.toBlock - range.fromBlock + 1n), 0);
    return { seen, blocks, ranges };
  };
  assert.deepEqual((await lookup(CELO, 1000, 900)).seen, { kind: "used", txHash });
  assert.ok((await lookup(CELO, 80_000, 900)).blocks <= 5_000, "the public RPC reads 5000 blocks at a time");
  const slackSeconds = 100;
  const ageBlocks = 5_150;
  const base = await lookup(BASE, 1000, ageBlocks);
  const expected = Math.ceil((1000 + slackSeconds) / CHAIN_PROFILES.base.blockSeconds) + 150;
  assert.ok(base.blocks >= expected && base.blocks <= expected + Math.ceil(2 / CHAIN_PROFILES.base.blockSeconds));
  const wide = await lookup(BASE, 80_000, 90_000);
  assert.equal(wide.blocks, 90_000, "total Base coverage stays at logBlocks");
  assert.ok(wide.ranges.length > 1);
  for (const range of wide.ranges) {
    assert.ok(range.toBlock - range.fromBlock + 1n <= 2_000n);
  }
  for (let i = 1; i < wide.ranges.length; i++) {
    assert.equal(wide.ranges[i].fromBlock, wide.ranges[i - 1].toBlock + 1n);
  }
});

// ---------- G6: the name of the chain ----------

test("G6 previous payment names its own chain", async () => {
  const jobKey = await findBuyJobKeySha256(PAYER, { q: FIND_JOB });
  const a = stores();
  await leaveOpen(CELO, { ...a, jobKeys: [jobKey] });
  otherProcess();
  const w = findBuyWorld({ [SELLER_A]: basicSeller() });
  const rpcs = { "https://base.example": rpcOf(BASE), "https://celo.example": rpcOf(CELO) };
  const rpc = fetchOf(rpcs);
  const result = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: a.spend, spendLedger: a.ledger, maxUsd: 0.05, rpcUrl: "https://base.example", rpcUrls: { celo: "https://celo.example" },
    fetch: async (url, init) => (Object.hasOwn(rpcs, String(url)) ? rpc(url, init) : w.fetch(url, init)),
  });
  assert.equal(w.signs.length, 0);
  assert.equal(result.status, "paid_outcome_unknown");
  assert.equal(result.previousPayment.network, CELO.network);
  assert.equal(result.previousPayment.chainId, 42220);
  assert.equal(rpcs["https://base.example"].calls.length, 0);
  assert.ok(rpcs["https://celo.example"].calls.length > 0);
});

test("G6 a find-and-buy that stops before a purchase reads the earlier payment on its own chain", async () => {
  const jobKey = await findBuyJobKeySha256(PAYER, { q: FIND_JOB });
  const buy = async (a, sellers, options) => {
    const w = findBuyWorld(sellers);
    const rpcs = { "https://base.example": rpcOf(BASE), "https://celo.example": rpcOf(CELO) };
    const rpc = fetchOf(rpcs);
    const common = {
      account: w.account, spendDir: a.spend, spendLedger: a.ledger, maxUsd: 0.05, rpcUrl: "https://base.example", rpcUrls: { celo: "https://celo.example" },
      fetch: async (url, init) => (Object.hasOwn(rpcs, String(url)) ? rpc(url, init) : w.fetch(url, init)),
    };
    const result = await options(common);
    assert.equal(w.signs.length, 0);
    assert.equal(rpcs["https://base.example"].calls.length, 0);
    assert.ok(rpcs["https://celo.example"].calls.length > 0);
    assert.equal(result.paymentState, "may_have_paid");
    assert.equal(result.previousPayment.network, CELO.network);
    assert.equal(result.previousPayment.chainId, 42220);
  };
  // No seller is found.
  const a = stores();
  await leaveOpen(CELO, { ...a, jobKeys: [jobKey] });
  otherProcess();
  await buy(a, {}, (common) => buyFindAndBuy({ q: FIND_JOB }, common));
  // The payment is open when the quote is used.
  const b = stores();
  await buy(b, { [SELLER_A]: basicSeller() }, async (common) => {
    const quote = await quoteFindAndBuy({ q: FIND_JOB }, common);
    assert.equal(typeof quote.quoteId, "string", JSON.stringify(quote));
    await leaveOpen(CELO, { ...b, jobKeys: [jobKey] });
    otherProcess();
    return buyFindAndBuy({ q: FIND_JOB }, { ...common, quoteId: quote.quoteId });
  });
});

test("a delivery mark is not listed as a payment", async () => {
  const done = await deliver(CELO, stores());
  for (const journal of [createMemoryPaymentJournal(), stores().journal]) {
    const record = { ...done.record(), state: "signing" };
    await journal.put("done:x", { ...record, idempotencyKey: "done:x" });
    await journal.put(done.key, { ...record, idempotencyKey: done.key });
    assert.deepEqual((await journal.list()).map((r) => r.idempotencyKey), [done.key]);
    assert.equal((await journal.get("done:x")).nonce, done.nonce);
  }
});

test("G1 memory: a call that names only its own chain still sees the payment on the other one", async () => {
  const { claimPayment } = await import("../dist/payment-guard.js");
  for (const [first, second] of PAIRS) {
    const a = stores();
    await leaveOpen(first, first === CELO ? { ...a, journal: null, keptIn: a.journal } : {});
    const key = (await siblingRequestKeys({ network: first.network, payer: PAYER, resource: URL_, request: { method: "GET" } }))[0].key;
    const { earlier, claim } = await claimPayment({
      key, profile: second, rpcUrl: null, fetch: fetchOf({}), journal: null, scope: null, named: false, allowRepeatPayment: false, spendLedger: null, ledgerFacts: null,
    });
    assert.equal(earlier.ok, false, second.name);
    assert.equal(claim, null);
    otherProcess();
  }
});

// ---------- G7: nothing is signed on Celo without its records ----------

const brokenLedger = (code, extra = {}) => ({
  reservePayment: async () => ({ ok: false, refusal: new SpendLedgerRefusal(code, { rulesActive: false }) }),
  listFinishedPayments: async () => ({ ok: true, ids: [] }), listOpenPayments: async () => ({ ok: true, rows: [] }),
  finishPayment: async () => ({ ok: true }), finishPaymentIfUnchanged: async () => ({ ok: true }), ...extra,
});

test("G7 celo never signs without a ledger row", async () => {
  for (const code of ["spend_ledger_busy", "spend_ledger_unwritable", "spend_ledger_unreadable"]) {
    const call = await begin(CELO, { journal: stores().journal, ledger: brokenLedger(code) });
    assert.equal(await call.sign(), false, code);
    assert.equal(call.asked, false);
    assert.equal(call.refusal.code, code);
    otherProcess();
  }
  const none = await begin(CELO, { journal: stores().journal });
  assert.equal(await none.sign(), false);
  assert.equal(none.refusal.code, "spend_ledger_unreadable");
});

test("G7 celo never signs without the start of the call", async () => {
  const call = await begin(CELO, { ...stores(), callStart: undefined });
  assert.equal(await call.sign(), false);
  assert.equal(call.asked, false);
  assert.equal(call.refusal.code, "spend_ledger_unreadable");
});

test("G7 celo never signs without a journal", async () => {
  const { journal } = stores();
  const { durable: _, ...silent } = journal;
  const memory = createMemoryPaymentJournal();
  for (const [name, kept] of [["none", null], ["one that does not say", silent], ["one that says no", { ...journal, durable: () => false }], ["memory", memory]]) {
    const a = stores();
    const call = await begin(CELO, { ledger: a.ledger, journal: kept });
    assert.equal(await call.sign(), false, name);
    assert.equal(call.asked, false);
    assert.match(call.refusal.message, /payment_journal_not_durable/);
    assert.deepEqual((await a.ledger.listOpenPayments()).rows, [], "nothing is reserved");
    otherProcess();
  }
  // A named job of safePay: the journal is written above the guard.
  assert.equal(await signs(CELO, { ledger: stores().ledger, journal: null, named: "order-1", keptIn: journal }), true);
});

test("G7 celo never signs for a request that was not looked up on the other chains", async () => {
  const { claimPayment } = await import("../dist/payment-guard.js");
  const a = stores();
  const made = await begin(CELO, a);
  await made.claim.release();
  const { claim } = await claimPayment({
    key: made.key, profile: CELO, rpcUrl: null, fetch: fetchOf({}), journal: a.journal, scope: null, named: false, allowRepeatPayment: false, spendLedger: a.ledger, ledgerFacts: made.facts,
  });
  await assert.rejects(claim.signingEvm({
    resource: URL_, network: CELO.network, chainId: CELO.chainId, payer: PAYER, payTo: PAY_TO, asset: CELO.asset, amount: "10000", nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() + 60),
  }), /payment_keys_missing/);
  await claim.release();
  const none = await begin(CELO, { ...a, noSiblings: true });
  assert.equal(await none.sign(), false);
  assert.match(none.refusal.message, /payment_keys_missing/);
});

test("G7 base still signs when the ledger is busy", async () => {
  for (const journal of [undefined, stores().journal]) {
    for (const code of ["spend_ledger_busy", "spend_ledger_unwritable", "spend_ledger_unreadable"]) {
      const w = basePurchase({ ledger: brokenLedger(code), ...(journal === undefined ? {} : { journal }) });
      const result = await w.run();
      assert.equal(result.status, "paid", code);
      assert.equal(w.signs(), 1);
      otherProcess();
    }
  }
});

// ---------- files that earlier versions wrote ----------

test("a record and a row on disk as 0.15.0 and 0.16.0 write them hold the request on both chains", async () => {
  const at = Date.now() - 5_000;
  const requestKey = "77a6486560f6369371c8ba72cf5f9361624701b13cba1cb45e76c621f71c47c8";
  const evm = { nonce: nextNonce(), validAfter: "0", validBefore: String(nowSec() + 55) };
  const row = {
    id: "e42e8262-a790-4745-b7fd-b98b03612ad2", state: "unknown", kind: "payment", at, updatedAt: at + 25, amountMicros: "10000", network: "eip155:8453", testnet: false,
    payer: PAYER, payTo: PAY_TO, asset: BASE.asset, host: "seller-a.test", resourceId: "d".repeat(64), requestKey, named: false, jobKeys: [], evm, svm: null,
    txHash: null, delivered: null, tool: null,
  };
  const record = {
    resource: URL_, network: "eip155:8453", chainId: 8453, payer: PAYER, payTo: PAY_TO, asset: BASE.asset, amount: "10000", ...evm,
    idempotencyKey: `vet402:request:${requestKey}`, recordedAt: new Date(at).toISOString(), state: "failed", txHash: null,
  };
  const withRow = stores();
  writeFileSync(join(withRow.spend, "ledger-v1.json"), JSON.stringify({ version: 1, rulesSeen: false, rows: [row] }), { mode: 0o600 });
  const withRecord = stores();
  mkdirSync(join(withRecord.root, "payments"), { mode: 0o700 });
  writeFileSync(join(withRecord.root, "payments", "9d18c0593894cdb8615d7d1e24ff915fb346f6032a7f264985976b09cd268a56.json"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  for (const profile of [BASE, CELO]) {
    const byRow = await begin(profile, { ledger: withRow.ledger, journal: stores().journal });
    assert.equal(await byRow.sign(), false, `${profile.name}, row`);
    assert.equal(byRow.refusal.code, "previous_payment_pending");
    otherProcess();
    const byRecord = await begin(profile, { ledger: stores().ledger, journal: withRecord.journal });
    assert.equal(byRecord.earlier.ok, false, `${profile.name}, record`);
    assert.equal(byRecord.earlier.record.nonce, evm.nonce);
    otherProcess();
  }
});

test("the payment waits until onSigned is done", async () => {
  const { executeX402Payment } = await import("../dist/x402-pay.js");
  const order = [];
  await executeX402Payment({
    account: { address: PAYER, signTypedData: async () => { order.push("wallet"); return `0x${"ab".repeat(65)}`; } },
    accept: { scheme: "exact", network: BASE.network, asset: BASE.asset, amount: "10000", payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { ...BASE.usdcEip712 } },
    resource: URL_, method: "GET", chainId: BASE.chainId, profile: BASE, x402Version: 2,
    onSigned: async () => { await new Promise((r) => setTimeout(r, 20)); order.push("written"); },
    fetch: async () => { order.push("sent"); return new Response("{}", { status: 402 }); },
  });
  assert.deepEqual(order, ["wallet", "written", "sent"]);
});
