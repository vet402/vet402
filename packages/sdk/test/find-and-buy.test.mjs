import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  quoteFindAndBuy,
  buyFindAndBuy,
  createSessionSpendReserve,
  resolveMaxPerTxUsd,
  shouldTryNextFindBuyCandidate,
} from "../dist/index.js";
import {
  classifyFindBuyPayException,
  createFindBuyQuoteStore,
  findBuyPayError,
  resolveFindBuyPayFinish,
  signingStartedButPayUnconfirmed,
} from "../dist/find-and-buy.js";
import { amountUsdToMicrosExact, maxUsdForMicrosCap } from "../dist/find-buy-ceiling.js";
import { pay } from "../dist/pay.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  findBuyWorld,
  makeLedger,
  ledgerDir,
  FIND_JOB,
  SELLER_A,
  SELLER_B,
  basicSeller,
} from "./_find-and-buy-harness.mjs";
import { USDC, b64, json, API } from "./_safe-pay-harness.mjs";

const dirs = [];
const here = dirname(fileURLToPath(import.meta.url));
const mpWorker = join(here, "find-and-buy-mp-worker.mjs");
const quoteMpWorker = join(here, "find-and-buy-quote-mp-worker.mjs");

test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  resetPaymentGuardForTests();
});

function fresh() {
  const d = mkdtempSync(join(tmpdir(), "find-buy-"));
  dirs.push(d);
  return d;
}

test("D quote: no signTypedData, one seller GET probe, no payment header", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: 1,
  });
  assert.ok(q.quoteId);
  assert.ok(q.selected?.amountMicros);
  assert.equal(w.signs.length, 0);
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(w.seen.seller.length, 1);
  assert.equal(w.seen.seller[0].method, "GET");
  assert.equal(w.seen.seller[0].paid, false);
  assert.equal(w.seen.seller[0].body, null);
});

test("A buy once pays at most one signature", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
  assert.ok(r.status === "paid" || r.status === "no_payment_required");
});

test("A after delivered new process same job signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  await buyFindAndBuy({ q: FIND_JOB }, opts);
  assert.equal(w.signs.length, 1);
  const child = join(here, "find-and-buy-mp-child.mjs");
  const out = spawnSync(process.execPath, [child, root, "restart"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.equal(Number(out.stdout.trim()), 0);
});

test("A2 same job after delivered: second buy refuses", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  await buyFindAndBuy({ q: FIND_JOB }, opts);
  w.signs.length = 0;
  const r2 = await buyFindAndBuy({ q: FIND_JOB }, opts);
  assert.equal(w.signs.length, 0);
  assert.ok(r2.reasonCodes.some((c) => c.includes("previous_payment")));
});

test("C buy without ledger: sign 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: null,
    fetch: w.fetch,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("spend_ledger_unreadable"));
});

test("C broken ledger file: sign 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  writeFileSync(join(ledgerDir(root), "ledger-v1.json"), "not-json\n", { mode: 0o600 });
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["spend_ledger_unreadable"]);
});

test("C ledger lock write fails: sign 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root, { testing: { failLockTmpWriteWithCode: "ENOSPC" } });
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["spend_ledger_unwritable"]);
});

test("g2 pay dearer first 402 with quotedAccept => quote_exceeded not price_above_ceiling", async () => {
  const payTo = basicSeller(0, "10000").payTo;
  const ch = b64({
    x402Version: 2,
    accepts: [{
      scheme: "exact", network: "eip155:8453", asset: USDC, amount: "20000", payTo,
      extra: { name: "USD Coin", version: "2" },
    }],
  });
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const r = await pay(SELLER_A, undefined, {
    account: w.account,
    maxUsd: maxUsdForMicrosCap(10000n),
    fetch: async () => new Response("", { status: 402, headers: { "payment-required": ch } }),
    quotedAccept: {
      network: "eip155:8453",
      asset: USDC,
      maxAmountMicros: "10000",
      payTo,
    },
  });
  assert.equal(r.status, "refused", JSON.stringify(r.reasonCodes));
  assert.ok(r.reasonCodes.includes("quote_exceeded"), JSON.stringify(r.reasonCodes));
  assert.ok(!r.reasonCodes.includes("price_above_ceiling"), JSON.stringify(r.reasonCodes));
});

test("E quote bound: higher 402 at sign time => quote_exceeded", async () => {
  const root = fresh();
  const payTo = basicSeller(0).payTo;
  const base = { [SELLER_A]: { ...basicSeller(0, "10000"), payTo } };
  const w = findBuyWorld(base, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: 1,
  });
  let unpaidHits = 0;
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits >= 2) {
        const ch = b64({
          x402Version: 2,
          accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC, amount: "20000", payTo,
            extra: { name: "USD Coin", version: "2" } }],
        });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_exceeded"));
});

function quoteBuyWith402Flip(root, w, q, flip) {
  let unpaidHits = 0;
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits >= 2) {
        const base = {
          scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000",
          payTo: basicSeller(0).payTo,
          extra: { name: "USD Coin", version: "2" },
        };
        const accept = { ...base, ...flip(base) };
        const ch = b64({ x402Version: 2, accepts: [accept] });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  return buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: makeLedger(root),
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
}

test("F payTo change at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const r = await quoteBuyWith402Flip(root, w, q, () => ({ payTo: basicSeller(1).payTo }));
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.ok(r.reasonCodes.includes("quote_stale"), JSON.stringify(r.reasonCodes));
});

test("F asset change at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const other = `0x${"ee".repeat(20)}`;
  const r = await quoteBuyWith402Flip(root, w, q, () => ({ asset: other }));
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.ok(r.reasonCodes.includes("quote_stale"), JSON.stringify(r.reasonCodes));
});

test("F network change at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const r = await quoteBuyWith402Flip(root, w, q, () => ({ network: "eip155:1" }));
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["quote_stale"]);
});

test("quoteFindAndBuy invalid https url => invalid_url only", async () => {
  const root = fresh();
  const w = findBuyWorld({});
  const r = await quoteFindAndBuy({ url: "http://not-https.example/path" }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
  });
  assert.deepEqual(r.reasonCodes, ["invalid_url"]);
});

test("quoteFindAndBuy invalid q length => invalid_query only", async () => {
  const root = fresh();
  const w = findBuyWorld({});
  const r = await quoteFindAndBuy({ q: "ab" }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
  });
  assert.deepEqual(r.reasonCodes, ["invalid_query"]);
});

test("F Solana-only 402 at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const solPayTo = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const solAccept = {
    scheme: "exact",
    network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: "10000",
    payTo: solPayTo,
  };
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature") || new Headers(init?.headers).has("x-payment");
    if (url === SELLER_A && !paid) {
      const ch = b64({ x402Version: 2, accepts: [solAccept] });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: makeLedger(root),
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["quote_stale"]);
});

test("F Base other token only at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const other = `0x${"dd".repeat(20)}`;
  const wrongTokenAccept = {
    scheme: "exact",
    network: "eip155:8453",
    asset: other,
    amount: "10000",
    payTo: basicSeller(0).payTo,
    extra: { name: "USD Coin", version: "2" },
  };
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature") || new Headers(init?.headers).has("x-payment");
    if (url === SELLER_A && !paid) {
      const ch = b64({ x402Version: 2, accepts: [wrongTokenAccept] });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: makeLedger(root),
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["quote_stale"]);
});

test("F broken payment-required base64 => no_eligible_accept", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature") || new Headers(init?.headers).has("x-payment");
    if (url === SELLER_A && !paid) {
      return new Response("", { status: 402, headers: { "payment-required": "not-valid-base64!!!" } });
    }
    return orig(input, init);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: makeLedger(root),
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["no_eligible_accept"]);
});

test("F empty accepts at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature") || new Headers(init?.headers).has("x-payment");
    if (url === SELLER_A && !paid) {
      const ch = b64({ x402Version: 2, accepts: [] });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: makeLedger(root),
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["quote_stale"]);
});

test("M free seller => no_payment_required, no sign", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0), free: true } }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), spendLedger: ledger, fetch: w.fetch,
    maxUsd: 1, allowWarn: true,
  });
  assert.equal(w.signs.length, 0, `reasons=${r.reasonCodes}`);
  assert.equal(r.status, "no_payment_required", JSON.stringify(r.reasonCodes));
});

test("L session cap via args blocks second reserve", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: basicSeller(0, "10000"),
    [SELLER_B]: { ...basicSeller(1, "10000"), payTo: basicSeller(1).payTo },
  });
  const session = createSessionSpendReserve(0.02);
  const ledger = makeLedger(root);
  const base = {
    account: w.account, spendDir: ledgerDir(root), spendLedger: ledger, fetch: w.fetch,
    maxUsd: 0.02, maxPerTxCeilingUsd: 0.02, allowWarn: true, sessionSpend: session,
  };
  await buyFindAndBuy({ q: "job-one" }, base);
  const w2 = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") });
  const r2 = await buyFindAndBuy({ q: "job-two" }, {
    ...base, fetch: w2.fetch,
  });
  assert.equal(w2.signs.length, 0);
  assert.ok(r2.reasonCodes.includes("spend_rule_refused"));
});

function trackSessionSpend(capUsd) {
  const inner = createSessionSpendReserve(capUsd);
  let held = 0n;
  return {
    heldMicros: () => held,
    session: {
      tryReserve(amountMicros) {
        const ok = inner.tryReserve(amountMicros);
        if (ok) held += amountMicros;
        return ok;
      },
      release(amountMicros) {
        inner.release(amountMicros);
        held = held > amountMicros ? held - amountMicros : 0n;
      },
    },
  };
}

function sumSignMicros(signs) {
  return signs.reduce((sum, v) => sum + BigInt(v), 0n);
}

test("high1 session reserve held across unsigned seller fallback", async () => {
  const root = fresh();
  const track = trackSessionSpend(0.02);
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0, "10000"), verdict: "BLOCK" },
    [SELLER_B]: basicSeller(1, "10000"),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.02,
    maxPerTxCeilingUsd: 0.02,
    allowWarn: true,
    sessionSpend: track.session,
  };
  const r1 = await buyFindAndBuy({ q: "job-one" }, opts);
  assert.ok(r1.status === "paid" || r1.status === "no_payment_required", JSON.stringify(r1));
  assert.equal(w.signs.length, 1, JSON.stringify(r1.reasonCodes));
  assert.equal(sumSignMicros(w.signs), 10000n);
  assert.equal(track.heldMicros(), 10000n);

  const signsAfterFirst = w.signs.length;
  const r2 = await buyFindAndBuy({ q: "job-two" }, opts);
  assert.equal(w.signs.length, signsAfterFirst, JSON.stringify(r2.reasonCodes));
  assert.ok(r2.reasonCodes.includes("spend_rule_refused"), JSON.stringify(r2.reasonCodes));

  const r3 = await buyFindAndBuy({ q: "job-three" }, { ...opts, maxUsd: 0.01, maxPerTxCeilingUsd: 0.01 });
  assert.equal(w.signs.length, 2, JSON.stringify(r3.reasonCodes));
  assert.ok(sumSignMicros(w.signs) <= 20000n, JSON.stringify(w.signs));
});

test("high1 session cap with parallel buys and stalled first seller", async () => {
  const root = fresh();
  const track = trackSessionSpend(0.02);
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0, "10000"), verdict: "BLOCK" },
    [SELLER_B]: basicSeller(1, "10000"),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const orig = w.fetch;
  let releaseStall;
  const stallOnA = new Promise((r) => {
    releaseStall = r;
  });
  let aUnpaidEntered;
  const aUnpaidReady = new Promise((r) => {
    aUnpaidEntered = r;
  });
  let aUnpaid = 0;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature");
    if (url === SELLER_A && !paid && aUnpaid++ === 0) {
      aUnpaidEntered();
      await stallOnA;
    }
    return orig(input, init);
  };
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.02,
    maxPerTxCeilingUsd: 0.02,
    allowWarn: true,
    sessionSpend: track.session,
  };
  const first = buyFindAndBuy({ q: "stall-job" }, opts);
  await aUnpaidReady;
  const second = await buyFindAndBuy({ q: "overlap-job" }, opts);
  assert.ok(second.reasonCodes.includes("spend_rule_refused"), JSON.stringify(second.reasonCodes));
  releaseStall();
  const r1 = await first;
  assert.ok(r1.status === "paid" || r1.status === "no_payment_required", JSON.stringify(r1));
  assert.ok(sumSignMicros(w.signs) <= 20000n, JSON.stringify(w.signs));
});

test("high1 session full release when every candidate refuses unsigned", async () => {
  const root = fresh();
  const track = trackSessionSpend(0.02);
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0, "10000"), verdict: "BLOCK" },
    [SELLER_B]: { ...basicSeller(1, "10000"), verdict: "BLOCK" },
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.02,
    maxPerTxCeilingUsd: 0.02,
    allowWarn: true,
    sessionSpend: track.session,
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, opts);
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.equal(track.heldMicros(), 0n);
  const w2 = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") });
  w2.account = w.account;
  const r2 = await buyFindAndBuy({ q: "after-release" }, {
    ...opts,
    fetch: w2.fetch,
    maxUsd: 0.02,
    maxPerTxCeilingUsd: 0.02,
  });
  assert.equal(w.signs.length, 1, JSON.stringify(r2.reasonCodes));
});

test("H maxUsd above quote: a dearer 402 is refused with quote_exceeded", async () => {
  const root = fresh();
  const payTo = basicSeller(0, "10000").payTo;
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0, "10000"), payTo } }, { findUrls: [SELLER_A] });
  const reserves = [];
  const inner = createSessionSpendReserve(0.015);
  const session = {
    tryReserve(m) {
      reserves.push(m);
      return inner.tryReserve(m);
    },
    release(m) {
      inner.release(m);
    },
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  let unpaidHits = 0;
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits >= 2) {
        const ch = b64({
          x402Version: 2,
          accepts: [{
            scheme: "exact", network: "eip155:8453", asset: USDC, amount: "50000", payTo,
            extra: { name: "USD Coin", version: "2" },
          }],
        });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
    sessionSpend: session,
  });
  assert.ok(reserves.length >= 1);
  assert.equal(reserves[0], 10000n, "session must reserve quote micros not ceiling");
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.ok(r.reasonCodes.includes("quote_exceeded"), JSON.stringify(r.reasonCodes));
});

test("resolveMaxPerTxUsd clamps input", () => {
  const r = resolveMaxPerTxUsd(5, 1);
  assert.equal(r.effective, 1);
  assert.equal(r.clamped, true);
});

test("B two processes two sellers: 50 rounds one sign total", () => {
  const root = fresh();
  const out = spawnSync(process.execPath, [join(here, "find-and-buy-dual-mp-worker.mjs"), root], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

test("B two processes same job: 50 rounds one sign each", () => {
  const root = fresh();
  const out = spawnSync(process.execPath, [mpWorker, root], { encoding: "utf8", timeout: 120_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

test("B2 two processes same quote_id: 50 rounds one sign each", () => {
  const root = fresh();
  const out = spawnSync(process.execPath, [quoteMpWorker, root], { encoding: "utf8", timeout: 120_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

test("G quoted seller down at buy: sign 0", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: basicSeller(0),
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  assert.equal(q.selected?.url, SELLER_A);
  const downWorld = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0), down: 503 },
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  downWorld.account = w.account;
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: downWorld.fetch,
    quoteId: q.quoteId,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.equal(downWorld.seen.seller.some((s) => s.url === SELLER_B && s.paid), false);
});

test("I first seller truncates after sign: one sign, second seller untouched", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0), paid: "truncated" },
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1, JSON.stringify(r.reasonCodes));
  assert.equal(w.seen.seller.some((s) => s.url === SELLER_B), false, JSON.stringify(w.seen.seller));
  assert.equal(w.seen.seller.some((s) => s.url === SELLER_B && s.paid), false);
  assert.equal(r.status, "paid", JSON.stringify(r.reasonCodes));
});

test("J after settled delivery new quote can buy again", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  await buyFindAndBuy({ q: FIND_JOB }, opts);
  assert.equal(w.signs.length, 1);
  w.signs.length = 0;
  const q2 = await quoteFindAndBuy({ q: FIND_JOB }, opts);
  const r2 = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q2.quoteId });
  assert.equal(w.signs.length, 1, JSON.stringify(r2.reasonCodes));
});

test("J pending payment blocks quoted buy", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0), paid: "noTx" } }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  const first = await buyFindAndBuy({ q: FIND_JOB }, opts);
  assert.equal(w.signs.length, 1);
  w.signs.length = 0;
  const q = await quoteFindAndBuy({ q: FIND_JOB }, opts);
  const second = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  assert.equal(w.signs.length, 0, JSON.stringify(second.reasonCodes));
  assert.deepEqual(second.reasonCodes, ["previous_payment_pending"]);
});

test("J same quote_id second buy signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, opts);
  await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  const quoteBody = JSON.parse(readFileSync(join(ledgerDir(root), "quotes", `${q.quoteId}.json`), "utf8"));
  assert.equal(quoteBody.consumed, true);
  w.signs.length = 0;
  const again = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  assert.equal(w.signs.length, 0);
  assert.ok(again.reasonCodes.includes("quote_stale"), JSON.stringify(again.reasonCodes));
});

test("J quote taken before settle cannot buy after settle", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  const qOld = await quoteFindAndBuy({ q: FIND_JOB }, opts);
  await buyFindAndBuy({ q: FIND_JOB }, opts);
  w.signs.length = 0;
  const late = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: qOld.quoteId });
  assert.equal(w.signs.length, 0, JSON.stringify(late.reasonCodes));
  assert.ok(
    late.reasonCodes.some((c) => c.includes("previous_payment") || c === "quote_stale"),
    JSON.stringify(late.reasonCodes),
  );
});

async function writeRawQuote(root, fileName, body) {
  const dir = join(ledgerDir(root), "quotes");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), `${body}\n`, { mode: 0o600 });
}

test("K quote_id path escape signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: "../x",
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("K quote_id not uuid signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: "not-a-uuid",
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("K quote file broken json signs 0", async () => {
  const root = fresh();
  const id = "11111111-1111-4111-8111-111111111111";
  await writeRawQuote(root, `${id}.json`, "{not json");
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: id,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("K quote file missing payer field signs 0", async () => {
  const root = fresh();
  const id = "22222222-2222-4222-8222-222222222222";
  const body = JSON.stringify({
    version: 1,
    quoteId: id,
    jobFingerprint: "abc",
    jobKey: "d".repeat(64),
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 600_000,
    consumed: false,
    source: { kind: "q", value: FIND_JOB },
    selected: {
      url: SELLER_A,
      host: "seller-a.test",
      amountMicros: "10000",
      payTo: basicSeller(0).payTo,
      network: "eip155:8453",
      asset: USDC,
    },
  });
  await writeRawQuote(root, `${id}.json`, body);
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: id,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("K quote expired signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const file = path.join(ledgerDir(root), "quotes", `${q.quoteId}.json`);
  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  raw.expiresAtMs = Date.now() - 1000;
  await fs.writeFile(file, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_expired"));
});

test("low3 invalid q returns refused not throw", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: "ab" }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("invalid_query"));
});

test("mid2 quote extra field signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const id = "33333333-3333-4333-8333-333333333333";
  const body = JSON.stringify({
    version: 1,
    quoteId: id,
    jobFingerprint: "abc",
    jobKey: "e".repeat(64),
    payer: String(w.account.address),
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 600_000,
    consumed: false,
    extra: 1,
    source: { kind: "q", value: FIND_JOB },
    selected: {
      url: SELLER_A,
      host: "seller-a.test",
      amountMicros: "10000",
      payTo: basicSeller(0).payTo,
      network: "eip155:8453",
      asset: USDC,
    },
  });
  await writeRawQuote(root, `${id}.json`, body);
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: id,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("high4 unsafe maxUsd refuses without hanging", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1e10,
    maxPerTxCeilingUsd: 1e10,
    allowWarn: true,
    checkTimeoutMs: 500,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["spend_rule_refused"]);
});

test("mid1 a wallet that throws signs nothing, and the same quote then buys once", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const opts = {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, opts);
  const inner = w.account.signTypedData.bind(w.account);
  w.account.signTypedData = async (t) => {
    if (t.primaryType === "TransferWithAuthorization") throw new Error("wallet_aborted");
    return inner(t);
  };
  const first = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  assert.deepEqual([first.paymentState, first.reasonCodes, w.signs.length], ["not_paid", ["wallet_did_not_sign"], 0]);
  w.account.signTypedData = inner;
  const paid = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  assert.deepEqual([paid.paymentState, w.signs.length], ["paid", 1], JSON.stringify(paid.reasonCodes));
  const again = await buyFindAndBuy({ q: FIND_JOB }, { ...opts, quoteId: q.quoteId });
  assert.equal(w.signs.length, 1, JSON.stringify(again.reasonCodes));
  assert.ok(
    again.reasonCodes.some((c) => c === "quote_stale" || c.includes("previous_payment")),
    JSON.stringify(again.reasonCodes),
  );
});

test("sdk-c high1 a wallet that throws => not_paid with wallet_did_not_sign, not ledger unreadable", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const inner = w.account.signTypedData.bind(w.account);
  w.account.signTypedData = async (t) => {
    if (t.primaryType === "TransferWithAuthorization") throw new Error("wallet_aborted");
    return inner(t);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(r.paymentState, "not_paid", JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["wallet_did_not_sign"]);
  assert.equal(w.signs.length, 0);
});

test("sdk-c high2 shouldTryNextFindBuyCandidate blocks may_have_paid", () => {
  assert.equal(
    shouldTryNextFindBuyCandidate(
      { paymentState: "may_have_paid", attempts: [{ signed: false }], status: "failed" },
      false,
    ),
    false,
  );
});

test("mid1 shouldTryNext blocks unknown status and ledger reservation", () => {
  const base = { paymentState: "not_paid", attempts: [{ signed: false }] };
  assert.equal(shouldTryNextFindBuyCandidate({ ...base, status: "refused" }, false), true);
  assert.equal(shouldTryNextFindBuyCandidate({ ...base, status: "failed" }, false), true);
  assert.equal(shouldTryNextFindBuyCandidate({ ...base, status: "degraded" }, false), false);
  assert.equal(
    shouldTryNextFindBuyCandidate({ ...base, status: "refused" }, false, true),
    false,
  );
});

test("mid2 pay exception kinds map seller ledger find", () => {
  const seller = classifyFindBuyPayException(findBuyPayError("seller", new Error("socket hang up")), false);
  assert.deepEqual(seller, ["seller_unreachable"]);
  const find = classifyFindBuyPayException(findBuyPayError("find", new Error("timeout")), false);
  assert.deepEqual(find, ["find_unavailable"]);
  const ledger = classifyFindBuyPayException(findBuyPayError("ledger", new Error("eacces")), false);
  assert.deepEqual(ledger, ["spend_ledger_unreadable"]);
  assert.deepEqual(classifyFindBuyPayException(new Error("socket hang up"), false), ["safe_pay"]);
});

test("mid1 buyFindAndBuy pay exception maps safe_pay seller ledger", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const innerLedger = makeLedger(root);
  const ledger = {
    reservePayment: () => {
      throw new TypeError("boom");
    },
    finishPayment: (input) => innerLedger.finishPayment(input),
    finishPaymentIfUnchanged: (input) => innerLedger.finishPaymentIfUnchanged(input),
    listOpenPayments: () => innerLedger.listOpenPayments(),
  };
  const typeErr = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.deepEqual(typeErr.reasonCodes, ["safe_pay"]);

  const root2 = fresh();
  const w2 = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const err = new Error("connect failed");
  err.code = "ECONNREFUSED";
  const inner2 = w2.fetch;
  let connHits = 0;
  w2.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature");
    if (url === SELLER_A && !paid) {
      connHits += 1;
      if (connHits >= 2) throw err;
    }
    return inner2(input, init);
  };
  const conn = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w2.account,
    spendDir: ledgerDir(root2),
    spendLedger: makeLedger(root2),
    fetch: w2.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.deepEqual(conn.reasonCodes, ["seller_unreachable"]);

  const root3 = fresh();
  const w3 = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const dir3 = ledgerDir(root3);
  makeLedger(root3);
  writeFileSync(join(dir3, "ledger-v1.json"), "{not-json", { mode: 0o600 });
  const led = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w3.account,
    spendDir: dir3,
    spendLedger: makeLedger(root3),
    fetch: w3.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.deepEqual(led.reasonCodes, ["spend_ledger_unreadable"]);
});

test("mid2 a wallet that throws stops the call before the second seller", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: basicSeller(0),
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const inner = w.account.signTypedData.bind(w.account);
  w.account.signTypedData = async (t) => {
    if (t.primaryType === "TransferWithAuthorization") throw new Error("wallet_aborted");
    return inner(t);
  };
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(r.status, "refused", JSON.stringify(r));
  assert.equal(r.paymentState, "not_paid", JSON.stringify(r.reasonCodes));
  assert.equal(w.signs.length, 0);
  assert.equal(w.seen.seller.some((s) => s.url === SELLER_B), false, JSON.stringify(w.seen.seller));
});

test("mid2 shouldTryNext false when payment signing started", () => {
  const base = { paymentState: "not_paid", attempts: [{ signed: false }], status: "failed" };
  assert.equal(shouldTryNextFindBuyCandidate({ ...base }, false, false, true), false);
});

function g2StubSafePay(status) {
  const attempt = {
    url: SELLER_A,
    role: "original",
    recommendation: null,
    paid: false,
    signed: false,
    nonce: null,
    txHash: null,
    amountUsd: 0,
    outcome: status,
    reasonCodes: [],
  };
  return {
    status,
    finalUrl: status === "no_payment_required" ? SELLER_A : null,
    spentUsd: 0,
    reasonCodes: [],
    paymentState: "not_paid",
    attempts: [attempt],
    response: status === "no_payment_required" ? new Response("ok") : null,
  };
}

function g2Resolve(status) {
  let released = "unset";
  const result = g2StubSafePay(status);
  assert.equal(signingStartedButPayUnconfirmed(true, result, false), true);
  const r = resolveFindBuyPayFinish({
    result,
    signedAfterPay: false,
    paymentSigningStarted: true,
    quoteBound: true,
    releaseSession: (m) => {
      released = m;
    },
  });
  assert.equal(released, "unset", status);
  return r;
}

test("g2 signing started safePay no_payment_required => may_have_paid keeps session", () => {
  const r = g2Resolve("no_payment_required");
  assert.equal(r.status, "no_payment_required");
  assert.equal(r.paymentState, "may_have_paid");
});

test("g2 signing started safePay authorization_pending => may_have_paid keeps session", () => {
  const r = g2Resolve("authorization_pending");
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.paymentState, "may_have_paid");
});

test("g2 signing started safePay already_paid => may_have_paid keeps session", () => {
  const r = g2Resolve("already_paid");
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.paymentState, "may_have_paid");
});

test("i1 signing started, no signed attempt, zero spend: every payment state keeps the session budget", () => {
  for (const [status, paymentState] of [
    ["failed", "may_have_paid"],
    ["paid", "paid"],
    ["failed", "not_paid"],
    ["no_payment_required", "may_have_paid"],
  ]) {
    for (const started of [true, false]) {
      const released = [];
      const r = resolveFindBuyPayFinish({
        result: { ...g2StubSafePay(status), paymentState, spentUsd: 0 },
        signedAfterPay: false,
        paymentSigningStarted: started,
        quoteBound: false,
        releaseSession: (micros) => released.push(micros),
      });
      assert.deepEqual(released, started ? [] : [0n], `${status} ${paymentState} ${started}`);
      if (started) assert.notEqual(r.paymentState, "not_paid", `${status} ${paymentState}`);
    }
  }
});

test("g2 signed spend micros unknown holds session", () => {
  let released = "unset";
  const r = resolveFindBuyPayFinish({
    result: {
      status: "failed",
      finalUrl: null,
      spentUsd: Number.NaN,
      reasonCodes: ["settle_failed"],
      paymentState: "not_paid",
      attempts: [{
        url: SELLER_A,
        role: "original",
        recommendation: null,
        paid: false,
        signed: true,
        nonce: "0x01",
        txHash: null,
        amountUsd: Number.NaN,
        outcome: "failed",
        reasonCodes: ["settle_failed"],
      }],
      response: null,
    },
    signedAfterPay: false,
    paymentSigningStarted: false,
    quoteBound: false,
    releaseSession: (m) => {
      released = m;
    },
  });
  assert.equal(released, "unset");
  assert.equal(r.paymentState, "may_have_paid");
});

test("low2 probe 200 content-type preserved on response", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const orig = w.fetch;
  let unpaidHits = 0;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits === 1) {
        return new Response("plain answer", { status: 200, headers: { "content-type": "text/plain" } });
      }
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(r.status, "no_payment_required", JSON.stringify(r.reasonCodes));
  assert.equal(r.response.headers.get("content-type"), "text/plain");
  assert.equal(await r.response.text(), "plain answer");
});

test("sdk-c high2 noTx first seller stops before second", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0), paid: "noTx" },
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1, JSON.stringify(r.reasonCodes));
  assert.equal(w.seen.seller.some((s) => s.url === SELLER_B && s.paid), false);
  assert.notEqual(r.paymentState, "not_paid");
});

test("sdk-c mid4 maxUsd zero refuses without signing", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("spend_rule_refused"));
});

test("low7 probe 200 then base 402 at pay signs 0 no_payment_required", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const orig = w.fetch;
  let unpaidHits = 0;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits === 1) {
        return new Response('{"free":true}', { status: 200, headers: { "content-type": "application/json" } });
      }
      const ch = b64({
        x402Version: 2,
        accepts: [{
          scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000",
          payTo: basicSeller(0).payTo,
          extra: { name: "USD Coin", version: "2" },
        }],
      });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.equal(r.status, "no_payment_required", JSON.stringify(r.reasonCodes));
  const body = await r.response.text();
  assert.equal(body, '{"free":true}');
});

test("sdk-c mid6 probe free then non-base 402 at sign => safe_pay", async () => {
  const root = fresh();
  const other = `0x${"cc".repeat(20)}`;
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const orig = w.fetch;
  let unpaidHits = 0;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits === 1) {
        return new Response('{"free":true}', { status: 200, headers: { "content-type": "application/json" } });
      }
      const ch = b64({
        x402Version: 2,
        accepts: [{
          scheme: "exact", network: "eip155:8453", asset: other, amount: "10000", payTo: basicSeller(0).payTo,
          extra: { name: "Other", version: "2" },
        }],
      });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.deepEqual(r.reasonCodes, ["safe_pay"]);
});

test("mid3 all candidates probe fail returns probe reasons not find_empty", async () => {
  const root = fresh();
  const w = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0), down: 503 },
    [SELLER_B]: { ...basicSeller(1), down: 503 },
  }, { findUrls: [SELLER_A, SELLER_B] });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 1,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(!r.reasonCodes.includes("find_empty"), JSON.stringify(r.reasonCodes));
  assert.ok(r.reasonCodes.some((c) => c.startsWith("find_probe_")), JSON.stringify(r.reasonCodes));
});

test("mid3 protect_refund copied from find when present", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/find")) {
      return json(200, {
        call: "plain_get",
        alternatives: [{ url: SELLER_A, host: "seller-a.test" }],
        protect_refund: "available",
      });
    }
    return orig(input, init);
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  assert.equal(q.protectRefund, "available");
});

test("low1 quote dir chmod 0700 when already exists", async () => {
  const root = fresh();
  mkdirSync(ledgerDir(root), { recursive: true });
  const quotes = join(ledgerDir(root), "quotes");
  mkdirSync(quotes, { mode: 0o755 });
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const { statSync } = await import("node:fs");
  assert.equal(statSync(quotes).mode & 0o777, 0o700);
});

test("mid2 quote selected unknown field signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const id = "44444444-4444-4444-8444-444444444444";
  const body = JSON.stringify({
    version: 1,
    quoteId: id,
    jobFingerprint: "abc",
    jobKey: "f".repeat(64),
    payer: String(w.account.address),
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 600_000,
    consumed: false,
    source: { kind: "q", value: FIND_JOB },
    selected: {
      url: SELLER_A,
      host: "seller-a.test",
      amountMicros: "10000",
      payTo: basicSeller(0).payTo,
      network: "eip155:8453",
      asset: USDC,
      note: "extra",
    },
  });
  await writeRawQuote(root, `${id}.json`, body);
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: id,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_stale"));
});

test("low4 maxCandidates above 3 quote refuses", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1, maxCandidates: 4,
  });
  assert.equal(q.quoteId, "");
  assert.ok(q.reasonCodes.includes("invalid_max_candidates"));
});

test("K quote job mismatch signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: "other-job" }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_job_mismatch"));
});

test("K quote file jobKey mismatch signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const file = path.join(ledgerDir(root), "quotes", `${q.quoteId}.json`);
  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  raw.jobKey = "a".repeat(64);
  await fs.writeFile(file, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("quote_job_mismatch"), JSON.stringify(r.reasonCodes));
});

test("mid3 amountUsdToMicrosExact round-trips display micros", () => {
  for (const m of [8070000, 1100000, 70000]) {
    assert.equal(amountUsdToMicrosExact(m / 1_000_000), BigInt(m));
  }
  for (let i = 0; i < 200; i += 1) {
    const m = 1 + Math.floor(Math.random() * 10_000_000);
    assert.equal(amountUsdToMicrosExact(m / 1_000_000), BigInt(m));
  }
});

test("low1 session cap NaN zero negative never reserves", () => {
  for (const cap of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const s = createSessionSpendReserve(cap);
    assert.equal(s.tryReserve(1n), false, String(cap));
  }
});

test("low6 stale claim needs both mtime and body age", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const store = createFindBuyQuoteStore(ledgerDir(root));
  const first = await store.claimForBuy(q.quoteId);
  assert.ok(first);
  await store.abortClaim(q.quoteId);
  const claimPath = join(ledgerDir(root), "quotes", `${q.quoteId}.claim`);
  const old = Date.now() - 120_000;
  const { utimesSync } = await import("node:fs");
  writeFileSync(claimPath, String(Date.now()), { mode: 0o600 });
  utimesSync(claimPath, old / 1000, old / 1000);
  assert.equal(await store.claimForBuy(q.quoteId), null);
  writeFileSync(claimPath, String(old), { mode: 0o600 });
  utimesSync(claimPath, Date.now() / 1000, Date.now() / 1000);
  assert.equal(await store.claimForBuy(q.quoteId), null, "stale body with fresh mtime must not reclaim");
  writeFileSync(claimPath, String(old), { mode: 0o600 });
  utimesSync(claimPath, old / 1000, old / 1000);
  const reclaimed = await store.claimForBuy(q.quoteId);
  assert.ok(reclaimed);
  await store.abortClaim(q.quoteId);
});

test("low5 quote file write failure returns spend_ledger_unreadable", async () => {
  const root = fresh();
  const spend = ledgerDir(root);
  mkdirSync(spend, { recursive: true, mode: 0o500 });
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: spend, fetch: w.fetch, maxUsd: 1,
  });
  assert.equal(q.selected, null);
  assert.ok(q.reasonCodes.includes("spend_ledger_unreadable"), JSON.stringify(q.reasonCodes));
});

test("quote-key quoteFindAndBuy surfaces keyless_daily_limit on decision", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const inner = w.fetch;
  const fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${API}/resources/`)) {
      return json(429, { error: "keyless_daily_limit", limit: 100 });
    }
    return inner(input, init);
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch, maxUsd: 1,
  });
  assert.equal(q.selected, null);
  assert.equal(q.alternatives[0]?.quoteStatus, "keyless_daily_limit");
});

test("quote-key seller requests never get Authorization from quote", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const vet402Auth = [];
  const fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/resolve?q=") || url.includes("/resources/")) {
      vet402Auth.push(new Headers(init?.headers).get("authorization"));
    } else if (!url.includes("/find")) {
      const sellerAuth = new Headers(init?.headers).get("authorization");
      assert.equal(sellerAuth, null, `seller must not get Bearer: ${url}`);
    }
    return w.fetch(input, init);
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch,
    maxUsd: 1,
    apiKey: "quote-test-key",
  });
  assert.ok(q.selected);
  assert.equal(w.seen.seller.length, 1);
  assert.ok(vet402Auth.length >= 2);
  assert.ok(vet402Auth.every((a) => a === "Bearer quote-test-key"));
});

test("quote-key first seller daily limit, second ALLOW is selected", async () => {
  const root = fresh();
  const w = findBuyWorld(
    { [SELLER_A]: basicSeller(0), [SELLER_B]: basicSeller(1) },
    { findUrls: [SELLER_A, SELLER_B] },
  );
  const inner = w.fetch;
  const fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${API}/resources/`)) {
      const target = new URL(url).searchParams.get("url");
      if (target === SELLER_A) {
        return json(429, { error: "keyless_daily_limit", limit: 100 });
      }
    }
    return inner(input, init);
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch, maxUsd: 1, maxCandidates: 2,
  });
  assert.equal(q.selected?.url, SELLER_B);
  assert.equal(q.alternatives[0]?.quoteStatus, "keyless_daily_limit");
});
