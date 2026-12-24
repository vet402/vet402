import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  assert.ok(r.reasonCodes.some((c) => c.includes("spend_ledger") || c === "spend_ledger_unreadable"));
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
  assert.ok(r.reasonCodes.some((c) => c.includes("spend_ledger") || c === "spend_ledger_unreadable"));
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
  assert.ok(r.reasonCodes.includes("quote_stale"), JSON.stringify(r.reasonCodes));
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
  const session = createSessionSpendReserve(0.015);
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account, spendDir: ledgerDir(root), fetch: w.fetch, maxUsd: 1,
  });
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
  assert.equal(w.signs.length, 1, JSON.stringify(r.reasonCodes));
  assert.equal(w.signs[0], "10000");
  assert.ok(r.spentUsd <= q.selected.amountUsd + 1e-9);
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

test("B2 two processes same quote_id: one signature", () => {
  const root = fresh();
  const out = spawnSync(process.execPath, [quoteMpWorker, root], { encoding: "utf8", timeout: 60_000 });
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
  assert.equal(w.seen.seller.some((s) => s.url === SELLER_B && s.paid), false);
  assert.ok(r.status === "paid_outcome_unknown" || r.status === "failed" || r.status === "paid");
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
  assert.ok(
    second.reasonCodes.some((c) => c.includes("previous_payment")),
    `${first.status} ${JSON.stringify(second.reasonCodes)}`,
  );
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
  assert.ok(r.reasonCodes.includes("spend_rule_refused") || r.reasonCodes.includes("skipped_cap"));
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