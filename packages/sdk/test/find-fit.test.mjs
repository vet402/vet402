import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quoteFindAndBuy, buyFindAndBuy } from "../dist/index.js";
import { microsToMaxUsdDecimal, summarizeFindEmptyFromLeftOut } from "../dist/find-buy-candidates.js";
import { maxUsdForMicrosCap } from "../dist/find-buy-ceiling.js";
import { USDC, b64, json } from "./_safe-pay-harness.mjs";
import {
  findBuyWorld,
  makeLedger,
  ledgerDir,
  FIND_JOB,
  SELLER_A,
  SELLER_B,
  SELLER_C,
  SELLER_D,
  basicSeller,
} from "./_find-and-buy-harness.mjs";
import { API } from "./_safe-pay-harness.mjs";

const dirs = [];
test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function fresh() {
  const d = mkdtempSync(join(tmpdir(), "find-fit-"));
  dirs.push(d);
  return d;
}

function findPatch(w, findBodyFn) {
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${API}/find`)) {
      const u = new URL(url);
      return findBodyFn(u);
    }
    return orig(input, init);
  };
}

test("find-fit #1 buy signs once for plain_get GET seller within cap", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: maxUsdForMicrosCap(10000n),
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
});

test("find-fit #1 quote probes one seller, signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") }, { findUrls: [SELLER_A] });
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: maxUsdForMicrosCap(10000n),
  });
  assert.equal(w.signs.length, 0);
  assert.ok(q.selected);
});

test("find-fit find sends plain_get max_usd pay_network pay_asset", async () => {
  const root = fresh();
  const cap = 10000n;
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: maxUsdForMicrosCap(cap),
    allowWarn: true,
  });
  const u = new URL(w.lastFindUrl());
  assert.equal(u.searchParams.get("call"), "plain_get");
  assert.equal(u.searchParams.get("max_usd"), microsToMaxUsdDecimal(cap));
  assert.equal(u.searchParams.get("pay_network"), "eip155:8453");
  assert.equal(u.searchParams.get("pay_asset")?.toLowerCase(), USDC.toLowerCase());
});

test("find-fit #2 POST sellers left out: find_empty with not_get, signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({});
  findPatch(w, () =>
    json(200, {
      call: "plain_get",
      max_usd: "0.01",
      alternatives: [],
      left_out: { not_get: 2, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 },
    }),
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.01,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["find_empty"]);
  assert.equal(r.leftOut?.not_get, 2);
});

test("find-fit #5 at cap buys with one signature", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") }, { findUrls: [SELLER_A] });
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: maxUsdForMicrosCap(10000n),
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
});

test("find-fit #5 over max left_out only: find_empty signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({});
  findPatch(w, () =>
    json(200, {
      call: "plain_get",
      alternatives: [],
      left_out: { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 3 },
    }),
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.01,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.includes("find_empty"));
  assert.equal(r.leftOut?.over_max, 3);
});

test("find-fit #12 fourth-ranked seller in alternatives is tried", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_D]: basicSeller(3, "10000") }, { findUrls: [SELLER_D] });
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
  assert.ok(w.seen.seller.some((s) => s.url === SELLER_D));
});

test("find-fit #13 WARN seller refused without allowWarn signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld(
    { [SELLER_A]: basicSeller(0, "10000", { verdict: "WARN" }) },
    { findUrls: [SELLER_A] },
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.05,
  });
  assert.equal(w.signs.length, 0);
  assert.ok(r.reasonCodes.length > 0);
});

test("find-fit #14 quote skips non-Base USDC probe and selects next", async () => {
  const root = fresh();
  const other = `0x${"cc".repeat(20)}`;
  const w = findBuyWorld(
    {
      [SELLER_A]: basicSeller(0, "10000"),
      [SELLER_B]: basicSeller(1, "10000"),
    },
    { findUrls: [SELLER_A, SELLER_B] },
  );
  const orig = w.fetch;
  let aUnpaid = 0;
  w.fetch = async (input, init) => {
    const url = String(input);
    const paid = new Headers(init?.headers).has("payment-signature");
    if (url === SELLER_A && !paid) {
      aUnpaid += 1;
      const ch = b64({
        x402Version: 2,
        accepts: [{
          scheme: "exact",
          network: "eip155:8453",
          asset: other,
          amount: "10000",
          payTo: basicSeller(0).payTo,
          extra: { name: "Other", version: "2" },
        }],
      });
      return new Response("", { status: 402, headers: { "payment-required": ch } });
    }
    return orig(input, init);
  };
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: 0.05,
  });
  assert.equal(w.signs.length, 0);
  assert.equal(q.selected?.url, SELLER_B);
  assert.ok(q.alternatives.some((a) => a.quoteStatus === "unsupported"));
});

test("find-fit #15 third candidate pays after two refuse", async () => {
  const root = fresh();
  const w = findBuyWorld(
    {
      [SELLER_A]: { ...basicSeller(0, "10000"), verdict: "BLOCK" },
      [SELLER_B]: { ...basicSeller(1, "10000"), verdict: "BLOCK" },
      [SELLER_C]: basicSeller(2, "10000"),
    },
    { findUrls: [SELLER_A, SELLER_B, SELLER_C] },
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
  assert.ok(r.status === "paid" || r.status === "no_payment_required", JSON.stringify(r));
  assert.ok(w.seen.seller.some((s) => s.url === SELLER_C && s.paid));
});

test("find-fit #15 quote-bound buy still signs once on third quoted seller", async () => {
  const root = fresh();
  const w = findBuyWorld(
    {
      [SELLER_A]: { ...basicSeller(0, "10000"), verdict: "BLOCK" },
      [SELLER_B]: { ...basicSeller(1, "10000"), verdict: "BLOCK" },
      [SELLER_C]: basicSeller(2, "10000"),
    },
    { findUrls: [SELLER_A, SELLER_B, SELLER_C] },
  );
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.equal(q.selected?.url, SELLER_C);
  const ledger = makeLedger(root);
  await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    quoteId: q.quoteId,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 1);
});

test("find-fit #16 find HTTP 400 => find_unavailable signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  findPatch(w, () => json(400, { error: "bad" }));
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["find_unavailable"]);
});

test("find-fit #16 200 without call => find_unavailable signs 0", async () => {
  const root = fresh();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  findPatch(w, () =>
    json(200, {
      alternatives: [{ url: SELLER_A, host: "seller-a.test" }],
    }),
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.05,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["find_unavailable"]);
});

test("find-fit #19 news job empty find keeps default reason", async () => {
  const root = fresh();
  const w = findBuyWorld({});
  findPatch(w, () =>
    json(200, {
      call: "plain_get",
      alternatives: [],
      left_out: { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 },
    }),
  );
  const ledger = makeLedger(root);
  const r = await buyFindAndBuy({ q: "news" }, {
    account: w.account,
    spendDir: ledgerDir(root),
    spendLedger: ledger,
    fetch: w.fetch,
    maxUsd: 0.01,
    allowWarn: true,
  });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(r.reasonCodes, ["find_empty"]);
  assert.equal(summarizeFindEmptyFromLeftOut(r.leftOut), undefined);
});

test("find-fit left_out hint when input required sellers filtered", () => {
  const hint = summarizeFindEmptyFromLeftOut({
    not_get: 1,
    input_required: 2,
    unknown: 0,
    bad_amount: 0,
    over_max: 0,
  });
  assert.match(hint, /3 sellers/);
  assert.match(hint, /safe_pay/);
});