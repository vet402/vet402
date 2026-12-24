import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  quoteFindAndBuy,
  buyFindAndBuy,
  createSessionSpendReserve,
  resolveMaxPerTxUsd,
} from "../dist/index.js";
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
import { USDC, b64 } from "./_safe-pay-harness.mjs";

const dirs = [];
const here = dirname(fileURLToPath(import.meta.url));
const mpWorker = join(here, "find-and-buy-mp-worker.mjs");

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
  assert.ok(w.seen.seller.length >= 1);
  assert.equal(w.seen.seller.every((s) => !s.paid), true);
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

test("F payTo change at sign => quote_stale", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const evil = basicSeller(1).payTo;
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
          accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000", payTo: evil,
            extra: { name: "USD Coin", version: "2" } }],
        });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), spendLedger: ledger, fetch: w.fetch,
    quoteId: q.quoteId, maxUsd: 1, allowWarn: true,
  });
  assert.equal(w.signs.length, 0, JSON.stringify(r.reasonCodes));
  assert.ok(
    r.reasonCodes.includes("quote_stale") || r.reasonCodes.includes("payee_mismatch"),
    JSON.stringify(r.reasonCodes),
  );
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

test("H maxUsd above quote still signs at quote micros", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), spendLedger: ledger, fetch: w.fetch,
    quoteId: q.quoteId, maxUsd: 1, allowWarn: true,
  });
  assert.equal(w.signs[0], "10000");
});

test("resolveMaxPerTxUsd clamps input", () => {
  const r = resolveMaxPerTxUsd(5, 1);
  assert.equal(r.effective, 1);
  assert.equal(r.clamped, true);
});

test("B two processes same job: 50 rounds one sign each", () => {
  const root = fresh();
  const out = spawnSync(process.execPath, [mpWorker, root], { encoding: "utf8", timeout: 120_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});