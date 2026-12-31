// This release refuses Celo at the door, so the paying functions never reach the guard for it. Here the door is opened in
// a copy of dist, and nothing else is changed: the functions must already write their records in the right order there.
// Fake seller, fake vet402, fake wallet. No network, no key, no money.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";
import { stores } from "./_cross-network.mjs";
import { basicSeller } from "./_find-and-buy-harness.mjs";
import { payToOf, world } from "./_safe-pay-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "open-door-"));
after(() => rmSync(root, { recursive: true, force: true }));
cpSync(join(here, "../dist"), join(root, "dist"), { recursive: true });
cpSync(join(here, "../package.json"), join(root, "package.json"));
symlinkSync(join(here, "../node_modules"), join(root, "node_modules"));
{
  const file = join(root, "dist/chain-profile.js");
  const door = 'network === "base" || network === "base-sepolia"';
  const text = readFileSync(file, "utf8");
  assert.equal(text.split(door).length, 2);
  writeFileSync(file, text.replace(door, `${door} || network === "celo"`));
}
const load = (file) => import(pathToFileURL(join(root, "dist", file)).href);
const sdk = await load("index.js");
const guard = await load("payment-guard.js");

const A = "https://seller-a.test/api/data";
const B = "https://seller-b.test/api/data";
const { base, celo } = CHAIN_PROFILES;

/** The fake world of the Base tests, with the terms of Celo. */
function celoWorld(sellers) {
  const w = world(sellers);
  const moved = (text) => text.replaceAll(base.network, celo.network).replaceAll(base.asset, celo.asset).replaceAll("USD Coin", "USDC");
  const events = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const paying = new Headers(init.headers).has("payment-signature");
    if (url.startsWith("https://seller-") && paying) events.push(`send ${url}`);
    const res = await w.fetchImpl(input, init);
    const headers = new Headers(res.headers);
    for (const name of ["payment-required", "payment-response"]) {
      if (headers.has(name)) headers.set(name, btoa(moved(atob(headers.get(name)))));
    }
    return new Response(moved(await res.text()), { status: res.status, headers });
  };
  const account = {
    address: w.signer.address,
    signTypedData: async (typed) => {
      if (typed.primaryType === "TransferWithAuthorization") events.push(`wallet ${typed.domain.chainId} ${typed.domain.name}`);
      return w.signer.signTypedData(typed);
    },
  };
  return { fetch, account, events, signs: () => w.seen.eip3009.length };
}

async function setUp(sellers) {
  guard.resetPaymentGuardForTests();
  const { root: dir, spend } = stores();
  // Of the copy, so that a refusal is an instance of the class the copy knows.
  const disk = { spend, journal: sdk.createFilePaymentJournal(join(dir, "payments")), ledger: sdk.createFileSpendLedger({ dir: spend, rulesPath: null }) };
  const w = celoWorld(sellers);
  const names = new Map();
  for (const [url, label] of [[A, "A"], [B, "B"]]) {
    for (const profile of [base, celo]) {
      const key = await sdk.paymentRequestKey({ network: profile.network, payer: w.account.address, resource: url, request: { method: "GET" } });
      names.set(key, `${label} on ${profile.name}`);
      const [other] = await sdk.siblingRequestKeys({ network: profile === base ? celo.network : base.network, payer: w.account.address, resource: url, request: { method: "GET" } });
      names.set(other.markKey, `mark ${label} on ${profile.name}`);
    }
  }
  const journal = { ...disk.journal, put: async (key, record) => {
    w.events.push(`${record.state} ${names.get(key) ?? key}`);
    return disk.journal.put(key, record);
  }, create: async (key, record, after) => {
    w.events.push(`${record.state} ${names.get(key) ?? key}`);
    return disk.journal.create(key, record, after);
  }, swap: async (key, record, nonce) => {
    w.events.push(`${record.state} ${names.get(key) ?? key}`);
    return disk.journal.swap(key, record, nonce);
  } };
  const ledger = { ...disk.ledger,
    reservePayment: async (...args) => { w.events.push("reserve"); return disk.ledger.reservePayment(...args); },
    finishPayment: async (...args) => { w.events.push("close row"); return disk.ledger.finishPayment(...args); },
  };
  return { disk, w, options: { account: w.account, fetch: w.fetch, rpcUrl: null, chainCheckMs: 0, network: "celo", paymentJournal: journal, spendLedger: ledger } };
}

const paidOnce = [
  "reserve", "signing A on celo", "wallet 42220 USDC", "signing A on base", `send ${A}`, "paid mark A on celo", "close row", "unsigned A on base", "paid A on celo",
];

for (const [name, run] of [
  ["payOrRefuse", (o) => sdk.payOrRefuse({ ...o, payee: payToOf(0), resource: A, amountUsd: 0.01, policy: { maxPerTxUsd: 1 } })],
  ["pay", (o) => sdk.pay(A, undefined, o)],
  ["safePay", (o) => sdk.safePay(A, undefined, o)],
]) {
  test(`open door: ${name} on Celo writes its records in order`, async () => {
    const { w, options } = await setUp({ [A]: basicSeller() });
    const result = await run(options);
    assert.equal(result.status, "paid");
    assert.deepEqual(w.events, paidOnce);
  });

  test(`open door: ${name} without an answer on Celo holds the same request on Base`, async () => {
    const { disk, w, options } = await setUp({ [A]: basicSeller(0, "10000", { paid: "fail500" }) });
    const result = await run(options);
    assert.equal(result.paymentState, "may_have_paid");
    assert.equal(w.signs(), 1);
    for (const kept of [{ paymentJournal: disk.journal }, { spendLedger: disk.ledger }]) {
      guard.resetPaymentGuardForTests();
      const onBase = world({ [A]: basicSeller() });
      const again = await sdk.pay(A, undefined, { account: onBase.signer, fetch: onBase.fetchImpl, rpcUrl: null, chainCheckMs: 0, ...kept });
      assert.equal(onBase.seen.eip3009.length, 0);
      assert.equal(again.paymentState, "may_have_paid");
      assert.equal(again.previousPayment.network, celo.network);
    }
  });

  test(`open door: ${name} on Celo asks no wallet without a ledger or a journal on disk`, async () => {
    for (const left of ["spendLedger", "paymentJournal"]) {
      const { w, options } = await setUp({ [A]: basicSeller() });
      const { [left]: _, ...rest } = options;
      await run(rest).catch((error) => assert.match(error.message, /payment_journal_not_durable/));
      assert.equal(w.signs(), 0, left);
    }
  });
}

test("open door: safePay pays another seller on Celo under the keys of both requests", async () => {
  const hash = "9".repeat(64);
  const { disk, w, options } = await setUp({
    [A]: basicSeller(0, "10000", { verdict: "BLOCK", hash, alternatives: [{ url: B, hash }] }), [B]: basicSeller(1, "10000", { hash }),
  });
  const result = await sdk.safePay(A, undefined, options);
  assert.equal(result.status, "paid");
  assert.equal(result.finalUrl, B);
  const sent = w.events.indexOf(`send ${B}`);
  const before = w.events.slice(0, sent);
  assert.deepEqual(before, ["reserve", "signing A on celo", "signing B on celo", "wallet 42220 USDC", "signing A on base", "signing B on base"]);
  assert.deepEqual(w.events.slice(sent + 1, sent + 3).sort(), ["paid mark A on celo", "paid mark B on celo"]);
  const [row] = JSON.parse(readFileSync(join(disk.spend, "ledger-v1.json"), "utf8")).rows;
  assert.equal(row.jobKeys.length, 3, "the original on Celo, and both requests on Base");
});

test("open door: a named safePay on Celo keeps one record under the name", async () => {
  const { disk, w, options } = await setUp({ [A]: basicSeller() });
  const result = await sdk.safePay(A, undefined, { ...options, idempotencyKey: "order-1" });
  assert.equal(result.status, "paid");
  assert.equal(w.signs(), 1);
  const record = await disk.journal.get("order-1");
  assert.equal(record.network, celo.network);
  assert.equal(record.chainId, celo.chainId);
  assert.equal(record.state, "paid");
  guard.resetPaymentGuardForTests();
  const onBase = world({ [A]: basicSeller() });
  const again = await sdk.safePay(A, undefined, { account: onBase.signer, fetch: onBase.fetchImpl, rpcUrl: null, paymentJournal: disk.journal, idempotencyKey: "order-1" });
  assert.equal(onBase.seen.eip3009.length, 0);
  assert.notEqual(again.status, "paid");
});
