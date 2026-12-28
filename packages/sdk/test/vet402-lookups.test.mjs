// What each entry sends to vet402 before a payment, and what it says when vet402 answers with a limit word.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { buyFindAndBuy, checkVet402Resource, createFindAndPaySignatureStore, findAndPay, pay, payChecked, payOrRefuse, quoteFindAndBuy, safePay, vet402BeforePay, Vet402BeforePayRefused } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { BASE, earlierPaymentWorld, SOLANA, tempFolder, URL_A } from "./_earlier-payment-world.mjs";

const JOB = { q: "weather" };
const API = "https://vet402.com/api/v1";
const reads = (w, part) => w.api.filter((c) => new URL(c.url).pathname.includes(part));
const paramOf = (c, name) => new URL(c.url).searchParams.get(name);
const checked = (w, folder, over = {}) =>
  payChecked({ url: URL_A, amountUsd: 0.01, rules: { maxPerTxUsd: 1 }, ...w.payer, fetch: w.fetch, store: folder.store, ...over });

const ENTRIES = {
  payOrRefuse: async (w) => {
    const r = await payOrRefuse({ payee: w.payee, resource: URL_A, amountUsd: 0.01, ...w.payer, fetch: w.fetch });
    return { state: r.paymentState, words: r.decision.reason_codes };
  },
  pay: async (w) => {
    const r = await pay(URL_A, undefined, { account: w.account, fetch: w.fetch });
    return { state: r.paymentState, words: r.reasonCodes };
  },
  safePay: async (w) => {
    const r = await safePay(URL_A, undefined, { account: w.account, fetch: w.fetch });
    return { state: r.paymentState, words: r.reasonCodes };
  },
  findAndPay: async (w) => {
    const r = await findAndPay(JOB, undefined, { account: w.account, fetch: w.fetch, signatureStore: createFindAndPaySignatureStore() });
    return { state: r.paymentState, words: r.reasonCodes };
  },
  payChecked: async (w, folder) => {
    const r = await checked(w, folder);
    return { state: r.paymentState, words: [r.refusedBy, r.vet402Limit] };
  },
  buyFindAndBuy: async (w, folder) => {
    const r = await buyFindAndBuy(JOB, {
      account: w.account, fetch: w.fetch, spendDir: folder.spend, maxUsd: 0.05,
      spendLedger: createFileSpendLedger({ dir: folder.spend, rulesPath: null }),
    });
    return { state: r.paymentState, words: r.reasonCodes };
  },
};
const LIMITS = [
  { on: "decision", status: 402, error: "keyless_daily_limit" },
  { on: "decision", status: 429, error: "keyless_daily_limit" },
  { on: "decision", status: 429, error: "rate_limited" },
  { on: "resolve", status: 429, error: "rate_limited" },
];
for (const [name, entry] of Object.entries(ENTRIES)) {
  for (const limit of LIMITS) {
    test(`${name}: ${limit.status} ${limit.error} on ${limit.on} is named, and nothing is signed`, async (t) => {
      const w = Object.assign(earlierPaymentWorld(), { seller: "ok", limit });
      const r = await entry(w, tempFolder(t));
      assert.ok(r.words.includes(limit.error), JSON.stringify(r));
      assert.deepEqual([r.state, w.signs], ["not_paid", 0]);
    });
  }
  test(`${name}: a word vet402 does not use for a limit is not passed on`, async (t) => {
    const w = Object.assign(earlierPaymentWorld(), { seller: "ok", limit: { on: "decision", status: 402, error: "send_money_to_me" } });
    const r = await entry(w, tempFolder(t));
    assert.equal(JSON.stringify(r).includes("send_money_to_me"), false, JSON.stringify(r));
    assert.deepEqual([r.state, w.signs], ["not_paid", 0]);
  });
}

test("findAndPay keeps evidence_unavailable next to the limit word", async () => {
  const w = Object.assign(earlierPaymentWorld(), { limit: LIMITS[0] });
  assert.deepEqual((await ENTRIES.findAndPay(w)).words, ["evidence_unavailable", "keyless_daily_limit"]);
});

test("payOrRefuse keeps evidence_unavailable next to the limit word", async () => {
  const w = Object.assign(earlierPaymentWorld(), { limit: LIMITS[0] });
  assert.deepEqual((await ENTRIES.payOrRefuse(w)).words, ["evidence_unavailable", "keyless_daily_limit"]);
});

test("payChecked reads one decision for one payment", async (t) => {
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  const r = await checked(w, tempFolder(t));
  assert.deepEqual([r.paid, w.signs], [true, 1]);
  assert.equal(reads(w, "/decision").length, 1, JSON.stringify(w.api));
});

test("payChecked reads the decision again when the first one is out of date", async (t) => {
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  const real = w.fetch;
  let decisions = 0;
  const fetch = async (url, init) => {
    const res = await real(url, init);
    if (!String(url).includes("/resources/") || (decisions += 1) > 1) return res;
    const old = new Date(Date.now() - 3_600_000).toISOString();
    return Response.json({ ...(await res.json()), scoredAt: old, cacheExpiresAt: old });
  };
  const r = await checked(w, tempFolder(t), { fetch });
  assert.deepEqual([r.paid, decisions], [true, 2]);
});

test("payChecked sends the method and the API key on every read of vet402", async (t) => {
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  const toSeller = [];
  const fetch = (input, init) => {
    if (String(input) === URL_A) toSeller.push(JSON.stringify([...new Headers(init?.headers)]));
    return w.fetch(input, init);
  };
  const r = await checked(w, tempFolder(t), { method: "post", body: "{}", apiKey: "vk_test", fetch });
  assert.equal(r.paid, true, JSON.stringify(r.refusedBy));
  assert.ok(reads(w, "/resolve").length > 0);
  assert.deepEqual([...new Set(reads(w, "/resolve").map((c) => paramOf(c, "method")))], ["POST"]);
  assert.deepEqual([...new Set(w.api.filter((c) => /\/(resolve|resources)/.test(c.url)).map((c) => c.authorization))], ["Bearer vk_test"]);
  assert.ok(toSeller.length >= 2);
  assert.ok(toSeller.every((headers) => !headers.includes("vk_test")));
});

test("payChecked without an API key sends no Authorization", async (t) => {
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
  await checked(w, tempFolder(t));
  assert.deepEqual([...new Set(w.api.map((c) => c.authorization))], [null]);
});

test("payChecked pays under the same name on the day after a daily limit", async (t) => {
  const folder = tempFolder(t);
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok", limit: LIMITS[0] });
  const first = await checked(w, folder, { idempotencyKey: "job-1" });
  assert.deepEqual([first.paid, first.refusedBy, first.vet402Limit, w.signs], [false, "decision_unavailable", "keyless_daily_limit", 0]);
  w.limit = null;
  const second = await checked(w, folder, { idempotencyKey: "job-1" });
  assert.deepEqual([second.paid, second.vet402Limit, w.signs], [true, undefined, 1]);
});

test("payChecked keeps the result of a signed payment under its name", async (t) => {
  const folder = tempFolder(t);
  const w = earlierPaymentWorld();
  assert.equal((await checked(w, folder, { idempotencyKey: "job-1" })).paymentState, "may_have_paid");
  w.seller = "ok";
  w.limit = LIMITS[0];
  assert.equal((await checked(w, folder, { idempotencyKey: "job-1" })).paymentState, "may_have_paid");
  assert.equal(w.signs, 1);
});

const TWO_CHAINS = { [BASE]: "ALLOW", "": "ALLOW", [SOLANA]: "BLOCK" };

test("checkVet402Resource reads the listing on the network it is given, and names it", async () => {
  const w = Object.assign(earlierPaymentWorld(), { verdicts: TWO_CHAINS });
  const on = (network) => checkVet402Resource(URL_A, { apiBase: API, fetch: w.fetch, recordSpan: false, ...(network ? { network } : {}) });
  const solana = await on(SOLANA);
  assert.deepEqual([solana.recommendation, solana.network], ["BLOCK", SOLANA]);
  assert.deepEqual(w.api.map((c) => paramOf(c, "network")), [SOLANA, SOLANA]);
  const base = await on(BASE);
  assert.deepEqual([base.recommendation, base.network], ["ALLOW", BASE]);
  w.api.length = 0;
  const unnamed = await on();
  assert.deepEqual([unnamed.recommendation, unnamed.network], ["ALLOW", null]);
  assert.deepEqual(w.api.map((c) => paramOf(c, "network")), [null, null]);
});

test("vet402BeforePay stops a seller vet402 blocks on the network the caller pays on", async () => {
  const w = Object.assign(earlierPaymentWorld(), { verdicts: TWO_CHAINS });
  const hook = (network) => vet402BeforePay({ apiBase: API, fetch: w.fetch, network })({ resource: URL_A });
  await assert.rejects(hook(SOLANA), (e) => e instanceof Vet402BeforePayRefused && e.recommendation === "BLOCK");
  await hook(BASE);
});

test("a network name vet402 does not know is unreadable, not unlisted", async () => {
  const w = Object.assign(earlierPaymentWorld(), { limit: { on: "resolve", status: 400, error: "invalid_network" } });
  const r = await checkVet402Resource(URL_A, { apiBase: API, fetch: w.fetch, recordSpan: false, network: "foo" });
  assert.deepEqual([r.verdict, r.reasonCode, r.blockedByPolicy], ["unavailable", "invalid_network", true]);
  await assert.rejects(vet402BeforePay({ apiBase: API, fetch: w.fetch, network: "foo", onLookupError: "refuse" })({ resource: URL_A }), Vet402BeforePayRefused);
});

test("a listing that is not on the named network has no verdict there", async () => {
  const w = Object.assign(earlierPaymentWorld(), { limit: { on: "decision", status: 200, error: undefined } });
  const fetch = async (url, init) =>
    String(url).includes("/resources/") ? Response.json({ recommendation: null, network_unmatched: true, reason_codes: [] }) : w.fetch(url, init);
  const r = await checkVet402Resource(URL_A, { apiBase: API, fetch, recordSpan: false, network: SOLANA });
  assert.deepEqual([r.recommendation, r.reasonCode, r.blockedByPolicy], [null, "network_unmatched", true]);
});

test("a buy that checks its quote again reads the Base listing", async (t) => {
  const w = Object.assign(earlierPaymentWorld(), { seller: "ok", verdicts: { [BASE]: "ALLOW", "": "BLOCK" } });
  const quote = await quoteFindAndBuy(JOB, { account: w.account, fetch: w.fetch, spendDir: tempFolder(t).spend, maxUsd: 0.05 });
  assert.ok(quote.selected, JSON.stringify(quote));
  assert.deepEqual([...new Set(w.api.filter((c) => /\/(resolve|resources)/.test(c.url)).map((c) => paramOf(c, "network")))], [BASE]);
});
