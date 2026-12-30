// What a buyer gets from vet402's SDK against an official x402 seller (tests/_official-x402-seller.mjs).
// Every case counts money by the buyer's balance. SDK_DIST points at another build to compare two versions.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfficialWorld, withBuyerClock, SELLER } from "./_official-x402-seller.mjs";
import { vet402TmpPath } from "./_vet402-tmp.js";

const dist = resolve(process.env.SDK_DIST ?? "packages/sdk/dist");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (file: string): Promise<any> => import(pathToFileURL(join(dist, file)).href);
const RPC = "https://mainnet.base.org";
const PRICE = 10_000n;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const world = (over = {}): Any => createOfficialWorld(over);
const por = async (w: Any, path: string, over = {}) =>
  (await load("index.js")).payOrRefuse({ resource: SELLER + path, payee: w.payTo, amountUsd: 0.05, account: w.buyer, fetch: w.fetch, ...over });
const safe = async (w: Any, path: string, init?: RequestInit, over = {}) =>
  (await load("index.js")).safePay(SELLER + path, init, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, ...over });
const plain = async (w: Any, path: string, init?: RequestInit, over = {}) =>
  (await load("index.js")).pay(SELLER + path, init, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, ...over });
const checked = async (w: Any, path: string, over = {}) =>
  (await load("pay-checked.js")).payChecked({
    url: SELLER + path, amountUsd: 0.05, rules: { maxPerTxUsd: 1 }, account: w.buyer, fetch: w.fetch,
    store: vet402TmpPath("pc", "d.jsonl"), ...over,
  });

test("payOrRefuse returns what was bought: status, type and body", async () => {
  const w = world();
  const r = await por(w, "/v2/quote?s=1");
  assert.equal(r.status, "paid");
  assert.equal(r.paymentState, "paid");
  assert.equal(r.response.status, 200);
  assert.match(r.response.headers.get("content-type"), /json/);
  assert.equal((await r.response.json()).query, "?s=1");
  assert.equal(w.moved(), PRICE);
});

test("payOrRefuse sends the caller's body and headers, on the 402 read and on the payment", async () => {
  const w = world({ verifiedAmount: "30000" });
  const body = JSON.stringify({ q: "x".repeat(40) });
  const r = await por(w, "/metered", { method: "POST", body, headers: { "x-custom": "hello", "payment-signature": "forged" } });
  assert.equal(r.status, "paid", JSON.stringify(r.decision.reason_codes));
  const got = await r.response.json();
  assert.equal(got.got, body);
  assert.equal(got.custom, "hello");
  assert.deepEqual(w.seen.seller.map((s: Any) => s.body), [body, body]);
  assert.equal(w.moved(), 30_000n, "the price quoted for this body is the price paid");
});

for (const [name, call] of [
  ["safePay", (w: Any, p: string, o = {}) => safe(w, p, undefined, o)],
  ["pay", (w: Any, p: string, o = {}) => plain(w, p, undefined, o)],
  ["payOrRefuse", (w: Any, p: string, o = {}) => por(w, p, o)],
  ["payChecked", (w: Any, p: string, o = {}) => checked(w, p, o)],
] as const) {
  for (const fault of ["drop", "boom"]) {
    test(`${name}: settled, then the answer was lost (${fault}): says paid, and a retry does not pay again`, async () => {
      const w = world();
      const first = await call(w, `/v2/${fault}`);
      assert.equal(w.moved(), PRICE);
      assert.equal(first.paymentState, "paid");
      const again = await call(w, `/v2/${fault}`);
      assert.equal(w.moved(), PRICE, "the retry paid again");
      assert.equal(again.paymentState, "paid");
      assert.equal(w.seen.authorizations.length, 1);
    });
  }

  test(`${name}: a seller that sends no receipt still counts as paid, because the chain says so`, async () => {
    const w = world();
    const r = await call(w, "/v2/norsp");
    assert.equal(w.moved(), PRICE);
    assert.equal(r.paymentState, "paid");
    assert.equal((await r.response.json()).ok, true);
  });

  test(`${name}: the connection drops before settlement: may have paid, then the retry is held`, async () => {
    const w = world();
    const r = await call(w, "/v2/late", { chainCheckMs: 0 });
    assert.equal(r.paymentState, "may_have_paid");
    await new Promise((z) => setTimeout(z, 1_300));
    assert.equal(w.moved(), PRICE, "the facilitator settled after the caller gave up");
    const again = await call(w, "/v2/late", { chainCheckMs: 0 });
    assert.equal(again.paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a payment that expired unused is not paid, and the next call may pay`, async () => {
    const w = world();
    const r = await call(w, "/v2/never", { chainCheckMs: 0 });
    assert.equal(r.paymentState, "may_have_paid");
    const held = await call(w, "/v2/never", { chainCheckMs: 0 });
    assert.equal(held.paymentState, "may_have_paid");
    assert.equal(w.seen.authorizations.length, 1, "no second signature while the first can settle");
    w.chain.timeShift = 700;
    await call(w, "/v2/never", { chainCheckMs: 0 });
    assert.equal(w.seen.authorizations.length, 2);
    assert.equal(w.moved(), 0n);
  });

  test(`${name}: with an unreadable chain the answer is "may have paid", and nothing is signed again`, async () => {
    const w = world();
    w.chain.down = true;
    const r = await call(w, "/v2/drop");
    assert.equal(w.moved(), PRICE);
    assert.equal(r.paymentState, "may_have_paid");
    await call(w, "/v2/drop", { rpcUrl: null });
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a second 402 after the payment is never paid again`, async () => {
    const w = world();
    const r = await call(w, "/v2/twice");
    assert.notEqual(r.paymentState, "paid");
    assert.equal(w.seen.authorizations.length, 1);
    await call(w, "/v2/twice");
    assert.equal(w.seen.authorizations.length, 1);
    assert.equal(w.moved(), 0n);
  });

  test(`${name}: the payment lives as long as the seller asks for (300 s), and the seller that needs it answers`, async () => {
    const w = world();
    const r = await call(w, "/window300");
    assert.equal(r.paymentState, "paid");
    const a = w.seen.authorizations[0];
    const left = Number(a.validBefore) - Math.floor(Date.now() / 1000);
    assert.ok(left > 290 && left <= 300, `validBefore is ${left} s away`);
  });

  for (const skew of [120, 300, -120]) {
    test(`${name}: pays with the buyer's clock ${skew} s off`, async () => {
      const w = world();
      const r = await withBuyerClock(skew, () => call(w, "/v2/quote"));
      assert.equal(r.paymentState, "paid");
      assert.equal(w.moved(), PRICE);
    });
  }

  test(`${name}: reads the terms of a v1 seller that puts them in the body only`, async () => {
    const w = world();
    const r = await call(w, "/v1/quote");
    assert.equal(r.paymentState, "paid", JSON.stringify(r.reasonCodes ?? r.receipt?.reason_codes));
    assert.equal((await r.response.json()).ok, true);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: two buys that both arrive are two purchases`, async () => {
    const w = world();
    await call(w, "/v2/quote");
    await call(w, "/v2/quote");
    assert.equal(w.moved(), PRICE * 2n);
  });

  test(`${name}: two calls at once for a seller that loses the answer pay once`, async () => {
    const w = world();
    await Promise.all([call(w, "/v2/drop"), call(w, "/v2/drop")]);
    assert.equal(w.moved(), PRICE);
  });
}

test("a clock too far behind is named as the reason", async () => {
  const w = world();
  const r = await withBuyerClock(-400, () => plain(w, "/v2/quote"));
  assert.equal(w.moved(), 0n);
  assert.ok(r.reasonCodes.includes("buyer_clock_skew"), r.reasonCodes.join());
  assert.ok(r.receipt.clockSkewSeconds <= -399);
});

test("the seller's reason is reported: an empty wallet says so", async () => {
  const w = world({ buyerBalance: 5n });
  const r = await plain(w, "/v2/quote");
  assert.equal(w.moved(), 0n);
  assert.ok(r.reasonCodes.includes("payer_insufficient_balance"), r.reasonCodes.join());
  assert.match(r.receipt.sellerError, /balance/);
});

test("a journal carries the guard to another process", async () => {
  const w = world();
  const file = vet402TmpPath("j", "journal.json");
  const journal = {
    get: async (k: string) => { try { return JSON.parse(readFileSync(file, "utf8"))[k] ?? null; } catch { return null; } },
    put: async (k: string, v: unknown) => writeFileSync(file, JSON.stringify({ [k]: v })),
  };
  const first = await plain(w, "/v2/drop", undefined, { paymentJournal: journal });
  assert.equal(first.paymentState, "paid");
  (await load("payment-guard.js")).resetPaymentGuardForTests(); // what a new process starts with
  const again = await plain(w, "/v2/drop", undefined, { paymentJournal: journal });
  assert.equal(again.status, "refused");
  assert.deepEqual(again.reasonCodes.filter((c: string) => c.startsWith("previous")), ["previous_payment_settled"]);
  assert.equal(w.moved(), PRICE);
  const wanted = await plain(w, "/v2/quote", undefined, { paymentJournal: { get: async () => null, put: async () => { throw new Error("disk full"); } } }).catch((e: Error) => e);
  assert.match(String((wanted as Error).message ?? JSON.stringify(wanted)), /journal|failed/);
  assert.equal(w.moved(), PRICE, "nothing is signed when the record cannot be written");
});

test("the file journal keeps an unresolved payment on disk, owner-only, and drops an answered one", async () => {
  const { createFilePaymentJournal, safePay } = await load("index.js");
  const { resetPaymentGuardForTests } = await load("payment-guard.js");
  const w = world();
  const dir = vet402TmpPath("fj", "payments");
  const o = { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, paymentJournal: createFilePaymentJournal(dir) };
  await safePay(`${SELLER}/v2/quote`, undefined, o);
  // Answered: no payment is left open, and the one file is the delivery mark. It says nothing about the URL.
  assert.deepEqual(await o.paymentJournal.list(), []);
  const marks = readdirSync(dir);
  assert.equal(marks.length, 1);
  assert.match(marks[0]!, /^done-[0-9a-f]{64}\.json$/);
  assert.equal(statSync(join(dir, marks[0]!)).mode & 0o777, 0o600);
  const markText = readFileSync(join(dir, marks[0]!), "utf8");
  const mark = JSON.parse(markText);
  assert.match(mark.idempotencyKey, /^done:[0-9a-f]{64}$/);
  assert.deepEqual([mark.state, mark.delivered, mark.resource], ["paid", true, "about:blank"]);
  assert.deepEqual(Object.keys(mark).sort(), [
    "amount", "asset", "chainId", "delivered", "idempotencyKey", "network", "nonce", "payTo", "payer", "recordedAt", "resource", "state", "txHash", "validAfter", "validBefore",
  ]);
  assert.doesNotMatch(markText, /signature|privateKey|https?:|quote/i);
  assert.ok(!markText.includes(new URL(SELLER).host));
  await safePay(`${SELLER}/v2/drop`, undefined, o);
  const open = readdirSync(dir).filter((f) => !marks.includes(f));
  assert.equal(open.length, 1);
  assert.equal((await o.paymentJournal.list()).length, 1);
  const file = open[0]!;
  assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /signature|privateKey/i);
  resetPaymentGuardForTests();
  const again = await safePay(`${SELLER}/v2/drop`, undefined, { ...o, paymentJournal: createFilePaymentJournal(dir) });
  assert.equal(again.status, "already_paid");
  assert.equal(w.moved(), PRICE * 2n);
});

for (const name of ["pay", "payOrRefuse"] as const) {
  test(`${name}: a second call that is refused early still says what happened to the first payment`, async () => {
    const mod = await load("index.js");
    const w = world();
    let sellerDown = false;
    let apiDown = false;
    const fetchFn = async (input: Any, init: Any) => {
      const url = String(input);
      if (sellerDown && url.startsWith(SELLER)) throw new TypeError("fetch failed");
      if (apiDown && url.startsWith("https://vet402.com/")) throw new TypeError("fetch failed");
      return w.fetch(input, init);
    };
    const call = () =>
      name === "pay"
        ? mod.pay(`${SELLER}/v2/drop`, undefined, { account: w.buyer, fetch: fetchFn, maxUsd: 0.05 })
        : mod.payOrRefuse({ payee: w.payTo, resource: `${SELLER}/v2/drop`, amountUsd: 0.05, account: w.buyer, fetch: fetchFn });
    assert.equal((await call()).paymentState, "paid");
    sellerDown = true;
    const second = await call();
    assert.equal(second.status, "refused");
    assert.equal(second.paymentState, "paid");
    assert.ok(second.previousPayment?.nonce);
    sellerDown = false;
    apiDown = true;
    assert.equal((await call()).paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });
}

test("findAndPay does not move to another seller while an earlier payment is unclear", async () => {
  const { findAndPay, safePay } = await load("index.js");
  const w = world();
  await safePay(`${SELLER}/v2/never`, undefined, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, chainCheckMs: 0 });
  const find = async (input: Any, init: Any) =>
    String(input).includes("/api/v1/find")
      ? Response.json({ alternatives: [{ url: `${SELLER}/v2/never` }, { url: `${SELLER}/v2/quote` }] })
      : w.fetch(input, init);
  const r = await findAndPay({ q: "quote" }, undefined, { account: w.buyer, fetch: find, maxUsd: 0.05, chainCheckMs: 0 });
  assert.equal(r.paymentState, "may_have_paid");
  assert.equal(w.seen.authorizations.length, 1);
});

test("no test here reached a host outside the test", async () => {
  const w = world();
  await safe(w, "/v2/quote");
  assert.deepEqual(w.seen.egress, []);
  assert.ok(RPC.length > 0);
});
